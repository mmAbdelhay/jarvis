package expo.modules.jarvisconnected

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder

/**
 * The quiet "Jarvis is connected" notification that keeps this app's process (and with it the
 * bridge connection to the laptop) alive in the background. Started and stopped only by the JS
 * side (Settings: "Stay connected in the background"). Never restarts itself: after a process
 * kill there is no connection to keep, so a sticky restart would only show a false "connected".
 */
class ConnectedService : Service() {
  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent?.action == ACTION_STOP || intent == null) {
      stopForeground(STOP_FOREGROUND_REMOVE)
      stopSelf()
      return START_NOT_STICKY
    }
    val title = intent.getStringExtra(EXTRA_TITLE) ?: "Jarvis"
    val text = intent.getStringExtra(EXTRA_TEXT) ?: ""
    val notification = build(this, title, text)
    if (Build.VERSION.SDK_INT >= 34) {
      // Android 14: the type must be declared in the manifest AND passed here.
      startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING)
    } else {
      startForeground(NOTIFICATION_ID, notification)
    }
    return START_NOT_STICKY
  }

  companion object {
    const val CHANNEL_ID = "jarvis-connected"
    const val NOTIFICATION_ID = 7201
    const val ACTION_STOP = "dev.jarvis.mobile.CONNECTED_STOP"
    const val EXTRA_TITLE = "title"
    const val EXTRA_TEXT = "text"

    fun build(context: Context, title: String, text: String): Notification {
      val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      // Minimum importance: no sound, no icon crowding the status bar on most devices.
      val channel = NotificationChannel(CHANNEL_ID, title, NotificationManager.IMPORTANCE_MIN)
      channel.setShowBadge(false)
      channel.lockscreenVisibility = Notification.VISIBILITY_SECRET
      manager.createNotificationChannel(channel)
      val launch = context.packageManager.getLaunchIntentForPackage(context.packageName)
      val open = PendingIntent.getActivity(
        context, 0, launch, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
      )
      return Notification.Builder(context, CHANNEL_ID)
        .setContentTitle(title)
        .setContentText(text)
        .setSmallIcon(smallIcon(context))
        .setOngoing(true)
        .setShowWhen(false)
        .setCategory(Notification.CATEGORY_SERVICE)
        .setContentIntent(open)
        .build()
    }

    /** expo-notifications' white J (config plugin: assets/notification-icon.png), else the app icon. */
    fun smallIcon(context: Context): Int {
      val id = context.resources.getIdentifier("notification_icon", "drawable", context.packageName)
      return if (id != 0) id else context.applicationInfo.icon
    }
  }
}
