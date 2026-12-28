package expo.modules.phonelinux

/** An error with the code JavaScript sees. */
class Failed(val code: String, message: String) : Exception(message) {
  companion object {
    const val UNSUPPORTED = "ERR_PHONE_LINUX_UNSUPPORTED"
    const val INVALID = "ERR_PHONE_LINUX_INVALID"
    const val BUSY = "ERR_PHONE_LINUX_BUSY"
    const val NOT_INSTALLED = "ERR_PHONE_LINUX_NOT_INSTALLED"
    const val CANCELLED = "ERR_PHONE_LINUX_CANCELLED"
    const val SPACE = "ERR_PHONE_LINUX_SPACE"
    const val DOWNLOAD = "ERR_PHONE_LINUX_DOWNLOAD"
    const val HASH = "ERR_PHONE_LINUX_HASH"
    const val UNPACK = "ERR_PHONE_LINUX_UNPACK"
    const val START = "ERR_PHONE_LINUX_START"
    const val STOP = "ERR_PHONE_LINUX_STOP"
    const val REMOVE = "ERR_PHONE_LINUX_REMOVE"
  }
}
