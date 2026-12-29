import CrateEngine
import Foundation

/// The memory Linux's processor writes its code into. iOS only allows that to an app a debugger has
/// attached to, so a computer attaches once for each launch of Jarvis, answers one question
/// (CodeRegion.c) and leaves. What was allowed stays until Jarvis is closed.
final class CodeMemory {
  static let shared = CodeMemory()

  private static let bytes = 512 << 20
  private static let least = 256 << 20
  private let lock = NSLock()
  private var claimed: crate_code_region?
  private var claiming = false

  /// Set while the memory is asked for: a launch that finds it set knows the last one died there.
  private let marker = "phoneLinux.claiming"

  var region: crate_code_region? {
    lock.lock()
    defer { lock.unlock() }
    return claimed
  }

  /// Claims the memory if a debugger is there to allow it. Blocks for up to a second or two, during
  /// which the whole app stands still.
  @discardableResult
  func claim() -> Bool {
    lock.lock()
    if claimed != nil || claiming {
      defer { lock.unlock() }
      return claimed != nil
    }
    claiming = true
    lock.unlock()
    let found = ask()
    lock.lock()
    defer { lock.unlock() }
    claiming = false
    claimed = found
    return found != nil
  }

  private func ask() -> crate_code_region? {
    #if os(iOS)
    var needsAnswer = false
    // A simulator asks nobody: its apps run as the Mac's own programs.
    #if !targetEnvironment(simulator)
    var flags: UInt32 = 0
    let debugged: UInt32 = 0x1000_0000
    guard crate_jit_cs_flags(&flags), flags & debugged != 0 else { return nil }
    if #available(iOS 26, *) { needsAnswer = true }
    if needsAnswer && !crate_jit_traced() { return nil }
    #endif
    let defaults = UserDefaults.standard
    if defaults.bool(forKey: marker) {
      defaults.set(false, forKey: marker)
      NSLog("phone-linux: the last launch closed while asking for code memory")
    }
    defaults.set(true, forKey: marker)
    defaults.synchronize()
    defer { defaults.set(false, forKey: marker) }
    var region = crate_code_region()
    guard crate_code_region_map(Self.bytes, Self.least, needsAnswer, &region) == CRATE_REGION_OK else {
      NSLog("phone-linux: no room for code memory")
      return nil
    }
    let status = crate_code_region_finish(&region, needsAnswer)
    guard status == CRATE_REGION_OK, crate_code_region_test(&region) else {
      NSLog("phone-linux: code memory refused (%d)", status.rawValue)
      return nil
    }
    NSLog("phone-linux: %d MB of code memory", region.size >> 20)
    return region
    #else
    // A Mac gives crate its own; an empty region says so.
    return crate_code_region()
    #endif
  }
}
