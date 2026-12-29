import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { AppleView } from "@jarvis/wire";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Origin } from "../dispatch.js";
import { AppleError } from "./install.js";
import { type AppleChannel, createAppleDevices } from "./service.js";
import { NO_ANSWER, type Run } from "./tools.js";

const here = { kind: "desktop" } as Origin;
const far = { kind: "remote", deviceId: "d", deviceName: "Phone" } as Origin;
const UDID = "00001111-000A11112222333A";
const DAY = 24 * 60 * 60 * 1000;
const START = Date.UTC(2027, 0, 1);
/** The certificate whose key this pretend Mac has. */
const KEY = "AAF4C61DDCC5E8A2DABEDE0F3B482CD9AEA9434D";
const ID = "ABCDE12345.dev.jarvis.mobile.abcde12345";

let home: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "apple-test-"));
  await mkdir(join(home, "Xcode.app/Contents/Developer/usr/bin"), { recursive: true });
  await writeFile(join(home, "Xcode.app/Contents/Developer/usr/bin/xcodebuild"), "");
});
afterEach(() => rm(home, { recursive: true, force: true }));

/** A pretend Xcode with one account and one iPad. */
function setup(over: { mac?: boolean; app?: () => Promise<string> } = {}) {
  const world = {
    now: START,
    plugged: true,
    signedIn: true,
    /** What Xcode says of its first launch. */
    xcode: 0,
    copy: { code: 0, out: "" },
    launch: { code: 0, out: "" },
    /** The iPad's iOS; Xcode has its files once it was asked. */
    ios: {} as Record<string, string>,
    files: Promise.resolve(),
    /** Runs while the service waits. */
    asleep: async () => {},
  };
  const calls: string[][] = [];
  const permission = (
    id: string,
  ) => `<key>DeveloperCertificates</key><array><data>b3RoZXI=</data><data>aGVsbG8=</data>
    </array><key>application-identifier</key><string>${id}</string><key>ExpirationDate</key>
    <date>${new Date(world.now + 7 * DAY).toISOString()}</date><key>ProvisionedDevices</key>
    <array><string>${UDID}</string></array><key>UUID</key><string>u</string>`;
  const run: Run = async (file, args) => {
    calls.push([file, ...args]);
    const ok = { code: 0, out: "" };
    if (args.includes("-checkFirstLaunchStatus")) return { code: world.xcode, out: "" };
    if (args.includes("IDEProvisioningTeamByIdentifier")) {
      const team = { teamID: "ABCDE12345", teamName: "Sam", isFreeProvisioningTeam: true };
      return world.signedIn
        ? { code: 0, out: JSON.stringify({ a: [team] }) }
        : { code: 1, out: "" };
    }
    if (args.includes("processes")) {
      const executable = "file:///private/var/containers/Bundle/Application/1/Jarvis.app/Jarvis";
      const runningProcesses = [{ executable, processIdentifier: 42 }];
      await writeFile(args.at(-1) ?? "", JSON.stringify({ result: { runningProcesses } }));
      return ok;
    }
    if (args.includes("-prepareDeviceSupport")) {
      await world.files;
      return ok;
    }
    if (args[0] === "python3") return { code: 0, out: "jarvis:on" };
    if (args.includes("list")) {
      const device = {
        connectionProperties: { pairingState: "paired", transportType: "wired" },
        deviceProperties: { name: "Sam's iPad", developerModeStatus: "enabled", ...world.ios },
        hardwareProperties: {
          udid: UDID,
          deviceType: "iPad",
          reality: "physical",
          productType: "iPad8,9",
        },
      };
      const result = { devices: world.plugged ? [device] : [] };
      await writeFile(args.at(-1) ?? "", JSON.stringify({ result }));
      return ok;
    }
    if (args[0] === "cms" && args.length === 4) {
      const kept = await readFile(args[3] ?? "", "utf8").catch(() => ID);
      return { code: 0, out: permission(kept) };
    }
    if (args[0] === "find-identity") return { code: 0, out: `1) ${KEY} "Apple Development"` };
    if (args.includes("install")) return world.copy;
    if (args.includes("launch")) return world.launch;
    return ok;
  };
  const remind = vi.fn();
  const service = createAppleDevices({
    mac: over.mac ?? true,
    version: "1.0.0",
    home,
    run,
    xcode: join(home, "Xcode.app"),
    app:
      over.app ??
      (async (work) => {
        await mkdir(join(work, "Jarvis.app/Frameworks/One.framework"), { recursive: true });
        return join(work, "Jarvis.app");
      }),
    write: async (path, text) => {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, text);
    },
    remind,
    now: () => world.now,
    sleep: async () => {
      await world.asleep();
      world.launch = { code: 0, out: "" };
    },
  });
  const call = (channel: AppleChannel, args: unknown[] = [], origin = here) =>
    service.handlers[channel](args, origin);
  const view = () => call("apple:view") as Promise<AppleView>;
  const until = (step: string) =>
    vi.waitFor(async () => expect((await view()).run?.step).toBe(step), { interval: 2 });
  const install = async () => {
    await call("apple:install", [UDID]);
    await until("done");
  };
  const installs = () => calls.filter((c) => c.includes("install")).length;
  return { world, calls, call, view, until, install, installs, service, remind };
}

describe("Xcode's terms", () => {
  it("are asked for when Xcode says so", async () => {
    const { world, view } = setup();
    world.xcode = 69;
    expect((await view()).xcode).toBe("terms");
  });

  it("are not blamed when a busy Mac gives no answer in time", async () => {
    const { world, view } = setup();
    world.xcode = NO_ANSWER;
    const seen = await view();
    expect([seen.xcode, seen.plugged.length, seen.teams.length]).toEqual(["ready", 1, 1]);
  });
});

describe("iPhone and iPad", () => {
  it("answers only this Mac's own window", async () => {
    const { call } = setup();
    await expect(call("apple:view", [], far)).rejects.toThrow("not allowed");
    await expect(call("apple:install", [UDID], far)).rejects.toThrow("not allowed");
    await expect(call("apple:install", ["--all"])).rejects.toThrow("bad device");
  });

  it("runs none of Apple's tools on another computer", async () => {
    const { view, calls, call } = setup({ mac: false });
    expect((await view()).mac).toBe(false);
    await expect(call("apple:open", ["xcode"])).rejects.toThrow("not allowed");
    expect(calls).toEqual([]);
  });

  it("signs the frameworks first, copies the app and keeps Apple's date", async () => {
    const { install, view, calls } = setup();
    await install();
    const signing = calls.filter(([file]) => file === "/usr/bin/codesign");
    // The account's other certificate belongs to another Mac.
    expect(signing.every((c) => c[c.indexOf("--sign") + 1] === KEY)).toBe(true);
    const signed = signing.map((c) => c.at(-1));
    expect(signed.map((path) => path && basename(path))).toEqual(["One.framework", "Jarvis.app"]);
    const [device] = (await view()).devices;
    expect(device).toMatchObject({ udid: UDID, version: "1.0.0", here: true });
    expect(device?.expires).toBe(START + 7 * DAY);
  });

  it("removes Jarvis's own old permission and nobody else's", async () => {
    const folder = join(home, "Library/Developer/Xcode/UserData/Provisioning Profiles");
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "ours.mobileprovision"), ID);
    await writeFile(join(folder, "other.mobileprovision"), "ABCDE12345.com.example.other");
    await setup().install();
    expect(await readdir(folder)).toEqual(["other.mobileprovision"]);
  });

  it("waits for the person to trust the app the first time only", async () => {
    const { world, install, calls } = setup();
    world.launch = { code: 1, out: "has not been explicitly trusted by the user" };
    await install();
    const launches = () => calls.filter((c) => c.includes("launch")).length;
    expect(launches()).toBe(2);
    await install();
    expect(launches()).toBe(2);
  });

  it("asks for the device to be unlocked before the trust", async () => {
    const { world, call, view, until } = setup();
    const locked = { code: 1, out: "because the device was not, or could not be, unlocked" };
    world.launch = locked;
    const seen: (string | undefined)[] = [];
    world.asleep = async () => {
      seen.push((await view()).run?.step);
      world.launch = { code: 0, out: "" };
    };
    await call("apple:install", [UDID]);
    await until("done");
    expect(seen).toEqual(["unlock"]);
  });

  it("says why it stopped, and at which step", async () => {
    const { world, call, view, until } = setup();
    world.copy = { code: 1, out: "error: the device was not, or could not be, unlocked" };
    await call("apple:install", [UDID]);
    await until("stopped");
    expect((await view()).run).toMatchObject({ at: "copy", why: "locked" });
    expect((await view()).devices).toEqual([]);
    world.plugged = false;
    await call("apple:install", [UDID]);
    expect((await view()).run).toMatchObject({ why: "gone" });
  });

  it("passes on that the release has no such app", async () => {
    const app = async () => {
      throw new AppleError("no-app");
    };
    const { call, view, until } = setup({ app });
    await call("apple:install", [UDID]);
    await until("stopped");
    expect((await view()).run).toMatchObject({ at: "app", why: "no-app" });
  });

  it("renews by itself with 3 days left, not before", async () => {
    const { world, install, installs, service, until } = setup();
    await install();
    world.now += 3 * DAY;
    await service.look();
    expect(installs()).toBe(1);
    world.now += 1 * DAY;
    await service.look();
    await vi.waitFor(() => expect(installs()).toBe(2));
    await until("done");
    await service.look();
    expect(installs()).toBe(2);
  });

  it("does not renew by itself when that is switched off", async () => {
    const { world, install, installs, service, call } = setup();
    await install();
    await call("apple:autoRenew", [false]);
    world.now += 6 * DAY;
    await service.look();
    expect(installs()).toBe(1);
  });

  it("switches Linux on for a device set up here, and for no other", async () => {
    const { world, install, calls, call } = setup();
    const attached = () => calls.filter((c) => c[1] === "python3").length;
    expect(await call("apple:wake", [], far)).toBe("not-here");
    expect(attached()).toBe(0);
    await install();
    // Two that ask at once share one try.
    expect(await Promise.all([call("apple:wake", [], far), call("apple:wake", [], far)])).toEqual([
      "on",
      "on",
    ]);
    expect(attached()).toBe(1);
    world.plugged = false;
    expect(await call("apple:wake", [], far)).toBe("not-here");
    expect(await setup({ mac: false }).call("apple:wake", [], far)).toBe("no-mac");
  });

  it("gets Apple's files for the iOS version first, and says so", async () => {
    const { world, install, calls, call, view } = setup();
    const attached = () => calls.filter((c) => c[1] === "python3").length;
    const fetched = () => calls.filter((c) => c.includes("-prepareDeviceSupport")).length;
    let arrive = () => {};
    world.files = new Promise((done) => {
      arrive = done;
    });
    world.ios = { osVersionNumber: "27.2.1", osBuildUpdate: "24B156" };
    await install();
    // While Jarvis is being put there, not when Linux is waiting for it.
    await vi.waitFor(() => expect(fetched()).toBe(1), { interval: 2 });
    expect((await view()).devices[0]?.preparing).toBe(true);
    expect(await call("apple:wake", [], far)).toBe("preparing");
    expect(attached()).toBe(0);
    arrive();
    await vi.waitFor(async () => expect(await call("apple:wake", [], far)).toBe("on"), {
      interval: 2,
    });
    expect((await view()).devices[0]).not.toHaveProperty("preparing");
    // A new iOS version needs its own.
    world.ios = { osVersionNumber: "27.3", osBuildUpdate: "24C64" };
    expect(await call("apple:wake", [], far)).toBe("preparing");
    expect(fetched()).toBe(2);
  });

  it("reminds once, the day before", async () => {
    const { world, install, service, remind } = setup();
    await install();
    world.plugged = false;
    world.now += 5 * DAY;
    await service.look();
    expect(remind).not.toHaveBeenCalled();
    world.now += DAY;
    await service.look();
    await service.look();
    expect(remind.mock.calls).toEqual([["Sam's iPad", 1]]);
  });

  it("tries again only after a while when a renewal by itself fails", async () => {
    const { world, install, installs, service, until } = setup();
    await install();
    world.now += 6 * DAY;
    world.copy = { code: 1, out: "device is locked" };
    await service.look();
    await until("stopped");
    await service.look();
    expect(installs()).toBe(2);
    world.now += 11 * 60_000;
    await service.look();
    await vi.waitFor(() => expect(installs()).toBe(3));
    await until("stopped");
  });
});
