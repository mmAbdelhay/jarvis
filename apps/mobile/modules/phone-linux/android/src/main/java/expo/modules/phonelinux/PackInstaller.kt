package expo.modules.phonelinux

import android.content.Context
import java.io.File

/** `applyCommand` merges what the pack's files cannot carry (the package database, accounts). */
data class PackRequest(
  val name: String,
  val source: String,
  val sha256: String,
  val version: String,
  val unpackedBytes: Long,
  val applyCommand: String,
)

/**
 * Lays a pack over the live image with our own tar reader: proot traces every call, so the guest's
 * tar would be far slower over thousands of files, could not be cancelled or report progress, and
 * would need the archive copied to where the guest can see it.
 *
 * Unlike an image, a pack changes the live system, so it cannot be switched in by one rename. A
 * marker stands from the first file to the last step instead: while it is there the pack reads as
 * broken, and running the install again lays every file down again.
 */
class PackInstaller(
  private val context: Context,
  private val paths: Paths,
  private val installed: Logic.Installed,
  private val request: PackRequest,
  report: (Logic.Progress) -> Unit,
) : Work {
  private val fetcher = Fetcher(context, paths, request.source, request.sha256, request.unpackedBytes, report)

  override fun cancel() = fetcher.cancel()

  override fun install() {
    val system = paths.system(installed)
    val state = PackFiles(system)
    try {
      val archive = fetcher.fetch()
      fetcher.checkCancelled()
      state.begin(request.name)
      fetcher.unpack(Tar(DeviceFiles, overlay = true), archive, system)
      if (archive == paths.download) archive.delete()
      if (!state.description(request.name).isFile) {
        throw Failed(Failed.UNPACK, "the archive is not the ${request.name} pack")
      }
      fetcher.checkCancelled()
      fetcher.progress("finish", 0, -1, force = true)
      apply()
      ProcessBuilder("/system/bin/sync").start().waitFor()
      if (state.status(request.name, partial = false) != "installed") {
        throw Failed(Failed.UNPACK, "the pack was not built for this image")
      }
      state.finish(request.name)
    } finally {
      paths.download.delete()
    }
  }

  private fun apply() {
    val result = PhoneLinux.execute(context, paths, installed, request.applyCommand, 10 * 60_000L)
    if (result["exitCode"] != 0) {
      val last = (result["output"] as String).trim().substringAfterLast('\n')
      throw Failed(Failed.UNPACK, "could not finish the pack: ${last.take(300)}")
    }
  }
}
