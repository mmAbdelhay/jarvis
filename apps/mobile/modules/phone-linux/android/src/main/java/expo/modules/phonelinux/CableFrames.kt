package expo.modules.phonelinux

import java.io.EOFException
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.InputStream
import java.io.OutputStream
import java.security.MessageDigest

/**
 * The bytes on the USB cable (packages/wire/src/phone-cable.ts): one byte of type, four of length,
 * then JSON or the next bytes of a file. Pure: no Android classes, so the JVM tests run it.
 */
class CableFrames(private val input: InputStream, private val output: OutputStream) {
  // The driver hands over one USB transfer per read and drops what does not fit the buffer.
  private val held = ByteArray(16 * 1024)
  private var from = 0
  private var to = 0

  private fun fill() {
    val n = input.read(held)
    if (n < 0) throw EOFException("the cable came out")
    from = 0
    to = n
  }

  private fun read(length: Int, piece: (ByteArray, Int, Int) -> Unit) {
    var left = length
    while (left > 0) {
      while (from == to) fill()
      val n = minOf(left, to - from)
      piece(held, from, n)
      from += n
      left -= n
    }
  }

  private fun take(length: Int): ByteArray {
    val out = ByteArray(length)
    var at = 0
    read(length) { bytes, offset, n ->
      System.arraycopy(bytes, offset, out, at, n)
      at += n
    }
    return out
  }

  /** Reads one frame. */
  fun next(json: (String) -> Unit, data: (ByteArray, Int, Int) -> Unit) {
    val header = take(HEADER)
    val length = (1..4).fold(0L) { n, i -> n * 256 + (header[i].toInt() and 0xff) }
    when (header[0].toInt()) {
      'J'.code -> {
        if (length > MAX_JSON) throw Failed(Failed.INVALID, "the laptop sent something unreadable")
        json(String(take(length.toInt()), Charsets.UTF_8))
      }
      'D'.code -> {
        if (length > MAX_DATA) throw Failed(Failed.INVALID, "the laptop sent something unreadable")
        read(length.toInt(), data)
      }
      else -> throw Failed(Failed.INVALID, "the laptop sent something unreadable")
    }
  }

  @Synchronized
  fun say(json: String) {
    val body = json.toByteArray(Charsets.UTF_8)
    if (body.size > MAX_JSON) throw Failed(Failed.INVALID, "too long for the cable")
    val frame = ByteArray(HEADER + body.size)
    frame[0] = 'J'.code.toByte()
    for (i in 1..4) frame[i] = (body.size ushr (8 * (4 - i))).toByte()
    System.arraycopy(body, 0, frame, HEADER, body.size)
    output.write(frame)
    output.flush()
  }

  companion object {
    const val HEADER = 5
    const val MAX_JSON = 65_536
    const val MAX_DATA = 262_144
  }
}

/**
 * One archive on its way here. What has arrived stays under a name made of its checksum, so a
 * cable that comes out costs only what was under way.
 */
class CableFile(folder: File, private val sha256: String, private val bytes: Long) {
  private val part = File(folder, "$sha256.part")
  val done = File(folder, "$sha256.tar.gz")
  private val digest = MessageDigest.getInstance("SHA-256")
  private var out: FileOutputStream? = null
  var size = 0L
    private set

  /** Where to go on. Reads what is here, as the checksum is of the whole file. */
  fun begin(): Long {
    if (done.isFile && done.length() == bytes) return bytes
    if (part.length() > bytes) part.delete()
    size = 0
    digest.reset()
    if (part.isFile) {
      FileInputStream(part).use { input ->
        val buffer = ByteArray(256 * 1024)
        while (true) {
          val n = input.read(buffer)
          if (n < 0) break
          digest.update(buffer, 0, n)
          size += n
        }
      }
    }
    out = FileOutputStream(part, true)
    return size
  }

  fun add(data: ByteArray, offset: Int, length: Int) {
    val file = out ?: throw Failed(Failed.INVALID, "the laptop sent a file nobody asked for")
    if (size + length > bytes) throw Failed(Failed.INVALID, "the laptop sent more than it said")
    file.write(data, offset, length)
    digest.update(data, offset, length)
    size += length
  }

  val complete get() = size == bytes

  /** The checked file. A wrong one is deleted, so the next try starts over. */
  fun finish(): File {
    if (done.isFile && done.length() == bytes) return done
    out?.fd?.sync()
    close()
    if (digest.digest().joinToString("") { "%02x".format(it) } != sha256) {
      part.delete()
      throw Failed(Failed.HASH, "the archive does not match its SHA-256")
    }
    if (!part.renameTo(done)) throw Failed(Failed.UNPACK, "could not keep the archive")
    return done
  }

  fun close() {
    out?.close()
    out = null
  }
}
