package expo.modules.jarvisconnected

import android.util.Log
import com.google.firebase.messaging.RemoteMessage
import expo.modules.notifications.service.ExpoFirebaseMessagingService

/**
 * The one FCM service (expo-notifications' own is removed from the merged manifest). A message
 * whose data carries `v` and `ct` is Jarvis's sealed push: decrypted and posted here with no JS
 * running. Everything else (other senders, Expo pushes) goes to expo-notifications unchanged.
 */
class JarvisMessagingService : ExpoFirebaseMessagingService() {
  override fun onMessageReceived(remoteMessage: RemoteMessage) {
    val data = remoteMessage.data
    if (!data.containsKey("v") || !data.containsKey("ct")) {
      super.onMessageReceived(remoteMessage)
      return
    }
    try {
      PushPoster.handle(applicationContext, data)
    } catch (e: Throwable) {
      // Never crash the service; only the kind is safe to name.
      Log.w(PUSH_TAG, "push failed kind=${data["kind"]} ${e.javaClass.simpleName}")
    }
  }

  override fun onNewToken(token: String) {
    try {
      super.onNewToken(token)
    } catch (e: Throwable) {
      Log.w(PUSH_TAG, "expo token hand-off failed: ${e.javaClass.simpleName}")
    }
    JarvisConnectedModule.emitPushToken()
  }

  override fun onDeletedMessages() {
    try {
      super.onDeletedMessages()
    } catch (e: Throwable) {
      Log.w(PUSH_TAG, "deleted-messages hand-off failed: ${e.javaClass.simpleName}")
    }
  }
}
