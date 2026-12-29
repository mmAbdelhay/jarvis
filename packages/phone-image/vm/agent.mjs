#!/usr/bin/env node
// Runs inside Jarvis's Linux on an iPhone or iPad and does what the app asks: one long-lived
// program, short commands, saving. They speak one JSON object per line over a console only the
// app and this program can reach. When something in the app wants a server here, the app asks and this
// program dials out to it: nothing has to listen for that on either side of a sleeping iPad.
import { spawn } from "node:child_process";
import {
  createWriteStream,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { connect } from "node:net";
import { totalmem } from "node:os";
import { ReadStream } from "node:tty";
import { pathToFileURL } from "node:url";

/** The app, as Linux sees it. */
const APP = "10.0.2.2";
const TAIL_BYTES = 64 * 1024;
const LOG_BYTES = 1024 * 1024;
const HEALTHY_MS = 60_000;
const DELAYS = [1_000, 4_000, 15_000];
const POLITE_MS = 15_000;

/** The newest bytes of a stream: a command's error is at its end. */
export function tail(limit = TAIL_BYTES) {
  let kept = Buffer.alloc(0);
  let truncated = false;
  return {
    add(chunk) {
      kept = Buffer.concat([kept, chunk]);
      if (kept.length > limit) {
        truncated = true;
        kept = kept.subarray(kept.length - limit);
      }
    },
    get text() {
      return kept.toString("utf8");
    },
    get truncated() {
      return truncated;
    },
  };
}

/** How long to wait before starting a crashed program again. A run that lasted a minute was
 *  healthy, so its crash starts the count again; the fourth crash in a row gives up. */
export function restarts(delays = DELAYS, healthyMs = HEALTHY_MS) {
  let used = 0;
  return (ranMs) => {
    if (ranMs >= healthyMs) used = 0;
    return delays[used++];
  };
}

/** The ports something listens on, from /proc/net/tcp and tcp6. */
export function listening(...tables) {
  const ports = new Set();
  for (const table of tables) {
    for (const line of table.split("\n").slice(1)) {
      const [, local, , state] = line.trim().split(/\s+/);
      if (state === "0A") ports.add(Number.parseInt(local.split(":").at(-1), 16));
    }
  }
  return [...ports].sort((a, b) => a - b);
}

/** Tells of the ports when they change, and again after `forget`: the app may be a new one. */
export function portWatch(read, tell) {
  let known;
  return {
    look() {
      const ports = read();
      if (ports.join() === known) return;
      known = ports.join();
      tell({ ev: "ports", ports });
    },
    forget() {
      known = undefined;
    },
  };
}

/** Calls `each` for every whole line. */
export function lines(each) {
  let rest = "";
  return (chunk) => {
    const parts = (rest + chunk).split("\n");
    rest = parts.pop() ?? "";
    for (const part of parts) if (part.trim() !== "") each(part);
  };
}

const lastLine = (text) =>
  text
    .split(/[\r\n]+/)
    .filter((line) => line.trim() !== "")
    .at(-1)
    ?.trim()
    .slice(0, 400) ?? "";

/**
 * The one long-lived program. deps: launch(argv, env) → { exited: Promise<code>, onOutput(fn),
 * end(): Promise }, tell(event), log(chunk), now(), sleep(ms).
 */
export function supervisor(deps) {
  let current;
  const report = (run, failure) =>
    deps.tell({ ev: "program", run, ...(failure ? { failure } : {}) });
  const loop = async (me, argv, env) => {
    const next = restarts();
    while (!me.stopping) {
      report("starting");
      const started = deps.now();
      const output = tail(4096);
      let child;
      try {
        child = deps.launch(argv, env);
      } catch (error) {
        return { code: "start", reason: error.message };
      }
      me.child = child;
      child.onOutput((chunk) => {
        output.add(chunk);
        deps.log(chunk);
      });
      let alive = true;
      deps.sleep(2_000).then(() => alive && !me.stopping && report("running"));
      const code = await child.exited;
      alive = false;
      await child.end();
      if (me.stopping) return undefined;
      const wait = next(deps.now() - started);
      if (wait === undefined) {
        return { code: "crashed", reason: lastLine(output.text) || `exit code ${code}` };
      }
      report("starting");
      await Promise.race([deps.sleep(wait), me.stopped]);
    }
    return undefined;
  };
  return {
    get busy() {
      return current !== undefined;
    },
    start(argv, env) {
      if (current) throw new Error("already running");
      const me = { stopping: false };
      me.stopped = new Promise((resolve) => {
        me.stop = resolve;
      });
      current = me;
      me.done = loop(me, argv, env).then((failure) => {
        current = undefined;
        report("idle", failure);
      });
    },
    async stop() {
      const me = current;
      if (!me) return;
      me.stopping = true;
      me.stop();
      await me.child?.end();
      await me.done;
    },
  };
}

/** What the app may ask. Throwing answers it with the message. */
export async function handle(request, deps) {
  switch (request.op) {
    case "hello":
      deps.setClock(request.now, request.zone);
      return { busy: deps.program.busy };
    case "start":
      deps.program.start(request.argv, request.env ?? {});
      return {};
    case "stop":
      await deps.program.stop();
      return {};
    case "run":
      return await deps.run(request.command, request.timeoutMs);
    case "open":
      deps.open(request.port, request.to, request.key);
      return {};
    case "packs":
      return { packs: deps.packs() };
    case "save":
      // Answered first: nothing can be said once Linux is being saved.
      setTimeout(() => deps.save(request.how), 0);
      return {};
    case "off":
      await deps.program.stop();
      setTimeout(() => deps.off(), 0);
      return {};
    default:
      throw new Error("unknown request");
  }
}

export async function answer(line, deps) {
  let id = null;
  try {
    const request = JSON.parse(line);
    id = request.id ?? null;
    return { id, ok: true, ...(await handle(request, deps)) };
  } catch (error) {
    return { id, ok: false, message: String(error.message).slice(0, 300) };
  }
}

/** Joins a server here to the app, which knows the connection by its key. */
export function join(port, to, key, dial = (at, host) => connect({ port: at, host })) {
  const app = dial(to, APP);
  app.on("error", () => app.destroy());
  app.on("connect", () => {
    app.write(`${key}\n`);
    const open = (host, next) => {
      const server = dial(port, host);
      let connected = false;
      server.on("connect", () => {
        connected = true;
        app.pipe(server).pipe(app);
        app.on("close", () => server.destroy());
      });
      server.on("error", () => (connected || !next ? app.destroy() : next()));
    };
    open("127.0.0.1", () => open("::1"));
  });
}

const field = (json, key) =>
  json === undefined ? undefined : new RegExp(`"${key}"\\s*:\\s*"([^"]*)"`).exec(json)?.[1];

/** "installed" only for a pack that was merged at the version on disk and built for this image. */
export function packStatus(pack, applied, base) {
  const version = field(pack, "version");
  const built = field(pack, "baseId");
  const whole = version && applied === version && built && built === field(base, "baseId");
  return whole ? "installed" : "broken";
}

function main() {
  const out = openSync("/dev/hvc0", "w");
  const tell = (event) => writeSync(out, `${JSON.stringify(event)}\n`);
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  let zone;
  let groups = 0;
  const base = () => ({
    HOME: "/root",
    TERM: "xterm-256color",
    PATH: "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
    LANG: "C.UTF-8",
    TMPDIR: "/tmp",
    ...(zone ? { TZ: zone } : {}),
  });

  /** In a group of its own, so whatever it starts can be ended with it. */
  const launch = (argv, env) => {
    const group = `/sys/fs/cgroup/jarvis-${++groups}`;
    mkdirSync(group);
    const child = spawn(
      "/bin/sh",
      ["-c", 'echo $$ > "$0/cgroup.procs" && exec "$@"', group, ...argv],
      {
        cwd: "/root",
        env: { ...base(), ...env },
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    const exited = new Promise((resolve) => {
      child.on("exit", (code, signal) => resolve(code ?? (signal ? 128 : -1)));
      child.on("error", () => resolve(-1));
    });
    const empty = () => readFileSync(`${group}/cgroup.procs`, "utf8").trim() === "";
    let ending;
    return {
      exited,
      onOutput(each) {
        child.stdout.on("data", each);
        child.stderr.on("data", each);
      },
      end: (politeMs = POLITE_MS) =>
        (ending ??= (async () => {
          try {
            child.kill("SIGTERM");
            for (let left = politeMs; left > 0 && child.exitCode === null; left -= 100) {
              if (child.signalCode !== null) break;
              await sleep(100);
            }
            for (let tries = 0; tries < 50 && !empty(); tries++) {
              writeFileSync(`${group}/cgroup.kill`, "1");
              await sleep(100);
            }
            rmdirSync(group);
          } catch {
            // Already gone.
          }
        })()),
    };
  };

  const folder = "/var/lib/jarvis/.vm-logs";
  mkdirSync(folder, { recursive: true });
  let size = 0;
  let log;
  const write = (chunk) => {
    try {
      if (!log || size + chunk.length > LOG_BYTES) {
        log?.end();
        const file = `${folder}/program.log`;
        size = statSync(file, { throwIfNoEntry: false })?.size ?? 0;
        if (size + chunk.length > LOG_BYTES) {
          renameSync(file, `${file}.1`);
          size = 0;
        }
        log = createWriteStream(file, { flags: "a" });
        // A full disk costs log lines, never Linux.
        log.on("error", () => {
          log = undefined;
        });
      }
      size += chunk.length;
      log.write(chunk);
    } catch {
      // Tried again with the next output.
    }
  };

  const deps = {
    program: supervisor({ launch, tell, log: write, now: () => performance.now(), sleep }),
    setClock(now, name) {
      if (typeof name === "string" && /^[A-Za-z][\w+-]*(\/[\w+-]+){0,2}$/.test(name)) zone = name;
      if (Number.isFinite(now) && Math.abs(Date.now() - now) > 1_000) {
        spawn("date", ["-s", `@${Math.round(now / 1000)}`], { stdio: "ignore" });
      }
    },
    async run(command, timeoutMs) {
      const output = tail();
      const child = launch(["/bin/bash", "-c", command], {});
      child.onOutput((chunk) => output.add(chunk));
      const limit = Math.min(Math.max(Number(timeoutMs) || 0, 1_000), 30 * 60_000);
      let timer;
      const code = await Promise.race([
        child.exited,
        new Promise((resolve) => {
          timer = setTimeout(resolve, limit);
        }),
      ]);
      clearTimeout(timer);
      await child.end(2_000);
      return {
        exitCode: code ?? -1,
        output: output.text,
        truncated: output.truncated,
        timedOut: code === undefined,
      };
    },
    open: join,
    packs() {
      const root = "/var/lib/jarvis-phone";
      const text = (file) => {
        try {
          return readFileSync(`${root}/${file}`, "utf8");
        } catch {
          return undefined;
        }
      };
      let names = [];
      try {
        names = readdirSync(`${root}/packs`);
      } catch {
        // None yet.
      }
      return Object.fromEntries(
        names
          .filter((name) => text(`packs/${name}/pack.json`) !== undefined)
          .map((name) => [
            name,
            packStatus(text(`packs/${name}/pack.json`), text(`applied/${name}`), text("base.json")),
          ]),
      );
    },
    save(how) {
      const put = (file, text) => writeFileSync(file, text);
      try {
        // Files Linux can read again are not worth saving time for.
        put("/proc/sys/vm/drop_caches", "1");
        // As large as it is: making it smaller first is slower than writing it.
        put("/sys/power/image_size", String(totalmem()));
        put("/sys/power/resume", readFileSync("/sys/class/block/vdc/dev", "utf8"));
        // "suspend": written to its disk and then asleep in memory, so it goes on at once when the
        // iPad kept the app, and from the disk when it did not.
        put("/sys/power/disk", how === "suspend" ? "suspend" : "shutdown");
        put("/sys/class/tty/ttyAMA0/power/wakeup", "enabled");
        put("/proc/sys/kernel/printk", "7");
        // Comes back when Linux goes on, however long that takes.
        put("/sys/power/state", "disk");
        put("/proc/sys/kernel/printk", "3");
        tell({ ev: "woke" });
        // iOS may have closed Jarvis meanwhile, and the new one has heard of none.
        ports.forget();
      } catch (error) {
        tell({ ev: "save-failed", why: String(error.message).slice(0, 200) });
      }
    },
    off() {
      spawn(
        "/run/jarvis-vm/busybox",
        [
          "sh",
          "-c",
          "sync; echo u > /proc/sysrq-trigger; busybox=/run/jarvis-vm/busybox; $busybox sleep 1; $busybox poweroff -f",
        ],
        { stdio: "ignore" },
      );
    },
  };

  const input = new ReadStream(openSync("/dev/hvc0", "r"));
  input.setRawMode?.(true);
  const take = lines((line) => void answer(line, deps).then(tell));
  input.setEncoding("utf8");
  input.on("data", take);

  const table = (name) => {
    try {
      return readFileSync(`/proc/net/${name}`, "utf8");
    } catch {
      return "";
    }
  };
  const ports = portWatch(() => listening(table("tcp"), table("tcp6")), tell);
  tell({ ev: "ready" });
  setInterval(ports.look, 500);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
