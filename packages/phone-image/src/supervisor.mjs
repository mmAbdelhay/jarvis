// `jarvis-phone run`: the one long-running program on the phone. It runs jarvisd, owns the
// services, and answers the one-shot commands that cannot keep a process alive themselves.
import { join } from "node:path";
import { openPairing } from "./pair.mjs";

/** jarvisd exits with this to be started again (Settings' Restart). */
const RESTART_CODE = 75;
/** The app ends everything about 15 s after asking, so servers get less than that here. */
const SHUTDOWN_STOP_MS = 10_000;

/** One request from a one-shot command. deps: services, connect(), packs(), now, sleep. */
export async function handle(request, deps) {
  if (request.op === "ping") return {};
  if (request.op === "pair") {
    const client = await deps.connect();
    const pairing = await openPairing(client, request.name, deps).catch((error) => {
      client.close();
      throw error;
    });
    pairing.done.then(
      (outcome) => deps.log(`pairing ${outcome}`),
      (error) => deps.log(`pairing failed: ${error.message}`),
    );
    return { link: pairing.link, expiresAt: pairing.expiresAt };
  }
  if (request.op === "service") {
    if (request.action === "list") {
      return { services: deps.services.list(), processes: deps.services.processes() };
    }
    if (request.action === "start") {
      return { service: await deps.services.start(request.name) };
    }
    if (request.action === "stop") return { service: await deps.services.stop(request.name) };
  }
  throw Object.assign(new Error("Unknown request"), { code: "usage" });
}

export async function answer(line, deps) {
  try {
    return { ok: true, ...(await handle(JSON.parse(line), deps)) };
  } catch (error) {
    return { ok: false, error: error.code ?? "failed", message: error.message };
  }
}

/**
 * Removes what a crash or a phone restart left of jarvisd, only when its process is really gone:
 * nobody answers on the socket and the recorded pid is dead. A live pid that does not answer is
 * left to jarvisd's own lock, which waits for it before taking over.
 */
export async function cleanStaleDaemonLock(runDir, deps) {
  if (await deps.daemonAnswers()) return "running";
  const pidPath = join(runDir, "jarvisd.pid");
  const text = deps.readFile(pidPath);
  if (text !== undefined) {
    const pid = Number(/^([1-9]\d*)/.exec(text.trim())?.[1]);
    if (pid && deps.startTime(pid) !== undefined) return "held";
  }
  for (const file of [pidPath, `${pidPath}.takeover`, join(runDir, "jarvisd.sock")]) deps.rm(file);
  return "cleaned";
}

/** deps: spawnDaemon() → { exited: Promise<code>, kill(signal) }, services, onSignal, sleep. */
export async function supervise(deps) {
  let stopping = false;
  let daemon;
  const stopped = new Promise((resolve) => {
    deps.onSignal(() => {
      if (stopping) return;
      stopping = true;
      resolve();
    });
  });
  for (;;) {
    daemon = deps.spawnDaemon();
    const code = await Promise.race([daemon.exited, stopped.then(() => undefined)]);
    if (!stopping && code === RESTART_CODE) continue;
    // A daemon that ended by itself ends `run`, so the app's restart and failure rules apply.
    await deps.services.stopAll(SHUTDOWN_STOP_MS);
    if (!stopping) return code === 0 ? 0 : 1;
    daemon.kill("SIGTERM");
    await Promise.race([
      daemon.exited,
      deps.sleep(SHUTDOWN_STOP_MS).then(() => daemon.kill("SIGKILL")),
    ]);
    return 0;
  }
}
