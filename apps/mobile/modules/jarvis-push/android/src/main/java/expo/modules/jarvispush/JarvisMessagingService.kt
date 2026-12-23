package expo.modules.jarvispush

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.util.Base64
import android.util.Log
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import org.json.JSONObject
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

class JarvisMessagingService : FirebaseMessagingService() {
  override fun onNewToken(token: String) {
    Log.i(TAG, "onNewToken: $token")
  }

  override fun onMessageReceived(msg: RemoteMessage) {
    val d = msg.data
    Log.i(TAG, "onMessageReceived kind=${d["kind"]} v=${d["v"]}")
    try {
      val key = Base64.decode(PushStore.pushKey(this) ?: throw IllegalStateException("no push key"), Base64.DEFAULT)
      val iv = Base64.decode(d["iv"], Base64.DEFAULT)
      val ct = Base64.decode(d["ct"], Base64.DEFAULT)
      val c = Cipher.getInstance("AES/GCM/NoPadding")
      c.init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, iv))
      val j = JSONObject(String(c.doFinal(ct), Charsets.UTF_8))
      post(j.optString("title"), j.optString("body"))
      Log.i(TAG, "decrypted and posted")
    } catch (e: Exception) {
      Log.e(TAG, "handle failed: $e")
    }
  }

  private fun post(title: String, body: String) {
    val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    val ch = "jarvis-push-spike"
    nm.createNotificationChannel(NotificationChannel(ch, "Push spike", NotificationManager.IMPORTANCE_HIGH))
    val icon = applicationInfo.icon
    nm.notify(
      (System.currentTimeMillis() % 100000).toInt(),
      Notification.Builder(this, ch).setSmallIcon(icon).setContentTitle(title).setContentText(body).setAutoCancel(true).build(),
    )
  }
}
