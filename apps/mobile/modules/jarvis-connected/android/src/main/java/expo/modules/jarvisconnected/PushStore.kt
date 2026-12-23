package expo.modules.jarvisconnected

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.util.Log
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseOptions
import java.security.KeyStore
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

const val PUSH_TAG = "JarvisPush"

/**
 * Phone push state: the user's Firebase client options, the laptop that configured them, the
 * per-phone push key and the localized fallback note. Every value is AES-GCM-wrapped with a
 * non-exportable Android Keystore key (alias jarvis-push-wrap) before it reaches the prefs file,
 * so a copied prefs file or backup holds nothing readable. Nothing here is ever logged.
 */
object PushStore {
  private const val PREFS = "jarvis-push"
  private const val ALIAS = "jarvis-push-wrap"
  private const val KEYSTORE = "AndroidKeyStore"
  private const val K_API_KEY = "apiKey"
  private const val K_APP_ID = "appId"
  private const val K_PROJECT = "projectId"
  private const val K_SENDER = "senderId"
  private const val K_OWNER = "owner"
  private const val K_PUSH_KEY = "pushKey"
  private const val K_FALLBACK_TITLE = "fallbackTitle"
  private const val K_FALLBACK_BODY = "fallbackBody"
  private const val K_BOOT_ON = "bootNote"
  private const val K_BOOT_TITLE = "bootTitle"
  private const val K_BOOT_BODY = "bootBody"

  private fun prefs(c: Context) = c.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  private fun wrapKey(): SecretKey {
    val store = KeyStore.getInstance(KEYSTORE).apply { load(null) }
    (store.getKey(ALIAS, null) as? SecretKey)?.let { return it }
    val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE)
    gen.init(
      KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setKeySize(256)
        .build(),
    )
    return gen.generateKey()
  }

  private fun wrap(plain: String): String {
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.ENCRYPT_MODE, wrapKey())
    val ct = cipher.doFinal(plain.toByteArray(Charsets.UTF_8))
    return Base64.encodeToString(cipher.iv, Base64.NO_WRAP) + ":" + Base64.encodeToString(ct, Base64.NO_WRAP)
  }

  private fun unwrap(stored: String): String? = try {
    val parts = stored.split(":")
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.DECRYPT_MODE, wrapKey(), GCMParameterSpec(128, Base64.decode(parts[0], Base64.NO_WRAP)))
    String(cipher.doFinal(Base64.decode(parts[1], Base64.NO_WRAP)), Charsets.UTF_8)
  } catch (e: Exception) {
    // A wiped Keystore or a corrupt value reads as "not set"; never the cause text.
    Log.w(PUSH_TAG, "store value unreadable")
    null
  }

  private fun get(c: Context, key: String): String? = prefs(c).getString(key, null)?.let { unwrap(it) }

  private fun put(c: Context, vararg pairs: Pair<String, String>) {
    val edit = prefs(c).edit()
    for ((k, v) in pairs) edit.putString(k, wrap(v))
    edit.apply()
  }

  @Synchronized
  fun saveOptions(c: Context, apiKey: String, appId: String, projectId: String, senderId: String, owner: String) =
    put(c, K_API_KEY to apiKey, K_APP_ID to appId, K_PROJECT to projectId, K_SENDER to senderId, K_OWNER to owner)

  fun owner(c: Context): String? = get(c, K_OWNER)
  fun project(c: Context): String? = get(c, K_PROJECT)

  /** The push key if one was generated; the service never creates one (it could not be shared). */
  fun pushKeyOrNull(c: Context): String? = get(c, K_PUSH_KEY)

  /** 32 random bytes, base64, generated once on first ask. */
  @Synchronized
  fun pushKey(c: Context): String {
    pushKeyOrNull(c)?.let { return it }
    val bytes = ByteArray(32).also { SecureRandom().nextBytes(it) }
    val b64 = Base64.encodeToString(bytes, Base64.NO_WRAP)
    put(c, K_PUSH_KEY to b64)
    return b64
  }

  fun saveFallback(c: Context, title: String, body: String) =
    put(c, K_FALLBACK_TITLE to title, K_FALLBACK_BODY to body)

  fun fallbackTitle(c: Context): String? = get(c, K_FALLBACK_TITLE)
  fun fallbackBody(c: Context): String? = get(c, K_FALLBACK_BODY)

  class BootPolicy(val on: Boolean, val title: String, val body: String)

  fun saveBootPolicy(c: Context, on: Boolean, title: String, body: String) =
    put(c, K_BOOT_ON to on.toString(), K_BOOT_TITLE to title, K_BOOT_BODY to body)

  /** What the boot receiver posts, or null when JS never stored a policy (or it is unreadable). */
  fun bootPolicy(c: Context): BootPolicy? {
    val on = get(c, K_BOOT_ON) ?: return null
    val title = get(c, K_BOOT_TITLE) ?: return null
    val body = get(c, K_BOOT_BODY) ?: return null
    return BootPolicy(on == "true", title, body)
  }

  /** Forgets the Firebase options, the owner and the push key (the fallback note stays). */
  @Synchronized
  fun wipe(c: Context) {
    prefs(c).edit().remove(K_API_KEY).remove(K_APP_ID).remove(K_PROJECT).remove(K_SENDER)
      .remove(K_OWNER).remove(K_PUSH_KEY).apply()
  }

  /**
   * Initialises the default FirebaseApp from the stored options. True when a default app is ready.
   * A default app of another project (a new Firebase project was set up) is deleted first.
   */
  @Synchronized
  fun initFromStore(c: Context): Boolean {
    val ctx = c.applicationContext
    val existing = try { FirebaseApp.getInstance() } catch (e: IllegalStateException) { null }
    val apiKey = get(ctx, K_API_KEY)
    val appId = get(ctx, K_APP_ID)
    val projectId = get(ctx, K_PROJECT)
    val senderId = get(ctx, K_SENDER)
    if (apiKey == null || appId == null || projectId == null || senderId == null) return existing != null
    if (existing != null) {
      if (existing.options.projectId == projectId) return true
      existing.delete()
    }
    val options = FirebaseOptions.Builder().setApiKey(apiKey).setApplicationId(appId)
      .setProjectId(projectId).setGcmSenderId(senderId).build()
    FirebaseApp.initializeApp(ctx, options)
    Log.i(PUSH_TAG, "firebase initialised from store")
    return true
  }
}
