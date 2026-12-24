package expo.modules.jarvisconnected

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log

/**
 * After a restart, tells the user the bridge is down. It never starts [ConnectedService]: the
 * bridge connection lives in JS, so a service started here would claim "Jarvis is connected"
 * with nothing connected. Tapping the note opens the app, whose connected mode starts the
 * service as usual. The note exists only when JS stored a policy of "on" (connected mode with
 * the service wanted and no push); with push, FCM wakes the app and there is nothing to say.
 */
class BootReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent?) {
    if (intent?.action != Intent.ACTION_BOOT_COMPLETED) return
    try {
      val policy = PushStore.bootPolicy(context) ?: return
      if (!policy.on) return
      val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      manager.createNotificationChannel(
        NotificationChannel(CHANNEL, policy.title, NotificationManager.IMPORTANCE_LOW),
      )
      val open = PendingIntent.getActivity(
        context, NOTIFICATION_ID, JarvisConnectedModule.launchIntent(context),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
      )
      manager.notify(
        NOTIFICATION_ID,
        android.app.Notification.Builder(context, CHANNEL)
          .setSmallIcon(ConnectedService.smallIcon(context))
          .setContentTitle(policy.title)
          .setContentText(policy.body)
          .setContentIntent(open)
          .setAutoCancel(true)
          .build(),
      )
    } catch (e: Exception) {
      Log.w(PUSH_TAG, "boot note not posted")
    }
  }

  companion object {
    const val CHANNEL = "jarvis-connected-boot"
    const val NOTIFICATION_ID = 7290

    fun cancel(context: Context) {
      (context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).cancel(NOTIFICATION_ID)
    }
  }
}
