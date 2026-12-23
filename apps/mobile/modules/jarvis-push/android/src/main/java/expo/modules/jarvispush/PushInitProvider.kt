package expo.modules.jarvispush

import android.content.ContentProvider
import android.content.ContentValues
import android.database.Cursor
import android.net.Uri
import android.util.Log

/**
 * Runs at process start (before Application.onCreate), like FirebaseInitProvider, and initialises
 * Firebase from the stored runtime options. Expo's ApplicationLifecycleListener is only reachable
 * through a Package class, which module autolinking does not register, hence the provider.
 */
class PushInitProvider : ContentProvider() {
  override fun onCreate(): Boolean {
    try {
      Log.i(TAG, "PushInitProvider: initFromStore=" + PushStore.initFromStore(context!!))
    } catch (e: Exception) {
      Log.e(TAG, "init failed: $e")
    }
    return true
  }
  override fun query(u: Uri, p: Array<String>?, s: String?, a: Array<String>?, o: String?): Cursor? = null
  override fun getType(u: Uri): String? = null
  override fun insert(u: Uri, v: ContentValues?): Uri? = null
  override fun delete(u: Uri, s: String?, a: Array<String>?): Int = 0
  override fun update(u: Uri, v: ContentValues?, s: String?, a: Array<String>?): Int = 0
}
