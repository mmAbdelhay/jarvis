// The one module-level offline cache every Todos store of the app shares, so
// the list, the detail and the dashboard agree. Tests inject a fake file via
// `setSharedTodosOfflineForTests`.
import type { RpcClient } from "./rpc-client";
import { fileTodosCache } from "./todos-cache-file";
import { createTodosOffline, type TodosOffline } from "./todos-offline";
import { createTodosStore, type TodosStore } from "./todos-store";

let shared: TodosOffline | undefined;

export function sharedTodosOffline(): TodosOffline {
  shared ??= createTodosOffline(fileTodosCache);
  return shared;
}

export function setSharedTodosOfflineForTests(offline: TodosOffline | undefined): void {
  shared = offline;
}

/** Unpair / forget a machine: another laptop must never see these todos. */
export async function clearTodosCache(): Promise<void> {
  await sharedTodosOffline().clear();
}

/** A store backed by the shared offline cache; each screen makes its own. */
export function createAppTodosStore(client: RpcClient): TodosStore {
  return createTodosStore({ client, offline: sharedTodosOffline() });
}
