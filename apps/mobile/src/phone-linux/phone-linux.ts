/**
 * The typed face of modules/phone-linux. Takes the native module as a parameter, so it can be
 * tested without one, and answers "unsupported" wherever there is none (the browser, another
 * processor). `index.ts` binds it to the real module.
 */

export type InstallPhase = "download" | "verify" | "unpack" | "finish";

/** install: the last install failed. crashed: the program kept dying. killed: Android ended it. */
export type FailureCode = "install" | "crashed" | "killed" | "start";

export type PhoneLinuxState =
  | { status: "unsupported" }
  | { status: "not-installed" }
  | {
      status: "installing";
      phase: InstallPhase;
      done: number;
      /** Null while the phase cannot say how far along it is. */
      total: number | null;
      version: string | null;
      /** The pack being added to the image; absent when the image itself is installing. */
      pack?: string;
    }
  /** `byPerson`: with the notification's Stop, which the app need not have been open to see.
   *  `saved`: put away as it ran, on an iPhone or iPad, and it goes on from there. */
  | { status: "stopped"; version: string | null; byPerson?: true; saved?: true }
  | { status: "starting" | "running"; version: string | null }
  | { status: "failed"; code: FailureCode; reason: string; version: string | null };

export interface InstallRequest {
  /** An absolute path, a file:// address or an https:// address of a .tar.gz image. */
  source: string;
  sha256: string;
  version: string;
  /** The image's size once unpacked, for the free-space check. Estimated when absent. */
  unpackedBytes?: number;
}

export interface PackRequest {
  name: string;
  source: string;
  sha256: string;
  /** Must be the installed image's. */
  version: string;
  unpackedBytes?: number;
  /** Run in the guest once the files are down, to finish the pack. */
  applyCommand: string;
}

/** `broken`: cut short, or not built for this image. Adding it again repairs it. */
export interface Packs {
  installed: string[];
  broken: string[];
}

export interface RunResult {
  /** -1 when it timed out. */
  exitCode: number;
  /** The last 64 KB of stdout and stderr together. */
  output: string;
  truncated: boolean;
  timedOut: boolean;
}

export interface NativePhoneLinux {
  isSupported(): boolean;
  state(): unknown;
  install(source: string, sha256: string, version: string, unpackedBytes: number): Promise<void>;
  cancelInstall(): void;
  installPack(
    name: string,
    source: string,
    sha256: string,
    version: string,
    unpackedBytes: number,
    applyCommand: string,
  ): Promise<void>;
  packs(): unknown;
  start(program: string, args: string[], env: Record<string, string>): Promise<void>;
  stop(): Promise<void>;
  run(command: string, timeoutMs: number): Promise<unknown>;
  remove(userData: boolean): Promise<void>;
  isAwake?(): boolean;
  wake?(timeoutMs: number): Promise<boolean>;
  addListener(event: "onStateChange", listener: (state: unknown) => void): { remove(): void };
}

export interface PhoneLinux {
  readonly supported: boolean;
  /** iOS lets Linux run only once a computer has allowed it for this launch. True on Android. */
  awake(): boolean;
  /** Waits that long for a computer to allow it. */
  wake(timeoutMs: number): Promise<boolean>;
  state(): PhoneLinuxState;
  /** Called on every change, install progress included. Returns the unsubscribe. */
  subscribe(listener: (state: PhoneLinuxState) => void): () => void;
  /** Rejects with code ERR_PHONE_LINUX_CANCELLED after cancelInstall(). */
  install(request: InstallRequest): Promise<void>;
  cancelInstall(): void;
  /** Linux must be stopped. cancelInstall() cancels this too. */
  installPack(request: PackRequest): Promise<void>;
  /** What the installed image itself holds, read from its files. */
  packs(): Packs;
  /** One long-lived program; resolves once asked for, the state says how it goes. */
  start(program: string, args?: string[], env?: Record<string, string>): Promise<void>;
  stop(): Promise<void>;
  /** A short setup command, run by bash. */
  run(command: string, timeoutMs: number): Promise<RunResult>;
  /** Deletes the image. The user's work goes too only with `userData: true`. */
  remove(options?: { userData?: boolean }): Promise<void>;
}

export class PhoneLinuxUnsupported extends Error {
  readonly code = "ERR_PHONE_LINUX_UNSUPPORTED";
  constructor() {
    super("this phone or build cannot run Linux");
  }
}

const PHASES: readonly InstallPhase[] = ["download", "verify", "unpack", "finish"];
const FAILURES: readonly FailureCode[] = ["install", "crashed", "killed", "start"];

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

export function parseState(raw: unknown): PhoneLinuxState {
  const map = record(raw);
  const version = typeof map.version === "string" ? map.version : null;
  switch (map.status) {
    case "unsupported":
    case "not-installed":
      return { status: map.status };
    case "stopped":
      return {
        status: "stopped",
        version,
        ...(map.byPerson === true ? { byPerson: true } : {}),
        ...(map.saved === true ? { saved: true } : {}),
      };
    case "starting":
    case "running":
      return { status: map.status, version };
    case "installing":
      return {
        status: "installing",
        phase: PHASES.find((phase) => phase === map.phase) ?? "download",
        done: typeof map.done === "number" && map.done > 0 ? map.done : 0,
        total: typeof map.total === "number" && map.total > 0 ? map.total : null,
        version,
        ...(typeof map.pack === "string" ? { pack: map.pack } : {}),
      };
    case "failed":
      return {
        status: "failed",
        code: FAILURES.find((code) => code === map.code) ?? "start",
        reason: typeof map.reason === "string" ? map.reason : "",
        version,
      };
    default:
      // A native side newer than this code: say something is wrong rather than invent "stopped".
      return { status: "failed", code: "start", reason: "unreadable state", version };
  }
}

export function parsePacks(raw: unknown): Packs {
  const packs: Packs = { installed: [], broken: [] };
  for (const [name, status] of Object.entries(record(raw))) {
    if (status === "installed") packs.installed.push(name);
    else packs.broken.push(name);
  }
  return packs;
}

export function parseRunResult(raw: unknown): RunResult {
  const map = record(raw);
  return {
    exitCode: typeof map.exitCode === "number" ? map.exitCode : -1,
    output: typeof map.output === "string" ? map.output : "",
    truncated: map.truncated === true,
    timedOut: map.timedOut === true,
  };
}

export function createPhoneLinux(native: NativePhoneLinux | null): PhoneLinux {
  const module = native?.isSupported() ? native : null;
  const refuse = () => Promise.reject(new PhoneLinuxUnsupported());
  return {
    supported: module !== null,
    awake: () => module?.isAwake?.() ?? true,
    wake: (timeoutMs) => module?.wake?.(timeoutMs) ?? Promise.resolve(true),
    state: () => (module ? parseState(module.state()) : { status: "unsupported" }),
    subscribe(listener) {
      const subscription = module?.addListener("onStateChange", (raw) => listener(parseState(raw)));
      return () => subscription?.remove();
    },
    install: (request) =>
      module
        ? module.install(
            request.source,
            request.sha256,
            request.version,
            request.unpackedBytes ?? 0,
          )
        : refuse(),
    cancelInstall: () => module?.cancelInstall(),
    installPack: (request) =>
      module
        ? module.installPack(
            request.name,
            request.source,
            request.sha256,
            request.version,
            request.unpackedBytes ?? 0,
            request.applyCommand,
          )
        : refuse(),
    packs: () => parsePacks(module?.packs()),
    start: (program, args = [], env = {}) => (module ? module.start(program, args, env) : refuse()),
    // Nothing runs where nothing is supported, so stopping and removing have already happened.
    stop: () => (module ? module.stop() : Promise.resolve()),
    run: (command, timeoutMs) =>
      module ? module.run(command, timeoutMs).then(parseRunResult) : refuse(),
    remove: (options) => (module ? module.remove(options?.userData === true) : Promise.resolve()),
  };
}
