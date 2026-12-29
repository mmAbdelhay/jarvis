import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Run } from "./tools.js";
import { needsEveryPage, parseJarvis, WAKE_SCRIPT, wakeLinux } from "./wake.js";

const DEVICE = { udid: "00001111-000A11112222333A", productType: "iPad8,9" };
const APPS = "file:///private/var/containers/Bundle/Application/0-1";
const JARVIS = { executable: `${APPS}/Jarvis.app/Jarvis`, processIdentifier: 42 };
const processes = (...runningProcesses: unknown[]) =>
  JSON.stringify({ result: { runningProcesses } });

function setup(over: { list?: string; listed?: number; out?: string } = {}) {
  const calls: string[][] = [];
  const run: Run = async (file, args) => {
    calls.push([file, ...args]);
    if (args.includes("processes")) {
      writeFileSync(args.at(-1) as string, over.list ?? processes(JARVIS));
      return { code: over.listed ?? 0, out: "" };
    }
    if (args.includes("-P")) return { code: 0, out: "/Xcode/LLDB/Python\n" };
    return { code: 0, out: over.out ?? "noise\njarvis:on\n" };
  };
  const wake = (device = DEVICE) => wakeLinux(run, device, new AbortController().signal);
  return { calls, wake };
}

describe("switching Linux on from the Mac", () => {
  it("attaches to the open Jarvis and says so", async () => {
    const w = setup();
    expect(await w.wake()).toBe("on");
    expect(w.calls.at(-1)?.slice(4)).toEqual(["/Xcode/LLDB/Python", DEVICE.udid, "42", "0"]);
  });

  it("goes through every page where the chip asks for it", async () => {
    const w = setup();
    await w.wake({ ...DEVICE, productType: "iPhone16,1" });
    expect(w.calls.at(-1)?.at(-1)).toBe("1");
    expect(["iPad8,9", "iPad13,18", "iPhone13,2", "iPod9,1", ""].some(needsEveryPage)).toBe(false);
    expect(["iPad14,3", "iPhone14,5", "iPad16,3"].every(needsEveryPage)).toBe(true);
  });

  it("touches nothing when Jarvis is not open or the device is not there", async () => {
    const other = { executable: `${APPS}/Other.app/Other`, processIdentifier: 7 };
    const closed = setup({ list: processes(other, null, { executable: 3 }) });
    expect(await closed.wake()).toBe("closed");
    expect(closed.calls).toHaveLength(1);
    expect(await setup({ listed: 1 }).wake()).toBe("not-here");
    expect(parseJarvis("not json")).toBeUndefined();
  });

  it("calls anything it does not know a failure", async () => {
    expect(await setup({ out: "" }).wake()).toBe("failed");
    expect(await setup({ out: "jarvis:surprise" }).wake()).toBe("failed");
    expect(await setup({ out: "jarvis:not-asked" }).wake()).toBe("not-asked");
  });

  it("asks the question the app asks, in a script that Python reads", () => {
    const code = readFileSync(
      new URL(
        "../../../../apps/mobile/modules/phone-linux/ios/Engine/CodeRegion.c",
        import.meta.url,
      ),
      "utf8",
    );
    expect(code).toContain("brk #0x69");
    expect(WAKE_SCRIPT).toContain('b"\\0"');
    const folder = mkdtempSync(join(tmpdir(), "wake-test-"));
    try {
      const file = join(folder, "wake.py");
      writeFileSync(file, WAKE_SCRIPT);
      const check = "import ast,sys; ast.parse(open(sys.argv[1]).read())";
      try {
        execFileSync("python3", ["-I", "-c", check, file]);
      } catch (error) {
        // A runner without Python has nothing to check it with.
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
