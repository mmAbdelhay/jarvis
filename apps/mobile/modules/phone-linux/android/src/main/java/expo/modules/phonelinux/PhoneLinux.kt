package expo.modules.phonelinux

import android.content.Context
import android.content.Intent
import java.io.File

/**
 * The process-wide owner of the Linux: the module (JavaScript) and the service both come here, and
 * it outlives a JavaScript reload. Install, program and removal exclude each other.
 */
object PhoneLinux {
  private class Install(val work: Work, val pack: String?, val done: (Failed?) -> Unit) {
    var progress = Logic.Progress("download", 0, -1, pack)
    var started = false
  }

  private var install: Install? = null
  private var program: Program? = null
  private var supervisor: Supervisor? = null
  private var run = Logic.Run.IDLE
  private var removing = false
  private var commands = 0
  private var failure: Logic.Failure? = null
  private var recovered = false

  @Volatile var listener: ((Map<String, Any?>) -> Unit)? = null

  @Synchronized
  fun busy() = install != null || supervisor != null || program != null

  @Synchronized
  fun installing() = install != null

  /**
   * Once per process. When Android kills the app, the service and every process in it die with it
   * and are NOT restarted (only the user starts it): the `wanted` marker left behind turns into a
   * "killed" failure here, so the screen can say why it is no longer running. Any process that did
   * survive is ended, and half-installed folders are deleted.
   */
  @Synchronized
  private fun recover(paths: Paths) {
    if (recovered) return
    recovered = true
    try {
      val saved = if (paths.pid.isFile) paths.pid.readText().trim().split(' ') else emptyList()
      val pid = saved.getOrNull(0)?.toIntOrNull()
      if (pid != null && Device.startTime(pid) == saved.getOrNull(1)?.toLongOrNull()) {
        Thread { Device.endTree(pid) }.start()
      }
      paths.pid.delete()
      // Ended half way through the person's own Stop: that is no news to them.
      if (paths.wanted.delete() && !stopMark(paths).exists()) {
        failure = Logic.Failure("killed", "Android stopped Linux in the background")
      }
      val keep = paths.installed()?.dir
      val stray = paths.base.listFiles().orEmpty().filter {
        (Logic.isSystemDir(it.name) && it.name != keep) || it.name == "home.new" || it.name == "download.part"
      }
      // Renamed first, so a new install cannot collide with a folder still being deleted.
      val doomed = stray.map { old -> File(paths.base, "trash-${old.name}").also { old.renameTo(it) } }
      val all = doomed + paths.base.listFiles().orEmpty().filter { it.name.startsWith("trash-") }
      Thread { all.distinct().forEach { runCatching { Device.delete(it) } } }.start()
    } catch (e: Exception) {
      // Nothing to recover, or not readable yet; state() must still answer.
    }
  }

  /** Kept on disk: the app may be gone before it could note that the person stopped Linux. */
  private fun stopMark(paths: Paths) = File(paths.base, "stopped-by-person")

  /** The notification's Stop. Cancelling an install there says nothing about Linux itself. */
  @Synchronized
  fun noteStopByPerson(context: Context) {
    if (supervisor == null && program == null) return
    runCatching { stopMark(Paths(context)).writeText("1") }
  }

  @Synchronized
  fun state(context: Context): Map<String, Any?> {
    val paths = Paths(context)
    recover(paths)
    val state = Logic.state(paths.installed()?.version, install?.progress, run, failure)
    val byPerson = state["status"] == "stopped" && stopMark(paths).exists()
    return if (byPerson) state + ("byPerson" to true) else state
  }

  fun changed(context: Context) {
    val state = state(context)
    listener?.invoke(state)
  }

  private fun requireSupported(context: Context) {
    if (!Device.supported(context)) throw Failed(Failed.UNSUPPORTED, "this phone or build cannot run Linux")
    recover(Paths(context))
  }

  private fun requireIdle() {
    if (busy() || removing) throw Failed(Failed.BUSY, "stop Linux or finish the current step first")
  }

  /** A short command reads the system folder, so it must not be replaced or removed meanwhile. */
  private fun requireNoCommand() {
    if (commands > 0) throw Failed(Failed.BUSY, "a command is still running")
  }

  private fun startService(context: Context, action: String) {
    context.startForegroundService(Intent(context, LinuxService::class.java).setAction(action))
  }

  fun install(context: Context, source: String, sha256: String, version: String, unpacked: Long, done: (Failed?) -> Unit) {
    synchronized(this) {
      requireSupported(context)
      requireIdle()
      requireNoCommand()
      val hash = Logic.normaliseSha256(sha256) ?: throw Failed(Failed.INVALID, "not a SHA-256")
      if (!Logic.validVersion(version)) throw Failed(Failed.INVALID, "not a version: $version")
      val request = InstallRequest(source, hash, version, unpacked)
      val installer = Installer(context, Paths(context), request, report(context, null))
      begin(context, Install(installer, null, done))
    }
    changed(context)
  }

  /** Adds a pack to the installed image. Linux must be stopped: its files are replaced. */
  fun installPack(context: Context, request: PackRequest, done: (Failed?) -> Unit) {
    synchronized(this) {
      requireSupported(context)
      requireIdle()
      requireNoCommand()
      val paths = Paths(context)
      val installed = paths.installed() ?: throw Failed(Failed.NOT_INSTALLED, "install Linux first")
      val hash = Logic.normaliseSha256(request.sha256) ?: throw Failed(Failed.INVALID, "not a SHA-256")
      if (!Logic.validPackName(request.name)) throw Failed(Failed.INVALID, "not a pack name")
      if (request.version != installed.version) {
        throw Failed(Failed.INVALID, "the pack is for ${request.version}, the image is ${installed.version}")
      }
      val installer =
        PackInstaller(context, paths, installed, request.copy(sha256 = hash), report(context, request.name))
      begin(context, Install(installer, request.name, done))
    }
    changed(context)
  }

  private fun report(context: Context, pack: String?): (Logic.Progress) -> Unit = { progress ->
    synchronized(this) { install?.progress = progress.copy(pack = pack) }
    changed(context)
  }

  private fun begin(context: Context, next: Install) {
    failure = null
    install = next
    try {
      // Under the service, so a long download survives the screen going off.
      startService(context, LinuxService.ACTION_INSTALL)
    } catch (e: Exception) {
      install = null
      throw Failed(Failed.START, "Android did not allow the service to start; open Jarvis and try again")
    }
  }

  fun packs(context: Context): Map<String, String> {
    val paths = Paths(context)
    val installed = paths.installed() ?: return emptyMap()
    return PackFiles(paths.system(installed)).all()
  }

  /** Runs the pending install on the calling (service) thread's behalf. */
  fun runInstall(context: Context, finished: () -> Unit) {
    val current = synchronized(this) {
      install?.takeUnless { it.started }?.also { it.started = true }
    } ?: return
    Thread({
      var error: Failed? = null
      try {
        current.work.install()
      } catch (e: Failed) {
        error = e
      } catch (e: Throwable) {
        error = Failed(Failed.UNPACK, e.message ?: e.javaClass.simpleName)
      }
      synchronized(this) {
        install = null
        // A pack that failed leaves the image as usable as before: the caller says what happened.
        failure = error?.takeIf { it.code != Failed.CANCELLED && current.pack == null }
          ?.let { Logic.Failure("install", it.message ?: it.code) }
      }
      changed(context)
      current.done(error)
      finished()
    }, "phone-linux-install").start()
  }

  @Synchronized
  fun cancelInstall() {
    install?.work?.cancel()
  }

  fun start(context: Context, argv: List<String>, env: Map<String, String>) {
    synchronized(this) {
      requireSupported(context)
      requireIdle()
      val paths = Paths(context)
      if (paths.installed() == null) throw Failed(Failed.NOT_INSTALLED, "install Linux first")
      Logic.startProblem(argv[0], env)?.let { throw Failed(Failed.INVALID, it) }
      failure = null
      stopMark(paths).delete()
      program = Program(argv, env)
      run = Logic.Run.STARTING
      try {
        startService(context, LinuxService.ACTION_RUN)
      } catch (e: Exception) {
        program = null
        run = Logic.Run.IDLE
        throw Failed(Failed.START, "Android did not allow the service to start; open Jarvis and try again")
      }
    }
    changed(context)
  }

  fun runProgram(context: Context, finished: () -> Unit) {
    synchronized(this) {
      val wanted = program ?: return
      if (supervisor != null) return
      val paths = Paths(context)
      // On the main thread, where a full disk would take the app down. Without it a kill by
      // Android only reads as "stopped".
      runCatching { paths.wanted.writeText("1") }
      supervisor = Supervisor(
        context, paths, wanted,
        report = { next ->
          synchronized(this) { run = next }
          changed(context)
        },
        finished = { crashed ->
          synchronized(this) {
            paths.wanted.delete()
            supervisor = null
            program = null
            run = Logic.Run.IDLE
            failure = crashed
          }
          changed(context)
          finished()
        },
      ).also { it.begin() }
    }
  }

  /** Blocks until the program is gone: never call it on the main thread. */
  fun stop(context: Context) {
    val current = synchronized(this) {
      val active = supervisor
      if (active == null) {
        // Asked for, but the service has not begun it yet.
        program = null
        run = Logic.Run.IDLE
        failure = null
      }
      active
    }
    if (current == null) {
      // An install uses the same service, and only cancelInstall() ends it.
      if (!installing()) context.stopService(Intent(context, LinuxService::class.java))
      changed(context)
    } else if (!current.stop()) {
      throw Failed(Failed.STOP, "a process did not end")
    }
  }

  fun remove(context: Context, userData: Boolean) {
    synchronized(this) {
      recover(Paths(context))
      requireIdle()
      requireNoCommand()
      removing = true
    }
    try {
      val paths = Paths(context)
      // The pointer goes first: a removal cut short then reads as "not installed", never as half.
      paths.pointer.delete()
      for (file in paths.base.listFiles().orEmpty()) {
        if (!userData && (file == paths.home || file == paths.data)) continue
        Device.delete(file)
      }
      synchronized(this) { failure = null }
    } finally {
      synchronized(this) { removing = false }
      changed(context)
    }
  }

  /**
   * A short setup command in its own proot, outside the service. `--kill-on-exit` means nothing it
   * leaves in the background survives it.
   */
  fun command(context: Context, command: String, timeoutMs: Long): Map<String, Any?> {
    val paths = Paths(context)
    val installed = synchronized(this) {
      requireSupported(context)
      if (install != null || removing) throw Failed(Failed.BUSY, "finish the current step first")
      paths.installed()?.also { commands++ } ?: throw Failed(Failed.NOT_INSTALLED, "install Linux first")
    }
    try {
      return execute(context, paths, installed, command, timeoutMs)
    } finally {
      synchronized(this) { commands-- }
    }
  }

  fun execute(
    context: Context,
    paths: Paths,
    installed: Logic.Installed,
    command: String,
    timeoutMs: Long,
  ): Map<String, Any?> {
    Device.writeResolvConf(paths.system(installed), Device.currentDns(context))
    val guest = Guest.launch(paths, installed, listOf("/bin/bash", "-c", command), emptyMap())
    val tail = Logic.Tail(64 * 1024)
    val reader = Thread {
      val buffer = ByteArray(8 * 1024)
      try {
        while (true) {
          val n = guest.output.read(buffer)
          if (n < 0) break
          synchronized(tail) { tail.add(buffer, n) }
        }
      } catch (e: Exception) {
        // The stream closed under a killed process.
      }
    }.also { it.start() }
    val limit = timeoutMs.coerceIn(1_000, 30 * 60_000)
    val inTime = guest.process.waitFor(limit, java.util.concurrent.TimeUnit.MILLISECONDS)
    if (!inTime) Device.endTree(guest.pid, politeMs = 2_000)
    reader.join(5_000)
    return synchronized(tail) {
      mapOf(
        "exitCode" to if (inTime) guest.process.exitValue() else -1,
        "output" to tail.text(),
        "truncated" to tail.truncated,
        "timedOut" to !inTime,
      )
    }
  }
}
