package expo.modules.phonelinux

/** Every decision that needs no device, so the JVM tests can reach it. Pure: no Android classes. */
object Logic {
  const val MIN_SDK = 29
  const val SPACE_MARGIN = 256L * 1024 * 1024

  /** `home` is what survives an image update; these are the guest paths it and `data` appear at. */
  const val GUEST_HOME = "/root"
  const val GUEST_DATA = "/var/lib/jarvis"

  private val VERSION = Regex("^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$")
  private val SHA256 = Regex("^[0-9a-f]{64}$")
  private val SYSTEM_DIR = Regex("^sys-[0-9]+$")
  private val ENV_NAME = Regex("^[A-Za-z_][A-Za-z0-9_]*$")

  fun validVersion(version: String) = VERSION.matches(version)

  fun normaliseSha256(hash: String): String? = hash.trim().lowercase().takeIf { SHA256.matches(it) }

  data class Installed(val dir: String, val version: String)

  /** The pointer file is the one thing that says which system folder is live. */
  fun parsePointer(text: String): Installed? {
    val lines = text.split('\n')
    if (lines.size < 2) return null
    val dir = lines[0]
    val version = lines[1]
    return if (SYSTEM_DIR.matches(dir) && validVersion(version)) Installed(dir, version) else null
  }

  fun pointerText(installed: Installed) = "${installed.dir}\n${installed.version}\n"

  fun isSystemDir(name: String) = SYSTEM_DIR.matches(name)

  /**
   * Room needed before anything is written. Without a stated unpacked size, 3.5 times the gzip
   * size is assumed. The old system stays until the switch, so it is already counted as used.
   */
  fun requiredBytes(archive: Long, unpacked: Long, copyArchive: Boolean): Long {
    val tree = if (unpacked > 0) unpacked else archive * 7 / 2
    return tree + (if (copyArchive) archive else 0) + SPACE_MARGIN
  }

  /** glibc reads at most three servers. Scoped link-local addresses (fe80::1%wlan0) are unusable. */
  fun resolvConf(servers: List<String>): String {
    val usable = servers.map { it.trim() }.filter { it.isNotEmpty() && '%' !in it }.distinct().take(3)
    return (usable.ifEmpty { listOf("1.1.1.1", "8.8.8.8") }).joinToString("") { "nameserver $it\n" }
  }

  /** Why a program cannot be started, or null. `env` would read a program with `=` as a variable. */
  fun startProblem(program: String, env: Map<String, String>): String? = when {
    program.isEmpty() || '=' in program || program.startsWith("-") -> "not a program name: $program"
    env.keys.any { !ENV_NAME.matches(it) } -> "not an environment variable name"
    else -> null
  }

  private val ZONE = Regex("[A-Za-z][A-Za-z0-9_+-]*(/[A-Za-z0-9_+-]+){0,2}")

  /** The phone's time zone for Linux, or nothing when its name is not a plain zone name (an
   *  offset such as "GMT+02:00" would be read by Linux with its sign reversed). */
  fun zoneEnv(id: String): Map<String, String> =
    if (ZONE.matches(id)) mapOf("TZ" to id) else emptyMap()

  /** `env -i`, so nothing of the Android process (or of proot's own settings) reaches the guest. */
  fun guestCommand(program: List<String>, env: Map<String, String>): List<String> {
    val merged = linkedMapOf(
      "HOME" to GUEST_HOME,
      "TERM" to "xterm-256color",
      "PATH" to "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
      "LANG" to "C.UTF-8",
      "TMPDIR" to "/tmp",
    )
    merged.putAll(env)
    return listOf("/usr/bin/env", "-i") + merged.map { "${it.key}=${it.value}" } + program
  }

  /**
   * The command line measured on the phone (Phase 0), plus the two folders that outlive an image.
   * No `--sysvipc`: its helper spins at full CPU and hangs Postgres.
   */
  fun prootCommand(proot: String, root: String, home: String, data: String, guest: List<String>): List<String> =
    listOf(
      proot, "--kill-on-exit", "--link2symlink", "-0", "-r", root,
      "-b", "/dev", "-b", "/proc", "-b", "/sys",
      "-b", "$home:$GUEST_HOME", "-b", "$data:$GUEST_DATA",
      "-w", GUEST_HOME,
    ) + guest

  data class Proc(val pid: Int, val parent: Int, val tracer: Int, val started: Long, val zombie: Boolean)

  /** `/proc/<pid>/stat`. The name field may hold spaces and brackets, so read after the last one. */
  fun parseStat(pid: Int, stat: String, tracer: Int): Proc? {
    val fields = stat.substringAfterLast(')').trim().split(' ')
    if (fields.size < 20) return null
    val parent = fields[1].toIntOrNull() ?: return null
    val started = fields[19].toLongOrNull() ?: return null
    return Proc(pid, parent, tracer, started, fields[0] == "Z")
  }

  fun parseTracer(status: String): Int =
    status.lineSequence().firstOrNull { it.startsWith("TracerPid:") }
      ?.substringAfter(':')?.trim()?.toIntOrNull() ?: 0

  /**
   * The root and everything it started. A guest program that daemonises loses its parent but stays
   * traced by proot, so both links are followed.
   */
  fun tree(all: List<Proc>, root: Int): List<Proc> {
    val found = LinkedHashMap<Int, Proc>()
    all.firstOrNull { it.pid == root }?.let { found[root] = it }
    var grew = found.isNotEmpty()
    while (grew) {
      grew = false
      for (p in all) {
        if (p.pid !in found && (p.parent in found || p.tracer in found)) {
          found[p.pid] = p
          grew = true
        }
      }
    }
    return found.values.filter { !it.zombie }
  }

  /**
   * How long to wait before restarting a crashed program. A run that lasted a minute was healthy,
   * so its crash starts the count again; otherwise the fourth crash in a row gives up.
   */
  class Restarts(private val delays: List<Long> = listOf(1_000, 4_000, 15_000), private val healthyMs: Long = 60_000) {
    private var used = 0

    fun next(ranMs: Long): Long? {
      if (ranMs >= healthyMs) used = 0
      return delays.getOrNull(used)?.also { used++ }
    }
  }

  /** The last non-blank line of a byte stream, kept without holding the stream. */
  class LastLine(private val max: Int = 400) {
    private val current = StringBuilder()
    private var finished = ""

    fun add(chunk: String) {
      for (c in chunk) {
        if (c == '\n' || c == '\r') {
          if (current.isNotBlank()) finished = current.toString()
          current.setLength(0)
        } else if (current.length < max) {
          current.append(c)
        }
      }
    }

    fun value(): String = (if (current.isNotBlank()) current.toString() else finished).trim()
  }

  /** The newest `limit` bytes of a stream: a command's error is at its end. */
  class Tail(private val limit: Int) {
    private var bytes = ByteArray(0)
    var truncated = false
      private set

    fun add(chunk: ByteArray, length: Int) {
      val joined = bytes + chunk.copyOf(length)
      if (joined.size > limit) truncated = true
      bytes = if (joined.size > limit) joined.copyOfRange(joined.size - limit, joined.size) else joined
    }

    fun text(): String = String(bytes, Charsets.UTF_8)
  }

  private val PACK_NAME = Regex("^[a-z0-9-]{1,32}$")

  fun validPackName(name: String) = PACK_NAME.matches(name)

  private fun jsonText(json: String?, key: String): String? =
    json?.let { Regex("\"$key\"\\s*:\\s*\"([^\"]*)\"").find(it)?.groupValues?.get(1) }

  /**
   * "installed" only for a pack whose files are all there (no marker), whose entries were merged at
   * the version on disk, and which was built against this image's packages. Null: not there at all.
   */
  fun packStatus(partial: Boolean, pack: String?, applied: String?, base: String?): String? {
    if (partial) return "broken"
    if (pack == null) return null
    val version = jsonText(pack, "version")
    val built = jsonText(pack, "baseId")
    val whole = version != null && applied == version && built != null && built == jsonText(base, "baseId")
    return if (whole) "installed" else "broken"
  }

  /** `pack` names what is being added to the image; null when the image itself is installing. */
  data class Progress(val phase: String, val done: Long, val total: Long, val pack: String? = null)

  enum class Run { IDLE, STARTING, RUNNING }

  data class Failure(val code: String, val reason: String)

  /** The one place the reported state is decided. An install in progress outranks everything. */
  fun state(version: String?, progress: Progress?, run: Run, failure: Failure?): Map<String, Any?> = when {
    progress != null -> mapOf(
      "status" to "installing",
      "phase" to progress.phase,
      "done" to progress.done,
      "total" to progress.total,
      "version" to version,
      "pack" to progress.pack,
    )
    run == Run.STARTING -> mapOf("status" to "starting", "version" to version)
    run == Run.RUNNING -> mapOf("status" to "running", "version" to version)
    failure != null -> mapOf(
      "status" to "failed", "code" to failure.code, "reason" to failure.reason, "version" to version,
    )
    version == null -> mapOf("status" to "not-installed")
    else -> mapOf("status" to "stopped", "version" to version)
  }
}
