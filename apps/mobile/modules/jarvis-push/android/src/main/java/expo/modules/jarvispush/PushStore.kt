package expo.modules.jarvispush

import android.content.Context
import android.util.Log
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseOptions

const val TAG = "JarvisPushSpike"

/** Spike: plain SharedPreferences (design says encrypted prefs for the real build). */
object PushStore {
  private fun prefs(c: Context) = c.getSharedPreferences("jarvis-push-spike", Context.MODE_PRIVATE)

  fun saveOptions(c: Context, apiKey: String, appId: String, projectId: String, senderId: String) {
    prefs(c).edit().putString("apiKey", apiKey).putString("appId", appId)
      .putString("projectId", projectId).putString("senderId", senderId).apply()
  }

  fun savePushKey(c: Context, b64: String) = prefs(c).edit().putString("pushKey", b64).apply()
  fun pushKey(c: Context): String? = prefs(c).getString("pushKey", null)

  /** Initialises the default FirebaseApp from stored options. True when ready. */
  fun initFromStore(c: Context): Boolean {
    if (FirebaseApp.getApps(c).isNotEmpty()) return true
    val p = prefs(c)
    val apiKey = p.getString("apiKey", null) ?: return false
    val appId = p.getString("appId", null) ?: return false
    val projectId = p.getString("projectId", null) ?: return false
    val senderId = p.getString("senderId", null) ?: return false
    val opts = FirebaseOptions.Builder().setApiKey(apiKey).setApplicationId(appId)
      .setProjectId(projectId).setGcmSenderId(senderId).build()
    FirebaseApp.initializeApp(c.applicationContext, opts)
    Log.i(TAG, "FirebaseApp initialised at runtime (project $projectId)")
    return true
  }
}
