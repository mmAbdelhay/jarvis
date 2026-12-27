package expo.modules.phonelinux

import android.system.Os
import java.io.File
import java.io.InputStream

/** One proot process. */
class Guest private constructor(val process: Process, val pid: Int) {
  val output: InputStream get() = process.inputStream

  companion object {
    /** Replaced only when wrong, and in one step: another proot may be loading it right now. */
    @Synchronized
    private fun linkTalloc(paths: Paths) {
      val link = File(paths.lib, "libtalloc.so.2")
      val target = File(paths.native, "libtalloc.so").path
      if (runCatching { Os.readlink(link.path) }.getOrNull() == target) return
      val next = File(paths.lib, "libtalloc.so.2.new")
      next.delete()
      Os.symlink(target, next.path)
      Os.rename(next.path, link.path)
    }

    fun launch(paths: Paths, installed: Logic.Installed, program: List<String>, env: Map<String, String>): Guest {
      for (dir in listOf(paths.home, paths.data, paths.lib, paths.tmp)) dir.mkdirs()
      // proot asks for libtalloc.so.2, and Android only unpacks names ending in .so. The library
      // folder moves on every app update, so the link is made again each time.
      linkTalloc(paths)

      val command = Logic.prootCommand(
        File(paths.native, "libproot.so").path,
        paths.system(installed).path,
        paths.home.path,
        paths.data.path,
        // Every start and one-shot command reads the phone's zone anew.
        Logic.guestCommand(program, Logic.zoneEnv(java.util.TimeZone.getDefault().id) + env),
      )
      // Android's Process has no pid: the shell prints its own, then becomes proot.
      val builder = ProcessBuilder(listOf("/system/bin/sh", "-c", "echo $$; exec \"$0\" \"$@\"") + command)
        .directory(paths.base)
        .redirectErrorStream(true)
      builder.environment().apply {
        clear()
        put("LD_LIBRARY_PATH", "${paths.lib.path}:${paths.native.path}")
        put("PROOT_LOADER", File(paths.native, "libloader.so").path)
        put("PROOT_TMP_DIR", paths.tmp.path)
      }
      val process = builder.start()
      val line = StringBuilder()
      while (true) {
        val c = process.inputStream.read()
        if (c < 0 || c == '\n'.code) break
        line.append(c.toChar())
      }
      val pid = line.toString().trim().toIntOrNull()
      if (pid == null) {
        process.destroy()
        throw Failed(Failed.START, "could not start proot: $line")
      }
      process.outputStream.close()
      return Guest(process, pid)
    }
  }
}
