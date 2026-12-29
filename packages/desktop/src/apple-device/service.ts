// iPhone and iPad in "Phones and tablets": what the page asks for, one install at a time, and the
// renewal every 7 days. Apple's tools run only on a Mac, and only while the page is open or a
// device's days are running out.
import { access, mkdir, readFile, rm, statfs } from "node:fs/promises";
import { join } from "node:path";
import {
  APPLE_RENEW_DAYS,
  type AppleDevice,
  type AppleRun,
  type AppleTeam,
  type AppleView,
  type AppleWake,
  appleDaysLeft,
} from "@jarvis/wire";
import type { Handler, Origin } from "../dispatch.js";
import { AppleError, bundleOf, copyToDevice, openOnDevice, signApp } from "./install.js";
import { createAppleSupport } from "./support.js";
import { listDevices, NO_ANSWER, parseTeams, type ReachedDevice, type Run } from "./tools.js";
import { wakeLinux } from "./wake.js";

export type AppleChannel =
  | "apple:view"
  | "apple:open"
  | "apple:install"
  | "apple:cancel"
  | "apple:forget"
  | "apple:autoRenew"
  | "apple:wake";

type Kept = Omit<AppleDevice, "here"> & { remindedFor?: number };
type Saved = { devices: Kept[]; autoRenew: boolean };

const XCODE = "/Applications/Xcode.app";
const STORE = "macappstore://apps.apple.com/app/xcode/id497799835";
const READY_FOR_MS = 60_000;
const TRUST_EVERY_MS = 3_000;
const TRUST_LIMIT_MS = 15 * 60_000;
const LOOK_EVERY_MS = 30_000;
/** After a renewal by itself went wrong. */
const AGAIN_AFTER_MS = 10 * 60_000;
const UDID = /^[0-9A-Fa-f-]{20,40}$/;

const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );

function readSaved(json: string): Saved {
  const read = JSON.parse(json) as Partial<Saved>;
  const devices = (Array.isArray(read.devices) ? read.devices : []).filter(
    (d) => typeof d?.udid === "string" && UDID.test(d.udid) && Number.isFinite(d.expires),
  );
  return { devices, autoRenew: read.autoRenew !== false };
}

export function createAppleDevices(deps: {
  /** A Mac that is not itself a phone. */
  mac: boolean;
  version: string;
  home: string;
  run: Run;
  /** An unpacked copy of the app to sign (app-file.ts). */
  app(work: string, signal: AbortSignal, told: (percent: number) => void): Promise<string>;
  write(path: string, text: string): Promise<void>;
  remind(device: string, days: number): void;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  xcode?: string;
}) {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms) => new Promise((done) => setTimeout(done, ms)));
  const xcode = deps.xcode ?? XCODE;
  const path = join(deps.home, ".config/jarvis/apple-devices.json");
  const work = join(deps.home, ".cache/jarvis/apple/work");
  let saved: Saved | undefined;
  let running: AbortController | undefined;
  let run: AppleRun | undefined;
  let triedAt = Number.NEGATIVE_INFINITY;
  let timer: NodeJS.Timeout | undefined;
  let waking: Promise<AppleWake> | undefined;
  const ended = new AbortController();
  const support = createAppleSupport({ run: deps.run, home: deps.home });

  const own = (origin: Origin) => {
    if (!deps.mac || origin.kind === "remote") throw new Error("apple: not allowed");
  };

  async function load(): Promise<Saved> {
    saved ??= await readFile(path, "utf8")
      .then(readSaved)
      .catch(() => ({ devices: [], autoRenew: true }));
    return saved;
  }
  async function keep(change: (state: Saved) => Saved): Promise<void> {
    saved = change(await load());
    await deps.write(path, `${JSON.stringify(saved, null, 2)}\n`);
  }

  let readyAt = Number.NEGATIVE_INFINITY;
  async function xcodeState(): Promise<AppleView["xcode"]> {
    if (!(await exists(join(xcode, "Contents/Developer/usr/bin/xcodebuild")))) {
      return (await exists(`${xcode}download`)) ? "downloading" : "missing";
    }
    // Half a second of work, and the page asks every second.
    if (now() - readyAt < READY_FOR_MS) return "ready";
    const { code } = await deps.run("/usr/bin/xcrun", ["xcodebuild", "-checkFirstLaunchStatus"], {
      ms: 20_000,
    });
    if (code === 0) readyAt = now();
    // A busy Mac can be too slow to answer. That says nothing about the terms, and a step that
    // needs them says so itself.
    return code === 0 || code === NO_ANSWER ? "ready" : "terms";
  }

  async function teams(): Promise<AppleTeam[]> {
    const file = join(deps.home, "Library/Preferences/com.apple.dt.Xcode.plist");
    const { code, out } = await deps.run("/usr/bin/plutil", [
      "-extract",
      "IDEProvisioningTeamByIdentifier",
      "json",
      "-o",
      "-",
      file,
    ]);
    return code === 0 ? parseTeams(out) : [];
  }

  async function view(): Promise<AppleView> {
    const state = await load();
    const ready = await xcodeState();
    const [found, plugged, disk] = await Promise.all([
      ready === "ready" ? teams() : [],
      ready === "ready" ? listDevices(deps.run) : [],
      statfs(deps.home).catch(() => undefined),
    ]);
    return {
      mac: true,
      version: deps.version,
      freeBytes: disk === undefined ? 0 : disk.bavail * disk.bsize,
      xcode: ready,
      teams: found,
      plugged,
      devices: state.devices.map(({ remindedFor: _told, ...device }) => {
        const reached = plugged.find(({ udid }) => udid === device.udid);
        const preparing = reached !== undefined && support.preparing(reached);
        return { ...device, here: reached !== undefined, ...(preparing ? { preparing } : {}) };
      }),
      autoRenew: state.autoRenew,
      ...(run === undefined ? {} : { run }),
    };
  }

  /** Waits until the person has allowed the account's apps on the device. */
  async function trusted(bundle: string, udid: string, signal: AbortSignal): Promise<void> {
    run = { udid, step: "trust" };
    const until = now() + TRUST_LIMIT_MS;
    for (;;) {
      const answer = await openOnDevice(deps.run, { bundle, udid, signal });
      if (answer === "open" || now() >= until || signal.aborted) return;
      run = { udid, step: answer === "locked" ? "unlock" : "trust" };
      await sleep(TRUST_EVERY_MS);
    }
  }

  /** Asked for early, so that Linux does not have to wait for it later. */
  async function prepare(device: ReachedDevice): Promise<void> {
    if (!(await support.ready(device))) void support.prepare(device, ended.signal);
  }

  function install(device: ReachedDevice, team: AppleTeam): Promise<void> {
    const { udid } = device;
    const own = new AbortController();
    const { signal } = own;
    running = own;
    let at: "app" | "sign" | "copy" = "app";
    run = { udid, step: "app" };
    const go = async () => {
      const before = (await load()).devices.some((d) => d.udid === udid);
      await rm(work, { recursive: true, force: true });
      await mkdir(work, { recursive: true });
      const app = await deps.app(work, signal, (percent) => {
        run = { udid, step: "app", percent };
      });
      at = "sign";
      run = { udid, step: "sign" };
      const signed = await signApp(
        { run: deps.run, home: deps.home, work },
        { app, team, udid, signal },
      );
      at = "copy";
      run = { udid, step: "copy" };
      await copyToDevice(deps.run, { app: signed.app, udid, signal });
      const { name, model } = device;
      const entry: Kept = { udid, name, model, version: deps.version, expires: signed.expires };
      await keep((state) => ({
        ...state,
        devices: [...state.devices.filter((d) => d.udid !== udid), entry],
      }));
      void prepare(device).catch(() => undefined);
      // A renewal keeps the trust, and must not open the app over what the person is doing.
      if (!before) await trusted(bundleOf(team), udid, signal);
      run = { udid, step: "done" };
    };
    return go()
      .catch((error: unknown) => {
        if (signal.aborted) {
          run = undefined;
          return;
        }
        const known = error instanceof AppleError ? error : new AppleError("failed");
        const detail = known.detail === "" ? {} : { detail: known.detail };
        run = { udid, step: "stopped", at, why: known.why, ...detail };
      })
      .finally(async () => {
        running = undefined;
        await rm(work, { recursive: true, force: true }).catch(() => undefined);
      });
  }

  async function start(udid: string): Promise<void> {
    if (running !== undefined) throw new Error("apple: busy");
    const claim = new AbortController();
    // Taken before the first wait, so a second press cannot start a second one.
    running = claim;
    let device: ReachedDevice | undefined;
    let team: AppleTeam | undefined;
    try {
      device = (await listDevices(deps.run)).find((d) => d.udid === udid);
      team = (await teams())[0];
    } finally {
      running = undefined;
    }
    if (claim.signal.aborted) return;
    const why = device === undefined ? "gone" : team === undefined ? "account" : undefined;
    if (device === undefined || team === undefined) {
      run = { udid, step: "stopped", at: "app", why: why ?? "failed" };
      return;
    }
    void install(device, team);
  }

  /** The reminder, and the renewal of a device that is there. */
  async function look(): Promise<void> {
    const { devices, autoRenew } = await load();
    const ending = devices.filter((d) => appleDaysLeft(d.expires, now()) <= APPLE_RENEW_DAYS);
    if (ending.length === 0 || running !== undefined) return;
    for (const device of ending) {
      const days = appleDaysLeft(device.expires, now());
      if (days > 1 || device.remindedFor === device.expires) continue;
      deps.remind(device.name, days);
      await keep((state) => ({
        ...state,
        devices: state.devices.map((d) =>
          d.udid === device.udid ? { ...d, remindedFor: d.expires } : d,
        ),
      }));
    }
    if (!autoRenew || now() - triedAt < AGAIN_AFTER_MS) return;
    const plugged = await listDevices(deps.run);
    const next = ending.find((d) => plugged.some(({ udid }) => udid === d.udid));
    if (next === undefined || running !== undefined) return;
    triedAt = now();
    await start(next.udid);
  }

  /** The devices set up here that the Mac reaches now. */
  async function reached(): Promise<ReachedDevice[]> {
    if (!deps.mac) return [];
    const known = new Set((await load()).devices.map((d) => d.udid));
    return known.size === 0 ? [] : (await listDevices(deps.run)).filter((d) => known.has(d.udid));
  }

  /** The one that asks for it is among them. */
  async function wake(only?: string): Promise<AppleWake> {
    if (!deps.mac) return "no-mac";
    let answer: AppleWake = "not-here";
    for (const device of await reached()) {
      if (only !== undefined && device.udid !== only) continue;
      if (!(await support.ready(device))) {
        void support.prepare(device, ended.signal);
        answer = "preparing";
        continue;
      }
      answer = await wakeLinux(deps.run, device, ended.signal);
      if (answer === "on") return answer;
    }
    return answer;
  }

  function wakeOnce(only?: string): Promise<AppleWake> {
    waking ??= wake(only).finally(() => {
      waking = undefined;
    });
    return waking;
  }

  const handlers: Record<AppleChannel, Handler> = {
    "apple:view": async (_args, origin): Promise<AppleView> => {
      if (origin.kind === "remote") throw new Error("apple: not allowed");
      if (deps.mac) return view();
      return {
        mac: false,
        version: deps.version,
        freeBytes: 0,
        xcode: "missing",
        teams: [],
        plugged: [],
        devices: [],
        autoRenew: false,
      };
    },
    "apple:open": async ([what], origin) => {
      own(origin);
      if (what !== "app-store" && what !== "xcode") throw new Error("apple: bad request");
      await deps.run("/usr/bin/open", what === "xcode" ? [xcode] : [STORE]);
    },
    "apple:install": async ([udid], origin) => {
      own(origin);
      if (typeof udid !== "string" || !UDID.test(udid)) throw new Error("apple: bad device");
      await start(udid);
    },
    "apple:cancel": (_args, origin) => {
      own(origin);
      if (running === undefined) run = undefined;
      running?.abort();
    },
    "apple:forget": async ([udid], origin) => {
      own(origin);
      if (run?.udid === udid) run = undefined;
      await keep((state) => ({
        ...state,
        devices: state.devices.filter((d) => d.udid !== udid),
      }));
    },
    // From the device itself, which cannot do it alone. Two that ask at once share one try.
    "apple:wake": (): Promise<AppleWake> => wakeOnce(),
    "apple:autoRenew": async ([on], origin) => {
      own(origin);
      if (typeof on !== "boolean") throw new Error("apple: bad request");
      await keep((state) => ({ ...state, autoRenew: on }));
    },
  };

  return {
    handlers,
    look,
    /** For "Set up a phone" (link.ts). */
    reached,
    wake: wakeOnce,
    async bundle(): Promise<string | undefined> {
      const team = (await teams())[0];
      return team === undefined ? undefined : bundleOf(team);
    },
    start() {
      if (!deps.mac) return;
      timer = setInterval(() => void look().catch(() => undefined), LOOK_EVERY_MS);
      timer.unref();
    },
    stop() {
      clearInterval(timer);
      running?.abort();
      ended.abort();
    },
  };
}
