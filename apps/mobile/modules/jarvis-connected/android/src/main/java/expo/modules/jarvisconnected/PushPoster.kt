package expo.modules.jarvisconnected

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.util.Base64
import android.util.Log
import com.google.firebase.messaging.FirebaseMessaging
import org.json.JSONObject
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * Opens a sealed push (AES-256-GCM, AAD `jarvis-push/1/<kind>`, ciphertext||16-byte tag) and posts
 * the notification. Runs in the messaging service, so no JS is involved. The key and the plaintext
 * are never logged; log lines may name the kind only.
 */
object PushPoster {
  /** True while the owner laptop's feed is on screen. Memory only; JS sets it, backgrounding clears it. */
  @Volatile var live: Boolean = false
  @Volatile var openConv: String? = null

  const val EXTRA_TAP = "jarvis.push.tap"
  private const val CH_MESSAGES = "jarvis-messages"
  private const val CH_REQUESTS = "jarvis-requests"
  private const val CH_MISSED = "jarvis-missed"
  private const val CH_QUIET = "jarvis-quiet"
  private const val FALLBACK_TAG = "jarvis-fallback"
  private val KINDS = setOf("message", "call", "call-end", "request", "missed", "quiet", "other", "test", "unregister")
  private val SUPPRESSED_WHILE_LIVE = setOf("message", "request", "missed", "quiet")

  private class Call(val id: String, val video: Boolean, val accept: String, val decline: String)
  private class Envelope(val t: String, val b: String, val id: String, val d: JSONObject, val call: Call?)

  fun handle(ctx: Context, data: Map<String, String>) {
    val kind = data["kind"]
    // Wiped (or never set up): nothing can open this push and the user switched push off, so say nothing.
    if (PushStore.pushKeyOrNull(ctx) == null) {
      Log.w(PUSH_TAG, "push dropped: no key stored kind=$kind")
      return
    }
    val env = if (data["v"] == "1" && kind != null && kind in KINDS) open(ctx, kind, data) else null
    if (kind == null || env == null) {
      Log.w(PUSH_TAG, "unreadable push kind=$kind; posting the generic note")
      postFallback(ctx)
      return
    }
    when (kind) {
      // Only ever dismisses that ring. The laptop sends one to the phone that answered too, so
      // this must never touch a live call.
      "call-end" -> env.call?.let { JarvisConnectedModule.cancelCallNotification(ctx, it.id) }
      "call" -> {
        val c = env.call
        if (c == null) postFallback(ctx)
        else JarvisConnectedModule.showCall(ctx, c.id, env.t, env.b, c.video, c.accept, c.decline)
      }
      else -> {
        if (kind in SUPPRESSED_WHILE_LIVE && (live || isOpenConversation(env.d))) return
        post(ctx, kind, env)
        if (kind == "unregister") deleteTokenAndKey(ctx)
      }
    }
  }

  private fun isOpenConversation(d: JSONObject): Boolean {
    val open = openConv ?: return false
    return d.optString("conv", "") == open
  }

  private fun open(ctx: Context, kind: String, data: Map<String, String>): Envelope? = try {
    val key = Base64.decode(PushStore.pushKeyOrNull(ctx) ?: return null, Base64.DEFAULT)
    val iv = Base64.decode(data["iv"] ?: return null, Base64.DEFAULT)
    val ct = Base64.decode(data["ct"] ?: return null, Base64.DEFAULT)
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, iv))
    cipher.updateAAD("jarvis-push/1/$kind".toByteArray(Charsets.UTF_8))
    parse(String(cipher.doFinal(ct), Charsets.UTF_8))
  } catch (e: Exception) {
    null
  }

  private fun parse(json: String): Envelope? = try {
    val j = JSONObject(json)
    val c = j.optJSONObject("c")?.let {
      Call(it.getString("id"), it.optBoolean("video", false), it.optString("accept", "Accept"), it.optString("decline", "Decline"))
    }
    Envelope(j.getString("t"), j.getString("b"), j.getString("id"), j.getJSONObject("d"), c)
  } catch (e: Exception) {
    null
  }

  private fun channelFor(kind: String): String = when (kind) {
    "message" -> CH_MESSAGES
    "missed" -> CH_MISSED
    "quiet" -> CH_QUIET
    else -> CH_REQUESTS // request, other, test, unregister
  }

  private fun ensureChannel(manager: NotificationManager, id: String) {
    if (manager.getNotificationChannel(id) != null) return
    // English names; JS renames them in the user's language later.
    val (name, importance) = when (id) {
      CH_MESSAGES -> "Messages" to NotificationManager.IMPORTANCE_HIGH
      CH_MISSED -> "Missed calls" to NotificationManager.IMPORTANCE_DEFAULT
      CH_QUIET -> "Messages (quiet)" to NotificationManager.IMPORTANCE_LOW
      else -> "Requests" to NotificationManager.IMPORTANCE_DEFAULT
    }
    manager.createNotificationChannel(NotificationChannel(id, name, importance))
  }

  private fun post(ctx: Context, kind: String, env: Envelope) {
    val manager = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    val channel = channelFor(kind)
    ensureChannel(manager, channel)
    val code = 7600 + (env.id.hashCode() and 0xFFFF)
    val launch = JarvisConnectedModule.launchIntent(ctx).putExtra(EXTRA_TAP, env.d.toString())
    val open = PendingIntent.getActivity(ctx, code, launch, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    manager.notify(
      env.id, code,
      Notification.Builder(ctx, channel)
        .setSmallIcon(ConnectedService.smallIcon(ctx))
        .setContentTitle(env.t)
        .setContentText(env.b)
        .setAutoCancel(true)
        .setContentIntent(open)
        .build(),
    )
  }

  /** What shows when a push cannot be opened (wrong key, unknown version, malformed). */
  private fun postFallback(ctx: Context) {
    val manager = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    ensureChannel(manager, CH_REQUESTS)
    val open = PendingIntent.getActivity(
      ctx, 7599, JarvisConnectedModule.launchIntent(ctx), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )
    manager.notify(
      FALLBACK_TAG, 7599,
      Notification.Builder(ctx, CH_REQUESTS)
        .setSmallIcon(ConnectedService.smallIcon(ctx))
        .setContentTitle(PushStore.fallbackTitle(ctx) ?: "Jarvis")
        .setContentText(PushStore.fallbackBody(ctx) ?: "Open Jarvis to see what's new")
        .setAutoCancel(true)
        .setContentIntent(open)
        .build(),
    )
  }

  /** `unregister`: the laptop dropped this phone, so forget the token, the options and the key. */
  fun deleteTokenAndKey(ctx: Context) {
    // Wipe first, synchronously: the key must not survive a killed process or a Task that never completes.
    PushStore.wipe(ctx)
    try {
      FirebaseMessaging.getInstance().deleteToken()
    } catch (e: Exception) {
      // Firebase never came up: nothing more to delete.
    }
  }
}
