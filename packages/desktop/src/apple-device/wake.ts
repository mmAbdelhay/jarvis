// Switches Linux on in the Jarvis that is open on an iPhone or iPad. iOS lets an app run Linux only
// once a debugger has allowed it for that launch, so this Mac attaches for a moment with Xcode's
// own debugger, answers the one question Jarvis asks (CodeRegion.c in the app) and leaves. Nothing
// is read from the app, and only apps this Mac signed can be attached to at all.
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AppleWake } from "@jarvis/wire";
import type { Run } from "./tools.js";

const ATTACH_MS = 150_000;

/** Run by the Python inside Xcode, which has the debugger as a library. */
export const WAKE_SCRIPT = `import sys, time
library, udid, pid, thorough = sys.argv[1:5]
sys.path.insert(0, library)
import lldb

QUESTION = 0xD4200D20  # brk #0x69
PAGE = 16384

def finish(word):
    print("jarvis:" + word, flush=True)
    sys.exit(0)

lldb.SBDebugger.Initialize()
debugger = lldb.SBDebugger.Create(False)
debugger.SetAsync(True)

def ask(command):
    answer = lldb.SBCommandReturnObject()
    debugger.GetCommandInterpreter().HandleCommand(command, answer)
    return answer

# None of what Jarvis or iOS is made of has to be read for this.
ask("settings set target.memory-module-load-level minimal")
ask("settings set target.preload-symbols false")
ask("settings set symbols.enable-external-lookup false")
ask("settings set symbols.load-on-demand true")
ask("device select " + udid)
answer = ask("device process attach --pid " + pid)
if not answer.Succeeded():
    print((answer.GetError() or "").strip(), flush=True)
    finish("failed")

events = debugger.GetListener()
process = None

def until_stopped(seconds):
    global process
    event = lldb.SBEvent()
    end = time.time() + seconds
    while time.time() < end:
        if not events.WaitForEvent(1, event) or not lldb.SBProcess.EventIsProcessEvent(event):
            continue
        process = lldb.SBProcess.GetProcessFromEvent(event)
        state = lldb.SBProcess.GetStateFromEvent(event)
        if state in (lldb.eStateExited, lldb.eStateCrashed, lldb.eStateDetached):
            finish("closed")
        if state == lldb.eStateStopped and not lldb.SBProcess.GetRestartedFromEvent(event):
            return True
    return False

if not until_stopped(100):
    finish("failed")

word = "not-asked"
end = time.time() + 20
while time.time() < end:
    process.Continue()
    if not until_stopped(max(1, end - time.time())):
        break
    asked = None
    for thread in process:
        error = lldb.SBError()
        frame = thread.GetFrameAtIndex(0)
        if process.ReadUnsignedFromMemory(frame.GetPC(), 4, error) == QUESTION and error.Success():
            asked = frame
    if asked is None:
        continue
    if thorough == "1":
        start, size = (asked.FindRegister(name).GetValueAsUnsigned() for name in ("x0", "x1"))
        for page in range(start, start + size, PAGE):
            process.WriteMemory(page, b"\\0", lldb.SBError())
    asked.SetPC(asked.GetPC() + 4)
    process.Continue()
    time.sleep(1)
    word = "on"
    break
# Without this the app would be closed when the debugger goes.
process.Detach()
time.sleep(0.5)
finish(word)
`;

const object = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};

/** The running Jarvis, by where iOS keeps an installed app's program. */
export function parseJarvis(json: string): number | undefined {
  let read: unknown;
  try {
    read = JSON.parse(json);
  } catch {
    return undefined;
  }
  const list = object(object(read)["result"])["runningProcesses"];
  for (const entry of Array.isArray(list) ? list : []) {
    const { executable, processIdentifier } = object(entry);
    if (typeof executable !== "string" || typeof processIdentifier !== "number") continue;
    if (/\/Bundle\/Application\/[^/]+\/Jarvis\.app\/Jarvis$/.test(executable)) {
      return processIdentifier;
    }
  }
  return undefined;
}

/** From these on (A15, M2) every page has to be allowed one by one, which takes longer. */
export function needsEveryPage(productType: string): boolean {
  const generation = Number(/^(?:iPhone|iPad)(\d+),\d+$/.exec(productType)?.[1] ?? 0);
  return generation >= 14;
}

export async function wakeLinux(
  run: Run,
  device: { udid: string; productType: string },
  signal: AbortSignal,
): Promise<AppleWake> {
  const folder = await mkdtemp(join(tmpdir(), "jarvis-wake-"));
  try {
    const file = join(folder, "processes.json");
    const listed = await run(
      "/usr/bin/xcrun",
      ["devicectl", "device", "info", "processes", "--device", device.udid, "--json-output", file],
      { signal, ms: 30_000 },
    );
    if (listed.code !== 0) return "not-here";
    const pid = parseJarvis(await readFile(file, "utf8"));
    if (pid === undefined) return "closed";
    const library = (
      await run("/usr/bin/xcrun", ["lldb", "-P"], { signal, ms: 20_000 })
    ).out.trim();
    const script = join(folder, "wake.py");
    await writeFile(script, WAKE_SCRIPT);
    const thorough = needsEveryPage(device.productType) ? "1" : "0";
    const { out } = await run(
      "/usr/bin/xcrun",
      ["python3", "-I", script, library, device.udid, String(pid), thorough],
      { signal, ms: ATTACH_MS },
    );
    const word = /^jarvis:([a-z-]+)$/m.exec(out)?.[1];
    return word === "on" || word === "closed" || word === "not-asked" ? word : "failed";
  } catch {
    return "failed";
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
