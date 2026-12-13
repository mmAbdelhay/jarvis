// One offline cache per machine, shared by every Todos store of that machine,
// so the list, the detail and the dashboard agree and one laptop's todos and
// queue never reach another. Tests inject via `setSharedTodosOfflineForTests`.
import type { MachineId } from "./machine-index";
import type { RpcClient } from "./rpc-client";
import { todosCacheFor } from "./todos-cache-file";
import { createTodosOffline, type TodosOffline } from "./todos-offline";
import { createTodosStore, type TodosStore } from "./todos-store";

const shared = new Map<MachineId, TodosOffline>();

export function sharedTodosOffline(machineId: MachineId): TodosOffline {
  let offline = shared.get(machineId);
  if (offline === undefined) {
    offline = createTodosOffline(todosCacheFor(machineId), { machineId });
    shared.set(machineId, offline);
  }
  return offline;
}

/** True when this machine has a cached todos snapshot (the lock screen offers
 *  offline todos only then). */
export async function hasCachedTodos(machineId: MachineId): Promise<boolean> {
  const offline = sharedTodosOffline(machineId);
  await offline.ready();
  return offline.snapshot() !== undefined;
}

export function setSharedTodosOfflineForTests(
  machineId: MachineId,
  offline: TodosOffline | undefined,
): void {
  if (offline === undefined) shared.delete(machineId);
  else shared.set(machineId, offline);
}

/** Forget a machine: only its cache and queue go; other machines keep theirs. */
export async function clearTodosCache(machineId: MachineId): Promise<void> {
  const offline = sharedTodosOffline(machineId);
  shared.delete(machineId);
  await offline.clear();
}

/**
 * Replays one machine's queue whenever its client is `open`, whatever screen
 * is showing: once now if already open, then on every transition to open.
 * Only this machine's queue, only through this machine's client; never while
 * locked (only "open" syncs). The cache runs one replay at a time.
 */
export function startTodosSync(client: RpcClient, machineId: MachineId | null): () => void {
  if (machineId === null) return () => undefined;
  const offline = sharedTodosOffline(machineId);
  const run = async (): Promise<void> => {
    await offline.ready();
    if (client.state() !== "open" || offline.queue().length === 0) return;
    await offline.replay((channel, args) => client.call(channel, args));
  };
  void run();
  return client.onState((state) => {
    if (state === "open") void run();
  });
}

/** A store for one machine's client; no machine id (unpaired) means online-only. */
export function createAppTodosStore(client: RpcClient, machineId: MachineId | null): TodosStore {
  return createTodosStore({
    client,
    ...(machineId === null ? {} : { offline: sharedTodosOffline(machineId) }),
  });
}
