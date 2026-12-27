package expo.modules.phonelinux

import java.io.BufferedInputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.FilterInputStream
import java.io.IOException
import java.io.InputStream
import java.util.zip.GZIPInputStream

/**
 * Unpacks a gzip tar (ustar, PAX, GNU long names). Our own reader, because the phone's
 * `/system/bin/tar` silently cuts symbolic link targets at 100 characters, and the system it
 * leaves behind fails only at run time. Hard links become copies: the app sandbox refuses them.
 *
 * Nothing is written outside the target folder: absolute names and `..` are refused, and so is any
 * path that passes through a symbolic link, which an earlier entry could have pointed anywhere.
 * Pure: no Android classes, so the JVM tests run it.
 */
class Tar(private val files: Files, private val overlay: Boolean = false) {
  /** The three things Java cannot say on every Android version the app installs on. */
  interface Files {
    fun symlink(target: String, path: File)
    fun readLink(path: File): String?
    fun chmod(path: File, mode: Int)
  }

  class Bad(message: String) : IOException(message)

  private class Entry(val name: String, val link: String, val type: Char, val size: Long, val mode: Int, val time: Long)

  private class Counting(input: InputStream) : FilterInputStream(input) {
    var count = 0L
      private set

    override fun read(): Int = super.read().also { if (it >= 0) count++ }

    override fun read(b: ByteArray, off: Int, len: Int): Int =
      super.read(b, off, len).also { if (it > 0) count += it }
  }

  private val buffer = ByteArray(256 * 1024)
  private val block = ByteArray(BLOCK)
  private val realDirs = HashSet<String>()

  /** `step` gets the compressed bytes read so far; it throws to cancel. */
  fun unpack(archive: File, into: File, step: (Long) -> Unit) {
    realDirs.clear()
    val counting = Counting(FileInputStream(archive))
    GZIPInputStream(BufferedInputStream(counting, buffer.size), buffer.size).use { input ->
      var longName: String? = null
      var longLink: String? = null
      var pax = emptyMap<String, String>()
      while (true) {
        step(counting.count)
        val header = header(input) ?: break
        when (header.type) {
          'L' -> longName = text(input, header.size)
          'K' -> longLink = text(input, header.size)
          'x' -> pax = paxRecords(bytes(input, header.size))
          'g' -> skip(input, header.size)
          else -> {
            val entry = Entry(
              pax["path"] ?: longName ?: header.name,
              pax["linkpath"] ?: longLink ?: header.link,
              header.type,
              pax["size"]?.toLongOrNull() ?: header.size,
              header.mode,
              header.time,
            )
            write(input, into, entry) { step(counting.count) }
            longName = null
            longLink = null
            pax = emptyMap()
          }
        }
      }
      // To the end, so that gzip checks its own length and checksum.
      while (input.read(buffer) >= 0) step(counting.count)
    }
  }

  private fun write(input: InputStream, root: File, entry: Entry, step: () -> Unit) {
    val parts = parts(entry.name)
    if (parts.isEmpty()) return skip(input, entry.size) // "./", the folder itself.
    val path = File(parent(root, parts, create = true), parts.last())
    when (entry.type) {
      '5' -> {
        if (files.readLink(path) != null || path.isFile) remove(path)
        if (!path.isDirectory && !path.mkdir()) throw Bad("could not create ${entry.name}")
        // The owner must always be able to read and remove what the image holds.
        files.chmod(path, entry.mode or 0b111_000_000)
        skip(input, entry.size)
      }
      '0', '\u0000', '7' -> {
        // Over a live system each file is written beside and renamed in: cut short, it is the old
        // file or the new one, never half a library.
        val written = if (overlay) File(path.parentFile, NEXT) else path
        remove(written)
        FileOutputStream(written).use { out ->
          var left = entry.size
          while (left > 0) {
            val n = input.read(buffer, 0, minOf(left, buffer.size.toLong()).toInt())
            if (n < 0) throw Bad("the archive ends inside ${entry.name}")
            out.write(buffer, 0, n)
            left -= n
            step()
          }
        }
        skip(input, padding(entry.size), padded = false)
        files.chmod(written, entry.mode or 0b110_000_000)
        written.setLastModified(entry.time * 1000)
        if (overlay) {
          realDirs.remove(path.path)
          if (!written.renameTo(path)) throw Bad("could not replace ${entry.name}")
        }
      }
      '2' -> {
        remove(path)
        files.symlink(entry.link, path)
        skip(input, entry.size)
      }
      '1' -> {
        val from = parts(entry.link)
        if (from.isEmpty()) throw Bad("a hard link to nothing: ${entry.name}")
        val target = File(parent(root, from, create = false), from.last())
        if (target != path) copy(target, path, entry)
        skip(input, entry.size)
      }
      // Devices and pipes cannot be made without root, and /dev is bound over the image anyway.
      '3', '4', '6' -> skip(input, entry.size)
      else -> throw Bad("unsupported entry type '${entry.type}': ${entry.name}")
    }
  }

  private fun copy(target: File, path: File, entry: Entry) {
    val symlink = files.readLink(target)
    if (symlink != null) {
      remove(path)
      files.symlink(symlink, path)
      return
    }
    if (!target.isFile) throw Bad("hard link before its file: ${entry.name} -> ${entry.link}")
    remove(path)
    target.copyTo(path)
    files.chmod(path, entry.mode or 0b110_000_000)
    path.setLastModified(target.lastModified())
  }

  /** Whatever is there goes first, so nothing is ever written through an old link. */
  private fun remove(path: File) {
    realDirs.remove(path.path)
    if (!path.delete() && (path.exists() || files.readLink(path) != null)) {
      throw Bad("could not replace ${path.name}")
    }
  }

  private fun parts(name: String): List<String> {
    if (name.startsWith("/")) throw Bad("absolute path in the archive: $name")
    val parts = name.split('/').filter { it.isNotEmpty() && it != "." }
    if (parts.any { it == ".." }) throw Bad("path leaves the archive: $name")
    return parts
  }

  private fun parent(root: File, parts: List<String>, create: Boolean): File {
    var dir = root
    for (part in parts.dropLast(1)) {
      dir = File(dir, part)
      if (dir.path in realDirs) continue
      if (files.readLink(dir) != null) throw Bad("path goes through a link: ${parts.joinToString("/")}")
      if (!dir.isDirectory && !(create && dir.mkdir())) throw Bad("not a folder: ${parts.joinToString("/")}")
      realDirs.add(dir.path)
    }
    return dir
  }

  /** The next header, or null at the end-of-archive block. */
  private fun header(input: InputStream): Entry? {
    fill(input, block, BLOCK)
    if (block.all { it == 0.toByte() }) return null
    var sum = 0L
    for (i in 0 until BLOCK) sum += if (i in 148 until 156) 32 else block[i].toInt() and 0xFF
    if (sum != number(148, 8)) throw Bad("damaged tar header")
    var name = string(0, 100)
    // GNU's own format ("ustar  ") keeps other things where POSIX keeps the prefix.
    if (String(block, 257, 6, Charsets.US_ASCII) == "ustar\u0000") {
      val prefix = string(345, 155)
      if (prefix.isNotEmpty()) name = "$prefix/$name"
    }
    return Entry(
      name, string(157, 100), block[156].toInt().toChar(), number(124, 12),
      number(100, 8).toInt() and 0xFFF, number(136, 12),
    )
  }

  private fun string(from: Int, length: Int): String {
    var end = from
    while (end < from + length && block[end] != 0.toByte()) end++
    return String(block, from, end - from, Charsets.UTF_8)
  }

  /** Octal text, or big-endian binary when the top bit is set (GNU, for large values). */
  private fun number(from: Int, length: Int): Long {
    if (block[from].toInt() and 0x80 != 0) {
      var value = (block[from].toInt() and 0x7F).toLong()
      for (i in from + 1 until from + length) value = (value shl 8) or (block[i].toLong() and 0xFF)
      return value
    }
    val text = string(from, length).trim()
    return if (text.isEmpty()) 0 else text.toLongOrNull(8) ?: throw Bad("damaged tar header")
  }

  private fun fill(input: InputStream, into: ByteArray, length: Int) {
    var at = 0
    while (at < length) {
      val n = input.read(into, at, length - at)
      if (n < 0) throw Bad("the archive is cut short")
      at += n
    }
  }

  private fun padding(size: Long) = (BLOCK - size % BLOCK) % BLOCK

  private fun skip(input: InputStream, size: Long, padded: Boolean = true) {
    var left = if (padded) size + padding(size) else size
    while (left > 0) {
      val n = input.read(buffer, 0, minOf(left, buffer.size.toLong()).toInt())
      if (n < 0) throw Bad("the archive is cut short")
      left -= n
    }
  }

  /** The data of a name or PAX entry, which is small in any honest archive. */
  private fun bytes(input: InputStream, size: Long): ByteArray {
    if (size > 1024 * 1024) throw Bad("damaged tar header")
    val data = ByteArray(size.toInt())
    fill(input, data, data.size)
    skip(input, padding(size), padded = false)
    return data
  }

  private fun text(input: InputStream, size: Long): String =
    String(bytes(input, size), Charsets.UTF_8).substringBefore('\u0000')

  /** Records are "<length> <key>=<value>\n", the length counting the whole record in bytes. */
  private fun paxRecords(data: ByteArray): Map<String, String> {
    val out = HashMap<String, String>()
    var at = 0
    while (at < data.size) {
      var space = at
      while (space < data.size && data[space] != ' '.code.toByte()) space++
      val length = String(data, at, space - at, Charsets.US_ASCII).toIntOrNull() ?: throw Bad("damaged PAX header")
      if (length <= space - at + 1 || at + length > data.size) throw Bad("damaged PAX header")
      val record = String(data, space + 1, at + length - space - 2, Charsets.UTF_8)
      out[record.substringBefore('=')] = record.substringAfter('=')
      at += length
    }
    return out
  }

  private companion object {
    const val BLOCK = 512
    const val NEXT = ".jarvis-new"
  }
}
