package expo.modules.phonelinux

import java.io.File

/**
 * What the image's own folder says about its packs. It lives inside the system folder, so a new
 * image starts with none. Pure: no Android classes, so the JVM tests run it.
 */
class PackFiles(system: File) {
  private val root = File(system, "var/lib/jarvis-phone")

  fun description(name: String) = File(root, "packs/$name/pack.json")

  private fun applied(name: String) = File(root, "applied/$name")

  private fun marker(name: String) = File(root, "partial/$name")

  private fun text(file: File) = if (file.isFile) file.readText() else null

  /** Call before the first file is written. */
  fun begin(name: String) {
    val marker = marker(name)
    marker.parentFile?.mkdirs()
    marker.writeText("1")
    // So the merge, and the caches built after it, run again.
    applied(name).delete()
  }

  fun finish(name: String) {
    marker(name).delete()
  }

  fun status(name: String, partial: Boolean = marker(name).isFile): String? =
    Logic.packStatus(partial, text(description(name)), text(applied(name)), text(File(root, "base.json")))

  /** name to "installed" or "broken". */
  fun all(): Map<String, String> {
    val names = listOf("packs", "partial").flatMap { File(root, it).list().orEmpty().toList() }.distinct()
    return names.filter { Logic.validPackName(it) }.mapNotNull { name -> status(name)?.let { name to it } }.toMap()
  }
}
