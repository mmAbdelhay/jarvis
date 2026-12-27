package expo.modules.phonelinux

import android.content.Context
import android.os.Build
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.concurrent.Executors

/** The JavaScript surface of PhoneCable. */
class PhoneCableModule : Module() {
  private val context: Context
    get() = appContext.reactContext?.applicationContext ?: throw IllegalStateException("no context")

  // One at a time, so messages leave in the order they were said.
  private val worker = Executors.newSingleThreadExecutor()

  private fun settle(promise: Promise, work: () -> Any?) {
    worker.execute {
      try {
        promise.resolve(work())
      } catch (e: Throwable) {
        promise.reject((e as? Failed)?.code ?: "ERR_PHONE_CABLE", e.message ?: e.javaClass.simpleName, e)
      }
    }
  }

  override fun definition() = ModuleDefinition {
    Name("PhoneCable")

    Events("onCable")

    OnCreate {
      PhoneCable.listener = { kind, value -> sendEvent("onCable", mapOf("kind" to kind, "value" to value)) }
    }
    OnDestroy { PhoneCable.listener = null }

    Function("phone") {
      mapOf("model" to "${Build.MANUFACTURER} ${Build.MODEL}", "android" to Build.VERSION.RELEASE)
    }

    AsyncFunction("connect") { promise: Promise -> settle(promise) { PhoneCable.connect(context) } }

    AsyncFunction("say") { json: String, promise: Promise ->
      settle(promise) {
        PhoneCable.say(json)
        null
      }
    }

    AsyncFunction("expect") { sha256: String, bytes: Double, promise: Promise ->
      settle(promise) { PhoneCable.expect(context, sha256, bytes.toLong()).toDouble() }
    }

    AsyncFunction("have") { sha256: String, bytes: Double, promise: Promise ->
      settle(promise) { PhoneCable.have(context, sha256, bytes.toLong()) }
    }

    AsyncFunction("clear") { promise: Promise ->
      settle(promise) {
        PhoneCable.clear(context)
        null
      }
    }

    Function("close") { PhoneCable.close() }
  }
}
