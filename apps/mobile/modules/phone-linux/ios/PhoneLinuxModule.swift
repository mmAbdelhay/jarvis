import ExpoModulesCore
import UIKit

/// The JavaScript surface: the same calls as on Android, and three more. iOS lets an app run Linux
/// only after a computer has switched that on for this launch, so the app waits for one (`wake`).
public class PhoneLinuxModule: Module {
  #if PHONE_LINUX
  private static let linux: Linux? = makeLinux()
  private static let least: UInt64 = 3_500_000_000
  /// A short hop to another app and back stops nothing.
  private static let grace = 3.0
  private var leaving: DispatchWorkItem?
  private var task = UIBackgroundTaskIdentifier.invalid

  private static func makeLinux() -> Linux? {
    // The network parts need iOS 18.
    guard #available(iOS 18, *), ProcessInfo.processInfo.physicalMemory > least,
      let kit = Bundle(for: PhoneLinuxModule.self).url(forResource: "PhoneLinuxKit", withExtension: "bundle"),
      let release = try? String(contentsOf: kit.appendingPathComponent("release"), encoding: .utf8),
      let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
    else { return nil }
    let base = support.appendingPathComponent("linux", isDirectory: true)
    let journal = Journal(base.appendingPathComponent("linux.log"))
    // Half of a 6 GB iPad is as much as iOS lets an app keep while another one is used.
    let memory = ProcessInfo.processInfo.physicalMemory > 5_000_000_000 ? 2048 : 1024
    let linux = Linux(
      folder: Folder(base: base),
      kit: Linux.Kit(
        kernel: kit.appendingPathComponent("vmlinuz").path, initrd: kit.appendingPathComponent("initrd.img").path,
        release: release.trimmingCharacters(in: .whitespacesAndNewlines)),
      memoryMiB: memory, cpus: min(4, max(1, ProcessInfo.processInfo.activeProcessorCount - 1)), log: journal.write)
    return linux
  }

  private func linux() throws -> Linux {
    guard let linux = Self.linux else { throw Failed.unsupported() }
    return linux
  }

  private func leave() {
    guard let linux = Self.linux, task == .invalid else { return }
    task = UIApplication.shared.beginBackgroundTask { [weak self] in self?.settle() }
    let work = DispatchWorkItem { linux.leave { DispatchQueue.main.async { [weak self] in self?.settle() } } }
    leaving = work
    DispatchQueue.main.asyncAfter(deadline: .now() + Self.grace, execute: work)
  }

  private func settle() {
    guard task != .invalid else { return }
    UIApplication.shared.endBackgroundTask(task)
    task = .invalid
  }

  private func comeBack() {
    leaving?.cancel()
    leaving = nil
    Self.linux?.comeBack()
    settle()
  }
  #endif

  public func definition() -> ModuleDefinition {
    Name("PhoneLinux")
    Events("onStateChange")

    #if PHONE_LINUX
    OnCreate {
      Self.linux?.listener = { [weak self] state in self?.sendEvent("onStateChange", state) }
    }
    OnDestroy { Self.linux?.listener = nil }
    OnAppEntersBackground { DispatchQueue.main.async { self.leave() } }
    OnAppEntersForeground { DispatchQueue.main.async { self.comeBack() } }

    Function("isSupported") { Self.linux != nil }
    Function("state") { () -> [String: Any] in Self.linux?.state() ?? ["status": "unsupported"] }
    Function("packs") { () -> [String: String] in Self.linux?.packs() ?? [:] }
    Function("cancelInstall") { Self.linux?.cancelInstall() }

    Function("isAwake") { CodeMemory.shared.region != nil }

    AsyncFunction("wake") { (timeoutMs: Double, promise: Promise) in
      DispatchQueue.global(qos: .userInitiated).async {
        let deadline = Date().addingTimeInterval(timeoutMs / 1000)
        while !CodeMemory.shared.claim() {
          if Date() >= deadline { return promise.resolve(false) }
          Thread.sleep(forTimeInterval: 0.25)
        }
        promise.resolve(true)
      }
    }

    AsyncFunction("install") {
      (source: String, sha256: String, version: String, unpackedBytes: Double, promise: Promise) in
      try self.linux().install(source: source, sha256: sha256, version: version, unpacked: Int64(unpackedBytes)) {
        promise.settle($0)
      }
    }

    AsyncFunction("installPack") {
      (name: String, source: String, sha256: String, version: String, unpackedBytes: Double, apply: String, promise: Promise) in
      try self.linux().installPack(
        name: name, source: source, sha256: sha256, version: version, unpacked: Int64(unpackedBytes), apply: apply
      ) { promise.settle($0) }
    }

    AsyncFunction("start") { (program: String, args: [String], env: [String: String], promise: Promise) in
      try self.linux().start(argv: [program] + args, env: env) { promise.settle($0) }
    }

    AsyncFunction("stop") { (promise: Promise) in
      try self.linux().stop { promise.settle($0) }
    }

    AsyncFunction("run") { (command: String, timeoutMs: Double, promise: Promise) in
      try self.linux().command(command, timeoutMs: timeoutMs) { result, error in
        if let error { return promise.settle(error) }
        promise.resolve(result)
      }
    }

    AsyncFunction("remove") { (userData: Bool, promise: Promise) in
      try self.linux().remove(userData: userData) { promise.settle($0) }
    }
    #else
    // Built without Linux (scripts/ios-linux.mjs makes it): this device "cannot run it".
    Function("isSupported") { false }
    Function("state") { () -> [String: Any] in ["status": "unsupported"] }
    #endif
  }
}

#if PHONE_LINUX
extension Promise {
  fileprivate func settle(_ error: Failed?) {
    if let error { reject(error.code, error.message) } else { resolve(nil) }
  }
}

/// What Linux printed last, for when something has to be explained. Two files of half a megabyte.
private final class Journal {
  private let file: URL
  private let queue = DispatchQueue(label: "dev.jarvis.phone-linux.journal")
  private let began = Date()

  init(_ file: URL) { self.file = file }

  func write(_ line: String) {
    let at = String(format: "%.2f ", Date().timeIntervalSince(began))
    queue.async { [file] in
      let size = (try? FileManager.default.attributesOfItem(atPath: file.path)[.size] as? Int) ?? 0
      if (size ?? 0) > 512 * 1024 {
        let old = file.appendingPathExtension("1")
        try? FileManager.default.removeItem(at: old)
        try? FileManager.default.moveItem(at: file, to: old)
      }
      if !FileManager.default.fileExists(atPath: file.path) { FileManager.default.createFile(atPath: file.path, contents: nil) }
      guard let handle = try? FileHandle(forWritingTo: file) else { return }
      defer { try? handle.close() }
      _ = try? handle.seekToEnd()
      try? handle.write(contentsOf: Data((at + line + "\n").utf8))
    }
  }
}
#endif
