package expo.modules.phonelinux

import android.content.Context
import android.net.Uri
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.InputStream
import java.io.OutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

/** One thing the install slot can do: an image or a pack. */
interface Work {
  fun cancel()
  fun install()
}

/** Brings an archive here and checks it, for an image and a pack alike. */
class Fetcher(
  private val context: Context,
  private val paths: Paths,
  private val source: String,
  private val sha256: String,
  private val unpackedBytes: Long,
  private val report: (Logic.Progress) -> Unit,
) {
  @Volatile private var cancelled = false
  @Volatile private var connection: HttpURLConnection? = null
  private var reportedAt = 0L

  fun cancel() {
    cancelled = true
    // disconnect() may do network work, which the caller's thread may not be allowed to.
    connection?.let { Thread { it.disconnect() }.start() }
  }

  fun checkCancelled() {
    if (cancelled) throw Failed(Failed.CANCELLED, "cancelled")
  }

  fun progress(phase: String, done: Long, total: Long, force: Boolean = false) {
    val now = System.currentTimeMillis()
    if (!force && now - reportedAt < 250) return
    reportedAt = now
    report(Logic.Progress(phase, done, total))
  }

  private fun requireSpace(archive: Long, copy: Boolean) {
    val needed = Logic.requiredBytes(archive, unpackedBytes, copy)
    val free = paths.base.usableSpace
    if (free < needed) {
      throw Failed(Failed.SPACE, "needs ${needed / 1_000_000} MB free, ${free / 1_000_000} MB available")
    }
  }

  /** The archive, verified. A file in the app's own folders is used where it is. */
  fun fetch(): File {
    val digest = MessageDigest.getInstance("SHA-256")
        val archive: File
    if (source.startsWith("https://")) {
      archive = paths.download
      val http = URL(source).openConnection() as HttpURLConnection
      connection = http
      http.connectTimeout = 30_000
      http.readTimeout = 60_000
      // Otherwise a server that calls a .tar.gz gzip-encoded has it unpacked on the way: another hash.
      http.setRequestProperty("Accept-Encoding", "identity")
      try {
        checkCancelled()
        if (http.responseCode != 200) throw Failed(Failed.DOWNLOAD, "server answered ${http.responseCode}")
        val total = http.contentLengthLong
        if (total > 0) requireSpace(total, true)
        http.inputStream.use { input ->
          FileOutputStream(archive).use { copy(input, it, digest, "download", total, checkSpace = total <= 0) }
        }
        if (total > 0 && archive.length() != total) throw Failed(Failed.DOWNLOAD, "the download was cut short")
      } catch (e: Failed) {
        throw e
      } catch (e: Exception) {
        checkCancelled()
        throw Failed(Failed.DOWNLOAD, e.message ?: "download failed")
      } finally {
        connection = null
        http.disconnect()
      }
      requireSpace(archive.length(), false)
    } else {
      // Expo hands out percent-encoded file addresses.
      val file = File(if (source.startsWith("/")) source else Uri.parse(source).path.orEmpty())
      if (!source.startsWith("/") && !source.startsWith("file://") || !file.isFile || !file.canRead()) {
        throw Failed(Failed.INVALID, "not a readable file or an https address: $source")
      }
      val own = context.dataDir.canonicalPath + "/"
      val inPlace = file.canonicalPath.startsWith(own)
      requireSpace(file.length(), !inPlace)
      // A file elsewhere could change between the check and the unpack, so unpack a copy of
      // exactly the bytes that were checked.
      archive = if (inPlace) file else paths.download
      FileInputStream(file).use { input ->
        if (inPlace) {
          copy(input, null, digest, "verify", file.length())
        } else {
          FileOutputStream(archive).use { copy(input, it, digest, "verify", file.length()) }
        }
      }
    }
    val actual = digest.digest().joinToString("") { "%02x".format(it) }
    if (actual != sha256) throw Failed(Failed.HASH, "the archive does not match its SHA-256")
    return archive
  }

  private fun copy(
    input: InputStream,
    output: OutputStream?,
    digest: MessageDigest,
    phase: String,
    total: Long,
    checkSpace: Boolean = false,
  ) {
    val buffer = ByteArray(256 * 1024)
    var done = 0L
    progress(phase, 0, total, force = true)
    while (true) {
      checkCancelled()
      val n = input.read(buffer)
      if (n < 0) break
      digest.update(buffer, 0, n)
      output?.write(buffer, 0, n)
      done += n
      if (checkSpace && paths.base.usableSpace < Logic.SPACE_MARGIN) {
        throw Failed(Failed.SPACE, "the phone ran out of space")
      }
      progress(phase, done, total)
    }
  }

  fun unpack(tar: Tar, archive: File, into: File) {
    val total = archive.length()
    progress("unpack", 0, total, force = true)
    try {
      tar.unpack(archive, into) { read ->
        checkCancelled()
        progress("unpack", read, total)
      }
    } catch (e: Failed) {
      throw e
    } catch (e: Exception) {
      throw Failed(Failed.UNPACK, e.message ?: "could not unpack")
    }
  }
}
