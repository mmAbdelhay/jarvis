// From nothing to a connected This phone, and everything done to it afterwards. Each step is
// decided from what is really there (the image, the pairing, the kept password), so an app killed
// half way goes on from where it was. The phone's screen lock stands in for the owner password the
// user never sees: once there is work to protect, nothing that reaches it runs without the check.

import type { AuthTokens } from "@jarvis/wire";
import type { Packs, PhoneLinux, PhoneLinuxState } from "../phone-linux/phone-linux";
import type { AuthSession, DeviceAuth, UnlockOutcome } from "./auth-session";
import type { MessageKey } from "./i18n";
import {
  APPLY_PACKS_COMMAND,
  type ImageSpec,
  PAIR_TIMEOUT_MS,
  PROGRAM,
  type PackName,
  type PhoneService,
  type PhoneUsage,
  RUN_ARGS,
  SERVICE_LIST_COMMAND,
  SERVICE_TIMEOUT_MS,
  SETUP_TIMEOUT_MS,
  USAGE_COMMAND,
  USAGE_TIMEOUT_MS,
  imageFields,
  isPackName,
  pairCommand,
  parsePair,
  parseServiceAction,
  parseServices,
  parseSetup,
  parseUsage,
  redact,
  secretsWipeCommand,
  serviceCommand,
  setupCommand,
} from "./jarvis-phone";
import type { PairOutcome } from "./pairing";
import type { PairingRecord } from "./pairing-record";
import type { Credential } from "./rpc-client";
import type { SecureStore } from "./secure-store";
import { ANSWER_LIMIT_MS, type WakeAnswer } from "./wake-linux";
import { THIS_PHONE_DEVICE_NAME } from "./this-phone";

export const IMAGE_KEY = "jarvis.thisphone";
export const PASSWORD_KEY = "jarvis.thisphone.password";

/** The daemon takes about 11 s on the user's phone; a first start on a slow one, much more. */
const READY_LIMIT_MS = 90_000;
const RETRY_MS = 1_000;
/** Left free after a pack, as the native side does (Logic.SPACE_MARGIN). */
const SPACE_MARGIN = 256 * 1024 * 1024;
/** A computer answers within this or not at all: its debugger takes most of a minute at worst. */
const WAKE_LIMIT_MS = ANSWER_LIMIT_MS;
const MOST_TRIES = 3;
const WAKE_STEP_MS = 1_000;
/** The Mac copies some gigabytes from the device first, once for each iOS version. */
const PREPARE_LIMIT_MS = 90 * 60_000;
const ASK_AGAIN_MS = 10_000;
/** Longer than any short command the screens run. */
const BUSY_LIMIT_MS = 120_000;
/** How long the check made to ask a computer still counts: a busy one takes minutes to answer. */
const OWNER_PASSED_MS = 300_000;

export type ThisPhoneBusy =
  | "waking"
  | "preparing"
  | "installing"
  | "configuring"
  | "starting"
  | "pairing"
  | "signing-in"
  | "stopping"
  | "removing";

export type ThisPhoneState = {
  loaded: boolean;
  linux: PhoneLinuxState;
  busy?: ThisPhoneBusy;
  paired: boolean;
  /** The image asked for last, so a cut-short install needs no second pick. */
  image?: ImageSpec;
  keepRunning: boolean;
  packs: Packs;
  /** The packs the user asked for, which a new image does not bring with it. */
  chosen: PackName[];
  failure?: { key: MessageKey; detail?: string };
};

export type ThisPhoneDeps = {
  linux: PhoneLinux;
  secrets: SecureStore;
  deviceAuth: DeviceAuth;
  newPassword(): string;
  machine: {
    /** Its bridge answers again: the app's connection to it need not wait out its delay. */
    retry(): void;
    held(): Promise<PairingRecord | undefined>;
    /** Stores the pairing with its login and goes to it. */
    add(record: PairingRecord, credential: Credential, tokens: AuthTokens): Promise<void>;
    forget(cause: "unpair" | "refused"): Promise<boolean>;
  };
  pair(link: string, deviceName: string): Promise<PairOutcome>;
  /** The password login on a socket of its own, before the machine is held. */
  login(
    record: PairingRecord,
    credential: Credential,
    password: string,
  ): Promise<AuthTokens | "refused" | "failed">;
  probe(record: PairingRecord): Promise<boolean>;
  now(): number;
  sleep(ms: number): Promise<void>;
  log(line: string): void;
  /** Deletes a picked image's copy once it is installed, or a pack's download. */
  discard(source: string): Promise<void>;
  /** A pack from its address into the app's cache, with the hash of what arrived. Leaves nothing
   *  behind when it throws. */
  download(
    name: PackName,
    source: string,
    onProgress: (done: number, total: number) => void,
    signal: AbortSignal,
  ): Promise<{ file: string; sha256: string }>;
  /** Asks the person's computers to allow Linux here (iPhone and iPad). "no-computer": none of
   *  them answered. `ownerPassed`: the owner was checked on the way. */
  askComputer(ownerPassed: () => void): Promise<WakeAnswer>;
  /** Bytes free for the app. */
  free(): number;
};

export type NamedPack = { name: PackName; pack: ImageSpec };

export type ThisPhoneController = {
  get(): ThisPhoneState;
  subscribe(listener: (state: ThisPhoneState) => void): () => void;
  load(): Promise<void>;
  /** Linux itself, also while a pack is downloaded beside it (`linux` then says "installing"). */
  isRunning(): boolean;
  /** Nothing of anybody's is on this phone: no Linux, and no work kept from one. */
  nothingKept(): Promise<boolean>;
  /** Installs if nothing is, then configures, starts, pairs and signs in, each only if needed. */
  /** `unattended`: no one may be there to unlock: the test build's install link, or a setup from the
   *  computer, whose yes has asked already. Retrying from the screen asks again. */
  setUp(image?: ImageSpec, how?: { unattended: boolean }): Promise<boolean>;
  update(image: ImageSpec): Promise<boolean>;
  addPack(name: PackName, pack: ImageSpec, how?: { unattended: boolean }): Promise<boolean>;
  addPacks(packs: readonly NamedPack[], how?: { unattended: boolean }): Promise<boolean>;
  start(): Promise<boolean>;
  stop(): Promise<void>;
  /** Pairs again, keeping the work and what the app cached of it. */
  repair(): Promise<boolean>;
  remove(options: { deleteWork: boolean }): Promise<boolean>;
  retry(): Promise<boolean>;
  cancelInstall(): void;
  /** Asks for the screen lock before a setup that ends without anyone there, if there is work here
   *  to protect. False when declined. */
  confirmOwner(): Promise<boolean>;
  /** The app went to the background: who comes back is checked again. */
  left(): void;
  /** At app start: Android ends the Linux with the app, so what was left running starts again. */
  resumeOnOpen(): Promise<void>;
  services(): Promise<PhoneService[] | undefined>;
  setService(name: string, on: boolean): Promise<boolean>;
  usage(): Promise<PhoneUsage>;
  /** Needs no sign-in and no prompt. False when it could not be done now. */
  wipeSecrets(source: string): Promise<boolean>;
  signIn(
    auth: Pick<AuthSession, "unlockWithStoredRefresh" | "unlockWithPassword">,
  ): Promise<UnlockOutcome>;
};

class StepFailed extends Error {
  constructor(
    readonly key: MessageKey,
    readonly detail?: string,
  ) {
    super(key);
  }
}

/** The user backed out: nothing failed, and nothing is shown. */
class Declined extends Error {}

export function createThisPhoneController(deps: ThisPhoneDeps): ThisPhoneController {
  const { linux, secrets } = deps;
  const listeners = new Set<(state: ThisPhoneState) => void>();
  let state: ThisPhoneState = {
    loaded: false,
    linux: linux.state(),
    paired: false,
    keepRunning: false,
    packs: linux.packs(),
    chosen: [],
  };
  let last: (() => Promise<boolean>) | undefined;
  let loading: Promise<void> | undefined;
  let resumed = false;
  /** Packs being downloaded: Cancel ends it. */
  let fetching: AbortController | undefined;

  function set(patch: Partial<ThisPhoneState>): void {
    state = { ...state, ...patch };
    for (const listener of [...listeners]) listener(state);
  }

  // Read again on every change: an install or a removal changes what the image holds.
  linux.subscribe((next) =>
    set(next.status === "installing" ? { linux: next } : { linux: next, packs: linux.packs() }),
  );

  let ownerPassedAt: number | undefined;

  async function readSaved(): Promise<void> {
    let image: ImageSpec | undefined;
    let keepRunning = false;
    let chosen: PackName[] = [];
    const text = await secrets.get(IMAGE_KEY);
    if (text !== undefined) {
      try {
        const raw = JSON.parse(text) as {
          image?: Record<string, unknown>;
          keepRunning?: unknown;
          packs?: unknown;
        };
        keepRunning = raw.keepRunning === true;
        if (Array.isArray(raw.packs)) chosen = raw.packs.filter(isPackName);
        const fields = raw.image === undefined ? undefined : imageFields(raw.image);
        if (fields !== undefined && typeof raw.image?.source === "string") {
          image = { ...fields, source: raw.image.source };
        }
      } catch {
        deps.log("this phone: the saved state was unreadable");
      }
    }
    const paired = (await deps.machine.held()) !== undefined;
    set({
      loaded: true,
      image,
      keepRunning,
      chosen,
      paired,
      linux: linux.state(),
      packs: linux.packs(),
    });
  }

  function load(): Promise<void> {
    loading ??= readSaved().catch(() => {
      loading = undefined;
      deps.log("this phone: reading the saved state failed");
    });
    return loading;
  }

  async function save(
    patch: Partial<Pick<ThisPhoneState, "image" | "keepRunning" | "chosen">>,
  ): Promise<void> {
    set(patch);
    const { image, keepRunning, chosen } = state;
    await secrets.set(IMAGE_KEY, JSON.stringify({ image, keepRunning, packs: chosen }));
  }

  /** One operation at a time; a second tap while one runs does nothing. */
  async function operate(
    busy: ThisPhoneBusy,
    failKey: MessageKey,
    work: () => Promise<void>,
  ): Promise<boolean> {
    if (state.busy !== undefined) return false;
    set({ busy, failure: undefined });
    try {
      await load();
      await work();
      return true;
    } catch (error) {
      if (error instanceof Declined) return false;
      const failure =
        error instanceof StepFailed
          ? { key: error.key, detail: error.detail }
          : {
              key: failKey,
              detail: error instanceof Error ? redact(error.message) : undefined,
            };
      // The key alone: a detail can quote the phone's Linux, which is not for logs.
      deps.log(`this phone: ${failure.key}`);
      set({ failure });
      return false;
    } finally {
      set({ busy: undefined, linux: linux.state(), packs: linux.packs() });
    }
  }

  async function deviceCheck(): Promise<void> {
    let passed = false;
    try {
      passed = await deps.deviceAuth.authenticate();
    } catch {
      passed = false;
    }
    if (!passed) throw new Declined();
  }

  async function requireScreenLock(): Promise<void> {
    if (!(await deps.deviceAuth.hasPasscode())) throw new StepFailed("thisPhone.fail.lock");
  }

  function installed(): boolean {
    const { status } = linux.state();
    return status !== "not-installed" && status !== "unsupported" && status !== "installing";
  }

  async function nothingKept(): Promise<boolean> {
    if (linux.state().status !== "not-installed") return false;
    return (await secrets.get(PASSWORD_KEY).catch(() => "unreadable")) === undefined;
  }

  function running(): boolean {
    const { status } = linux.state();
    return status === "running" || status === "starting";
  }

  /** Linux's files cannot be replaced under a short command, such as the screen's own storage
   *  check. Those end by themselves, so wait instead of failing. */
  async function whenFree(work: () => Promise<void>): Promise<void> {
    const deadline = deps.now() + BUSY_LIMIT_MS;
    for (;;) {
      try {
        return await work();
      } catch (error) {
        const busy = (error as { code?: unknown }).code === "ERR_PHONE_LINUX_BUSY";
        if (!busy || deps.now() >= deadline) throw error;
      }
      await deps.sleep(RETRY_MS);
    }
  }

  /** iPhone and iPad: Linux waits for a computer once per launch of the app. */
  async function allow(): Promise<void> {
    if (linux.awake()) return;
    set({ busy: "waking" });
    let answer: WakeAnswer | undefined;
    let askedAt = deps.now();
    let tries = 0;
    const ask = () => {
      tries += 1;
      answer = undefined;
      askedAt = deps.now();
      void deps
        .askComputer(() => {
          ownerPassedAt = deps.now();
        })
        .then(
          (got) => {
            answer = got;
          },
          () => {
            answer = "failed";
          },
        );
    };
    ask();
    const start = deps.now();
    let deadline = start + WAKE_LIMIT_MS;
    for (;;) {
      // Read before the wait, so that an "on" is given one more chance to be seen here.
      const answered = answer;
      if (await linux.wake(WAKE_STEP_MS)) return;
      const later = answered === "preparing" || answered === "locked";
      if (later && deps.now() < start + PREPARE_LIMIT_MS) {
        set({ busy: answered === "preparing" ? "preparing" : "waking" });
        if (deps.now() - askedAt >= ASK_AGAIN_MS) {
          ask();
          deadline = deps.now() + WAKE_LIMIT_MS;
        }
        continue;
      }
      // The Mac was there and it did not work: that is often over by the next time.
      const missed = answered === "failed" || answered === "not-asked" || answered === "on";
      if (missed && tries < MOST_TRIES) {
        ask();
        deadline = deps.now() + WAKE_LIMIT_MS;
        continue;
      }
      if (answered !== undefined || deps.now() >= deadline) {
        const known =
          answered === "no-computer" || answered === "no-mac" || answered === "not-here";
        throw new StepFailed(known ? `thisPhone.fail.wake.${answered}` : "thisPhone.fail.wake");
      }
    }
  }

  async function install(image: ImageSpec): Promise<void> {
    await allow();
    if (running()) await linux.stop();
    set({ busy: "installing" });
    try {
      await whenFree(() => linux.install(image));
    } catch (error) {
      if ((error as { code?: unknown }).code === "ERR_PHONE_LINUX_CANCELLED") throw new Declined();
      throw new StepFailed(
        "thisPhone.fail.install",
        error instanceof Error ? redact(error.message) : undefined,
      );
    }
    await deps.discard(image.source).catch(() => {});
  }

  /** Whether the home is a new one, which knows no pairing yet. */
  async function configure(password: string, created: boolean): Promise<boolean> {
    await allow();
    set({ busy: "configuring" });
    const result = parseSetup(await linux.run(setupCommand(password), SETUP_TIMEOUT_MS));
    if (!result.ok) throw new StepFailed("thisPhone.fail.setup", result.message);
    if (result.password === "missing") throw new StepFailed("thisPhone.fail.setup");
    // Work from before, under a password this app no longer holds: a new one would not open it.
    if (result.password === "kept" && created) {
      await secrets.delete(PASSWORD_KEY);
      throw new StepFailed("thisPhone.fail.unknownPassword");
    }
    return result.password === "set";
  }

  async function startLinux(): Promise<void> {
    await allow();
    set({ busy: "starting" });
    if (!running()) await linux.start(PROGRAM, RUN_ARGS);
    const deadline = deps.now() + READY_LIMIT_MS;
    for (;;) {
      const now = linux.state();
      if (now.status === "running") return;
      if (now.status === "failed") {
        throw new StepFailed("thisPhone.fail.start", redact(now.reason));
      }
      if (deps.now() >= deadline) throw new StepFailed("thisPhone.fail.start");
      await deps.sleep(RETRY_MS);
    }
  }

  async function waitForBridge(record: PairingRecord): Promise<void> {
    const deadline = deps.now() + READY_LIMIT_MS;
    while (!(await deps.probe(record))) {
      const now = linux.state();
      if (now.status === "failed") {
        throw new StepFailed("thisPhone.fail.start", redact(now.reason));
      }
      if (deps.now() >= deadline) throw new StepFailed("thisPhone.fail.start");
      await deps.sleep(RETRY_MS);
    }
  }

  /** After a restart of a paired Linux: wait for its bridge, then reconnect to it at once. */
  async function reconnect(): Promise<void> {
    const held = await deps.machine.held();
    if (held === undefined) return;
    await waitForBridge(held);
    deps.machine.retry();
  }

  async function pairAndSignIn(password: string): Promise<void> {
    set({ busy: "pairing" });
    const deadline = deps.now() + READY_LIMIT_MS;
    for (;;) {
      const asked = parsePair(
        await linux.run(pairCommand(THIS_PHONE_DEVICE_NAME), PAIR_TIMEOUT_MS),
      );
      let problem: string;
      let again: boolean;
      if (asked.ok) {
        const outcome = await deps.pair(asked.link, THIS_PHONE_DEVICE_NAME);
        if (outcome.ok) {
          set({ busy: "signing-in" });
          const tokens = await deps.login(outcome.record, outcome.credential, password);
          if (tokens === "refused") throw new StepFailed("thisPhone.fail.unknownPassword");
          if (tokens === "failed") throw new StepFailed("thisPhone.fail.signIn");
          await deps.machine.add(outcome.record, outcome.credential, tokens);
          set({ paired: true });
          return;
        }
        problem = outcome.reason;
        again = outcome.reason === "unreachable";
      } else {
        problem = asked.message;
        // The daemon is up before its bridge is: these three pass by themselves.
        again = ["not-running", "pairing-unavailable", "failed"].includes(asked.code);
      }
      if (!again || deps.now() >= deadline) {
        throw new StepFailed("thisPhone.fail.pair", redact(problem));
      }
      await deps.sleep(RETRY_MS);
    }
  }

  async function bringUp(options: {
    image?: ImageSpec;
    reinstall: boolean;
    repair: boolean;
    unattended?: boolean;
  }): Promise<void> {
    await requireScreenLock();
    const image = options.image ?? state.image;
    const version = linux.state();
    const needsInstall =
      options.reinstall ||
      !installed() ||
      (options.image !== undefined &&
        "version" in version &&
        version.version !== options.image.version);
    if (needsInstall && image === undefined) throw new StepFailed("thisPhone.fail.image");
    let password = await secrets.get(PASSWORD_KEY);
    const held = await deps.machine.held();
    let pairing = held === undefined || options.repair;
    // A kept password means kept work, which a new image or a new pairing could reach.
    if (password !== undefined && (needsInstall || pairing) && options.unattended !== true) {
      await deviceCheck();
    }
    if (needsInstall && image !== undefined) {
      await save({ image });
      await install(image);
    }
    const forget = async () => {
      if (!(await deps.machine.forget("refused"))) throw new StepFailed("thisPhone.fail.pair");
      set({ paired: false });
    };
    if (options.repair && held !== undefined) await forget();
    const created = password === undefined;
    if (created) {
      password = deps.newPassword();
      // Kept before it is used: a kill in between must not lose it.
      await secrets.set(PASSWORD_KEY, password);
    }
    if (needsInstall || pairing || created) {
      const fresh = await configure(password as string, created);
      // iOS keeps an app's keys when it is deleted: this pairing is with a home that is gone.
      if (fresh && !pairing) {
        await forget();
        pairing = true;
      }
    }
    await save({ keepRunning: true });
    await startLinux();
    if (pairing) await pairAndSignIn(password as string);
    else await reconnect();
  }

  /** Everything that comes from an address, checked, while Linux goes on running. */
  async function fetchPacks(
    packs: readonly NamedPack[],
    version: string | null,
    files: string[],
  ): Promise<NamedPack[]> {
    const abort = new AbortController();
    fetching = abort;
    let unpacked = 0;
    try {
      const ready: NamedPack[] = [];
      for (const { name, pack } of packs) {
        if (!pack.source.startsWith("https://")) {
          ready.push({ name, pack });
          continue;
        }
        let short: string | undefined;
        const before = unpacked;
        const progress = (done: number, total: number) => {
          // Told as an install, for its progress and its Cancel.
          const now = {
            status: "installing",
            phase: "download",
            done,
            version,
            pack: name,
          } as const;
          set({ linux: { ...now, total: total > 0 ? total : null } });
          // The archives stay until they are unpacked, so room for all of it is needed at once.
          unpacked = before + (pack.unpackedBytes ?? Math.max(total, done) * 3.5);
          const needed = Math.max(0, total - done) + unpacked + SPACE_MARGIN;
          const free = deps.free();
          if (free >= needed || short !== undefined) return;
          short = `needs ${Math.ceil(needed / 1e6)} MB free, ${Math.floor(free / 1e6)} MB available`;
          abort.abort();
        };
        progress(0, 0);
        try {
          if (abort.signal.aborted) throw new Error("aborted");
          const got = await deps.download(name, pack.source, progress, abort.signal);
          files.push(got.file);
          if (abort.signal.aborted) throw new Error("aborted");
          if (got.sha256 !== pack.sha256.toLowerCase()) {
            throw new Error("the archive does not match its SHA-256");
          }
          ready.push({ name, pack: { ...pack, source: got.file } });
        } catch (error) {
          if (abort.signal.aborted && short === undefined) throw new Declined();
          throw short === undefined ? error : new Error(short);
        }
      }
      return ready;
    } finally {
      fetching = undefined;
      set({ linux: linux.state() });
    }
  }

  /** Several are one check and one stop: each is in as soon as it is unpacked. */
  function addPacks(packs: readonly NamedPack[], how?: { unattended: boolean }): Promise<boolean> {
    last = () => addPacks(packs.filter(({ name }) => !state.packs.installed.includes(name)));
    return operate("installing", "thisPhone.fail.pack", async () => {
      const now = linux.state();
      if (!("version" in now) || packs.some(({ pack }) => pack.version !== now.version)) {
        throw new StepFailed("thisPhone.fail.packVersion");
      }
      if (packs.length === 0) return;
      await requireScreenLock();
      // A pack becomes part of the system that reads the work.
      if (how?.unattended !== true && (await secrets.get(PASSWORD_KEY)) !== undefined) {
        await deviceCheck();
      }
      await save({ chosen: [...new Set([...state.chosen, ...packs.map(({ name }) => name)])] });
      const wasRunning = running();
      const files: string[] = [];
      try {
        // The long part first, while agents and terminals go on.
        const ready = wasRunning ? await fetchPacks(packs, now.version, files) : packs;
        // Stopped by the person meanwhile: it stays stopped.
        await putIn(ready, wasRunning && linux.state().status !== "stopped");
      } finally {
        for (const file of files) await deps.discard(file).catch(() => {});
      }
    });
  }

  async function putIn(packs: readonly NamedPack[], startAgain: boolean): Promise<void> {
    await allow();
    set({ busy: "installing" });
    // Its files are replaced under it, so nothing may be running from them.
    if (running()) await linux.stop();
    const restart = async () => {
      if (!startAgain) return;
      await startLinux();
      await reconnect();
    };
    try {
      for (const { name, pack } of packs) {
        await whenFree(() =>
          linux.installPack({ ...pack, name, applyCommand: APPLY_PACKS_COMMAND }),
        );
        await deps.discard(pack.source).catch(() => {});
      }
    } catch (error) {
      const cancelled = (error as { code?: unknown }).code === "ERR_PHONE_LINUX_CANCELLED";
      // The pack's own failure is what to show, even when Linux does not come back either.
      try {
        await restart();
      } catch (restartError) {
        if (cancelled) throw restartError;
      }
      if (cancelled) throw new Declined();
      throw new StepFailed(
        "thisPhone.fail.pack",
        error instanceof Error ? redact(error.message) : undefined,
      );
    }
    await restart();
  }

  function run(
    options: { image?: ImageSpec; reinstall?: boolean; repair?: boolean } = {},
    unattended = false,
  ): Promise<boolean> {
    const full = { reinstall: false, repair: false, ...options, unattended };
    last = () => run(options);
    return operate("configuring", "thisPhone.fail.setup", () => bringUp(full));
  }

  async function start(): Promise<boolean> {
    await load();
    if (!installed() || (await deps.machine.held()) === undefined) return run();
    last = start;
    return operate("starting", "thisPhone.fail.start", async () => {
      await save({ keepRunning: true });
      await startLinux();
      await reconnect();
    });
  }

  function remove(options: { deleteWork: boolean }): Promise<boolean> {
    last = () => remove(options);
    return operate("removing", "thisPhone.fail.remove", async () => {
      if (options.deleteWork && (await secrets.get(PASSWORD_KEY)) !== undefined) {
        await deviceCheck();
      }
      await save({ keepRunning: false });
      await linux.stop();
      if (!options.deleteWork) {
        await whenFree(() => linux.remove());
        return;
      }
      // The pairing first: one left pointing at a deleted home would only ever be refused.
      if ((await deps.machine.held()) !== undefined) {
        if (!(await deps.machine.forget("unpair"))) throw new StepFailed("thisPhone.fail.remove");
        set({ paired: false });
      }
      await whenFree(() => linux.remove({ userData: true }));
      await secrets.delete(PASSWORD_KEY);
      await secrets.delete(IMAGE_KEY);
      set({ image: undefined, chosen: [] });
    });
  }

  return {
    get: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async load() {
      await load();
      if (state.busy !== undefined) return;
      // Pairing can change elsewhere (a revocation), so it is read on every visit.
      const paired = (await deps.machine.held().catch(() => undefined)) !== undefined;
      set({ paired, linux: linux.state() });
    },
    setUp: (image, how) => run({ image }, how?.unattended === true),
    update: (image) => run({ image, reinstall: true }),
    repair: () => run({ repair: true }),
    addPack: (name, pack, how) => addPacks([{ name, pack }], how),
    addPacks,
    start,
    async stop() {
      await operate("stopping", "thisPhone.fail.stop", async () => {
        await save({ keepRunning: false });
        await linux.stop();
      });
    },
    remove,
    retry: () => (last === undefined ? Promise.resolve(false) : last()),
    cancelInstall() {
      fetching?.abort();
      linux.cancelInstall();
    },
    async resumeOnOpen() {
      if (resumed) return;
      resumed = true;
      await load();
      const now = linux.state();
      if (now.status === "stopped" && now.byPerson === true) {
        if (state.keepRunning) await save({ keepRunning: false });
        return;
      }
      const ended = now.status === "stopped" || (now.status === "failed" && now.code === "killed");
      if (state.keepRunning && state.paired && ended) await start();
    },
    async services() {
      if (!installed()) return undefined;
      try {
        const result = parseServices(await linux.run(SERVICE_LIST_COMMAND, SERVICE_TIMEOUT_MS));
        return result.ok ? result.services : undefined;
      } catch {
        return undefined;
      }
    },
    async setService(name, on) {
      set({ failure: undefined });
      try {
        const command = serviceCommand(on ? "start" : "stop", name);
        const result = parseServiceAction(await linux.run(command, SERVICE_TIMEOUT_MS));
        if (result.ok) return true;
        set({ failure: { key: "thisPhone.fail.service", detail: result.message } });
      } catch {
        set({ failure: { key: "thisPhone.fail.service" } });
      }
      return false;
    },
    async usage() {
      if (!installed()) return {};
      try {
        const usage = parseUsage(await linux.run(USAGE_COMMAND, USAGE_TIMEOUT_MS));
        if (usage.freeKb === undefined) return usage;
        // An iPad's Linux has disks larger than the iPad itself.
        return { ...usage, freeKb: Math.min(usage.freeKb, Math.floor(deps.free() / 1024)) };
      } catch {
        return {};
      }
    },
    isRunning: () => linux.state().status === "running",
    nothingKept,
    async wipeSecrets(source) {
      await load();
      if (linux.state().status === "not-installed") return nothingKept();
      if (!installed()) return false;
      try {
        const result = await linux.run(secretsWipeCommand(source), USAGE_TIMEOUT_MS);
        return parseServiceAction(result).ok;
      } catch {
        return false;
      }
    },
    async confirmOwner() {
      try {
        if ((await secrets.get(PASSWORD_KEY)) !== undefined) await deviceCheck();
        return true;
      } catch {
        return false;
      }
    },
    left() {
      ownerPassedAt = undefined;
    },
    async signIn(auth) {
      // Checked a moment ago to start this Linux: not again to open it. Counts once.
      const passed = ownerPassedAt !== undefined && deps.now() - ownerPassedAt < OWNER_PASSED_MS;
      ownerPassedAt = undefined;
      // Else raises the device-owner check itself whenever there is a stored login.
      const stored = await auth.unlockWithStoredRefresh(passed ? { checked: true } : undefined);
      if (stored !== "no-stored-token" && stored !== "password-required") return stored;
      if (!(await deps.deviceAuth.hasPasscode())) return "no-stored-token";
      // A refused login was read only after the check had passed.
      if (stored === "no-stored-token" && !passed) {
        try {
          await deviceCheck();
        } catch {
          return "cancelled";
        }
      }
      const password = await secrets.get(PASSWORD_KEY);
      return password === undefined ? "failed" : auth.unlockWithPassword(password);
    },
  };
}
