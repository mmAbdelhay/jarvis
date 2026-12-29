import Foundation

/// What is kept on the device. `system.img` is replaced by every update; `user.img` holds the
/// person's work and survives them; `memory.img` is the memory of Linux, awake or asleep; `saved.img`
/// is its room for when that runs short.
struct Folder {
  let base: URL

  var system: URL { base.appendingPathComponent("system.img") }
  var newSystem: URL { base.appendingPathComponent("system.new.img") }
  var user: URL { base.appendingPathComponent("user.img") }
  var saved: URL { base.appendingPathComponent("saved.img") }
  var memory: URL { base.appendingPathComponent("memory.img") }
  var archive: URL { base.appendingPathComponent("download.part") }
  private var pointer: URL { base.appendingPathComponent("installed") }
  private var note: URL { base.appendingPathComponent("last.json") }
  private var packList: URL { base.appendingPathComponent("packs.json") }

  static let systemBytes: Int64 = 24 << 30
  static let userBytes: Int64 = 128 << 30

  func make() throws {
    try FileManager.default.createDirectory(at: base, withIntermediateDirectories: true)
    // Gigabytes that can be fetched again, and work that has its own ways off the device.
    var url = base
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try? url.setResourceValues(values)
  }

  /// A file that is only as big as what was written to it.
  func disk(_ file: URL, _ bytes: Int64) throws {
    if FileManager.default.fileExists(atPath: file.path) { return }
    guard FileManager.default.createFile(atPath: file.path, contents: nil),
      let handle = try? FileHandle(forWritingTo: file)
    else { throw Failed.space("could not write to this device") }
    defer { try? handle.close() }
    try handle.truncate(atOffset: UInt64(bytes))
  }

  var version: String? {
    get {
      guard FileManager.default.fileExists(atPath: system.path) else { return nil }
      return (try? String(contentsOf: pointer, encoding: .utf8))?.trimmingCharacters(in: .whitespacesAndNewlines)
    }
    nonmutating set {
      if let newValue {
        try? newValue.write(to: pointer, atomically: true, encoding: .utf8)
      } else {
        delete(pointer)
      }
    }
  }

  /// How Linux was last left. `saved` only while it is asleep in its memory file.
  struct Last: Codable, Equatable {
    var argv: [String]
    var env: [String: String]
    var memoryMiB: Int
    var cpus: Int
    var kit: String
    var saved = false
    /// When it fell asleep.
    var slept: Moment?
  }

  /// The memory file is only whole until the device restarts, and iOS does not tell an app which
  /// start this is. So both clocks have to agree: the one since the start has not gone back, and the
  /// start was before that moment.
  struct Moment: Codable, Equatable {
    var time: Double
    var sinceStart: Double

    static func now() -> Moment {
      Moment(
        time: Date().timeIntervalSince1970, sinceStart: Double(clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW)) / 1e9)
    }

    func sameStart(_ now: Moment = .now()) -> Bool {
      now.sinceStart >= sinceStart && now.time - now.sinceStart < time
    }
  }

  var last: Last? {
    get { (try? Data(contentsOf: note)).flatMap { try? JSONDecoder().decode(Last.self, from: $0) } }
    nonmutating set {
      guard let newValue, let data = try? JSONEncoder().encode(newValue) else { return delete(note) }
      try? data.write(to: note, options: .atomic)
    }
  }

  var packs: [String: String] {
    get { (try? Data(contentsOf: packList)).flatMap { try? JSONDecoder().decode([String: String].self, from: $0) } ?? [:] }
    nonmutating set {
      if newValue.isEmpty { return delete(packList) }
      if let data = try? JSONEncoder().encode(newValue) { try? data.write(to: packList, options: .atomic) }
    }
  }

  func delete(_ file: URL) { try? FileManager.default.removeItem(at: file) }

  func free() -> Int64 {
    let keys: Set<URLResourceKey> = [.volumeAvailableCapacityForImportantUsageKey]
    return (try? base.resourceValues(forKeys: keys))?.volumeAvailableCapacityForImportantUsage ?? .max
  }
}
