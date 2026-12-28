package expo.modules.phonelinux

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LogicTest {
  @Test fun pointerNamesOnlyASystemFolder() {
    val installed = Logic.Installed("sys-12", "1.2.0")
    assertEquals(installed, Logic.parsePointer(Logic.pointerText(installed)))
    assertNull(Logic.parsePointer("../home\n1\n"))
    assertNull(Logic.parsePointer("sys-12"))
  }

  @Test fun spaceCountsTheCopyOnlyWhenOneIsMade() {
    assertEquals(350 + Logic.SPACE_MARGIN, Logic.requiredBytes(100, 0, false))
    assertEquals(450 + Logic.SPACE_MARGIN, Logic.requiredBytes(100, 0, true))
    assertEquals(900 + Logic.SPACE_MARGIN, Logic.requiredBytes(100, 900, false))
  }

  @Test fun resolvConfSkipsScopedAddressesAndFallsBack() {
    assertEquals("nameserver 10.0.0.1\n", Logic.resolvConf(listOf("fe80::1%wlan0", "10.0.0.1", "10.0.0.1")))
    assertEquals("nameserver 1.1.1.1\nnameserver 8.8.8.8\n", Logic.resolvConf(emptyList()))
  }

  @Test fun onlyAPlainZoneNameReachesLinux() {
    for (id in listOf("Africa/Cairo", "UTC", "America/Argentina/Buenos_Aires", "Etc/GMT+2")) {
      assertEquals(mapOf("TZ" to id), Logic.zoneEnv(id))
    }
    for (id in listOf("", "GMT+02:00", "../etc/passwd", "/etc/x", "a b", ":UTC", "Africa/Cairo\n")) {
      assertTrue(Logic.zoneEnv(id).isEmpty())
    }
  }

  @Test fun guestEnvironmentStartsClean() {
    val command = Logic.guestCommand(listOf("node", "x.js"), mapOf("HOME" to "/root/other", "A" to "b c"))
    assertEquals(listOf("/usr/bin/env", "-i", "HOME=/root/other"), command.take(3))
    assertEquals(listOf("A=b c", "node", "x.js"), command.takeLast(3))
    assertNull(Logic.startProblem("node", mapOf("A_1" to "")))
    assertTrue(Logic.startProblem("A=b", emptyMap()) != null)
    assertTrue(Logic.startProblem("node", mapOf("A=B" to "")) != null)
  }

  @Test fun prootBindsTheFoldersThatOutliveAnImage() {
    val command = Logic.prootCommand("p", "/r", "/h", "/d", listOf("true"))
    assertTrue(command.containsAll(listOf("/h:/root", "/d:/var/lib/jarvis", "--kill-on-exit")))
    assertTrue("--sysvipc" !in command)
    assertEquals("true", command.last())
  }

  @Test fun treeFollowsParentsAndTracer() {
    fun p(pid: Int, parent: Int, tracer: Int, zombie: Boolean = false) = Logic.Proc(pid, parent, tracer, 1, zombie)
    val all = listOf(p(10, 1, 0), p(11, 10, 10), p(12, 1, 10), p(13, 12, 0), p(14, 1, 0), p(15, 10, 0, true))
    assertEquals(listOf(10, 11, 12, 13), Logic.tree(all, 10).map { it.pid }.sorted())
    assertEquals(emptyList<Logic.Proc>(), Logic.tree(all, 99))
  }

  @Test fun statIsReadPastAnAwkwardName() {
    val stat = "42 (a) b) S 7 " + "0 ".repeat(17) + "900 0"
    assertEquals(Logic.Proc(42, 7, 3, 900, false), Logic.parseStat(42, stat, 3))
    assertEquals(3, Logic.parseTracer("Name:\tx\nTracerPid:\t3\n"))
  }

  @Test fun restartsBackOffThenGiveUp() {
    val restarts = Logic.Restarts()
    assertEquals(listOf(1_000L, 4_000L, 15_000L, null), List(4) { restarts.next(10) })
    assertEquals(1_000L, restarts.next(61_000))
  }

  @Test fun outputIsBounded() {
    val line = Logic.LastLine(max = 5)
    line.add("first\nsecond li")
    line.add("ne\n\n")
    assertEquals("secon", line.value())
    val tail = Logic.Tail(4)
    tail.add("abc".toByteArray(), 3)
    tail.add("defxx".toByteArray(), 3)
    assertEquals("cdef", tail.text())
    assertTrue(tail.truncated)
  }

  @Test fun stateIsOneOfThePlansStates() {
    fun status(version: String?, progress: Logic.Progress? = null, run: Logic.Run = Logic.Run.IDLE, failure: Logic.Failure? = null) =
      Logic.state(version, progress, run, failure)["status"]
    val failure = Logic.Failure("crashed", "boom")
    assertEquals("not-installed", status(null))
    assertEquals("stopped", status("1"))
    assertEquals("installing", status("1", Logic.Progress("verify", 1, 2), failure = failure))
    assertEquals("starting", status("1", run = Logic.Run.STARTING))
    assertEquals("running", status("1", run = Logic.Run.RUNNING))
    assertEquals("failed", status(null, failure = failure))
  }
}
