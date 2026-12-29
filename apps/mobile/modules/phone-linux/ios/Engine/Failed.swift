/// An error the app's TypeScript knows by its code. The same codes as on Android.
struct Failed: Error {
  let code: String
  let message: String

  static func unsupported() -> Failed { Failed(code: "ERR_PHONE_LINUX_UNSUPPORTED", message: "this device or build cannot run Linux") }
  static func busy(_ why: String) -> Failed { Failed(code: "ERR_PHONE_LINUX_BUSY", message: why) }
  static func invalid(_ why: String) -> Failed { Failed(code: "ERR_PHONE_LINUX_INVALID", message: why) }
  static func notInstalled() -> Failed { Failed(code: "ERR_PHONE_LINUX_NOT_INSTALLED", message: "install Linux first") }
  static func cancelled() -> Failed { Failed(code: "ERR_PHONE_LINUX_CANCELLED", message: "cancelled") }
  static func download(_ why: String) -> Failed { Failed(code: "ERR_PHONE_LINUX_DOWNLOAD", message: why) }
  static func hash() -> Failed { Failed(code: "ERR_PHONE_LINUX_HASH", message: "the file is not the expected one") }
  static func space(_ why: String) -> Failed { Failed(code: "ERR_PHONE_LINUX_SPACE", message: why) }
  static func unpack(_ why: String) -> Failed { Failed(code: "ERR_PHONE_LINUX_UNPACK", message: why) }
  static func start(_ why: String) -> Failed { Failed(code: "ERR_PHONE_LINUX_START", message: why) }
  /// iOS lets no app run Linux until a computer has switched that on for this launch.
  static func asleep() -> Failed { Failed(code: "ERR_PHONE_LINUX_ASLEEP", message: "a computer has to switch Linux on first") }
}
