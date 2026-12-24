package expo.modules.jarvisconnected

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Person
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import com.google.firebase.messaging.FirebaseMessaging
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Connected mode's native half: the foreground service that keeps the bridge connection alive,
 * and the incoming-call notification (full-screen intent, ringtone channel, Accept/Decline).
 * Everything else (messages, requests, missed calls) goes through expo-notifications from JS.
 */
class JarvisConnectedModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw IllegalStateException("no context")

  override fun definition() = ModuleDefinition {
    Name("JarvisConnected")

    Events("onCallAction", "onPushToken")

    OnCreate { emitter = { name, body -> sendEvent(name, body) } }
    OnDestroy { emitter = null }

    OnNewIntent { intent ->
      acceptFromIntent(intent)
      tapFromIntent(intent)
    }

    // A frozen JS thread must never leave "the feed is on screen" set, so backgrounding clears
    // it natively. Foregrounding does not set it: only JS knows what is on screen.
    OnActivityEntersBackground {
      PushPoster.live = false
      PushPoster.openConv = null
    }

    /** Starts the foreground service. False when Android refuses (e.g. started from the background). */
    Function("startService") { title: String, text: String ->
      try {
        val intent = Intent(context, ConnectedService::class.java)
          .putExtra(ConnectedService.EXTRA_TITLE, title)
          .putExtra(ConnectedService.EXTRA_TEXT, text)
        context.startForegroundService(intent)
        true
      } catch (e: Exception) {
        false
      }
    }

    Function("stopService") {
      try {
        context.stopService(Intent(context, ConnectedService::class.java))
      } catch (e: Exception) {
        // Already stopped.
      }
    }

    Function("showCall") { id: String, title: String, body: String, video: Boolean, accept: String, decline: String, caller: String?, rtl: Boolean? ->
      showCall(context, id, title, body, video, accept, decline, caller, rtl)
    }

    Function("cancelCall") { id: String -> cancelCallNotification(context, id) }

    Function("canUseFullScreenIntent") {
      val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      Build.VERSION.SDK_INT < 34 || manager.canUseFullScreenIntent()
    }

    Function("openFullScreenIntentSettings") {
      if (Build.VERSION.SDK_INT >= 34) {
        val intent = Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT)
          .setData(Uri.parse("package:" + context.packageName))
          .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        context.startActivity(intent)
      }
    }

    /** What the boot receiver posts after a restart; the app is open now, so any old note goes. */
    Function("setBootPolicy") { reconnectNote: Boolean, title: String, body: String ->
      PushStore.saveBootPolicy(context, reconnectNote, title, body)
      BootReceiver.cancel(context)
    }

    Function("isIgnoringBatteryOptimizations") {
      val power = context.getSystemService(Context.POWER_SERVICE) as PowerManager
      power.isIgnoringBatteryOptimizations(context.packageName)
    }

    Function("requestIgnoreBatteryOptimizations") {
      try {
        val intent = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS)
          .setData(Uri.parse("package:" + context.packageName))
          .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        context.startActivity(intent)
      } catch (e: Exception) {
        // No such screen on this device: nothing to open.
      }
    }

    /** Samsung's Sleeping apps page when this is a Samsung phone and it opens, else the system list. */
    Function("openSleepingAppsSettings") {
      var opened = false
      if (Build.MANUFACTURER.equals("samsung", ignoreCase = true)) {
        for (pkg in listOf("com.samsung.android.lool", "com.samsung.android.sm_cn")) {
          try {
            val intent = Intent()
              .setComponent(ComponentName(pkg, "com.samsung.android.sm.ui.battery.BatteryActivity"))
              .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(intent)
            opened = true
            break
          } catch (e: Exception) {
            // Try the next package, then the system page.
          }
        }
      }
      if (!opened) {
        try {
          context.startActivity(
            Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
          )
          opened = true
        } catch (e: Exception) {
          // Nothing opened.
        }
      }
      opened
    }

    /** Stores the user's Firebase options and initialises Firebase now. */
    Function("pushInit") { apiKey: String, appId: String, projectId: String, senderId: String, owner: String ->
      try {
        PushStore.saveOptions(context, apiKey, appId, projectId, senderId, owner)
        PushStore.initFromStore(context)
      } catch (e: Exception) {
        false
      }
    }

    AsyncFunction("pushToken") { promise: Promise ->
      try {
        FirebaseMessaging.getInstance().token.addOnCompleteListener { task ->
          val token = if (task.isSuccessful) task.result else null
          if (token != null) promise.resolve(token) else promise.reject("ERR_PUSH_TOKEN", "no token", task.exception)
        }
      } catch (e: Exception) {
        promise.reject("ERR_PUSH_TOKEN", "firebase not initialised", e)
      }
    }

    AsyncFunction("pushDeleteToken") { promise: Promise ->
      // Wipe first. Then settle when the delete finishes or after 4 s, whichever is first: a
      // re-register right after must not be handed the token that is still being deleted.
      PushStore.wipe(context)
      val settled = java.util.concurrent.atomic.AtomicBoolean(false)
      fun settle() {
        if (settled.compareAndSet(false, true)) promise.resolve(null)
      }
      try {
        android.os.Handler(android.os.Looper.getMainLooper()).postDelayed({ settle() }, 4000L)
        FirebaseMessaging.getInstance().deleteToken().addOnCompleteListener { settle() }
      } catch (e: Exception) {
        // Firebase never came up: nothing more to delete.
        settle()
      }
    }

    Function("pushKey") { PushStore.pushKey(context) }
    Function("pushOwner") { PushStore.owner(context) }
    Function("pushProject") { PushStore.project(context) }

    Function("setAppState") { live: Boolean, openConv: String? ->
      PushPoster.live = live
      PushPoster.openConv = openConv
    }

    Function("setPushFallback") { title: String, body: String -> PushStore.saveFallback(context, title, body) }

    /** The data of the push notification that opened the app, once (cold start or onNewIntent). */
    Function("takePendingTap") {
      tapFromIntent(appContext.currentActivity?.intent)
      val tap = pendingTap
      pendingTap = null
      tap
    }

    /** An Accept/Decline that happened while JS was not listening (cold start), once. */
    Function("takePendingAction") {
      acceptFromIntent(appContext.currentActivity?.intent)
      val pending = pendingAction
      pendingAction = null
      pending?.let { mapOf("action" to it.first, "call" to it.second) }
    }
  }

  companion object {
    const val CALL_CHANNEL = "jarvis-calls"
    const val ACTION_ACCEPT = "dev.jarvis.mobile.CALL_ACCEPT"
    const val ACTION_OPEN = "dev.jarvis.mobile.CALL_OPEN"
    const val ACTION_DECLINE = "decline"
    const val EXTRA_CALL = "call"
    const val EXTRA_ACTION = "action"
    const val RING_TIMEOUT_MS = 45_000L

    @Volatile private var emitter: ((String, Map<String, Any?>) -> Unit)? = null
    @Volatile private var pendingAction: Pair<String, String>? = null
    @Volatile private var pendingTap: Map<String, String>? = null

    /** A new FCM token was issued: tell JS (when it is up) to register it again. */
    fun emitPushToken() {
      emitter?.invoke("onPushToken", emptyMap())
    }

    /** Takes the push-tap extra off a launch intent (consumed, so a rotation cannot repeat it). */
    fun tapFromIntent(intent: Intent?) {
      val raw = intent?.getStringExtra(PushPoster.EXTRA_TAP) ?: return
      intent.removeExtra(PushPoster.EXTRA_TAP)
      try {
        val json = org.json.JSONObject(raw)
        val out = HashMap<String, String>()
        for (k in json.keys()) out[k] = json.optString(k)
        pendingTap = out
      } catch (e: Exception) {
        // A malformed tap is ignored.
      }
    }

    /** Hands an action to JS, or keeps it for `takePendingAction` when JS is not up. */
    fun deliver(action: String, call: String) {
      val send = emitter
      if (send != null) send("onCallAction", mapOf("action" to action, "call" to call))
      else pendingAction = Pair(action, call)
    }

    fun acceptFromIntent(intent: Intent?) {
      val action = when (intent?.action) {
        ACTION_ACCEPT -> "accept"
        ACTION_OPEN -> "open"
        else -> return
      }
      val call = intent?.getStringExtra(EXTRA_CALL) ?: return
      // Consumed: a rotation or a re-delivery must not act twice.
      intent.action = null
      deliver(action, call)
    }

    private fun notificationId(call: String): Int = 7300 + (call.hashCode() and 0xFFFF)

    fun cancelCallNotification(context: Context, call: String) {
      val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      manager.cancel(call, notificationId(call))
      IncomingCallActivity.finishFor(call)
    }

    fun launchIntent(context: Context): Intent =
      (context.packageManager.getLaunchIntentForPackage(context.packageName) ?: Intent())
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)

    fun showCall(
      context: Context,
      id: String,
      title: String,
      body: String,
      video: Boolean,
      acceptLabel: String,
      declineLabel: String,
      caller: String? = null,
      rtl: Boolean? = null,
    ) {
      val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      val ring = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE)
      val channel = NotificationChannel(CALL_CHANNEL, "Calls", NotificationManager.IMPORTANCE_HIGH)
      channel.setSound(
        ring,
        AudioAttributes.Builder()
          .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
          .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
          .build(),
      )
      channel.enableVibration(true)
      channel.vibrationPattern = longArrayOf(0, 700, 500, 700, 500)
      channel.lockscreenVisibility = Notification.VISIBILITY_PUBLIC
      manager.createNotificationChannel(channel)

      val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
      val code = notificationId(id)
      // Opening the notification (or the full-screen intent) shows the call screen's own
      // incoming view, where Accept starts the media.
      val open = PendingIntent.getActivity(
        context, code,
        launchIntent(context).setAction(ACTION_OPEN).putExtra(EXTRA_CALL, id), flags,
      )
      // The lock-screen ring: its own bare screen, not the app.
      val fullScreen = PendingIntent.getActivity(
        context, code + 3,
        Intent(context, IncomingCallActivity::class.java)
          .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_USER_ACTION)
          .putExtra(EXTRA_CALL, id)
          .putExtra(IncomingCallActivity.EXTRA_TITLE, title)
          .putExtra(IncomingCallActivity.EXTRA_BODY, body)
          .putExtra(IncomingCallActivity.EXTRA_CALLER, caller ?: "")
          .putExtra(IncomingCallActivity.EXTRA_DIR, if (rtl == null) 0 else if (rtl) 2 else 1)
          .putExtra(IncomingCallActivity.EXTRA_ACCEPT, acceptLabel)
          .putExtra(IncomingCallActivity.EXTRA_DECLINE, declineLabel),
        flags,
      )
      val accept = PendingIntent.getActivity(
        context, code + 1,
        launchIntent(context).setAction(ACTION_ACCEPT).putExtra(EXTRA_CALL, id), flags,
      )
      val decline = PendingIntent.getBroadcast(
        context, code + 2,
        Intent().setComponent(ComponentName(context, CallActionReceiver::class.java))
          .putExtra(EXTRA_CALL, id).putExtra(EXTRA_ACTION, ACTION_DECLINE),
        flags,
      )

      val builder = Notification.Builder(context, CALL_CHANNEL)
        .setSmallIcon(ConnectedService.smallIcon(context))
        .setContentTitle(title)
        .setContentText(body)
        .setCategory(Notification.CATEGORY_CALL)
        .setOngoing(true)
        .setAutoCancel(false)
        .setTimeoutAfter(RING_TIMEOUT_MS)
        .setContentIntent(open)
        .setFullScreenIntent(fullScreen, true)
        .setVisibility(Notification.VISIBILITY_PUBLIC)
      if (Build.VERSION.SDK_INT >= 31) {
        val person = Person.Builder().setName(title).setImportant(true).build()
        builder.setStyle(Notification.CallStyle.forIncomingCall(person, decline, accept))
      } else {
        builder.addAction(Notification.Action.Builder(null, declineLabel, decline).build())
        builder.addAction(Notification.Action.Builder(null, acceptLabel, accept).build())
      }
      val notification = builder.build()
      // Rings until answered, declined or timed out.
      notification.flags = notification.flags or Notification.FLAG_INSISTENT
      IncomingCallActivity.ringing(id)
      manager.notify(id, notificationId(id), notification)
    }
  }
}
