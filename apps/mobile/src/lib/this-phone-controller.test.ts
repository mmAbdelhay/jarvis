import type { AuthTokens } from "@jarvis/wire";
import { describe, expect, it, vi } from "vitest";
import type { PhoneLinux, PhoneLinuxState, RunResult } from "../phone-linux/phone-linux";
import type { UnlockOutcome } from "./auth-session";
import { FakeKeychain } from "./fake-machines";
import type { PairingRecord } from "./pairing-record";
import {
  IMAGE_KEY,
  PASSWORD_KEY,
  type ThisPhoneDeps,
  createThisPhoneController,
} from "./this-phone-controller";

const image = { source: "file:///cache/image.tar.gz", sha256: "a".repeat(64), version: "1" };
const PASSWORD = "generated-password-0123456789";
const record: PairingRecord = {
  deviceId: "d".repeat(32),
  host: "127.0.0.1",
  port: 7727,
  fingerprint: "f".repeat(64),
  pairedAt: 1,
};
const tokens: AuthTokens = { accessToken: "x", refreshToken: "y", accessExpiresAt: 1 };

function json(body: object): RunResult {
  return { exitCode: 0, output: `${JSON.stringify(body)}\n`, truncated: false, timedOut: false };
}

function world(over: { paired?: boolean; installed?: boolean } = {}) {
  const calls: string[] = [];
  const sources: string[] = [];
  let time = 0;
  let state: PhoneLinuxState =
    over.installed === true ? { status: "stopped", version: "1" } : { status: "not-installed" };
  const listeners = new Set<(s: PhoneLinuxState) => void>();
  const set = (next: PhoneLinuxState) => {
    state = next;
    for (const listener of listeners) listener(next);
  };
  const answers = {
    // A home that is there already keeps its password.
    setup: (): RunResult => json({ ok: true, password: over.paired === true ? "kept" : "set" }),
    pair: (): RunResult => json({ ok: true, link: "jarvis://pair?link" }),
    passcode: true,
    authenticate: true,
    installError: undefined as Error | undefined,
    login: tokens as AuthTokens | "refused" | "failed",
    packError: undefined as Error | undefined,
    /** How many times Linux's files are still in use by a short command. */
    busyFor: 0,
    startError: undefined as Error | undefined,
    downloadError: undefined as Error | undefined,
    downloaded: "a".repeat(64),
    free: 10e9,
    /** Until cancelled. */
    downloadHangs: false,
    stoppedMeanwhile: false,
    /** iPhone and iPad: allowed after this many waits. */
    asleepFor: 0,
    ownerPassed: false,
    computer: "on" as Awaited<ReturnType<ThisPhoneDeps["askComputer"]>>,
    /** Answers before that one. */
    first: [] as Awaited<ReturnType<ThisPhoneDeps["askComputer"]>>[],
    /** The computer never answers. */
    computerHangs: false,
  };
  const refuseWhileBusy = () => {
    if (answers.busyFor <= 0) return;
    answers.busyFor -= 1;
    throw Object.assign(new Error("a command is still running"), { code: "ERR_PHONE_LINUX_BUSY" });
  };
  let packs = { installed: [] as string[], broken: [] as string[] };
  const linux: PhoneLinux = {
    supported: true,
    awake: () => answers.asleepFor <= 0,
    async wake(timeoutMs) {
      calls.push("wake");
      time += timeoutMs;
      // Not before the computer's answer, unless the test says it hangs.
      await new Promise((done) => setTimeout(done, 0));
      answers.asleepFor -= 1;
      return answers.asleepFor <= 0;
    },
    state: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async install(request) {
      refuseWhileBusy();
      calls.push(`install ${request.version}`);
      if (answers.installError !== undefined) throw answers.installError;
      // A new image has none of the old one's packs.
      packs = { installed: [], broken: [] };
      set({ status: "stopped", version: request.version });
    },
    async installPack(request) {
      refuseWhileBusy();
      sources.push(request.source);
      calls.push(`pack ${request.name} ${request.applyCommand}`);
      if (answers.packError !== undefined) {
        packs = { installed: [], broken: [request.name] };
        throw answers.packError;
      }
      packs = { installed: [...packs.installed, request.name], broken: [] };
    },
    packs: () => packs,
    cancelInstall: () => {},
    async start(program, args = []) {
      calls.push(`start ${program} ${args.join(" ")}`);
      if (answers.startError !== undefined) throw answers.startError;
      set({ status: "running", version: "1" });
    },
    async stop() {
      calls.push("stop");
      set({ status: "stopped", version: "1" });
    },
    async run(command) {
      if (command.includes("setup")) {
        calls.push("setup");
        return answers.setup();
      }
      if (command.includes(" pair ")) {
        calls.push("pair-command");
        return answers.pair();
      }
      calls.push(command);
      return json({ ok: true, services: [] });
    },
    async remove(options) {
      refuseWhileBusy();
      calls.push(`remove userData=${options?.userData === true}`);
      set({ status: "not-installed" });
    },
  };
  const secrets = new FakeKeychain();
  let held: PairingRecord | undefined = over.paired === true ? record : undefined;
  const logs: string[] = [];
  const deps: ThisPhoneDeps = {
    linux,
    secrets,
    deviceAuth: {
      hasPasscode: async () => answers.passcode,
      authenticate: async () => {
        calls.push("device-check");
        return answers.authenticate;
      },
    },
    newPassword: () => PASSWORD,
    machine: {
      held: async () => held,
      retry: () => calls.push("retry"),
      async add(added, _credential, got) {
        calls.push(`add tokens=${got === tokens}`);
        held = added;
      },
      async forget(cause) {
        calls.push(`forget ${cause}`);
        held = undefined;
        return true;
      },
    },
    pair: async (link) => {
      calls.push(`pair ${link}`);
      return { ok: true, record, credential: { deviceId: record.deviceId, token: "t" } };
    },
    login: async (_record, _credential, password) => {
      calls.push(`login ${password === PASSWORD}`);
      return answers.login;
    },
    probe: async () => true,
    now: () => time,
    sleep: async (ms) => {
      time += ms;
    },
    log: (line) => logs.push(line),
    discard: async (source) => {
      calls.push(`discard ${source}`);
    },
    free: () => answers.free,
    askComputer: (ownerPassed) => {
      calls.push("ask-computer");
      if (answers.ownerPassed) ownerPassed();
      return answers.computerHangs
        ? new Promise(() => {})
        : Promise.resolve(answers.first.shift() ?? answers.computer);
    },
    async download(name, _source, onProgress, signal) {
      calls.push(`download ${name} ${state.status}`);
      onProgress(1e6, 100e6);
      if (answers.stoppedMeanwhile) set({ status: "stopped", version: "1" });
      if (answers.downloadHangs) {
        await new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(new Error("aborted")));
        });
      }
      if (signal.aborted) throw new Error("aborted");
      if (answers.downloadError !== undefined) throw answers.downloadError;
      return { file: `file:///cache/${name}.part`, sha256: answers.downloaded };
    },
  };
  const controller = createThisPhoneController(deps);
  return { controller, deps, calls, sources, secrets, answers, logs, set, linux };
}

describe("an iPad's Linux, which a computer has to allow", () => {
  it("asks once, before anything is done to it, and goes on by itself", async () => {
    const w = world();
    w.answers.asleepFor = 2;
    const busy: (string | undefined)[] = [];
    w.controller.subscribe((next) => {
      if (busy.at(-1) !== next.busy) busy.push(next.busy);
    });
    expect(await w.controller.setUp(image)).toBe(true);
    expect(w.calls.slice(0, 4)).toEqual(["ask-computer", "wake", "wake", "install 1"]);
    expect(w.calls.filter((call) => call === "ask-computer")).toHaveLength(1);
    expect(busy).toContain("waking");
  });

  it("goes on when the computer did it without being asked", async () => {
    const w = world({ paired: true });
    w.set({ status: "stopped", version: "1", saved: true });
    w.answers.asleepFor = 3;
    w.answers.computerHangs = true;
    expect(await w.controller.start()).toBe(true);
    expect(w.controller.isRunning()).toBe(true);
  });

  it.each(["no-computer", "no-mac", "not-here"] as const)("says why not: %s", async (why) => {
    const w = world({ paired: true });
    w.set({ status: "stopped", version: "1", saved: true });
    w.answers.asleepFor = 99;
    w.answers.computer = why;
    expect(await w.controller.start()).toBe(false);
    expect(w.controller.get()).toMatchObject({
      busy: undefined,
      failure: { key: `thisPhone.fail.wake.${why}` },
      linux: { status: "stopped", saved: true },
    });
    w.answers.asleepFor = 1;
    expect(await w.controller.retry()).toBe(true);
  });

  it("waits while the Mac copies the system files, and asks again by itself", async () => {
    const w = world({ paired: true });
    w.set({ status: "stopped", version: "1", saved: true });
    w.answers.first = ["preparing", "preparing"];
    // Asked at once, after 10 s and after 20 s.
    w.answers.asleepFor = 22;
    const busy: (string | undefined)[] = [];
    w.controller.subscribe((next) => busy.push(next.busy));
    expect(await w.controller.start()).toBe(true);
    expect(busy).toContain("preparing");
    expect(w.calls.filter((call) => call === "ask-computer")).toHaveLength(3);
  });

  it("asks the Mac again when one try did not work, and gives up after three", async () => {
    const w = world({ paired: true });
    w.set({ status: "stopped", version: "1", saved: true });
    w.answers.first = ["not-asked", "on"];
    w.answers.asleepFor = 6;
    expect(await w.controller.start()).toBe(true);
    expect(w.calls.filter((call) => call === "ask-computer")).toHaveLength(3);

    const never = world({ paired: true });
    never.set({ status: "stopped", version: "1", saved: true });
    never.answers.asleepFor = 99;
    never.answers.computer = "failed";
    expect(await never.controller.start()).toBe(false);
    expect(never.calls.filter((call) => call === "ask-computer")).toHaveLength(3);
    expect(never.controller.get().failure).toMatchObject({ key: "thisPhone.fail.wake" });
  });

  it("goes on by itself once the person has unlocked the computer's screen", async () => {
    const w = world({ paired: true });
    w.set({ status: "stopped", version: "1", saved: true });
    w.answers.first = ["locked"];
    w.answers.asleepFor = 12;
    expect(await w.controller.start()).toBe(true);
    expect(w.calls.filter((call) => call === "ask-computer")).toHaveLength(2);
  });

  it("says why when the Mac goes away while it prepares", async () => {
    const w = world({ paired: true });
    w.set({ status: "stopped", version: "1", saved: true });
    w.answers.first = ["preparing"];
    w.answers.computer = "not-here";
    w.answers.asleepFor = 9_999;
    expect(await w.controller.start()).toBe(false);
    expect(w.controller.get().failure?.key).toBe("thisPhone.fail.wake.not-here");
  });

  it("gives up on a computer that never answers", async () => {
    const w = world({ paired: true });
    w.set({ status: "stopped", version: "1" });
    w.answers.asleepFor = 9_999;
    w.answers.computerHangs = true;
    expect(await w.controller.start()).toBe(false);
    expect(w.controller.get().failure?.key).toBe("thisPhone.fail.wake");
  });

  it("is never asked for on a phone that runs Linux by itself", async () => {
    const w = world();
    await w.controller.setUp(image);
    expect(w.calls).not.toContain("ask-computer");
  });
});

describe("a short command still using Linux's files", () => {
  it("is waited for before an install, a pack and a removal", async () => {
    const w = world();
    w.answers.busyFor = 3;
    expect(await w.controller.setUp(image)).toBe(true);
    w.answers.busyFor = 3;
    expect(await w.controller.addPack("go", { ...image, version: "1" })).toBe(true);
    w.answers.busyFor = 3;
    expect(await w.controller.remove({ deleteWork: false })).toBe(true);
    expect(w.answers.busyFor).toBe(0);
  });

  it("is not waited for without end", async () => {
    const w = world();
    w.answers.busyFor = Number.POSITIVE_INFINITY;
    expect(await w.controller.setUp(image)).toBe(false);
    expect(w.controller.get().failure).toMatchObject({ key: "thisPhone.fail.install" });
  });
});

describe("from nothing to a connected machine", () => {
  it("installs, configures, starts, pairs and signs in, in that order", async () => {
    const w = world();
    expect(await w.controller.setUp(image)).toBe(true);
    expect(w.calls).toEqual([
      "install 1",
      "discard file:///cache/image.tar.gz",
      "setup",
      "start jarvis-phone run",
      "pair-command",
      "pair jarvis://pair?link",
      "login true",
      "add tokens=true",
    ]);
    expect(w.secrets.values.get(PASSWORD_KEY)).toBe(PASSWORD);
    expect(w.controller.get()).toMatchObject({ paired: true, busy: undefined, failure: undefined });
  });

  it("keeps the image and the password before using them, so a killed app can go on", async () => {
    const w = world();
    w.answers.setup = () => json({ ok: false, error: "failed", message: "no" });
    expect(await w.controller.setUp(image)).toBe(false);
    expect(w.secrets.values.get(PASSWORD_KEY)).toBe(PASSWORD);
    expect(JSON.parse(w.secrets.values.get(IMAGE_KEY) ?? "{}").image).toEqual(image);
    expect(w.controller.get().failure).toMatchObject({
      key: "thisPhone.fail.setup",
      detail: "no",
    });

    w.answers.setup = () => json({ ok: true, password: "set" });
    w.calls.length = 0;
    expect(await w.controller.retry()).toBe(true);
    // Installed already: no second install. A password existed: the phone's lock is asked first.
    expect(w.calls.slice(0, 2)).toEqual(["device-check", "setup"]);
  });

  it("goes on from what another process start left, with no image given", async () => {
    const w = world();
    w.answers.installError = new Error("cut short");
    await w.controller.setUp(image);
    expect(w.controller.get().failure?.key).toBe("thisPhone.fail.install");
    const again = createThisPhoneController(w.deps);
    w.answers.installError = undefined;
    await again.load();
    expect(await again.setUp()).toBe(true);
  });

  it("needs a screen lock before anything is done", async () => {
    const w = world();
    w.answers.passcode = false;
    expect(await w.controller.setUp(image)).toBe(false);
    expect(w.controller.get().failure?.key).toBe("thisPhone.fail.lock");
    expect(w.calls).toEqual([]);
  });

  it("pairs again when the app was deleted and installed again, which keeps its keys on iOS", async () => {
    const w = world({ paired: true });
    w.secrets.values.set(PASSWORD_KEY, PASSWORD);
    w.answers.setup = () => json({ ok: true, password: "set" });
    expect(await w.controller.setUp(image)).toBe(true);
    expect(w.calls.slice(3)).toEqual([
      "setup",
      "forget refused",
      "start jarvis-phone run",
      "pair-command",
      "pair jarvis://pair?link",
      "login true",
      "add tokens=true",
    ]);
    expect(w.controller.get().paired).toBe(true);
  });

  it("does not take over a home whose password it does not hold", async () => {
    const w = world();
    w.answers.setup = () => json({ ok: true, password: "kept" });
    expect(await w.controller.setUp(image)).toBe(false);
    expect(w.controller.get().failure?.key).toBe("thisPhone.fail.unknownPassword");
    expect(w.secrets.values.has(PASSWORD_KEY)).toBe(false);
  });

  it("asks again while the daemon is still coming up", async () => {
    const w = world();
    let asked = 0;
    w.answers.pair = () =>
      ++asked < 3
        ? json({ ok: false, error: "not-running", message: "not running" })
        : json({ ok: true, link: "jarvis://pair?late" });
    expect(await w.controller.setUp(image)).toBe(true);
    expect(asked).toBe(3);
  });

  it("gives up with the daemon's own words after a while", async () => {
    const w = world();
    w.answers.pair = () => json({ ok: false, error: "not-running", message: "not running" });
    expect(await w.controller.setUp(image)).toBe(false);
    expect(w.controller.get().failure).toMatchObject({
      key: "thisPhone.fail.pair",
      detail: "not running",
    });
  });

  it("keeps secrets out of failures and logs", async () => {
    const w = world();
    w.answers.login = "failed";
    await w.controller.setUp(image);
    const shown = JSON.stringify([w.controller.get(), w.logs]);
    expect(shown).not.toContain(PASSWORD);
    expect(shown).not.toContain("jarvis://");
    expect(w.controller.get().failure?.key).toBe("thisPhone.fail.signIn");
  });

  it("says nothing of a cancelled install", async () => {
    const w = world();
    w.answers.installError = Object.assign(new Error("cancelled"), {
      code: "ERR_PHONE_LINUX_CANCELLED",
    });
    expect(await w.controller.setUp(image)).toBe(false);
    expect(w.controller.get().failure).toBeUndefined();
  });

  it("runs one step at a time", async () => {
    const w = world();
    const first = w.controller.setUp(image);
    expect(await w.controller.setUp(image)).toBe(false);
    expect(await first).toBe(true);
    expect(w.calls.filter((c) => c.startsWith("install"))).toHaveLength(1);
  });
});

describe("start, stop and update", () => {
  it("starts a paired phone without pairing again, and remembers it was wanted", async () => {
    const w = world({ paired: true, installed: true });
    expect(await w.controller.start()).toBe(true);
    expect(w.calls).toEqual(["start jarvis-phone run", "retry"]);
    expect(w.controller.get().keepRunning).toBe(true);
    await w.controller.stop();
    expect(w.controller.get().keepRunning).toBe(false);
  });

  it("starts again by itself only what the user left running, once per process", async () => {
    const w = world({ paired: true, installed: true });
    await w.controller.start();
    w.set({ status: "failed", code: "killed", reason: "", version: "1" });
    const next = createThisPhoneController(w.deps);
    w.calls.length = 0;
    await next.resumeOnOpen();
    expect(w.calls).toEqual(["start jarvis-phone run", "retry"]);
    w.set({ status: "stopped", version: "1" });
    await next.resumeOnOpen();
    expect(w.calls).toHaveLength(2);
  });

  it("leaves a stopped one stopped", async () => {
    const w = world({ paired: true, installed: true });
    await w.controller.resumeOnOpen();
    expect(w.calls).toEqual([]);
  });

  it("leaves one the person stopped from the notification stopped, and forgets it was wanted", async () => {
    const w = world({ paired: true, installed: true });
    await w.controller.start();
    w.set({ status: "stopped", version: "1", byPerson: true });
    const next = createThisPhoneController(w.deps);
    w.calls.length = 0;
    await next.resumeOnOpen();
    expect(w.calls).toEqual([]);
    expect(next.get().keepRunning).toBe(false);
    // Said once and kept: the native record may be gone by the next start of the app.
    w.set({ status: "stopped", version: "1" });
    await createThisPhoneController(w.deps).resumeOnOpen();
    expect(w.calls).toEqual([]);
    expect(await next.start()).toBe(true);
    expect(next.get().keepRunning).toBe(true);
  });

  it("updates the image behind the phone's lock, and configures again", async () => {
    const w = world({ paired: true, installed: true });
    w.secrets.values.set(PASSWORD_KEY, PASSWORD);
    w.linux.start("x");
    w.calls.length = 0;
    expect(await w.controller.update({ ...image, version: "2" })).toBe(true);
    expect(w.calls).toEqual([
      "device-check",
      "stop",
      "install 2",
      "discard file:///cache/image.tar.gz",
      "setup",
      "start jarvis-phone run",
      "retry",
    ]);
  });

  it("installs from the test build's link with no one there to unlock", async () => {
    const w = world({ paired: true, installed: true });
    w.secrets.values.set(PASSWORD_KEY, PASSWORD);
    w.answers.authenticate = false;
    const how = { unattended: true };
    expect(await w.controller.setUp({ ...image, version: "2" }, how)).toBe(true);
    expect(await w.controller.addPack("go", { ...image, version: "1" }, how)).toBe(true);
    expect(w.calls).not.toContain("device-check");
  });

  it("does not update when the lock is not passed", async () => {
    const w = world({ paired: true, installed: true });
    w.secrets.values.set(PASSWORD_KEY, PASSWORD);
    w.answers.authenticate = false;
    expect(await w.controller.update(image)).toBe(false);
    expect(w.calls).toEqual(["device-check"]);
    expect(w.controller.get().failure).toBeUndefined();
  });

  it("pairs again, keeping what it holds", async () => {
    const w = world({ paired: true, installed: true });
    w.secrets.values.set(PASSWORD_KEY, PASSWORD);
    expect(await w.controller.repair()).toBe(true);
    expect(w.calls.filter((c) => !c.startsWith("pair"))).toEqual([
      "device-check",
      "forget refused",
      "setup",
      "start jarvis-phone run",
      "login true",
      "add tokens=true",
    ]);
  });
});

describe("remove", () => {
  it("keeps the work, the pairing and the password unless told otherwise", async () => {
    const w = world({ paired: true, installed: true });
    w.secrets.values.set(PASSWORD_KEY, PASSWORD);
    expect(await w.controller.remove({ deleteWork: false })).toBe(true);
    expect(w.calls).toEqual(["stop", "remove userData=false"]);
    expect(w.secrets.values.get(PASSWORD_KEY)).toBe(PASSWORD);
  });

  it("deletes the work only past the phone's lock, pairing and password included", async () => {
    const w = world({ paired: true, installed: true });
    w.secrets.values.set(PASSWORD_KEY, PASSWORD);
    expect(await w.controller.remove({ deleteWork: true })).toBe(true);
    expect(w.calls).toEqual(["device-check", "stop", "forget unpair", "remove userData=true"]);
    expect(w.secrets.values.size).toBe(0);
  });

  it("removes nothing when the lock is not passed", async () => {
    const w = world({ paired: true, installed: true });
    w.secrets.values.set(PASSWORD_KEY, PASSWORD);
    w.answers.authenticate = false;
    expect(await w.controller.remove({ deleteWork: true })).toBe(false);
    expect(w.calls).toEqual(["device-check"]);
  });
});

describe("removing what a laptop sent", () => {
  it("is done where Linux was never set up", async () => {
    const w = world();
    expect(await w.controller.wipeSecrets("laptop-a")).toBe(true);
    expect(w.calls).toEqual([]);
  });

  it("waits while Linux is removed but the work was kept", async () => {
    const w = world();
    w.secrets.values.set(PASSWORD_KEY, PASSWORD);
    expect(await w.controller.wipeSecrets("laptop-a")).toBe(false);
    expect(await w.controller.nothingKept()).toBe(false);
    w.secrets.values.delete(PASSWORD_KEY);
    expect(await w.controller.nothingKept()).toBe(true);
    expect(await world({ installed: true }).controller.nothingKept()).toBe(false);
  });

  it("runs on an installed Linux", async () => {
    const w = world({ installed: true });
    expect(await w.controller.wipeSecrets("laptop-a")).toBe(true);
    expect(w.calls).toHaveLength(1);
  });
});

describe("signing in from the lock screen", () => {
  function auth(stored: UnlockOutcome, seen: string[]) {
    return {
      unlockWithStoredRefresh: async () => stored,
      unlockWithPassword: async (password: string) => {
        seen.push(password);
        return "unlocked" as const;
      },
    };
  }

  it("uses the stored login, with no second prompt", async () => {
    const w = world({ paired: true, installed: true });
    const seen: string[] = [];
    expect(await w.controller.signIn(auth("unlocked", seen))).toBe("unlocked");
    expect(seen).toEqual([]);
    expect(w.calls).toEqual([]);
  });

  it("uses the kept password only past the phone's lock", async () => {
    const w = world({ paired: true, installed: true });
    w.secrets.values.set(PASSWORD_KEY, PASSWORD);
    const seen: string[] = [];
    expect(await w.controller.signIn(auth("no-stored-token", seen))).toBe("unlocked");
    expect(w.calls).toEqual(["device-check"]);
    expect(seen).toEqual([PASSWORD]);

    seen.length = 0;
    w.answers.authenticate = false;
    expect(await w.controller.signIn(auth("no-stored-token", seen))).toBe("cancelled");
    expect(seen).toEqual([]);
  });

  it("does not prompt twice for a refused stored login, whose check already passed", async () => {
    const w = world({ paired: true, installed: true });
    w.secrets.values.set(PASSWORD_KEY, PASSWORD);
    const seen: string[] = [];
    expect(await w.controller.signIn(auth("password-required", seen))).toBe("unlocked");
    expect(w.calls).toEqual([]);
  });

  describe("after the owner was checked to ask a computer for this Linux", () => {
    async function started() {
      const w = world({ paired: true, installed: true });
      w.secrets.values.set(PASSWORD_KEY, PASSWORD);
      w.answers.ownerPassed = true;
      w.answers.asleepFor = 1;
      expect(await w.controller.start()).toBe(true);
      expect(w.calls).toContain("ask-computer");
      w.calls.length = 0;
      return w;
    }

    it("opens it without a second check, once", async () => {
      const w = await started();
      const how: unknown[] = [];
      const stored = {
        unlockWithStoredRefresh: async (checked?: { checked: true }) => {
          how.push(checked);
          return "unlocked" as const;
        },
        unlockWithPassword: async () => "failed" as const,
      };
      await w.controller.signIn(stored);
      await w.controller.signIn(stored);
      expect(how).toEqual([{ checked: true }, undefined]);
    });

    it("does not check again for the kept password", async () => {
      const w = await started();
      const seen: string[] = [];
      expect(await w.controller.signIn(auth("no-stored-token", seen))).toBe("unlocked");
      expect(w.calls).toEqual([]);
      expect(seen).toEqual([PASSWORD]);
    });

    it("checks whoever comes back to the app", async () => {
      const w = await started();
      w.controller.left();
      expect(await w.controller.signIn(auth("no-stored-token", []))).toBe("unlocked");
      expect(w.calls).toEqual(["device-check"]);
    });

    it("checks again when it was a while ago", async () => {
      const w = await started();
      await w.deps.sleep(300_000);
      expect(await w.controller.signIn(auth("no-stored-token", []))).toBe("unlocked");
      expect(w.calls).toEqual(["device-check"]);
    });
  });

  it("asks before a setup from the computer only where there is work to protect", async () => {
    const w = world({ paired: true, installed: true });
    w.answers.authenticate = false;
    expect(await w.controller.confirmOwner()).toBe(true);
    expect(w.calls).toEqual([]);
    w.secrets.values.set(PASSWORD_KEY, PASSWORD);
    expect(await w.controller.confirmOwner()).toBe(false);
    w.answers.authenticate = true;
    expect(await w.controller.confirmOwner()).toBe(true);
  });

  it("stays out on a phone with no screen lock", async () => {
    const w = world({ paired: true, installed: true });
    w.secrets.values.set(PASSWORD_KEY, PASSWORD);
    w.answers.passcode = false;
    const seen: string[] = [];
    expect(await w.controller.signIn(auth("no-stored-token", seen))).toBe("no-stored-token");
    expect(seen).toEqual([]);
  });
});

describe("packs", () => {
  const pack = { ...image, source: "file:///cache/go.tar.gz" };

  function ready() {
    const w = world({ paired: true, installed: true });
    w.secrets.values.set(PASSWORD_KEY, PASSWORD);
    return w;
  }

  it("adds one past the lock, with Linux stopped, and starts it again", async () => {
    const w = ready();
    await w.controller.start();
    w.calls.length = 0;
    expect(await w.controller.addPack("go", pack)).toBe(true);
    expect(w.calls).toEqual([
      "device-check",
      "stop",
      "pack go jarvis-phone packs",
      "discard file:///cache/go.tar.gz",
      "start jarvis-phone run",
      "retry",
    ]);
    expect(w.controller.get()).toMatchObject({
      packs: { installed: ["go"], broken: [] },
      chosen: ["go"],
      busy: undefined,
    });
  });

  it("adds several with one check and one restart, and goes on from the one that failed", async () => {
    const w = ready();
    await w.controller.start();
    w.calls.length = 0;
    const packs = [
      { name: "go", pack },
      { name: "php", pack },
    ] as const;
    expect(await w.controller.addPacks(packs)).toBe(true);
    for (const once of ["device-check", "stop", "start jarvis-phone run"]) {
      expect(w.calls.filter((call) => call === once)).toHaveLength(1);
    }
    expect(w.controller.get().packs.installed).toEqual(["go", "php"]);
    w.calls.length = 0;
    expect(await w.controller.retry()).toBe(true);
    expect(w.calls).toEqual([]);
  });

  it("leaves a stopped Linux stopped", async () => {
    const w = ready();
    await w.controller.addPack("go", pack);
    expect(w.calls.some((call) => call.startsWith("start"))).toBe(false);
  });

  it("shows a failed one as broken, never as installed, and adds it on Retry", async () => {
    const w = ready();
    w.answers.packError = new Error("cut short");
    expect(await w.controller.addPack("go", pack)).toBe(false);
    expect(w.controller.get()).toMatchObject({
      packs: { installed: [], broken: ["go"] },
      failure: { key: "thisPhone.fail.pack", detail: "cut short" },
    });
    w.answers.packError = undefined;
    expect(await w.controller.retry()).toBe(true);
    expect(w.controller.get().packs).toEqual({ installed: ["go"], broken: [] });
  });

  it("shows the pack's error when Linux does not come back either", async () => {
    const w = ready();
    await w.controller.start();
    w.answers.packError = new Error("cut short");
    w.answers.startError = new Error("no start");
    expect(await w.controller.addPack("go", pack)).toBe(false);
    expect(w.controller.get().failure).toEqual({
      key: "thisPhone.fail.pack",
      detail: "cut short",
    });
  });

  it("hurries the app's connection once a restarted bridge answers", async () => {
    const w = ready();
    await w.controller.start();
    expect(w.calls.at(-1)).toBe("retry");
    w.calls.length = 0;
    w.answers.packError = new Error("cut short");
    await w.controller.addPack("go", pack);
    expect(w.calls.slice(-2)).toEqual(["start jarvis-phone run", "retry"]);
  });

  it("remembers what was chosen across a new image, which has none of it", async () => {
    const w = ready();
    await w.controller.addPack("go", pack);
    await w.controller.update({ ...image, version: "2" });
    const again = createThisPhoneController(w.deps);
    await again.load();
    expect(again.get()).toMatchObject({ chosen: ["go"], packs: { installed: [] } });
  });

  it("refuses a pack built for another version before anything is touched", async () => {
    const w = ready();
    expect(await w.controller.addPack("go", { ...pack, version: "2" })).toBe(false);
    expect(w.calls).toEqual([]);
    expect(w.controller.get().failure?.key).toBe("thisPhone.fail.packVersion");
  });

  it("does nothing when the lock is not passed", async () => {
    const w = ready();
    w.answers.authenticate = false;
    expect(await w.controller.addPack("go", pack)).toBe(false);
    expect(w.calls).toEqual(["device-check"]);
    expect(w.controller.get().chosen).toEqual([]);
  });

  describe("from an address, with Linux running", () => {
    const far = { ...image, source: "https://example.com/go.tar.gz" };
    const both = [
      { name: "go", pack: far },
      { name: "php", pack: far },
    ] as const;
    async function on() {
      const w = ready();
      await w.controller.start();
      w.calls.length = 0;
      return w;
    }

    it("downloads and checks every one before it stops anything", async () => {
      const w = await on();
      expect(await w.controller.addPacks(both)).toBe(true);
      expect(w.calls.filter((call) => !call.startsWith("discard"))).toEqual([
        "device-check",
        "download go running",
        "download php running",
        "stop",
        "pack go jarvis-phone packs",
        "pack php jarvis-phone packs",
        "start jarvis-phone run",
        "retry",
      ]);
      expect(w.sources).toEqual(["file:///cache/go.part", "file:///cache/php.part"]);
      for (const { name } of both) expect(w.calls).toContain(`discard file:///cache/${name}.part`);
    });

    it("stops nothing when a download fails, is not the pack, or would not fit", async () => {
      const w = await on();
      w.answers.downloadError = new Error("no network");
      expect(await w.controller.addPacks(both)).toBe(false);
      expect(w.controller.get().failure).toEqual({
        key: "thisPhone.fail.pack",
        detail: "no network",
      });
      w.answers.downloadError = undefined;
      w.answers.downloaded = "b".repeat(64);
      expect(await w.controller.addPacks(both)).toBe(false);
      expect(w.calls).toContain("discard file:///cache/go.part");
      w.answers.downloaded = "a".repeat(64);
      // 99 MB of archive to come, about 350 MB unpacked, and room to spare.
      w.answers.free = 400e6;
      expect(await w.controller.addPacks(both)).toBe(false);
      expect(w.controller.get().failure?.detail).toContain("MB free");
      expect(w.calls).not.toContain("stop");
      expect(w.controller.get().linux.status).toBe("running");
    });

    it("counts what the ones before it still have to unpack", async () => {
      const w = await on();
      const large = { ...far, unpackedBytes: 500e6 };
      w.answers.free = 1e9;
      expect(await w.controller.addPack("go", large)).toBe(true);
      const two = [
        { name: "go", pack: large },
        { name: "php", pack: large },
      ] as const;
      expect(await w.controller.addPacks(two)).toBe(false);
      expect(w.controller.get().failure?.detail).toContain("MB free");
    });

    it("shows how far it is, and Cancel ends it without a failure", async () => {
      const w = await on();
      w.answers.downloadHangs = true;
      const adding = w.controller.addPacks(both);
      await vi.waitFor(() =>
        expect(w.controller.get().linux).toMatchObject({
          phase: "download",
          pack: "go",
          done: 1e6,
        }),
      );
      // Linux itself goes on, for everything that talks to it.
      expect(w.controller.isRunning()).toBe(true);
      w.controller.cancelInstall();
      expect(await adding).toBe(false);
      expect(w.calls).not.toContain("stop");
      expect(w.controller.get()).toMatchObject({ linux: { status: "running" }, busy: undefined });
      expect(w.controller.get().failure).toBeUndefined();
    });

    it("leaves it stopped when the person stopped it meanwhile", async () => {
      const w = await on();
      w.answers.stoppedMeanwhile = true;
      expect(await w.controller.addPacks(both)).toBe(true);
      expect(w.calls.filter((call) => call.startsWith("st"))).toEqual([]);
    });

    it("clears the downloads when one does not go in", async () => {
      const w = await on();
      w.answers.packError = new Error("cut short");
      expect(await w.controller.addPacks(both)).toBe(false);
      for (const { name } of both) expect(w.calls).toContain(`discard file:///cache/${name}.part`);
    });
  });
});
