package expo.modules.phonelinux

import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.EOFException
import java.io.File
import java.io.InputStream
import java.security.MessageDigest
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class CableFramesTest {
  @get:Rule val temp = TemporaryFolder()

  private val body = ByteArray(300_000) { (it % 251).toByte() }
  private val sha = MessageDigest.getInstance("SHA-256").digest(body).joinToString("") { "%02x".format(it) }

  private fun frame(type: Char, data: ByteArray) =
    byteArrayOf(type.code.toByte()) + ByteArray(4) { (data.size ushr (8 * (3 - it))).toByte() } + data

  /** Hands over at most `size` bytes per read, as the driver does. */
  private fun pieces(data: ByteArray, size: Int): InputStream {
    val inner = ByteArrayInputStream(data)
    return object : InputStream() {
      override fun read() = inner.read()
      override fun read(b: ByteArray, off: Int, len: Int) = inner.read(b, off, minOf(len, size))
    }
  }

  @Test
  fun readsFramesHoweverTheyAreCut() {
    val stream = frame('J', "{\"t\":\"é\"}".toByteArray()) + frame('D', body.copyOf(70_000)) + frame('J', "{}".toByteArray())
    for (size in listOf(1, 7, 512, 16_384)) {
      val frames = CableFrames(pieces(stream, size), ByteArrayOutputStream())
      val said = mutableListOf<String>()
      val data = ByteArrayOutputStream()
      repeat(3) { frames.next({ said.add(it) }, { b, off, n -> data.write(b, off, n) }) }
      assertEquals(listOf("{\"t\":\"é\"}", "{}"), said)
      assertArrayEquals(body.copyOf(70_000), data.toByteArray())
      assertThrows(EOFException::class.java) { frames.next({}, { _, _, _ -> }) }
    }
  }

  @Test
  fun refusesWhatIsNoFrameOrTooLong() {
    val huge = byteArrayOf('D'.code.toByte(), 0x7f, 0, 0, 0)
    val negative = byteArrayOf('J'.code.toByte(), -1, -1, -1, -1)
    for (bad in listOf(frame('X', body.copyOf(3)), huge, negative)) {
      val frames = CableFrames(ByteArrayInputStream(bad), ByteArrayOutputStream())
      assertThrows(Failed::class.java) { frames.next({}, { _, _, _ -> }) }
    }
  }

  @Test
  fun writesWhatItReads() {
    val out = ByteArrayOutputStream()
    CableFrames(ByteArrayInputStream(ByteArray(0)), out).say("{\"a\":1}")
    assertArrayEquals(frame('J', "{\"a\":1}".toByteArray()), out.toByteArray())
  }

  @Test
  fun goesOnWithAFileThatWasCutOff() {
    val first = CableFile(temp.root, sha, body.size.toLong())
    assertEquals(0L, first.begin())
    first.add(body, 0, 100_000)
    first.close()
    val second = CableFile(temp.root, sha, body.size.toLong())
    assertEquals(100_000L, second.begin())
    second.add(body, 100_000, 200_000)
    assertTrue(second.complete)
    assertArrayEquals(body, second.finish().readBytes())
    // And a third time there is nothing left to send.
    assertEquals(body.size.toLong(), CableFile(temp.root, sha, body.size.toLong()).begin())
  }

  @Test
  fun deletesAFileThatIsNotTheOffered() {
    val file = CableFile(temp.root, sha, body.size.toLong())
    file.begin()
    file.add(ByteArray(body.size), 0, body.size)
    assertThrows(Failed::class.java) { file.finish() }
    assertEquals(0, temp.root.listFiles().orEmpty().size)
  }

  @Test
  fun takesNoMoreThanWasOffered() {
    val file = CableFile(temp.root, sha, 10)
    assertThrows(Failed::class.java) { file.add(body, 0, 1) }
    file.begin()
    assertThrows(Failed::class.java) { file.add(body, 0, 11) }
    assertFalse(File(temp.root, "$sha.tar.gz").exists())
  }
}
