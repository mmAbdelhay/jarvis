// The one transfer queue over the real machines, keychain and This phone. Thin and untested:
// transfer.ts, transfer-queue.ts and core-provider.ts hold the decisions.

import type { AuthSession, UnlockOutcome } from "./auth-session";
import { realClock } from "./clock";
import { createCoreProvider } from "./core-provider";
import type { MachineId } from "./machine-index";
import { resumeSession } from "./laptop-actions";
import type { MachineSessions } from "./machine-sessions";
import { createAskCarrier } from "./move-asks";
import { type MoveResult, finishAsk, runMove, takeAsk } from "./move-work";
import { machineStore, openMachineStore } from "./machine-store-instance";
import { type OwnTodosController, createOwnTodosController } from "./own-todos-controller";
import { type ProjectRow, loadPhoneProjects } from "./phone-projects";
import { createPeopleWatch } from "./people-watch";
import { type PeopleController, createPeopleController } from "./people-sync";
import { createResumeWatch } from "./resume-watch";
import { type SecretsController, createSecretsController } from "./secrets-controller";
import { expoSecureStore } from "./secure-store";
import { THIS_PHONE_ID, isThisPhone } from "./this-phone";
import type { ThisPhoneController } from "./this-phone-controller";
import { type Side, type TransferDeps, TransferFailed, runTransfer } from "./transfer";
import { type QueuedMove, type TransferQueue, createTransferQueue } from "./transfer-queue";
import { machineLabel } from "./machine-switcher";
import type { RpcClient } from "./rpc-client";
import { type TerminalOpenOutcome, openTerminal } from "./terminal-open";
import { type Where, createWhere } from "./where";
import { createWithScreen } from "./with-screen";

export type Laptop = { id: MachineId; name: string };

type PendingRoute = {
  machineId: MachineId;
  href: string | { pathname: string; params: Record<string, string> };
  at: number;
};
/** Long enough for the fingerprint. */
const ROUTE_WAITS_MS = 2 * 60_000;

export type AppTransfers = {
  queue: TransferQueue;
  secrets: SecretsController;
  /** The automatic sync, on connect: one laptop, or all of them. Never prompts. */
  syncSecrets(laptopId?: MachineId): Promise<void>;
  /** "People on phone" (people-sync.ts). */
  people: PeopleController;
  syncPeople(laptopId?: MachineId): Promise<void>;
  /** The person's own todos (own-todos-sync.ts), with every laptop or with one. */
  todos: Pick<OwnTodosController, "get" | "subscribe">;
  syncTodos(mode: "quiet" | "asking", laptopId?: MachineId): Promise<boolean>;
  /** The moves asked for at a laptop: looked for now, and carried. */
  carryAsks(laptopId?: MachineId): Promise<void>;
  /** Removes what a laptop put on This phone; false when it could not be done yet. */
  wipePeople(source: string): Promise<boolean>;
  /** Both sides, signed in; asks for the app lock's check when it needs one. */
  deps(laptopId: MachineId): Pick<TransferDeps, "core" | "sleep">;
  laptops(): Promise<Laptop[]>;
  /** A screen is done looking: the second connection goes unless a copy is using it. */
  done(): void;
  /** Never prompts and never starts Linux: undefined when both cannot be asked as things are. */
  glance(laptopId: MachineId): Promise<ProjectRow[] | undefined>;
  /** A terminal to show once This phone is on screen. */
  pendingTerminal: { machineId: MachineId; tabId: string } | undefined;
  /** What runs on both machines (where.ts). */
  where: Where;
  /** The machine on that side; undefined with no laptop. */
  machineOn(side: Side): MachineId | undefined;
  /** Opens a terminal in a project on that machine, whichever is on screen. */
  openTerminalOn(side: Side, project: string): Promise<TerminalOpenOutcome>;
  /** For small requests to that machine; "offline" when it cannot be reached. */
  clientOn(side: Side): Pick<RpcClient, "call">;
  /** Shows something of the other machine: a switch to it, then the screen. */
  openThere(machineId: MachineId, href: PendingRoute["href"]): Promise<void>;
  /** The screen that asked for, once that machine answers. Asked for long ago, it is not. */
  takeRoute(machineId: MachineId): PendingRoute["href"] | undefined;
};

const sleep = (ms: number) => new Promise<void>((resolve) => realClock.setTimeout(resolve, ms));

export function createAppTransfers(
  sessions: MachineSessions,
  phone: ThisPhoneController,
): AppTransfers {
  const connections = {
    activeId: () => sessions.current().id,
    current: () => sessions.current(),
    borrow: (id: MachineId) => sessions.borrow(id),
    now: () => Date.now(),
    sleep,
  };
  const provider = createCoreProvider({
    ...connections,
    async prepare(id) {
      if (!isThisPhone(id)) return;
      await phone.load();
      if (!phone.isRunning()) await phone.start();
    },
    signIn: (id: MachineId, auth: AuthSession): Promise<UnlockOutcome> =>
      isThisPhone(id) ? phone.signIn(auth) : auth.unlockWithStoredRefresh(),
  });
  const quiet = createCoreProvider({
    ...connections,
    async prepare() {},
    signIn: async () => "cancelled",
  });
  const sides = (from: typeof provider, laptopId: MachineId) => ({
    sleep,
    core: (side: "laptop" | "phone") => from.core(side === "phone" ? THIS_PHONE_ID : laptopId),
  });
  async function carryMove(job: QueuedMove, both: TransferDeps): Promise<MoveResult> {
    const { asked, from, project } = job;
    if (asked !== undefined) await takeAsk(both, asked);
    // The laptop's word on it is a courtesy: the move itself has ended either way.
    const tell = async (state: "done" | "both" | "failed", text?: string) => {
      if (asked !== undefined) await finishAsk(both, asked, state, text).catch(() => undefined);
    };
    let result: MoveResult;
    try {
      result = await runMove(job, both);
    } catch (error) {
      const failed = error instanceof TransferFailed ? error : undefined;
      if (failed?.reason === "both") await tell("both", failed.text);
      else if (!["interrupted", "busy", "question"].includes(failed?.reason ?? "")) {
        await tell("failed", failed?.text);
      }
      throw error;
    }
    if (from === "laptop") await secrets.update(job.laptopId, "quiet");
    // The chat is open there when the person comes to it.
    if (job.open === true && result.chat !== undefined) {
      const there = await both.core(from === "laptop" ? "phone" : "laptop").catch(() => undefined);
      const opened =
        there === undefined ? undefined : await resumeSession(there, result.chat, project);
      if (opened?.ok === true) result = { ...result, tabId: opened.tabId };
    }
    await tell("done");
    return result;
  }
  const queue = createTransferQueue({
    secrets: expoSecureStore,
    sleep,
    now: () => Date.now(),
    release: () => provider.release(),
    log: (line) => console.log(line),
    async run(job, progress, cancelled) {
      const laptopId = job.laptopId as MachineId;
      const both = { ...sides(provider, laptopId), progress, cancelled };
      if (job.kind === "move") return carryMove(job, both);
      const result = await runTransfer(job, both);
      // A project that has just arrived may have files waiting for it.
      if (job.kind === "project" && job.from === "laptop") await secrets.update(laptopId, "quiet");
      return result;
    },
  });
  // Their own connections, so letting them go never cuts a copy or a screen's read.
  const background = createCoreProvider({
    ...connections,
    async prepare() {},
    signIn: async () => "cancelled",
  });
  const asking = createCoreProvider({
    ...connections,
    async prepare(id) {
      if (!isThisPhone(id)) return;
      await phone.load();
      if (!phone.isRunning()) await phone.start();
    },
    signIn: (id: MachineId, auth: AuthSession): Promise<UnlockOutcome> =>
      isThisPhone(id) ? phone.signIn(auth) : auth.unlockWithStoredRefresh(),
  });
  const secrets = createSecretsController({
    sides: (mode, laptopId) =>
      sides(mode === "asking" ? asking : background, laptopId as MachineId),
    release: (mode) => (mode === "asking" ? asking : background).release(),
  });
  const carrier = createPeopleController({
    sides: (mode, laptopId) =>
      sides(mode === "asking" ? asking : background, laptopId as MachineId),
    release: (mode) => (mode === "asking" ? asking : background).release(),
  });
  const todos = createOwnTodosController({
    sides: (mode, laptopId) =>
      sides(mode === "asking" ? asking : background, laptopId as MachineId),
    release: (mode) => (mode === "asking" ? asking : background).release(),
  });
  async function syncTodos(mode: "quiet" | "asking", laptopId?: MachineId): Promise<boolean> {
    await phone.load();
    if (mode === "quiet" && !phone.isRunning()) return false;
    const ids = laptopId === undefined ? (await laptops()).map((l) => l.id) : [laptopId];
    return todos.sync(ids, mode);
  }
  // One sync per laptop at a time: a connection that comes and goes asks for one each time.
  const syncing = new Map<MachineId | "all", Promise<void>>();
  const watch = createPeopleWatch({
    people: carrier,
    running: () => phone.isRunning(),
    busy: () => syncing.size > 0 || carrier.get().busy,
    now: () => Date.now(),
  });
  const people: PeopleController = {
    ...carrier,
    sync(laptopId, mode) {
      if (mode === "asking") watch.reset();
      return carrier.sync(laptopId, mode);
    },
    take() {
      watch.reset();
      return carrier.take();
    },
  };
  const laptops = async (): Promise<Laptop[]> => {
    await openMachineStore();
    // The newest pairing first: an old one is often a laptop that is no longer used.
    return (await machineStore.listReadable())
      .filter((entry) => !isThisPhone(entry.id))
      .sort((a, b) => b.record.pairedAt - a.record.pairedAt)
      .map((entry) => ({ id: entry.id, name: machineLabel(entry.record) }));
  };
  async function syncSecrets(laptopId?: MachineId): Promise<void> {
    await phone.load();
    if (!phone.isRunning()) return;
    const ids = laptopId === undefined ? (await laptops()).map((l) => l.id) : [laptopId];
    for (const id of ids) await secrets.update(id, "quiet");
  }
  function syncPeople(laptopId?: MachineId): Promise<void> {
    const key = laptopId ?? "all";
    const running = syncing.get(key);
    if (running !== undefined) return running;
    const next = carryPeople(laptopId).finally(() => syncing.delete(key));
    syncing.set(key, next);
    return next;
  }
  async function carryPeople(laptopId?: MachineId): Promise<void> {
    await phone.load();
    if (!phone.isRunning()) return;
    const ids = laptopId === undefined ? (await laptops()).map((l) => l.id) : [laptopId];
    // This phone itself first, for what the screen says when no laptop answers.
    await people.glance();
    for (const id of ids) await people.sync(id);
    // After People, which owns the shared ones.
    await todos.sync(ids);
  }
  async function wipePeople(source: string): Promise<boolean> {
    await phone.load();
    // Removed with the work kept, the chats are still in it: that waits for Linux to be back.
    if (phone.get().linux.status === "not-installed") return phone.nothingKept();
    return people.wipe(source);
  }
  // Its own connection, so letting it go cuts nobody else's work.
  const askLine = createCoreProvider({
    ...connections,
    async prepare() {},
    signIn: async () => "cancelled",
    // A laptop that is off must not hold up a move waiting at another.
    openLimitMs: 12_000,
  });
  const asks = createAskCarrier({
    laptops,
    running: () => phone.isRunning(),
    sides: (laptopId) => sides(askLine, laptopId as MachineId),
    release: () => askLine.release(),
    add: (jobs) => queue.add(jobs),
    now: () => Date.now(),
  });
  // Its own connection too, let go before the copy takes one.
  const reachLine = createCoreProvider({
    ...connections,
    async prepare() {},
    signIn: async () => "cancelled",
  });
  const resuming = createResumeWatch({
    state: () => queue.get(),
    async reach(laptopId) {
      const both = sides(reachLine, laptopId as MachineId);
      try {
        await both.core("phone");
        await both.core("laptop");
      } finally {
        reachLine.release();
      }
    },
    resume: () => queue.resume(),
    now: () => Date.now(),
  });
  const withScreen = createWithScreen({
    current: () => sessions.current(),
    subscribe: (listener) => sessions.subscribe(listener),
    // Called only once `where` below exists: a start is never unlocked yet.
    onUnlocked: () => setTimeout(() => where.unlockedNow(), 0),
  });
  const whereLine = createCoreProvider({
    ...connections,
    async prepare() {},
    signIn: (_id, auth) => withScreen.unlock(auth),
    // One that is off must not hold up the next.
    openLimitMs: 12_000,
  });
  const where = createWhere({
    laptops,
    onScreen() {
      const id = sessions.current().id;
      return id === null || isThisPhone(id) ? undefined : id;
    },
    running: () => phone.isRunning(),
    unlocked: withScreen.unlocked,
    sides: (laptopId) => sides(whereLine, laptopId as MachineId),
    release: () => whereLine.release(),
    named: (laptopId, name) => machineStore.rename(laptopId as MachineId, name),
    now: () => Date.now(),
  });
  let route: PendingRoute | undefined;
  const clientOn = (side: Side): Pick<RpcClient, "call"> => ({
    async call(channel, args, options) {
      const laptopId = where.get().laptop?.id;
      try {
        if (laptopId === undefined) return { ok: false, error: { kind: "offline" } };
        const core = await sides(whereLine, laptopId as MachineId).core(side);
        return await core.call(channel, args, options);
      } catch {
        return { ok: false, error: { kind: "offline" } };
      }
    },
  });
  // The phone can only take over with what it last had, so keep it recent while the app is up.
  let active = true;
  const keeping = setInterval(() => {
    if (active) void syncPeople();
  }, 5 * 60_000);
  (keeping as { unref?(): void }).unref?.();
  const listening = setInterval(() => {
    if (!active) return;
    void watch.tick();
    void asks.tick();
    void resuming.tick();
    where.tick();
  }, 10_000);
  (listening as { unref?(): void }).unref?.();
  const idle = () => queue.get().running === undefined;
  // Android may have stopped a copy while the app was away.
  sessions.subscribeAppActive((next) => {
    active = next;
    if (!next) {
      where.rest();
      return;
    }
    void where.look();
    watch.reset();
    void queue.resume();
    void asks.look();
    void syncSecrets();
    void syncPeople();
  });

  return {
    queue,
    secrets,
    syncSecrets,
    people,
    syncPeople,
    todos,
    syncTodos,
    wipePeople,
    carryAsks: (laptopId) => asks.look(laptopId),
    deps: (laptopId) => sides(provider, laptopId),
    laptops,
    done() {
      if (idle()) provider.release();
    },
    async glance(laptopId) {
      if (!phone.isRunning()) return undefined;
      try {
        return await loadPhoneProjects(sides(quiet, laptopId));
      } catch {
        return undefined;
      } finally {
        if (idle()) quiet.release();
      }
    },
    pendingTerminal: undefined,
    where,
    machineOn: (side) =>
      side === "phone" ? THIS_PHONE_ID : (where.get().laptop?.id as MachineId | undefined),
    async openTerminalOn(side, project) {
      const outcome = await openTerminal(clientOn(side), project);
      if (!outcome.ok && outcome.text === "common.loadFailed") {
        return { ok: false, text: "where.notReached" };
      }
      return outcome;
    },
    clientOn,
    async openThere(machineId, href) {
      route = { machineId, href, at: Date.now() };
      if ((await sessions.switchTo(machineId)) === "unknown") route = undefined;
    },
    takeRoute(machineId) {
      if (route === undefined) return undefined;
      const { href, at } = route;
      if (Date.now() - at > ROUTE_WAITS_MS) route = undefined;
      if (route?.machineId !== machineId) return undefined;
      route = undefined;
      return href;
    },
  };
}
