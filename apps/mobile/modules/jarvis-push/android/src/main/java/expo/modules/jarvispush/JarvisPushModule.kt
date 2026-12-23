package expo.modules.jarvispush

import android.content.Context
import android.util.Log
import com.google.firebase.messaging.FirebaseMessaging
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class JarvisPushModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw IllegalStateException("no context")

  override fun definition() = ModuleDefinition {
    Name("JarvisPush")

    Function("initFirebase") { apiKey: String, appId: String, projectId: String, senderId: String ->
      PushStore.saveOptions(context, apiKey, appId, projectId, senderId)
      PushStore.initFromStore(context)
    }

    AsyncFunction("getFcmToken") { promise: Promise ->
      PushStore.initFromStore(context)
      FirebaseMessaging.getInstance().token.addOnCompleteListener { t ->
        if (t.isSuccessful) {
          Log.i(TAG, "FCM token: " + t.result)
          promise.resolve(t.result)
        } else {
          Log.e(TAG, "token failed: " + t.exception)
          promise.reject("E_TOKEN", t.exception?.message ?: "token failed", t.exception)
        }
      }
    }

    Function("setPushKey") { b64: String -> PushStore.savePushKey(context, b64) }
  }
}
