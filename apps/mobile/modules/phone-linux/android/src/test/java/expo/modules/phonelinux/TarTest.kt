package expo.modules.phonelinux

import java.io.ByteArrayOutputStream
import java.io.File
import java.nio.file.Files
import java.nio.file.attribute.PosixFilePermission
import java.util.zip.GZIPOutputStream
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class TarTest {
  @get:Rule val folder = TemporaryFolder()

  private val host = object : Tar.Files {
    override fun symlink(target: String, path: File) {
      Files.createSymbolicLink(path.toPath(), File(target).toPath())
    }

    override fun readLink(path: File): String? =
      if (Files.isSymbolicLink(path.toPath())) Files.readSymbolicLink(path.toPath()).toString() else null

    override fun chmod(path: File, mode: Int) {
      val bits = PosixFilePermission.values().filterIndexed { i, _ -> mode and (256 shr i) != 0 }
      Files.setPosixFilePermissions(path.toPath(), bits.toSet())
    }
  }

  /** A minimal writer: what GNU tar, PAX and ustar put on disk. */
  private class Writer(private val gnu: Boolean = false) {
    private val out = ByteArrayOutputStream()

    fun add(type: Char, name: String, data: ByteArray = ByteArray(0), link: String = "", mode: Int = 420) = apply {
      val header = ByteArray(512)
      fun put(at: Int, text: String) = text.toByteArray().copyInto(header, at)
      put(0, name.take(100))
      put(100, "%07o".format(mode))
      put(124, "%011o".format(data.size))
      put(136, "%011o".format(1_000_000))
      header[156] = type.code.toByte()
      put(157, link.take(100))
      put(257, if (gnu) "ustar  " else "ustar\u000000")
      put(148, "        ")
      put(148, "%06o\u0000 ".format(header.sumOf { it.toInt() and 0xFF }))
      out.write(header)
      out.write(data)
      out.write(ByteArray((512 - data.size % 512) % 512))
    }

    fun pax(key: String, value: String) = apply {
      val body = " $key=$value\n".toByteArray()
      var length = body.size + 1
      while (length != body.size + length.toString().length) length = body.size + length.toString().length
      add('x', "PaxHeader", length.toString().toByteArray() + body)
    }

    fun write(file: File, end: Boolean = true): File {
      if (end) out.write(ByteArray(1024))
      GZIPOutputStream(file.outputStream()).use { it.write(out.toByteArray()) }
      return file
    }
  }

  private fun unpack(writer: Writer, end: Boolean = true): File {
    val root = folder.newFolder()
    Tar(host).unpack(writer.write(folder.newFile(), end), root) {}
    return root
  }

  private val long = "x".repeat(150)

  @Test fun overlayReplacesFilesAndKeepsTheRest() {
    val root = folder.newFolder()
    File(root, "usr").mkdir()
    File(root, "usr/keep").writeText("base")
    File(root, "usr/lib").writeText("old")
    File(root, "usr/link").also { Files.createSymbolicLink(it.toPath(), File("keep").toPath()) }
    val archive = Writer(gnu = true)
      .add('0', "usr/lib", "new".toByteArray())
      .add('0', "usr/link", "file".toByteArray())
      .write(folder.newFile())
    Tar(host, overlay = true).unpack(archive, root) {}
    assertEquals("new", File(root, "usr/lib").readText())
    // The link is replaced, not written through.
    assertEquals("base", File(root, "usr/keep").readText())
    assertEquals("file", File(root, "usr/link").readText())
    assertFalse(File(root, "usr/.jarvis-new").exists())
  }

  @Test fun overlayCutShortLeavesTheOldFileWhole() {
    val root = folder.newFolder()
    File(root, "lib").writeText("old")
    val archive = Writer(gnu = true).add('0', "lib", ByteArray(600_000) { 1 }).write(folder.newFile())
    var steps = 0
    assertThrows(IllegalStateException::class.java) {
      Tar(host, overlay = true).unpack(archive, root) { if (++steps == 3) throw IllegalStateException("killed") }
    }
    assertEquals("old", File(root, "lib").readText())
  }

  @Test fun longLinkTargetsSurviveInBothDialects() {
    val pax = unpack(Writer().pax("linkpath", long).add('2', "link", link = long))
    assertEquals(long, host.readLink(File(pax, "link")))
    val gnu = unpack(Writer(gnu = true).add('K', "././@LongLink", "$long\u0000".toByteArray()).add('2', "link", link = long))
    assertEquals(long, host.readLink(File(gnu, "link")))
  }

  @Test fun longNames() {
    val name = "d/" + "n".repeat(150)
    assertTrue(File(unpack(Writer().pax("path", name).add('0', name, "a".toByteArray())), name).isFile)
    val gnu = Writer(gnu = true).add('L', "././@LongLink", "$name\u0000".toByteArray()).add('0', name, "a".toByteArray())
    assertTrue(File(unpack(gnu), name).isFile)
  }

  @Test fun hardLinksBecomeCopiesWithTheirMode() {
    val data = ByteArray(1300) { it.toByte() }
    val root = unpack(
      Writer().add('5', "./").add('5', "usr/", mode = 493)
        .add('0', "usr/perl", data, mode = 493)
        .add('1', "usr/perl5.40.1", link = "usr/perl", mode = 493),
    )
    val copy = File(root, "usr/perl5.40.1")
    assertTrue(data.contentEquals(copy.readBytes()))
    assertTrue(copy.canExecute())
  }

  @Test fun nothingLandsOutsideTheFolder() {
    val outside = folder.newFolder("outside")
    val x = "x".toByteArray()
    for (writer in listOf(
      Writer().add('0', "../outside/a", x),
      Writer().add('0', "${outside.path}/a", x),
      Writer().add('2', "d", link = outside.path).add('0', "d/a", x),
      Writer().add('2', "d", link = "../outside").add('5', "d/sub"),
      Writer().add('1', "a", link = "../outside/secret"),
      Writer().add('2', "d", link = outside.path).add('1', "a", link = "d/secret"),
    )) {
      assertThrows(Tar.Bad::class.java) { unpack(writer) }
    }
    assertEquals(0, outside.list()!!.size)
  }

  @Test fun aFileReplacesALinkInsteadOfWritingThroughIt() {
    val victim = folder.newFile("victim")
    val root = unpack(Writer().add('2', "a", link = victim.path).add('0', "a", "new".toByteArray()))
    assertEquals("", victim.readText())
    assertFalse(Files.isSymbolicLink(File(root, "a").toPath()))
  }

  @Test fun aCutArchiveFails() {
    assertThrows(Tar.Bad::class.java) { unpack(Writer().add('0', "a", ByteArray(10)), end = false) }
  }
}
