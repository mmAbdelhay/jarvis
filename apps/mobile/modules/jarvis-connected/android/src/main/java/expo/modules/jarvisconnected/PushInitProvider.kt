package expo.modules.jarvisconnected

import android.content.ContentProvider
import android.content.ContentValues
import android.database.Cursor
import android.net.Uri
import android.util.Log

/**
 * Runs at process start (before Application.onCreate), like FirebaseInitProvider, and initialises
 * Firebase from the stored runtime options so a push that wakes a cold process finds it ready.
 * (Expo's ApplicationLifecycleListener is not reachable through autolinking; a provider is.)
 */
class PushInitProvider : ContentProvider() {
  override fun onCreate(): Boolean {
    try {
      context?.let { PushStore.initFromStore(it) }
    } catch (e: Throwable) {
      Log.w(PUSH_TAG, "init at start failed: ${e.javaClass.simpleName}")
    }
    return true
  }

  override fun query(u: Uri, p: Array<String>?, s: String?, a: Array<String>?, o: String?): Cursor? = null
  override fun getType(u: Uri): String? = null
  override fun insert(u: Uri, v: ContentValues?): Uri? = null
  override fun delete(u: Uri, s: String?, a: Array<String>?): Int = 0
  override fun update(u: Uri, v: ContentValues?, s: String?, a: Array<String>?): Int = 0
}
