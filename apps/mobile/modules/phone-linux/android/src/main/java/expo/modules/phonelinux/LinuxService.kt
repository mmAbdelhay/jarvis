package expo.modules.phonelinux

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.LinkProperties
import android.net.Network
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager

/**
 * Keeps the app's process, and so the Linux in it, alive while installing or running. Started only
 * by the user through the app, and START_NOT_STICKY: if Android kills it, everything inside dies
 * and stays dead until the user starts it again (PhoneLinux.recover reports that).
 */
class LinuxService : Service() {
  private var wake: PowerManager.WakeLock? = null
  private var network: ConnectivityManager.NetworkCallback? = null
  private var latest = 0

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    latest = startId
    val action = intent?.action
    if (action == ACTION_STOP) {
      // Off the main thread: stopping waits for processes.
      Thread {
        PhoneLinux.noteStopByPerson(applicationContext)
        PhoneLinux.cancelInstall()
        runCatching { PhoneLinux.stop(applicationContext) }
      }.start()
      if (!PhoneLinux.busy()) finish()
      return START_NOT_STICKY
    }
    // Android requires this within seconds of startForegroundService, whatever happens next.
    val notification = build(this, PhoneLinux.installing())
    if (Build.VERSION.SDK_INT >= 34) {
      startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
    } else {
      startForeground(NOTIFICATION_ID, notification)
    }
    hold()
    when (action) {
      ACTION_INSTALL -> PhoneLinux.runInstall(applicationContext, ::done)
      ACTION_RUN -> {
        watchNetwork()
        PhoneLinux.runProgram(applicationContext, ::done)
      }
    }
    if (!PhoneLinux.busy()) finish()
    return START_NOT_STICKY
  }

  private fun done() {
    Handler(Looper.getMainLooper()).post { if (!PhoneLinux.busy()) finish() }
  }

  private fun finish() {
    release()
    stopForeground(STOP_FOREGROUND_REMOVE)
    // With the newest id: a start that arrived meanwhile keeps the service.
    stopSelf(latest)
  }

  private fun hold() {
    if (wake != null) return
    wake = getSystemService(PowerManager::class.java)
      .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "jarvis:phone-linux")
      .also { it.acquire() }
  }

  private fun watchNetwork() {
    if (network != null) return
    val callback = object : ConnectivityManager.NetworkCallback() {
      override fun onLinkPropertiesChanged(at: Network, properties: LinkProperties) {
        val paths = Paths(applicationContext)
        val installed = paths.installed() ?: return
        runCatching { Device.writeResolvConf(paths.system(installed), Device.dnsServers(properties)) }
      }
    }
    getSystemService(ConnectivityManager::class.java).registerDefaultNetworkCallback(callback)
    network = callback
  }

  private fun release() {
    network?.let { runCatching { getSystemService(ConnectivityManager::class.java).unregisterNetworkCallback(it) } }
    network = null
    wake?.let { if (it.isHeld) it.release() }
    wake = null
  }

  override fun onDestroy() {
    release()
    super.onDestroy()
  }

  companion object {
    const val ACTION_INSTALL = "expo.modules.phonelinux.INSTALL"
    const val ACTION_RUN = "expo.modules.phonelinux.RUN"
    const val ACTION_STOP = "expo.modules.phonelinux.STOP"
    private const val CHANNEL_ID = "jarvis-phone-linux"
    private const val NOTIFICATION_ID = 7202

    private fun build(context: Context, installing: Boolean): Notification {
      val manager = context.getSystemService(NotificationManager::class.java)
      manager.createNotificationChannel(
        NotificationChannel(
          CHANNEL_ID, context.getString(R.string.phone_linux_channel), NotificationManager.IMPORTANCE_LOW,
        ).apply { setShowBadge(false) },
      )
      val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
      val open = PendingIntent.getActivity(
        context, 0, context.packageManager.getLaunchIntentForPackage(context.packageName), flags,
      )
      val stop = PendingIntent.getService(
        context, 1, Intent(context, LinuxService::class.java).setAction(ACTION_STOP), flags,
      )
      val icon = context.resources.getIdentifier("notification_icon", "drawable", context.packageName)
      return Notification.Builder(context, CHANNEL_ID)
        .setContentTitle(
          context.getString(if (installing) R.string.phone_linux_installing else R.string.phone_linux_running),
        )
        .setContentText(
          context.getString(
            if (installing) R.string.phone_linux_installing_text else R.string.phone_linux_running_text,
          ),
        )
        .setSmallIcon(if (icon != 0) icon else context.applicationInfo.icon)
        .setOngoing(true)
        .setShowWhen(false)
        .setCategory(Notification.CATEGORY_SERVICE)
        .setContentIntent(open)
        .addAction(Notification.Action.Builder(null, context.getString(R.string.phone_linux_stop), stop).build())
        .build()
    }
  }
}
