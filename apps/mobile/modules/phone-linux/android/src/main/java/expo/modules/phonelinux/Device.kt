package expo.modules.phonelinux

import android.content.Context
import android.net.ConnectivityManager
import android.net.LinkProperties
import android.os.Build
import android.system.ErrnoException
import android.system.Os
import android.system.OsConstants
import java.io.File
import java.io.FileOutputStream

/** Where everything lives. `noBackupFilesDir`, so no source code ever reaches a cloud backup. */
class Paths(context: Context) {
  val native = File(context.applicationInfo.nativeLibraryDir)
  val base = File(context.noBackupFilesDir, "linux")
  val pointer = File(base, "current")
  val home = File(base, "home")
  val data = File(base, "data")
  val lib = File(base, "lib")
  val tmp = File(base, "tmp")
  val logs = File(base, "logs")
  val download = File(base, "download.part")
  val wanted = File(base, "wanted")
  val pid = File(base, "pid")

  fun installed(): Logic.Installed? =
    try {
      Logic.parsePointer(pointer.readText())?.takeIf { File(base, it.dir).isDirectory }
    } catch (e: Exception) {
      null
    }

  fun system(installed: Logic.Installed) = File(base, installed.dir)
}

object DeviceFiles : Tar.Files {
  override fun symlink(target: String, path: File) = Os.symlink(target, path.path)

  override fun readLink(path: File): String? =
    try {
      if (OsConstants.S_ISLNK(Os.lstat(path.path).st_mode)) Os.readlink(path.path) else null
    } catch (e: ErrnoException) {
      null // Nothing there.
    }

  override fun chmod(path: File, mode: Int) = Os.chmod(path.path, mode)
}

object Device {
  fun supported(context: Context): Boolean =
    Build.VERSION.SDK_INT >= Logic.MIN_SDK &&
      Build.SUPPORTED_64_BIT_ABIS.contains("arm64-v8a") &&
      // Absent on another ABI, and in a build that left the libraries inside the APK.
      File(context.applicationInfo.nativeLibraryDir, "libproot.so").isFile

  /**
   * A temp file and a rename, so a reader never sees half a file. One at a time: starting Linux, a
   * command and a network change all write resolv.conf, and would take each other's temp file.
   */
  @Synchronized
  fun writeAtomically(target: File, text: String) {
    val next = File(target.parentFile, target.name + ".new")
    FileOutputStream(next).use {
      it.write(text.toByteArray())
      it.fd.sync()
    }
    Os.rename(next.path, target.path)
  }

  /** `rm -rf`, not Kotlin's deleteRecursively: that follows links, and a guest link may point at `home`. */
  fun delete(file: File) {
    val code = ProcessBuilder("/system/bin/rm", "-rf", file.path).start().waitFor()
    if (code != 0) throw Failed(Failed.REMOVE, "could not delete ${file.name}")
  }

  fun dnsServers(properties: LinkProperties?): List<String> =
    properties?.dnsServers?.mapNotNull { it.hostAddress } ?: emptyList()

  /**
   * Linux programs cannot ask Android's resolver, so they get the current network's servers in a
   * file, rewritten while the service runs each time the network changes (glibc rereads it). This
   * does not carry Android's Private DNS (DNS over TLS) into the guest.
   */
  fun writeResolvConf(system: File, servers: List<String>) {
    writeAtomically(File(system, "etc/resolv.conf"), Logic.resolvConf(servers))
  }

  fun currentDns(context: Context): List<String> {
    val manager = context.getSystemService(ConnectivityManager::class.java)
    return dnsServers(manager.getLinkProperties(manager.activeNetwork))
  }

  private fun processes(): List<Logic.Proc> =
    File("/proc").list().orEmpty().mapNotNull { name ->
      val pid = name.toIntOrNull() ?: return@mapNotNull null
      try {
        val tracer = Logic.parseTracer(File("/proc/$pid/status").readText())
        Logic.parseStat(pid, File("/proc/$pid/stat").readText(), tracer)
      } catch (e: Exception) {
        null // Gone already, or another user's.
      }
    }

  fun startTime(pid: Int): Long? =
    try {
      Logic.parseStat(pid, File("/proc/$pid/stat").readText(), 0)?.started
    } catch (e: Exception) {
      null
    }

  fun tree(root: Int): List<Logic.Proc> = Logic.tree(processes(), root)

  private fun signal(proc: Logic.Proc, signal: Int) {
    // The start time guards against the number having been given to another process since.
    if (startTime(proc.pid) != proc.started) return
    try {
      Os.kill(proc.pid, signal)
    } catch (e: Exception) {
      // Already gone.
    }
  }

  private fun alive(proc: Logic.Proc) =
    processes().any { it.pid == proc.pid && it.started == proc.started && !it.zombie }

  /**
   * Asks the guest programs to end (not proot itself, which would drop them without warning),
   * waits, then kills whatever is left. Returns false if something survived even that.
   */
  fun endTree(root: Int, politeMs: Long = 10_000, firmMs: Long = 5_000): Boolean {
    val seen = LinkedHashMap<Pair<Int, Long>, Logic.Proc>()
    fun scan(): List<Logic.Proc> {
      for (p in tree(root)) seen[p.pid to p.started] = p
      return seen.values.filter { alive(it) }
    }
    for (p in scan()) if (p.pid != root) signal(p, OsConstants.SIGTERM)
    var deadline = System.currentTimeMillis() + politeMs
    while (System.currentTimeMillis() < deadline && scan().isNotEmpty()) Thread.sleep(100)
    deadline = System.currentTimeMillis() + firmMs
    var left = scan()
    while (left.isNotEmpty() && System.currentTimeMillis() < deadline) {
      for (p in left) signal(p, OsConstants.SIGKILL)
      Thread.sleep(100)
      left = scan()
    }
    return left.isEmpty()
  }
}
