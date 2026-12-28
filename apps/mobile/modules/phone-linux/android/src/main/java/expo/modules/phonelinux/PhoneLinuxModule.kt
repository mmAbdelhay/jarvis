package expo.modules.phonelinux

import android.content.Context
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.concurrent.Executors

/** The JavaScript surface. Every blocking call runs on a thread of its own, never the UI's. */
class PhoneLinuxModule : Module() {
  private val context: Context
    get() = appContext.reactContext?.applicationContext ?: throw IllegalStateException("no context")

  private val workers = Executors.newCachedThreadPool()

  private fun settle(promise: Promise, work: () -> Any?) {
    workers.execute {
      try {
        promise.resolve(work())
      } catch (e: Throwable) {
        reject(promise, e)
      }
    }
  }

  private fun reject(promise: Promise, e: Throwable) {
    promise.reject((e as? Failed)?.code ?: "ERR_PHONE_LINUX", e.message ?: e.javaClass.simpleName, e)
  }

  override fun definition() = ModuleDefinition {
    Name("PhoneLinux")

    Events("onStateChange")

    OnCreate {
      PhoneLinux.listener = { state -> sendEvent("onStateChange", state) }
      // Made by the app itself, so a file pushed into it with adb can be read (the test build).
      context.getExternalFilesDir(null)
    }
    OnDestroy { PhoneLinux.listener = null }

    Function("isSupported") { Device.supported(context) }

    Function("state") {
      if (Device.supported(context)) PhoneLinux.state(context) else mapOf("status" to "unsupported")
    }

    AsyncFunction("install") { source: String, sha256: String, version: String, unpackedBytes: Double, promise: Promise ->
      try {
        PhoneLinux.install(context, source, sha256, version, unpackedBytes.toLong()) { error ->
          if (error == null) promise.resolve(null) else reject(promise, error)
        }
      } catch (e: Throwable) {
        reject(promise, e)
      }
    }

    AsyncFunction("installPack") {
      name: String, source: String, sha256: String, version: String, unpackedBytes: Double, applyCommand: String,
      promise: Promise ->
      try {
        val request = PackRequest(name, source, sha256, version, unpackedBytes.toLong(), applyCommand)
        PhoneLinux.installPack(context, request) { error ->
          if (error == null) promise.resolve(null) else reject(promise, error)
        }
      } catch (e: Throwable) {
        reject(promise, e)
      }
    }

    Function("packs") { if (Device.supported(context)) PhoneLinux.packs(context) else emptyMap<String, String>() }

    Function("cancelInstall") { PhoneLinux.cancelInstall() }

    AsyncFunction("start") { program: String, args: List<String>, env: Map<String, String>, promise: Promise ->
      settle(promise) {
        PhoneLinux.start(context, listOf(program) + args, env)
        null
      }
    }

    AsyncFunction("stop") { promise: Promise ->
      settle(promise) {
        PhoneLinux.stop(context)
        null
      }
    }

    AsyncFunction("run") { command: String, timeoutMs: Double, promise: Promise ->
      settle(promise) { PhoneLinux.command(context, command, timeoutMs.toLong()) }
    }

    AsyncFunction("remove") { userData: Boolean, promise: Promise ->
      settle(promise) {
        PhoneLinux.remove(context, userData)
        null
      }
    }
  }
}
