package expo.modules.phonelinux

import android.content.Context
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

data class Program(val argv: List<String>, val env: Map<String, String>)

/** Runs the one long-lived program, restarting it after a crash, until told to stop. */
class Supervisor(
  private val context: Context,
  private val paths: Paths,
  private val program: Program,
  private val report: (Logic.Run) -> Unit,
  private val finished: (Logic.Failure?) -> Unit,
) {
  private val stopRequested = CountDownLatch(1)
  private val done = CountDownLatch(1)
  @Volatile private var guest: Guest? = null

  private val stopping get() = stopRequested.count == 0L

  fun begin() {
    Thread({
      var failure: Logic.Failure? = null
      try {
        failure = loop()
      } catch (e: Exception) {
        failure = Logic.Failure("start", e.message ?: e.javaClass.simpleName)
      } finally {
        // Whatever broke the loop, Linux must not go on with no owner: the next Start would run a
        // second one on the same home. The pid stays only for a process nothing could end.
        val left = guest
        val ended = left == null || runCatching { Device.endTree(left.pid) }.getOrDefault(false)
        if (ended) paths.pid.delete()
        done.countDown()
        finished(failure)
      }
    }, "phone-linux").start()
  }

  /** Ends the program within about 15 seconds. False if something survived SIGKILL. */
  fun stop(): Boolean {
    stopRequested.countDown()
    val ended = guest?.let { Device.endTree(it.pid) } ?: true
    // Long enough for a program that was only just being launched to be ended by the loop itself.
    return done.await(20, TimeUnit.SECONDS) && ended
  }

  private fun loop(): Logic.Failure? {
    val restarts = Logic.Restarts()
    while (!stopping) {
      val installed = paths.installed() ?: throw Failed(Failed.NOT_INSTALLED, "not installed")
      report(Logic.Run.STARTING)
      Device.writeResolvConf(paths.system(installed), Device.currentDns(context))
      val started = System.currentTimeMillis()
      val running = Guest.launch(paths, installed, program.argv, program.env)
      guest = running
      // stop() may have come while proot was starting, and found nothing to end.
      if (stopping) Device.endTree(running.pid)
      Device.startTime(running.pid)?.let { Device.writeAtomically(paths.pid, "${running.pid} $it\n") }
      // "Running" means it is still alive two seconds on. Whether it answers is the caller's test.
      Thread {
        if (!stopRequested.await(2, TimeUnit.SECONDS) && running.process.isAlive && guest === running) {
          report(Logic.Run.RUNNING)
        }
      }.start()
      val lastLine = log(running)
      val code = running.process.waitFor()
      guest = null
      if (stopping) break
      val delay = restarts.next(System.currentTimeMillis() - started)
        ?: return Logic.Failure("crashed", lastLine.ifEmpty { "exit code $code" })
      report(Logic.Run.STARTING)
      stopRequested.await(delay, TimeUnit.MILLISECONDS)
    }
    return null
  }

  /**
   * Copies output to the log, keeping at most two files of 1 MB. Returns the last line. It must go
   * on reading whatever happens to the file: a full disk costs log lines, never Linux.
   */
  private fun log(running: Guest): String {
    paths.logs.mkdirs()
    val file = File(paths.logs, "program.log")
    val last = Logic.LastLine()
    val buffer = ByteArray(16 * 1024)
    var size = file.length()
    var out: FileOutputStream? = null
    try {
      while (true) {
        val n = try {
          running.output.read(buffer)
        } catch (e: Exception) {
          -1
        }
        if (n < 0) break
        last.add(String(buffer, 0, n, Charsets.UTF_8))
        try {
          if (size + n > LOG_LIMIT) {
            out?.close()
            out = null
            file.renameTo(File(paths.logs, "program.log.1"))
            size = 0
          }
          val to = out ?: FileOutputStream(file, size > 0)
          out = to
          to.write(buffer, 0, n)
          size += n
        } catch (e: IOException) {
          // Tried again with the next output.
        }
      }
    } finally {
      runCatching { out?.close() }
    }
    return last.value()
  }

  private companion object {
    const val LOG_LIMIT = 1024L * 1024
  }
}
