package expo.modules.phonelinux

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class PackFilesTest {
  @get:Rule val folder = TemporaryFolder()

  private fun system(baseId: String = "abc"): File {
    val root = folder.newFolder()
    File(root, "var/lib/jarvis-phone").mkdirs()
    File(root, "var/lib/jarvis-phone/base.json").writeText("""{"baseId":"$baseId","version":"1"}""")
    return root
  }

  private fun write(root: File, path: String, text: String) {
    val file = File(root, "var/lib/jarvis-phone/$path")
    file.parentFile?.mkdirs()
    file.writeText(text)
  }

  private val pack = """{"name":"go","baseId":"abc","version":"1"}"""

  @Test fun installedOnlyWhenUnpackedMergedAndBuiltForThisImage() {
    val root = system()
    val state = PackFiles(root)
    assertNull(state.status("go"))
    state.begin("go")
    assertEquals("broken", state.status("go"))
    write(root, "packs/go/pack.json", pack)
    write(root, "applied/go", "1")
    assertEquals("broken", state.status("go"))
    state.finish("go")
    assertEquals("installed", state.status("go"))
    assertEquals(mapOf("go" to "installed"), state.all())
  }

  @Test fun notMergedOrForAnotherImageIsBroken() {
    val unmerged = system()
    write(unmerged, "packs/go/pack.json", pack)
    assertEquals("broken", PackFiles(unmerged).status("go"))
    val other = system(baseId = "zzz")
    write(other, "packs/go/pack.json", pack)
    write(other, "applied/go", "1")
    assertEquals("broken", PackFiles(other).status("go"))
  }

  @Test fun beginningAgainForgetsTheMergeSoItRunsAgain() {
    val root = system()
    write(root, "applied/go", "1")
    PackFiles(root).begin("go")
    assertEquals(false, File(root, "var/lib/jarvis-phone/applied/go").exists())
  }

  @Test fun cutShortBeforeItsDescriptionStillShows() {
    val root = system()
    PackFiles(root).begin("php")
    assertEquals(mapOf("php" to "broken"), PackFiles(root).all())
  }
}
