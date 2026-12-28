package expo.modules.phonelinux

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.hardware.usb.UsbAccessory
import android.hardware.usb.UsbManager
import android.os.Build
import android.os.ParcelFileDescriptor
import android.os.SystemClock
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream

/**
 * The laptop at the other end of the USB cable, in Android's accessory mode. Outlives a JavaScript
 * reload, like PhoneLinux. JavaScript reads and answers the messages; only file bytes stay here.
 */
object PhoneCable {
  private class Open(val descriptor: ParcelFileDescriptor, val frames: CableFrames) {
    @Volatile var file: CableFile? = null
  }

  /**
   * Android still lists the laptop for some seconds after the cable came out, and opening it then
   * works but never ends. Held on to, it keeps Android from letting any laptop in again.
   */
  private val left = object : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) = close()
  }
  private var watching = false

  private fun watch(context: Context) {
    if (watching) return
    watching = true
    val filter = IntentFilter(UsbManager.ACTION_USB_ACCESSORY_DETACHED)
    val app = context.applicationContext
    if (Build.VERSION.SDK_INT >= 33) app.registerReceiver(left, filter, Context.RECEIVER_EXPORTED)
    else app.registerReceiver(left, filter)
  }

  @Volatile private var open: Open? = null
  private var reportedAt = 0L

  /** When the laptop on the cable was first seen without a yes, 0 for none, and if we asked. */
  private var seenAt = 0L
  private var asked = false
  private const val ASK_AFTER_MS = 5_000L

  /** kind to value: "open", "message" (JSON), "copied" (bytes so far), "file" (path), "closed". */
  @Volatile var listener: ((String, Any?) -> Unit)? = null

  private fun manager(context: Context) = context.getSystemService(Context.USB_SERVICE) as UsbManager

  private fun ours(accessory: UsbAccessory) =
    accessory.manufacturer == "Jarvis" && accessory.model.startsWith("Jarvis Phone Setup")

  /** Null when no laptop is there, or Android has not been told yes to it. */
  private fun laptop(context: Context): UsbAccessory? {
    val manager = manager(context)
    val accessory = manager.accessoryList.orEmpty().firstOrNull { ours(it) }
    if (accessory == null) {
      seenAt = 0L
      return null
    }
    if (manager.hasPermission(accessory)) return accessory
    ask(context, manager, accessory)
    return null
  }

  /**
   * Android asks by itself only at the moment the cable goes in, and that question is easily missed.
   * Asked here once for each stay of the cable, and late enough not to come on top of Android's own.
   */
  private fun ask(context: Context, manager: UsbManager, accessory: UsbAccessory) {
    val now = SystemClock.elapsedRealtime()
    if (seenAt == 0L) {
      seenAt = now
      asked = false
    }
    if (asked || now - seenAt < ASK_AFTER_MS) return
    asked = true
    // The answer is not listened for: connect() looks again every few seconds.
    val answer = Intent("${context.packageName}.CABLE_PERMISSION").setPackage(context.packageName)
    val pending = PendingIntent.getBroadcast(context, 0, answer, PendingIntent.FLAG_IMMUTABLE)
    manager.requestPermission(accessory, pending)
  }

  fun folder(context: Context) = File(context.cacheDir, "cable").also { it.mkdirs() }

  /** Starts listening when a laptop is there. True while one is. */
  @Synchronized
  fun connect(context: Context): Boolean {
    watch(context)
    if (open != null) {
      if (manager(context).accessoryList.orEmpty().any(::ours)) return true
      close()
      return false
    }
    val accessory = laptop(context) ?: return false
    val descriptor = manager(context).openAccessory(accessory) ?: return false
    val file = descriptor.fileDescriptor
    val current = Open(descriptor, CableFrames(FileInputStream(file), FileOutputStream(file)))
    open = current
    listener?.invoke("open", null)
    Thread({ listen(current) }, "phone-cable").start()
    return true
  }

  private fun listen(current: Open) {
    var reason: String? = null
    try {
      while (open === current) {
        current.frames.next(
          json = { listener?.invoke("message", it) },
          data = { bytes, offset, length -> received(current, bytes, offset, length) },
        )
      }
    } catch (e: Failed) {
      reason = e.message
    } catch (e: Exception) {
      // The cable came out, or close() ended the read.
    } finally {
      end(current, reason)
    }
  }

  private fun received(current: Open, bytes: ByteArray, offset: Int, length: Int) {
    val file = current.file ?: throw Failed(Failed.INVALID, "the laptop sent a file nobody asked for")
    file.add(bytes, offset, length)
    val now = System.currentTimeMillis()
    if (file.complete) {
      current.file = null
      listener?.invoke("copied", file.size)
      listener?.invoke("file", file.finish().path)
    } else if (now - reportedAt >= 250) {
      reportedAt = now
      listener?.invoke("copied", file.size)
    }
  }

  private fun end(current: Open, reason: String?) {
    synchronized(this) {
      if (open !== current) return
      open = null
    }
    runCatching { current.file?.close() }
    runCatching { current.descriptor.close() }
    listener?.invoke("closed", reason)
  }

  fun say(json: String) {
    val current = open ?: throw Failed(Failed.INVALID, "no laptop on the cable")
    current.frames.say(json)
  }

  /** Makes ready for a file and answers from which byte. All of it: it is here, see `have`. */
  fun expect(context: Context, sha256: String, bytes: Long): Long {
    val current = open ?: throw Failed(Failed.INVALID, "no laptop on the cable")
    val hash = Logic.normaliseSha256(sha256) ?: throw Failed(Failed.INVALID, "not a SHA-256")
    if (bytes <= 0) throw Failed(Failed.INVALID, "not a size")
    val file = CableFile(folder(context), hash, bytes)
    val at = file.begin()
    if (at < bytes) current.file = file
    else file.close()
    return at
  }

  /** The finished file of that checksum. What a cut-off copy left complete is checked first. */
  fun have(context: Context, sha256: String, bytes: Long): String {
    val hash = Logic.normaliseSha256(sha256) ?: throw Failed(Failed.INVALID, "not a SHA-256")
    val file = CableFile(folder(context), hash, bytes)
    if (file.begin() < bytes) throw Failed(Failed.INVALID, "the file is not here yet")
    return file.finish().path
  }

  fun close() {
    val current = open ?: return
    end(current, null)
  }

  /** What was copied and is not needed any more. */
  fun clear(context: Context) {
    if (open?.file == null) folder(context).listFiles().orEmpty().forEach { it.delete() }
  }
}
