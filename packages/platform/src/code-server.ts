import { existsSync } from "node:fs";
import { createServer } from "node:net";
import { spawn } from "node:child_process";
import { spawnTarget } from "./executable.js";
import { isAbsolute, relative } from "node:path";
import { resolveEnv, type EnvSource } from "./pty.js";

/**
 * One entry of a project's `editors:` list in jarvis.yaml: a folder inside
 * the project that the Editor button can be rooted at, and the name shown
 * for it. `path` is always relative to the project directory — see
 * parseEditors (desktop/src/config.ts) for why an absolute one is refused.
 */
export type EditorRoot = { name: string; path: string };

/** Project name to that project's editor roots. A project absent from this
 *  record keeps the original behaviour: the editor opens at the project
 *  directory itself. Most projects have no entry. */
export type EditorsConfig = Record<string, EditorRoot[]>;

export type CodeServerProcess = {
  kill(): void;
  onExit(listener: (code: number | null) => void): void;
};

export type CodeServerSpawner = (args: {
  port: number;
  userDataDir: string;
  extensionsDir: string;
  /** The folder code-server is rooted at: the project directory, or one of
   *  its configured editor roots. Named for what it is rather than
   *  "projectPath", since the two stopped being the same thing. */
  folderPath: string;
}) => CodeServerProcess;

export type CodeServerResult = { ok: true; url: string } | { ok: false; detail: string };

/**
 * The key one code-server instance is filed under: the project *and* the
 * folder it is rooted at, since two roots of one project are two processes.
 *
 * Exported because the sidecar reaper has to name the instances a project's
 * open editor tabs still need, and it builds those names from config — from
 * the other end entirely. Two hand-rolled copies of this join is precisely
 * the drift that would have the reaper stop the editor you are typing in.
 *
 * NUL is the separator because it is the one byte a path cannot contain.
 */
export function codeServerKey(projectPath: string, folderPath: string): string {
  return `${projectPath}\u0000${folderPath}`;
}

export type CodeServerManager = {
  /** Starts (or reuses) a code-server instance rooted at `folderPath` (the
   *  project directory when omitted) and returns the URL once it is
   *  actually accepting connections. A `folderPath` outside `projectPath`
   *  is refused rather than opened. */
  open(projectPath: string, folderPath?: string): Promise<CodeServerResult>;
  /** Kills one instance and forgets it, so the next open() starts a fresh
   *  one. The key is the one `runningKeys` hands back — the
   *  (project, root) pair, since two roots of one project are two processes. An unknown key is a no-op.
   *
   *  Stopping is safe precisely because open() restarts: nothing about a
   *  running instance is state the user owns. createSidecarReaper is what
   *  decides an instance has gone unneeded for long enough. */
  stop(key: string): void;
  /** Every key `stop` would act on — what the reaper sweeps. */
  runningKeys(): string[];
  /** Kills every running instance — called on app quit. Each instance is a
   *  live child process; it does not go away with the window on its own. */
  stopAll(): void;
};

/**
 * The port each (project, root) last ran code-server on, keyed by
 * codeServerKey. It exists because code-server keeps workspace trust, the
 * workbench layout and the open editors in the browser's IndexedDB, and
 * IndexedDB is per *origin* — `http://127.0.0.1:<port>`. A new port is a new,
 * empty origin: the "Do you trust the authors?" prompt, a default layout and
 * no open tabs, on every start. Reusing the port reuses the origin.
 */
export type CodeServerPortStore = {
  get(key: string): number | undefined;
  set(key: string, port: number): void;
  /** Every port remembered for any key. */
  ports(): Set<number>;
};

export type CodeServerManagerDeps = {
  spawn: CodeServerSpawner;
  findFreePort: () => Promise<number>;
  /** Polls `url` until code-server answers or the attempt is given up on. */
  waitUntilReady: (url: string) => Promise<boolean>;
  userDataDir: string;
  extensionsDir: string;
  /** Runs once, before the first spawn: installs the bundled jarvis-coedit extension
   *  (createCodeServerExtensionInstaller). A failure never blocks the editor. */
  prepare?: () => Promise<void>;
  /** Keeps each root on the port it ran on before. Absent, every start
   *  takes a fresh port. See CodeServerPortStore for why it matters. */
  portMemory?: {
    store: CodeServerPortStore;
    isPortFree: (port: number) => Promise<boolean>;
  };
};

/** How many fresh picks may land on a port another root remembers before
 *  one is taken anyway. The OS hands out ephemeral ports from a range of
 *  ~28k, so a repeat is rare; a bound keeps a pathological picker from
 *  spinning, and the cost of giving up is only the other root's state. */
const FRESH_PORT_ATTEMPTS = 5;

/**
 * One code-server process per (project, root), started lazily on first use
 * and reused after that — reopening a root you already have open returns
 * the same URL without spawning a second instance. A project with no
 * configured root has exactly one, at the project directory, which is what
 * "one per project" meant before `editors:` existed. The real filesystem/
 * network/process wiring lives behind the injected deps (createCodeServer*
 * below), so this orchestration — reuse, one-per-project, cleanup on a
 * failed readiness check, cleanup on exit — is testable with a fake process
 * and no real port or binary.
 */
export function createCodeServerManager(deps: CodeServerManagerDeps): CodeServerManager {
  const running = new Map<string, { url: string; process: CodeServerProcess }>();
  // Projects whose process has been spawned but has not answered yet.
  // `running` is only populated once readiness is confirmed, and readiness
  // was measured at ~1.2s warm and ~9s cold — a long window in which a
  // second open() (an impatient second click, or the pre-warm on hover
  // followed by the click it exists to serve) used to spawn a *second*
  // code-server and orphan one of them until quit. Sharing the in-flight
  // promise is also what makes pre-warming free: the click costs nothing
  // beyond whatever is left of a start already under way.
  const starting = new Map<string, Promise<CodeServerResult>>();
  let prepared: Promise<void> | undefined;

  /** The root's remembered port if nothing holds it now, otherwise a fresh
   *  one that no other root has a claim on. Not `async` itself, so that
   *  without port memory the spawn happens exactly as soon as it always did. */
  function choosePort(key: string): Promise<number> {
    const memory = deps.portMemory;
    return memory === undefined ? deps.findFreePort() : chooseRememberedPort(key, memory);
  }

  async function chooseRememberedPort(
    key: string,
    memory: NonNullable<CodeServerManagerDeps["portMemory"]>,
  ): Promise<number> {
    const remembered = memory.store.get(key);
    if (remembered !== undefined && (await memory.isPortFree(remembered))) return remembered;

    const claimed = memory.store.ports();
    let port = await deps.findFreePort();
    for (let attempt = 1; attempt < FRESH_PORT_ATTEMPTS && claimed.has(port); attempt++) {
      port = await deps.findFreePort();
    }
    return port;
  }

  async function start(projectPath: string, folderPath: string): Promise<CodeServerResult> {
    if (deps.prepare !== undefined) {
      const prepare = deps.prepare;
      prepared ??= Promise.resolve()
        .then(prepare)
        .catch(() => undefined);
      await prepared;
    }
    const key = codeServerKey(projectPath, folderPath);
    let port: number;
    let process: CodeServerProcess;
    try {
      port = await choosePort(key);
      process = deps.spawn({
        port,
        userDataDir: deps.userDataDir,
        extensionsDir: deps.extensionsDir,
        folderPath,
      });
    } catch (error) {
      return { ok: false, detail: error instanceof Error ? error.message : String(error) };
    }

    const url = `http://127.0.0.1:${port}/?folder=${encodeURIComponent(folderPath)}`;

    const ready = await deps.waitUntilReady(url);
    if (!ready) {
      process.kill();
      return { ok: false, detail: "code-server did not become ready in time" };
    }

    // Only once it is up: a port code-server could not serve on is not one
    // worth coming back to.
    if (deps.portMemory?.store.get(key) !== port) deps.portMemory?.store.set(key, port);
    running.set(key, { url, process });
    process.onExit(() => running.delete(key));
    return { ok: true, url };
  }

  return {
    open(projectPath, folderPath = projectPath) {
      if (!isInside(projectPath, folderPath)) {
        return Promise.resolve({ ok: false, detail: "editor root is outside the project" });
      }

      // The pair, not the project: two roots of one project are two
      // editors, and each needs its own process rooted where it belongs.
      // It is also the key the in-flight map must use, or a start for one
      // root would be handed back as the answer for another.
      const key = codeServerKey(projectPath, folderPath);

      const existing = running.get(key);
      if (existing !== undefined) return Promise.resolve({ ok: true, url: existing.url });

      const inFlight = starting.get(key);
      if (inFlight !== undefined) return inFlight;

      const attempt = start(projectPath, folderPath);
      starting.set(key, attempt);
      // Cleared on failure as well as success, or a root that failed to
      // start once could never be retried without restarting Jarvis.
      void attempt.then(
        () => starting.delete(key),
        () => starting.delete(key),
      );
      return attempt;
    },

    stop(key) {
      const instance = running.get(key);
      if (instance === undefined) return;
      running.delete(key);
      instance.process.kill();
    },

    runningKeys() {
      return [...running.keys()];
    },

    stopAll() {
      for (const { process } of running.values()) process.kill();
      running.clear();
    },
  };
}

/**
 * Whether `folderPath` is `projectPath` or something under it, decided on
 * the strings alone. Deliberately not resolvesInside(): this runs before a
 * process is spawned, not before a file is read, and the paths it judges
 * come from parseEditors — which already refuses anything absolute or
 * climbing, so there is no symlink to chase, only a last check that the
 * two layers agree.
 */
function isInside(projectPath: string, folderPath: string): boolean {
  const rel = relative(projectPath, folderPath);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** Asks the OS for a free TCP port by binding to port 0 and reading back
 *  what it chose, then releasing it immediately. There is a narrow race
 *  (something else could claim the port between this call returning and
 *  code-server binding it) — accepted, same as any "find a free port then
 *  hand it to a different process" pattern; a bind failure surfaces as an
 *  ordinary readiness-timeout in open() above, not a crash. */
export function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => {
        if (address === null || typeof address === "string") {
          reject(new Error("Could not determine a free port"));
          return;
        }
        resolve(address.port);
      });
    });
  });
}

/** How long to wait between readiness probes. Measured against a real
 *  code-server: the earliest instant it answered was 1087ms, and the old
 *  300ms grid resolved at 1261ms — up to a fifth of a second of a warm open
 *  spent asleep on a server that was already up. A loopback GET that is
 *  refused costs microseconds, so the grid can be much finer; 25ms bounds
 *  the waste at roughly the cost of one refused connection. It is not the
 *  bulk of the wait (process boot is), but it is the part that was ours. */
const READY_POLL_INTERVAL_MS = 25;

/** Polls `url` with plain GET requests until code-server answers with any
 *  HTTP response (even an auth challenge counts — the process is up) or
 *  `timeoutMs` elapses. */
export function waitUntilReady(url: string, timeoutMs = 15_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;

  return new Promise((resolve) => {
    const attempt = (): void => {
      fetch(url, { signal: AbortSignal.timeout(1_000) })
        .then(() => resolve(true))
        .catch(() => {
          if (Date.now() >= deadline) {
            resolve(false);
            return;
          }
          setTimeout(attempt, READY_POLL_INTERVAL_MS);
        });
    };
    attempt();
  });
}

/**
 * The real spawner: `code-server` bound to loopback only, no auth (safe
 * because nothing outside this machine's own processes can reach 127.0.0.1
 * on a port only Jarvis knows), pointed at one folder — a project, or a
 * configured root inside it.
 *
 * `env` is not a detail: `code-server` is resolved on PATH, and a GUI app's
 * PATH is `/usr/bin:/bin:/usr/sbin:/sbin` — not the login shell's, and not
 * where Homebrew or npm put the binary. Inheriting this process's
 * environment therefore worked from `pnpm start` and failed in the
 * installed build, where the missing binary arrives as the "error" event
 * below and is reported as an ordinary readiness failure: a dead Editor
 * button with nothing said about why. main.ts hands this a login shell's
 * PATH, the same one headlamp and docker already get.
 *
 * `--auth none` is a real trade-off, not a default taken lightly: anything
 * already running as this user on this Mac could in principle reach the
 * port and use code-server's own terminal. Binding to loopback keeps it off
 * the network; there is currently no further access control beyond that.
 */
export function createRealCodeServerSpawner(
  env: EnvSource = process.env,
  platform?: NodeJS.Platform,
  options: {
    /** Asks for this session cookie instead of `--auth none`: on a phone any app can reach
     *  127.0.0.1, so loopback alone does not keep the editor's terminal to Jarvis. */
    hashedPassword?: string;
  } = {},
): CodeServerSpawner {
  return ({ port, userDataDir, extensionsDir, folderPath }) => {
    const resolvedEnv = resolveEnv(env);
    // Through spawnTarget so an npm-installed `code-server.cmd` on Windows is
    // found and started the way Node insists on. A pass-through everywhere
    // else — see executable.ts.
    const target = spawnTarget(
      "code-server",
      [
        "--auth",
        options.hashedPassword === undefined ? "none" : "password",
        "--bind-addr",
        `127.0.0.1:${port}`,
        "--user-data-dir",
        userDataDir,
        "--extensions-dir",
        extensionsDir,
        "--disable-telemetry",
        "--disable-update-check",
        folderPath,
      ],
      resolvedEnv,
      platform ?? "linux",
    );
    const child = spawn(target.file, target.args, {
      stdio: "ignore",
      env:
        options.hashedPassword === undefined
          ? resolvedEnv
          : { ...resolvedEnv, HASHED_PASSWORD: options.hashedPassword },
      ...("windowsVerbatimArguments" in target ? { windowsVerbatimArguments: true } : {}),
    });

    const exitListeners: ((code: number | null) => void)[] = [];
    // A code-server that is not installed arrives as an async "error"
    // event, not a throw. Left unhandled it takes the process down; treated
    // as an exit it becomes an ordinary "never reported a port" failure the
    // caller already handles. Same as dbgate.ts and headlamp.ts.
    child.on("error", () => {
      for (const listener of exitListeners) listener(null);
    });

    return {
      kill: () => child.kill(),
      onExit: (listener) => {
        exitListeners.push(listener);
        child.on("exit", (code) => listener(code));
      },
    };
  };
}

/**
 * Installs the jarvis-coedit .vsix into Jarvis's own code-server profile: `code-server
 * --install-extension <vsix> --force` with the same --extensions-dir and --user-data-dir the
 * spawner uses. A local file, so no marketplace and no network. Resolves however it ends (a
 * missing binary, a non-zero exit, a timeout that kills it): the editor works without it, only
 * live co-editing does not.
 */
export function createCodeServerExtensionInstaller(
  env: EnvSource,
  platform: NodeJS.Platform,
  opts: {
    /** The built .vsix, or undefined when there is none (a dev tree that skipped the bundle). */
    vsix: () => string | undefined;
    userDataDir: string;
    extensionsDir: string;
    timeoutMs?: number;
    log?: (line: string) => void;
  },
): () => Promise<void> {
  return () =>
    new Promise<void>((resolve) => {
      const vsix = opts.vsix();
      if (vsix === undefined || !existsSync(vsix)) {
        opts.log?.("jarvis-coedit extension not built; live co-editing in the editor is off");
        resolve();
        return;
      }
      const resolvedEnv = resolveEnv(env);
      const target = spawnTarget(
        "code-server",
        [
          "--install-extension",
          vsix,
          "--force",
          "--extensions-dir",
          opts.extensionsDir,
          "--user-data-dir",
          opts.userDataDir,
        ],
        resolvedEnv,
        platform,
      );
      const child = spawn(target.file, target.args, {
        stdio: "ignore",
        env: resolvedEnv,
        ...("windowsVerbatimArguments" in target ? { windowsVerbatimArguments: true } : {}),
      });
      const timer = setTimeout(() => child.kill(), opts.timeoutMs ?? 60_000);
      timer.unref();
      const done = (code: number | null): void => {
        clearTimeout(timer);
        if (code !== 0) opts.log?.(`jarvis-coedit extension install failed (${String(code)})`);
        resolve();
      };
      child.on("error", () => done(null));
      child.on("exit", (code) => done(code));
    });
}
