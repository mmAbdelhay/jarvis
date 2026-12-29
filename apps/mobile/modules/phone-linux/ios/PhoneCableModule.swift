import ExpoModulesCore
import UIKit

#if PHONE_LINUX
/// Being set up from the Mac, with or without the cable: the Mac that signed Jarvis reaches the app
/// through Apple's own connection to the device. JavaScript reads and answers the messages
/// (src/lib/cable-setup.ts); only file bytes stay here.
public class PhoneCableModule: Module {
  private static let link: SetupLink? = FileManager.default
    .urls(for: .cachesDirectory, in: .userDomainMask).first
    .map { SetupLink(folder: $0.appendingPathComponent("setup", isDirectory: true)) }

  private func settle(_ promise: Promise, _ work: @escaping (SetupLink) throws -> Any?) {
    guard let link = Self.link else { return promise.reject("ERR_PHONE_CABLE", "no folder for it") }
    link.queue.async {
      do { promise.resolve(try work(link)) } catch let error as Failed {
        promise.reject(error.code, error.message)
      } catch { promise.reject("ERR_PHONE_CABLE", error.localizedDescription) }
    }
  }

  public func definition() -> ModuleDefinition {
    Name("PhoneCable")
    Events("onCable")

    OnCreate {
      Self.link?.listener = { [weak self] kind, value in
        self?.sendEvent("onCable", ["kind": kind, "value": value])
        // A long copy needs the app on screen: iOS stops it a moment after it leaves.
        if kind == "open" || kind == "closed" {
          DispatchQueue.main.async { UIApplication.shared.isIdleTimerDisabled = kind == "open" }
        }
      }
    }
    OnDestroy { Self.link?.listener = nil }

    Function("phone") { () -> [String: String] in
      ["model": UIDevice.current.model, "android": UIDevice.current.systemVersion]
    }
    AsyncFunction("connect") { (promise: Promise) in self.settle(promise) { $0.look() } }
    AsyncFunction("say") { (json: String, promise: Promise) in
      self.settle(promise) { try $0.say(json); return nil }
    }
    AsyncFunction("expect") { (sha256: String, bytes: Double, promise: Promise) in
      self.settle(promise) { Double(try $0.expect(sha256, Int64(bytes))) }
    }
    AsyncFunction("have") { (sha256: String, bytes: Double, promise: Promise) in
      self.settle(promise) { try $0.have(sha256, Int64(bytes)) }
    }
    AsyncFunction("clear") { (promise: Promise) in self.settle(promise) { $0.clear(); return nil } }
    Function("close") { Self.link?.close() }
  }
}
#else
/// Built without Linux: there is nothing to set up, and nobody asks this module for it.
public class PhoneCableModule: Module {
  public func definition() -> ModuleDefinition { Name("PhoneCable") }
}
#endif
