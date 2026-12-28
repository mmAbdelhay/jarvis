package expo.modules.phonelinux

import android.content.Context
import java.io.File

data class InstallRequest(val source: String, val sha256: String, val version: String, val unpackedBytes: Long)

/**
 * Unpacks into a new `sys-<time>` folder and only then rewrites the pointer file, in one rename.
 * A crash at any earlier point leaves the previous system live (or none); the stray folder is
 * swept on the next launch. Nothing here touches `home` or `data`, apart from seeding a new home.
 */
class Installer(
  private val context: Context,
  private val paths: Paths,
  private val request: InstallRequest,
  report: (Logic.Progress) -> Unit,
) : Work {
  private val fetcher = Fetcher(context, paths, request.source, request.sha256, request.unpackedBytes, report)

  override fun cancel() = fetcher.cancel()

  override fun install() {
    paths.base.mkdirs()
    var target: File? = null
    try {
      val archive = fetcher.fetch()
      fetcher.checkCancelled()
      val installed = Logic.Installed("sys-${System.currentTimeMillis()}", request.version)
      val system = paths.system(installed)
      target = system
      if (!system.mkdirs()) throw Failed(Failed.UNPACK, "could not create the system folder")
      fetcher.unpack(Tar(DeviceFiles), archive, system)
      if (archive == paths.download) archive.delete()
      prepare(system)
      fetcher.checkCancelled()
      // The files must be on disk before the pointer says they are.
      ProcessBuilder("/system/bin/sync").start().waitFor()
      val previous = paths.installed()
      Device.writeAtomically(paths.pointer, Logic.pointerText(installed))
      target = null
      // The switch has happened: a failure to delete leaves a stray for the next sweep, not an error.
      if (previous != null) runCatching { Device.delete(paths.system(previous)) }
    } finally {
      paths.download.delete()
      target?.let { runCatching { Device.delete(it) } }
    }
  }

  private fun prepare(system: File) {
    fetcher.progress("finish", 0, -1, force = true)
    for (dir in listOf("dev", "proc", "sys", "tmp", "etc", Logic.GUEST_HOME.drop(1), Logic.GUEST_DATA.drop(1))) {
      File(system, dir).mkdirs()
    }
    if (!File(system, "usr/bin/env").exists()) throw Failed(Failed.UNPACK, "the archive is not a Linux system")
    Device.writeResolvConf(system, Device.currentDns(context))
    paths.data.mkdirs()
    if (!paths.home.exists()) {
      // The image's dotfiles would be hidden under the bind, so a first home starts as a copy.
      val seed = File(paths.base, "home.new")
      Device.delete(seed)
      val code = ProcessBuilder("/system/bin/cp", "-a", File(system, "root").path, seed.path).start().waitFor()
      if (code != 0 || !seed.renameTo(paths.home)) throw Failed(Failed.UNPACK, "could not create the home folder")
    }
  }
}
