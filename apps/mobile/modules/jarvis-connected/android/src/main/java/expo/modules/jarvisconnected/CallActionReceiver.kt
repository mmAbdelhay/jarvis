package expo.modules.jarvisconnected

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** The Decline button on the incoming-call notification: no screen opens, JS hears it. */
class CallActionReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val call = intent.getStringExtra(JarvisConnectedModule.EXTRA_CALL) ?: return
    val action = intent.getStringExtra(JarvisConnectedModule.EXTRA_ACTION) ?: return
    JarvisConnectedModule.cancelCallNotification(context, call)
    JarvisConnectedModule.deliver(action, call)
  }
}
