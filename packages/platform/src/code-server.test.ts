import { describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  codeServerKey,
  createCodeServerManager,
  createCodeServerExtensionInstaller,
  createRealCodeServerSpawner,
  type CodeServerPortStore,
  type CodeServerProcess,
  type CodeServerSpawner,
} from "./code-server.js";

class FakeProcess implements CodeServerProcess {
  killed = false;
  #listeners: ((code: number | null) => void)[] = [];
  kill(): void {
    this.killed = true;
  }
  onExit(listener: (code: number | null) => void): void {
    this.#listeners.push(listener);
  }
  emitExit(code: number | null): void {
    for (const listener of this.#listeners) listener(code);
  }
}

function manager(
  overrides: {
    spawn?: CodeServerSpawner;
    findFreePort?: () => Promise<number>;
    waitUntilReady?: (url: string) => Promise<boolean>;
    prepare?: () => Promise<void>;
    portMemory?: { store: CodeServerPortStore; isPortFree: (port: number) => Promise<boolean> };
  } = {},
) {
  const processes: FakeProcess[] = [];
  const spawnArgs: unknown[] = [];
  const spawn: CodeServerSpawner =
    overrides.spawn ??
    ((args) => {
      spawnArgs.push(args);
      const process = new FakeProcess();
      processes.push(process);
      return process;
    });
  const instance = createCodeServerManager({
    spawn,
    findFreePort: overrides.findFreePort ?? (() => Promise.resolve(51234)),
    waitUntilReady: overrides.waitUntilReady ?? (() => Promise.resolve(true)),
    userDataDir: "/jarvis/code-server/user-data",
    extensionsDir: "/jarvis/code-server/extensions",
    ...(overrides.prepare ? { prepare: overrides.prepare } : {}),
    ...(overrides.portMemory === undefined ? {} : { portMemory: overrides.portMemory }),
  });
  return { instance, processes, spawnArgs };
}

describe("createCodeServerManager", () => {
  it("starts a process and returns a ready URL", async () => {
    const { instance } = manager({ findFreePort: () => Promise.resolve(51234) });

    const result = await instance.open("/p/acme");

    expect(result).toEqual({
      ok: true,
      url: "http://127.0.0.1:51234/?folder=%2Fp%2Facme",
    });
  });

  it("passes the port, project path and Jarvis-managed dirs to the spawner", async () => {
    const { instance, spawnArgs } = manager({ findFreePort: () => Promise.resolve(9001) });

    await instance.open("/p/acme");

    expect(spawnArgs).toEqual([
      {
        port: 9001,
        userDataDir: "/jarvis/code-server/user-data",
        extensionsDir: "/jarvis/code-server/extensions",
        folderPath: "/p/acme",
      },
    ]);
  });

  it("reuses the running instance for a project already open, without spawning again", async () => {
    const { instance, processes } = manager();

    const first = await instance.open("/p/acme");
    const second = await instance.open("/p/acme");

    expect(second).toEqual(first);
    expect(processes).toHaveLength(1);
  });

  it("spawns a separate process per project", async () => {
    let port = 51000;
    const { instance, processes } = manager({ findFreePort: () => Promise.resolve(++port) });

    await instance.open("/p/acme");
    await instance.open("/p/storefront");

    expect(processes).toHaveLength(2);
  });

  it("kills the process and reports failure if it never becomes ready", async () => {
    const { instance, processes } = manager({ waitUntilReady: () => Promise.resolve(false) });

    const result = await instance.open("/p/acme");

    expect(result.ok).toBe(false);
    expect(processes[0]?.killed).toBe(true);
  });

  it("starts a fresh process if the project is reopened after its process exited", async () => {
    const { instance, processes } = manager();

    await instance.open("/p/acme");
    processes[0]?.emitExit(1);
    await instance.open("/p/acme");

    expect(processes).toHaveLength(2);
  });

  it("kills every running process on stopAll", async () => {
    const { instance, processes } = manager();
    await instance.open("/p/acme");
    await instance.open("/p/storefront");

    instance.stopAll();

    expect(processes.every((process) => process.killed)).toBe(true);
  });

  // Whatever the project's own path looks like, it must not break the URL
  // or let its characters be interpreted as extra query parameters.
  it("encodes a project path with spaces and special characters", async () => {
    const { instance } = manager();

    const result = await instance.open("/p/my project & co");

    expect(result.ok && result.url).toContain(encodeURIComponent("/p/my project & co"));
  });

  // Measured: a warm code-server takes ~1.2s to answer, a cold one ~9s.
  // `running` was only populated *after* readiness, so every open() during
  // that window spawned another process — a second click on Editor, or the
  // pre-warm on hover followed by the click it exists to serve, both did.
  // The extra process was then orphaned until quit, since the map only ever
  // remembers the last one.
  it("shares one spawn between callers that open the same project while it is starting", async () => {
    let release: (ready: boolean) => void = () => undefined;
    const { instance, processes } = manager({
      waitUntilReady: () =>
        new Promise<boolean>((resolve) => {
          release = resolve;
        }),
    });

    const first = instance.open("/p/acme");
    const second = instance.open("/p/acme");
    // findFreePort is awaited before the spawn, so the readiness probe only
    // exists after the microtask queue has drained once.
    await Promise.resolve();
    await Promise.resolve();
    release(true);

    expect(await second).toEqual(await first);
    expect(processes).toHaveLength(1);
  });

  it("still spawns per project when two projects are starting at once", async () => {
    let port = 51000;
    const { instance, processes } = manager({ findFreePort: () => Promise.resolve(++port) });

    await Promise.all([instance.open("/p/acme"), instance.open("/p/storefront")]);

    expect(processes).toHaveLength(2);
  });

  // The in-flight entry must be dropped on failure too, or a project that
  // failed once could never be retried without restarting Jarvis.
  it("retries after a start that failed, rather than handing back the failure forever", async () => {
    let ready = false;
    const { instance, processes } = manager({ waitUntilReady: () => Promise.resolve(ready) });

    const failed = await instance.open("/p/acme");
    ready = true;
    const second = await instance.open("/p/acme");

    expect(failed.ok).toBe(false);
    expect(second.ok).toBe(true);
    expect(processes).toHaveLength(2);
  });

  it("survives a spawner that throws", async () => {
    const { instance } = manager({
      spawn: () => {
        throw new Error("boom");
      },
    });

    const result = await instance.open("/p/acme");

    expect(result.ok).toBe(false);
  });
});

// An editor root is a *sub-folder* of the project (config `editors:`), so a
// running instance is identified by the pair, not by the project alone.
describe("createCodeServerManager rooted at a sub-folder", () => {
  it("opens code-server at the sub-folder, not at the project", async () => {
    const { instance, spawnArgs } = manager({ findFreePort: () => Promise.resolve(9001) });

    const result = await instance.open("/p/acme", "/p/acme/portal-vue");

    expect(spawnArgs).toEqual([
      {
        port: 9001,
        userDataDir: "/jarvis/code-server/user-data",
        extensionsDir: "/jarvis/code-server/extensions",
        folderPath: "/p/acme/portal-vue",
      },
    ]);
    expect(result.ok && result.url).toContain(encodeURIComponent("/p/acme/portal-vue"));
  });

  it("reuses the instance already running for the same root", async () => {
    const { instance, processes } = manager();

    const first = await instance.open("/p/acme", "/p/acme/portal-vue");
    const second = await instance.open("/p/acme", "/p/acme/portal-vue");

    expect(second).toEqual(first);
    expect(processes).toHaveLength(1);
  });

  // Two roots of one project are two editors, and the whole project is a
  // third — the key is (project, root), not project.
  it("spawns a separate instance per root of the same project", async () => {
    let port = 51000;
    const { instance, processes } = manager({ findFreePort: () => Promise.resolve(++port) });

    await instance.open("/p/acme");
    await instance.open("/p/acme", "/p/acme/portal-vue");
    await instance.open("/p/acme", "/p/acme/services/api");

    expect(processes).toHaveLength(3);
  });

  // The manager is the last line before a real process is started at a real
  // path, so it refuses an escape itself rather than trusting parseEditors
  // to have caught it — the same reasoning the API handlers' own
  // "refuse a path outside the project" check records.
  it("refuses a root outside the project, without spawning anything", async () => {
    const { instance, processes } = manager();

    const climbed = await instance.open("/p/acme", "/p/acme/../secrets");
    const elsewhere = await instance.open("/p/acme", "/etc");
    const sibling = await instance.open("/p/acme", "/p/acme-evil");

    expect(climbed.ok).toBe(false);
    expect(elsewhere.ok).toBe(false);
    expect(sibling.ok).toBe(false);
    expect(processes).toEqual([]);
  });

  it("accepts the project directory itself as a root", async () => {
    const { instance } = manager();

    expect((await instance.open("/p/acme", "/p/acme")).ok).toBe(true);
  });

  it("kills a sub-folder instance on stopAll", async () => {
    const { instance, processes } = manager();
    await instance.open("/p/acme", "/p/acme/portal-vue");

    instance.stopAll();

    expect(processes[0]?.killed).toBe(true);
  });
});

describe("createCodeServerManager stopping one instance", () => {
  it("kills that instance, forgets it, and leaves the others alone", async () => {
    const { instance, processes } = manager();

    await instance.open("/p", "/p");
    await instance.open("/p", "/p/web");
    expect(instance.runningKeys()).toHaveLength(2);
    expect(instance.runningKeys()).toContain(codeServerKey("/p", "/p"));

    instance.stop(codeServerKey("/p", "/p"));

    expect(processes[0]?.killed).toBe(true);
    expect(processes[1]?.killed).toBe(false);
    expect(instance.runningKeys()).toEqual([codeServerKey("/p", "/p/web")]);
  });

  it("ignores a key it is not running", () => {
    const { instance, processes } = manager();
    instance.stop(codeServerKey("/p", "/p"));
    expect(processes).toHaveLength(0);
  });

  // Stopping is only safe because open() starts it again — that is what makes
  // an idle editor's 200 MB worth giving back.
  it("starts a fresh process for a root it stopped", async () => {
    const { instance, processes } = manager();

    await instance.open("/p", "/p");
    instance.stop(codeServerKey("/p", "/p"));
    const result = await instance.open("/p", "/p");

    expect(result.ok).toBe(true);
    expect(processes).toHaveLength(2);
    expect(instance.runningKeys()).toEqual([codeServerKey("/p", "/p")]);
  });
});

/** An in-memory CodeServerPortStore, so these tests touch no file. */
function memoryStore(initial: Record<string, number> = {}): CodeServerPortStore & {
  entries: Record<string, number>;
} {
  const entries = { ...initial };
  return {
    entries,
    get: (key) => entries[key],
    set: (key, port) => {
      entries[key] = port;
    },
    ports: () => new Set(Object.values(entries)),
  };
}

// code-server keeps workspace trust, the layout and the open editors in the
// browser's IndexedDB, which is per *origin* — and the origin includes the
// port. A fresh random port on every start meant a fresh, empty origin: the
// trust prompt, a default layout and no open tabs after every restart (and
// the sidecar reaper restarts an idle editor every ten minutes). Reusing a
// root's port keeps the origin, and with it everything code-server saved.
describe("createCodeServerManager remembering a root's port", () => {
  const acme = codeServerKey("/p/acme", "/p/acme");

  it("starts on the port it remembered for the root, without picking a new one", async () => {
    let picked = 0;
    const store = memoryStore({ [acme]: 40100 });
    const { instance, spawnArgs } = manager({
      findFreePort: () => {
        picked++;
        return Promise.resolve(51234);
      },
      portMemory: { store, isPortFree: () => Promise.resolve(true) },
    });

    const result = await instance.open("/p/acme");

    expect(result).toEqual({ ok: true, url: "http://127.0.0.1:40100/?folder=%2Fp%2Facme" });
    expect(spawnArgs).toMatchObject([{ port: 40100 }]);
    expect(picked).toBe(0);
  });

  it("remembers the port a root was first started on", async () => {
    const store = memoryStore();
    const { instance } = manager({
      findFreePort: () => Promise.resolve(51234),
      portMemory: { store, isPortFree: () => Promise.resolve(true) },
    });

    await instance.open("/p/acme");

    expect(store.entries).toEqual({ [acme]: 51234 });
  });

  it("uses the same port again after the instance was stopped", async () => {
    let port = 51000;
    const store = memoryStore();
    const { instance, spawnArgs } = manager({
      findFreePort: () => Promise.resolve(++port),
      portMemory: { store, isPortFree: () => Promise.resolve(true) },
    });

    await instance.open("/p/acme");
    instance.stop(acme);
    await instance.open("/p/acme");

    expect(spawnArgs).toMatchObject([{ port: 51001 }, { port: 51001 }]);
  });

  it("picks and remembers a new port when the remembered one is taken", async () => {
    const store = memoryStore({ [acme]: 40100 });
    const { instance, spawnArgs } = manager({
      findFreePort: () => Promise.resolve(51234),
      portMemory: { store, isPortFree: (port) => Promise.resolve(port !== 40100) },
    });

    const result = await instance.open("/p/acme");

    expect(result.ok).toBe(true);
    expect(spawnArgs).toMatchObject([{ port: 51234 }]);
    expect(store.entries).toEqual({ [acme]: 51234 });
  });

  it("does not remember a port code-server never became ready on", async () => {
    const store = memoryStore();
    const { instance } = manager({
      findFreePort: () => Promise.resolve(51234),
      waitUntilReady: () => Promise.resolve(false),
      portMemory: { store, isPortFree: () => Promise.resolve(true) },
    });

    await instance.open("/p/acme");

    expect(store.entries).toEqual({});
  });

  // Handing root B a port root A remembers would take A's origin — and
  // A's trust, layout and tabs — the next time A is opened while B runs.
  it("does not hand a new root a port another root remembers", async () => {
    const ports = [40100, 40100, 51234];
    const store = memoryStore({ [codeServerKey("/p/other", "/p/other")]: 40100 });
    const { instance, spawnArgs } = manager({
      findFreePort: () => Promise.resolve(ports.shift() ?? 59999),
      portMemory: { store, isPortFree: () => Promise.resolve(true) },
    });

    await instance.open("/p/acme");

    expect(spawnArgs).toMatchObject([{ port: 51234 }]);
  });

  it("still starts if every pick collides with a remembered port", async () => {
    const store = memoryStore({ [codeServerKey("/p/other", "/p/other")]: 40100 });
    const { instance } = manager({
      findFreePort: () => Promise.resolve(40100),
      portMemory: { store, isPortFree: () => Promise.resolve(true) },
    });

    const result = await instance.open("/p/acme");

    expect(result.ok).toBe(true);
  });

  it("keeps each root of a project on its own remembered port", async () => {
    const api = codeServerKey("/p/acme", "/p/acme/api");
    const store = memoryStore({ [acme]: 40100, [api]: 40200 });
    const { instance, spawnArgs } = manager({
      portMemory: { store, isPortFree: () => Promise.resolve(true) },
    });

    await instance.open("/p/acme");
    await instance.open("/p/acme", "/p/acme/api");

    expect(spawnArgs).toMatchObject([{ port: 40100 }, { port: 40200 }]);
  });
});

describe("createRealCodeServerSpawner", () => {
  it("reports a missing binary as an exit rather than crashing the process", async () => {
    // code-server is resolved on PATH, and a binary that is not there
    // arrives as an async "error" event, not a throw. Unhandled, it takes
    // the whole app down rather than disabling one button. PATH is emptied
    // so the lookup fails on a machine that does have code-server too.
    const path = process.env["PATH"];
    process.env["PATH"] = "";
    try {
      const spawned = createRealCodeServerSpawner()({
        port: 4455,
        userDataDir: "/tmp/jarvis-test/user-data",
        extensionsDir: "/tmp/jarvis-test/extensions",
        folderPath: "/tmp/jarvis-test",
      });

      const code = await new Promise<number | null>((resolve) => {
        spawned.onExit(resolve);
      });
      expect(code).toBeNull();
    } finally {
      process.env["PATH"] = path;
    }
  });
});

describe("createRealCodeServerSpawner PATH", () => {
  // The bug this covers: launched from Finder, a GUI app's PATH is
  // /usr/bin:/bin:/usr/sbin:/sbin — Homebrew's bin is not on it, so
  // `code-server` was never found and the Editor button failed silently in
  // the installed build while working perfectly from `pnpm start`. The
  // spawner therefore has to take the environment it is given (main.ts
  // hands it a login shell's) rather than inherit this process's.
  it("resolves the binary on the PATH it is handed, not the ambient one", async () => {
    const dir = await mkdtemp(join(tmpdir(), "code-server-path-"));
    const marker = join(dir, "ran");
    // A shell script, or on Windows the .cmd shim an npm install actually
    // leaves — which only cmd.exe can run, and only a PATHEXT lookup finds.
    await writeFile(
      join(dir, process.platform === "win32" ? "code-server.cmd" : "code-server"),
      process.platform === "win32"
        ? `@echo off\r\ntype nul > "${marker}"\r\n`
        : // Redirection rather than `touch`: the fake runs with only `dir` on
          // its PATH, so it cannot call out to /usr/bin for anything.
          `#!/bin/sh\n: > ${marker}\n`,
      { mode: 0o755 },
    );

    // Emptied, so a machine that really has code-server installed cannot
    // pass this test by accident.
    const ambient = process.env["PATH"];
    process.env["PATH"] = "";
    try {
      const spawned = createRealCodeServerSpawner(
        { PATH: dir },
        process.platform,
      )({
        port: 4455,
        userDataDir: join(dir, "user-data"),
        extensionsDir: join(dir, "extensions"),
        folderPath: dir,
      });

      const code = await new Promise<number | null>((resolve) => {
        spawned.onExit(resolve);
      });
      expect(code).toBe(0);
      expect(existsSync(marker)).toBe(true);
    } finally {
      process.env["PATH"] = ambient;
    }
  });
});

describe("createCodeServerManager prepare (extension install)", () => {
  it("runs once, before the first spawn, however many editors open at once", async () => {
    const order: string[] = [];
    let release!: () => void;
    const prepare = () => {
      order.push("prepare");
      return new Promise<void>((r) => {
        release = r;
      });
    };
    const { instance, spawnArgs } = manager({
      prepare,
      spawn: (args) => {
        order.push(`spawn ${args.folderPath}`);
        spawnArgs.push(args);
        return new FakeProcess();
      },
    });
    const a = instance.open("/p/a");
    const b = instance.open("/p/b");
    await new Promise((r) => setTimeout(r, 0));
    expect(order).toEqual(["prepare"]);
    release();
    await Promise.all([a, b]);
    await instance.open("/p/c");
    expect(order).toEqual(["prepare", "spawn /p/a", "spawn /p/b", "spawn /p/c"]);
  });

  it("never blocks the editor when the install fails", async () => {
    const { instance } = manager({ prepare: () => Promise.reject(new Error("no")) });
    expect(await instance.open("/p/a")).toMatchObject({ ok: true });
  });
});

describe.skipIf(process.platform === "win32")("createCodeServerExtensionInstaller", () => {
  it("installs the vsix offline into Jarvis's own profile dirs", async () => {
    const dir = await mkdtemp(join(tmpdir(), "jarvis-cs-install-"));
    const argsFile = join(dir, "args");
    const bin = join(dir, "code-server");
    await writeFile(bin, `#!/bin/sh\nprintf '%s\\n' "$@" > '${argsFile}'\n`, { mode: 0o755 });
    const vsix = join(dir, "jarvis-coedit.vsix");
    await writeFile(vsix, "x");
    const install = createCodeServerExtensionInstaller(
      { ...process.env, PATH: dir },
      process.platform,
      { vsix: () => vsix, userDataDir: "/u", extensionsDir: "/e" },
    );
    await install();
    const { readFile } = await import("node:fs/promises");
    expect((await readFile(argsFile, "utf8")).trim().split("\n")).toEqual([
      "--install-extension",
      vsix,
      "--force",
      "--extensions-dir",
      "/e",
      "--user-data-dir",
      "/u",
    ]);
  });

  it("does nothing without a built vsix, and survives a missing binary", async () => {
    const dir = await mkdtemp(join(tmpdir(), "jarvis-cs-install-"));
    await createCodeServerExtensionInstaller({ PATH: "" }, process.platform, {
      vsix: () => join(dir, "missing.vsix"),
      userDataDir: "/u",
      extensionsDir: "/e",
    })();
    await writeFile(join(dir, "x.vsix"), "x");
    await createCodeServerExtensionInstaller({ PATH: "" }, process.platform, {
      vsix: () => join(dir, "x.vsix"),
      userDataDir: "/u",
      extensionsDir: "/e",
    })();
  });
});
