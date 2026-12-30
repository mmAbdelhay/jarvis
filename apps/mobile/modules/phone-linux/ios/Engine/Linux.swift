import CrateEngine
import Foundation

/// The one owner of Jarvis's Linux on an iPhone or iPad. It answers the same calls as the Android
/// one (PhoneLinux.kt): install, packs, one long-lived program, short commands, removal.
///
/// Different here: Linux is a whole virtual computer, it needs a computer to switch it on once for
/// each launch of Jarvis (CodeMemory), and iOS may close Jarvis at any time in the background. So
/// its memory is a file that outlives Jarvis: Linux sleeps whenever Jarvis leaves the screen, and
/// goes on from there.
final class Linux {
  struct Kit {
    var kernel: String
    var initrd: String
    /// The kernel's release: a saved Linux only goes on under the same one.
    var release: String
  }

  private enum Run: Equatable { case idle, starting, running }

  private struct Progress {
    var phase: String
    var done: Int64
    var total: Int64
    var pack: String?
  }

  private struct Waiter {
    var done: ([String: Any]?, Failed?) -> Void
  }

  /// Everything below belongs to this queue.
  private let queue = DispatchQueue(label: "dev.jarvis.phone-linux")
  private let work = DispatchQueue(label: "dev.jarvis.phone-linux.work", qos: .userInitiated)
  private let folder: Folder
  private let kit: Kit
  private let memoryMiB: Int
  private let cpus: Int
  private let log: (String) -> Void

  private var machine: Machine?
  private var ready = false
  private var onReady: [(Failed?) -> Void] = []
  private var onEnd: [(Machine.End) -> Void] = []
  private var waiters: [Int: Waiter] = [:]
  private var nextId = 1
  private lazy var carrier = Carrier(queue: queue) { [weak self] port, to, key in
    self?.tell(["op": "open", "port": port, "to": to, "key": key])
  }

  private var progress: Progress?
  private var archive: Archive?
  private var cancelInstallAsked = false
  private var run = Run.idle
  private var wanted = false
  private var failure: (code: String, reason: String)?
  private var removing = false
  private var commands = 0
  private var idleCheck = 0

  private enum Sleep { case awake, falling, asleep }
  private var sleep = Sleep.awake
  private var leftScreen = false
  private var knocks = 0
  private var onAsleep: [() -> Void] = []

  var listener: (([String: Any]) -> Void)?

  init(folder: Folder, kit: Kit, memoryMiB: Int, cpus: Int, log: @escaping (String) -> Void) {
    self.folder = folder
    self.kit = kit
    self.memoryMiB = memoryMiB
    self.cpus = cpus
    self.log = log
    queue.sync { recover() }
  }

  private func recover() {
    try? folder.make()
    folder.delete(folder.newSystem)
    folder.delete(folder.archive)
    if let last = folder.last, !last.saved {
      failure = ("killed", "iOS closed Jarvis before Linux was saved")
      folder.last = nil
    }
  }

  // MARK: - What the app sees

  func state() -> [String: Any] { queue.sync { current() } }

  private func current() -> [String: Any] {
    let version: Any = folder.version ?? NSNull()
    if let progress {
      var state: [String: Any] = [
        "status": "installing", "phase": progress.phase, "done": Double(progress.done),
        "total": Double(progress.total), "version": version,
      ]
      if let pack = progress.pack { state["pack"] = pack }
      return state
    }
    if run == .starting { return ["status": "starting", "version": version] }
    if run == .running { return ["status": "running", "version": version] }
    if let failure {
      return ["status": "failed", "code": failure.code, "reason": failure.reason, "version": version]
    }
    if folder.version == nil { return ["status": "not-installed"] }
    var state: [String: Any] = ["status": "stopped", "version": version]
    if folder.last?.saved == true { state["saved"] = true }
    return state
  }

  private func changed() { listener?(current()) }

  func packs() -> [String: String] { queue.sync { folder.version == nil ? [:] : folder.packs } }

  // MARK: - Installing

  typealias Done = (Failed?) -> Void

  private func requireIdle() throws {
    if progress != nil || removing || run != .idle { throw Failed.busy("stop Linux or finish the current step first") }
    if commands > 0 { throw Failed.busy("a command is still running") }
  }

  private func requireAwake() throws {
    if CodeMemory.shared.region == nil { throw Failed.asleep() }
  }

  static func hash(_ text: String) throws -> String {
    let hash = text.trimmingCharacters(in: .whitespaces).lowercased()
    guard hash.range(of: "^[0-9a-f]{64}$", options: .regularExpression) != nil else { throw Failed.invalid("not a SHA-256") }
    return hash
  }

  static func version(_ text: String) throws -> String {
    guard text.range(of: "^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$", options: .regularExpression) != nil else {
      throw Failed.invalid("not a version")
    }
    return text
  }

  func install(source: String, sha256: String, version: String, unpacked: Int64, done: @escaping Done) {
    queue.async { [self] in
      do {
        let hash = try Self.hash(sha256)
        let version = try Self.version(version)
        try requireAwake()
        try requireIdle()
        begin(Progress(phase: "download", done: 0, total: -1, pack: nil))
        // An idle Linux may still be on.
        off { [self] in
          bring(source, hash, unpacked, pack: nil) { bytes in self.unpackImage(bytes, version, done) } failed: { self.settle($0, nil, done) }
        }
      } catch { done(error as? Failed ?? .unpack("\(error)")) }
    }
  }

  func installPack(
    name: String, source: String, sha256: String, version: String, unpacked: Int64, apply: String, done: @escaping Done
  ) {
    queue.async { [self] in
      do {
        guard let installed = folder.version else { throw Failed.notInstalled() }
        let hash = try Self.hash(sha256)
        guard name.range(of: "^[a-z0-9-]{1,32}$", options: .regularExpression) != nil else {
          throw Failed.invalid("not a pack name")
        }
        guard version == installed else { throw Failed.invalid("the pack is for \(version), the image is \(installed)") }
        try requireAwake()
        try requireIdle()
        begin(Progress(phase: "download", done: 0, total: -1, pack: name))
        off { [self] in
          bring(source, hash, unpacked, pack: name) { bytes in self.unpackPack(bytes, name, apply, done) } failed: { self.settle($0, name, done) }
        }
      } catch { done(error as? Failed ?? .unpack("\(error)")) }
    }
  }

  private func begin(_ first: Progress) {
    failure = nil
    cancelInstallAsked = false
    progress = first
    changed()
  }

  private func settle(_ error: Failed?, _ pack: String?, _ done: Done) {
    folder.delete(folder.archive)
    folder.delete(folder.newSystem)
    progress = nil
    archive = nil
    // A pack that failed leaves the image as usable as before: the caller says what happened.
    if let error, pack == nil, error.code != Failed.cancelled().code { failure = ("install", error.message) }
    changed()
    done(error)
  }

  private func bring(
    _ source: String, _ hash: String, _ unpacked: Int64, pack: String?,
    then: @escaping (Int64) -> Void, failed: @escaping (Failed) -> Void
  ) {
    let archive = Archive()
    self.archive = archive
    let folder = self.folder
    var told = Date.distantPast
    work.async { [self] in
      do {
        let bytes = try archive.fetch(source, sha256: hash, to: folder.archive) { size in
          let needed = size + (unpacked > 0 ? unpacked : size * 7 / 2) + 256 << 20
          let free = folder.free()
          if free < needed { throw Failed.space("needs \(needed / 1_000_000) MB free, \(free / 1_000_000) MB available") }
        } report: { phase, done, total in
          if Date().timeIntervalSince(told) < 0.25 { return }
          told = Date()
          self.queue.async { self.step(Progress(phase: phase, done: done, total: total, pack: pack)) }
        }
        queue.async { self.cancelInstallAsked ? failed(.cancelled()) : then(bytes) }
      } catch {
        queue.async { failed(error as? Failed ?? .download("\(error)")) }
      }
    }
  }

  private func step(_ next: Progress) {
    guard progress != nil else { return }
    progress = next
    changed()
  }

  func cancelInstall() {
    queue.async { [self] in
      guard progress != nil else { return }
      cancelInstallAsked = true
      archive?.cancel()
      machine?.kill()
    }
  }

  private var onSaid: (([String: Any]) -> Void)?

  private func unpackImage(_ bytes: Int64, _ version: String, _ done: @escaping Done) {
    var installed = false
    var why = "Linux stopped while the image was unpacked"
    step(Progress(phase: "unpack", done: 0, total: bytes, pack: nil))
    onSaid = { [self] event in
      switch event["ev"] as? String {
      case "unpack": step(Progress(phase: "unpack", done: (event["done"] as? NSNumber)?.int64Value ?? 0, total: bytes, pack: nil))
      case "finish": step(Progress(phase: "finish", done: 0, total: -1, pack: nil))
      case "installed": installed = true
      case "failed": why = event["why"] as? String ?? why
      default: break
      }
    }
    do {
      folder.delete(folder.newSystem)
      try folder.disk(folder.newSystem, Folder.systemBytes)
      try boot("install", system: folder.newSystem, extra: "jarvis.bytes=\(bytes)", archive: true)
    } catch { return settle(error as? Failed ?? .unpack("\(error)"), nil, done) }
    onEnd.append { [self] _ in
      onSaid = nil
      if cancelInstallAsked { return settle(.cancelled(), nil, done) }
      guard installed else { return settle(.unpack(why), nil, done) }
      // The pointer goes first: a switch cut short then reads as "not installed", never as half.
      folder.version = nil
      folder.last = nil
      folder.packs = [:]
      folder.delete(folder.system)
      do {
        try FileManager.default.moveItem(at: folder.newSystem, to: folder.system)
        folder.version = version
        settle(nil, nil, done)
      } catch { settle(.unpack("could not keep the image"), nil, done) }
    }
  }

  private func unpackPack(_ bytes: Int64, _ name: String, _ apply: String, _ done: @escaping Done) {
    var why: String?
    folder.packs = folder.packs.merging([name: "broken"]) { $1 }
    folder.last = nil
    step(Progress(phase: "unpack", done: 0, total: bytes, pack: name))
    onSaid = { [self] event in
      switch event["ev"] as? String {
      case "unpack": step(Progress(phase: "unpack", done: (event["done"] as? NSNumber)?.int64Value ?? 0, total: bytes, pack: name))
      case "finish": step(Progress(phase: "finish", done: 0, total: -1, pack: name))
      case "failed": why = event["why"] as? String
      default: break
      }
    }
    let finish: (Failed?) -> Void = { [self] error in
      onSaid = nil
      off { self.settle(self.cancelInstallAsked ? .cancelled() : error, name, done) }
    }
    do {
      try boot("pack", system: folder.system, extra: "jarvis.bytes=\(bytes) jarvis.pack=\(name)", archive: true)
    } catch { return finish(error as? Failed ?? .unpack("\(error)")) }
    whenReady { [self] error in
      if let error { return finish(why.map { .unpack($0) } ?? error) }
      ask(["op": "run", "command": apply, "timeoutMs": 600_000]) { [self] result, error in
        if let error { return finish(error) }
        if result?["exitCode"] as? Int != 0 {
          let last = (result?["output"] as? String ?? "").split(separator: "\n").last.map(String.init) ?? ""
          return finish(.unpack("could not finish the pack: \(last.prefix(300))"))
        }
        ask(["op": "packs"]) { [self] result, _ in
          let packs = result?["packs"] as? [String: String] ?? [:]
          folder.packs = folder.packs.merging(packs) { $1 }
          finish(packs[name] == "installed" ? nil : .unpack("the pack was not built for this image"))
        }
      }
    }
  }

  // MARK: - The virtual computer

  /// Whether it goes on from where it was, instead of starting.
  @discardableResult
  private func boot(_ mode: String, system: URL, extra: String = "", archive: Bool = false) throws -> Bool {
    guard machine == nil else { throw Failed.busy("Linux is still on") }
    guard let region = CodeMemory.shared.region else { throw Failed.asleep() }
    try folder.disk(folder.user, Folder.userBytes)
    let kept = folder.last.flatMap {
      mode == "run" && $0.saved && $0.kit == kit.release && $0.slept?.sameStart() == true ? $0 : nil
    }
    try folder.disk(folder.saved, Int64(memoryMiB * 2) << 20)
    var disks: [(path: String, readOnly: Bool)] = [(system.path, false), (folder.user.path, false), (folder.saved.path, false)]
    if archive { disks.append((folder.archive.path, true)) }
    ready = false
    sleep = .awake
    let started = Date()
    func make(_ goOn: Bool) throws -> Machine {
      try Machine(
        Machine.Options(
          memoryMiB: goOn ? kept?.memoryMiB ?? memoryMiB : memoryMiB, memory: folder.memory.path, goOn: goOn,
          cpus: goOn ? kept?.cpus ?? cpus : cpus, kernel: kit.kernel, initrd: kit.initrd,
          commandLine: "console=ttyAMA0 rdinit=/init panic=1 jarvis.mode=\(mode) \(extra)", disks: disks),
        region: region, queue: queue,
        onLine: { [weak self] data in
          guard let self, let event = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return }
          self.heard(event, started)
        },
        onPrinted: { [weak self] line in self?.log(line) },
        onAsleep: { [weak self] in self?.slept() },
        onEnd: { [weak self] end in self?.ended(end) })
    }
    if kept != nil {
      do {
        machine = try make(true)
        // From here on it changes again.
        markSaved(false)
        return true
      } catch { log("cannot go on: \(error)") }
    }
    machine = try make(false)
    return false
  }

  private func heard(_ event: [String: Any], _ started: Date) {
    if let id = event["id"] as? Int, let waiter = waiters.removeValue(forKey: id) {
      if event["ok"] as? Bool == true { return waiter.done(event, nil) }
      return waiter.done(nil, .start(event["message"] as? String ?? "Linux refused"))
    }
    onSaid?(event)
    switch event["ev"] as? String {
    case "ready", "woke":
      let how = event["ev"] as? String ?? ""
      log("\(how) after \(String(format: "%.1f", Date().timeIntervalSince(started))) s")
      sleep = .awake
      // What listened here before iOS put the app to sleep may be dead without a word.
      if how == "woke" { carrier.renew() }
      hello()
    case "ports": carrier.serve(event["ports"] as? [Int] ?? [])
    case "program":
      switch event["run"] as? String {
      case "starting": run = .starting
      case "running": run = .running
      default:
        run = .idle
        wanted = false
        folder.last = nil
        if let failed = event["failure"] as? [String: Any] {
          failure = (failed["code"] as? String ?? "crashed", failed["reason"] as? String ?? "")
        }
        turnOffWhenIdle()
      }
      changed()
    case "sleep-failed":
      log("sleeping failed: \(event["why"] ?? "")")
      sleep = .awake
      fellAsleep()
    default: break
    }
  }

  private func hello() {
    ask(["op": "hello", "now": Date().timeIntervalSince1970 * 1000, "zone": TimeZone.current.identifier]) { [self] result, error in
      ready = error == nil
      if result?["busy"] as? Bool == true, run != .running {
        run = .running
        changed()
      }
      let waiting = onReady
      onReady = []
      waiting.forEach { $0(error) }
      if leftScreen { goToSleep() }
    }
  }

  /// Linux has stopped and its memory is the file's: iOS may close Jarvis now.
  private func slept() {
    guard sleep == .falling else { return }
    log("asleep")
    sleep = .asleep
    markSaved(true)
    fellAsleep()
  }

  private func markSaved(_ saved: Bool) {
    guard var last = folder.last else { return }
    last.saved = saved
    last.slept = saved ? .now() : nil
    folder.last = last
  }

  private func ended(_ end: Machine.End) {
    log("ended while \(sleep): \(end)")
    machine = nil
    ready = false
    carrier.close()
    let error = Failed.start({ if case .broken(let why) = end { return why } else { return "Linux turned off" } }())
    let asked = waiters.values
    waiters = [:]
    asked.forEach { $0.done(nil, error) }
    let waiting = onReady
    onReady = []
    waiting.forEach { $0(error) }
    if run != .idle, folder.last?.saved != true {
      run = .idle
      wanted = false
      failure = ("crashed", error.message)
      folder.last = nil
      changed()
    }
    fellAsleep()
    let after = onEnd
    onEnd = []
    after.forEach { $0(end) }
  }

  private func tell(_ message: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: message) else { return }
    machine?.say(data + Data([10]))
  }

  private func ask(_ message: [String: Any], _ done: @escaping ([String: Any]?, Failed?) -> Void) {
    guard machine != nil else { return done(nil, .start("Linux is off")) }
    let id = nextId
    nextId += 1
    waiters[id] = Waiter(done: done)
    tell(message.merging(["id": id]) { $1 })
  }

  private func whenReady(_ then: @escaping (Failed?) -> Void) {
    if ready, sleep == .awake { then(nil) } else { onReady.append(then) }
  }

  /// Turned off after whatever it runs has ended. Everything not saved is written first.
  private func off(_ then: @escaping () -> Void) {
    guard let machine else { return then() }
    onEnd.append { _ in then() }
    if sleep != .awake { wakeUp() }
    whenReady { [self] error in
      if error != nil { return }
      tell(["op": "off"])
    }
    queue.asyncAfter(deadline: .now() + 30) { [weak self] in
      if self?.machine === machine { machine.kill() }
    }
  }

  /// A short command turned Linux on; nothing else needs it.
  private func turnOffWhenIdle() {
    idleCheck += 1
    let mine = idleCheck
    queue.asyncAfter(deadline: .now() + 60) { [weak self] in
      guard let self, mine == self.idleCheck, !self.wanted, self.commands == 0, self.progress == nil, self.machine != nil
      else { return }
      self.off {}
    }
  }

  // MARK: - The program and short commands

  func start(argv: [String], env: [String: String], done: @escaping Done) {
    queue.async { [self] in
      do {
        if progress != nil || removing || run != .idle { throw Failed.busy("stop Linux or finish the current step first") }
        guard folder.version != nil else { throw Failed.notInstalled() }
        guard let program = argv.first, !program.isEmpty, !program.hasPrefix("-") else { throw Failed.invalid("not a program name") }
        guard env.keys.allSatisfy({ $0.range(of: "^[A-Za-z_][A-Za-z0-9_]*$", options: .regularExpression) != nil }) else {
          throw Failed.invalid("not an environment variable name")
        }
        try requireAwake()
        failure = nil
        wanted = true
        run = .starting
        let goesOn = machine == nil ? try boot("run", system: folder.system) : false
        if !goesOn { folder.last = Folder.Last(argv: argv, env: env, memoryMiB: memoryMiB, cpus: cpus, kit: kit.release) }
        changed()
        done(nil)
        whenReady { [self] error in
          // Gone on from where it was saved: the program is already there.
          if error != nil || run == .running { return }
          ask(["op": "start", "argv": argv, "env": env]) { [self] _, error in
            guard let error else { return }
            run = .idle
            wanted = false
            failure = ("start", error.message)
            folder.last = nil
            changed()
          }
        }
      } catch {
        if run == .starting { run = .idle; wanted = false }
        done(error as? Failed ?? .start("\(error)"))
      }
    }
  }

  func stop(done: @escaping Done) {
    queue.async { [self] in
      guard progress == nil else { return done(nil) }
      failure = nil
      folder.last = nil
      wanted = false
      off { [self] in
        run = .idle
        failure = nil
        changed()
        done(nil)
      }
    }
  }

  func command(_ command: String, timeoutMs: Double, done: @escaping ([String: Any]?, Failed?) -> Void) {
    queue.async { [self] in
      do {
        if progress != nil || removing { throw Failed.busy("finish the current step first") }
        guard folder.version != nil else { throw Failed.notInstalled() }
        try requireAwake()
        // Going on from a saved state is Start's to decide, not a storage check's.
        if machine == nil, folder.last?.saved == true { throw Failed.asleep() }
        if machine == nil { try boot("run", system: folder.system) }
        commands += 1
        whenReady { [self] error in
          let finish: ([String: Any]?, Failed?) -> Void = { [self] result, error in
            commands -= 1
            if !wanted { turnOffWhenIdle() }
            done(result, error)
          }
          if let error { return finish(nil, error) }
          ask(["op": "run", "command": command, "timeoutMs": timeoutMs], finish)
        }
      } catch { done(nil, error as? Failed ?? .start("\(error)")) }
    }
  }

  func remove(userData: Bool, done: @escaping Done) {
    queue.async { [self] in
      do { try requireIdle() } catch { return done(error as? Failed) }
      removing = true
      off { [self] in
        folder.version = nil
        folder.last = nil
        folder.packs = [:]
        folder.delete(folder.system)
        folder.delete(folder.saved)
        folder.delete(folder.memory)
        if userData { folder.delete(folder.user) }
        failure = nil
        removing = false
        changed()
        done(nil)
      }
    }
  }

  // MARK: - Leaving the screen and coming back

  /// Jarvis left the screen. `asleep` is called once iOS may close it without losing work.
  func leave(asleep: @escaping () -> Void) {
    queue.async { [self] in
      leftScreen = true
      guard machine != nil, progress == nil else { return asleep() }
      onAsleep.append(asleep)
      if sleep == .asleep { return fellAsleep() }
      if ready { goToSleep() }
    }
  }

  private func goToSleep() {
    guard sleep == .awake, machine != nil else { return }
    if !wanted { return off {} }
    sleep = .falling
    ready = false
    tell(["op": "sleep"])
  }

  private func fellAsleep() {
    let waiting = onAsleep
    onAsleep = []
    waiting.forEach { $0() }
  }

  func comeBack() {
    queue.async { [self] in
      if machine != nil { log("back on screen while \(sleep)") }
      leftScreen = false
      knocks = 0
      guard machine != nil else { return }
      if sleep != .awake { wakeUp() } else { carrier.renew() }
    }
  }

  /// About half a minute. After that it is turned off, so that it can be started again.
  private static let mostKnocks = 60

  /// Still in memory: a key wakes it at once. Repeated, in case it is only just falling asleep.
  private func wakeUp() {
    guard sleep != .awake, let machine else { return }
    if sleep == .asleep {
      // From here on it changes again.
      markSaved(false)
      machine.wake()
      knocks += 1
      // Counted, not timed: iOS may stop Jarvis for hours between two of them.
      if knocks > Self.mostKnocks {
        log("did not wake")
        return machine.kill()
      }
    }
    queue.asyncAfter(deadline: .now() + 0.3) { [weak self] in
      guard let self, self.machine === machine, !self.leftScreen || !self.onEnd.isEmpty else { return }
      self.wakeUp()
    }
  }
}
