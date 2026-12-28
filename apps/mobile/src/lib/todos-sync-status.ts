// What the Sync screen reads of one machine's queue: what waits, what the
// laptop refused and when the two last agreed.
import { useEffect, useState } from "react";
import type { MessageKey } from "./i18n";
import type { MachineId } from "./machine-index";
import type { SyncStatus, TodosOffline } from "./todos-offline";
import { sharedTodosOffline } from "./todos-shared";
import type { RefusedReason } from "./todos-sync-log";

const REFUSAL_KEYS: Record<RefusedReason, MessageKey> = {
  malformed: "sync.refused.malformed",
  "too-large": "sync.refused.tooLarge",
  "not-found": "sync.refused.notFound",
  "not-allowed": "sync.refused.notAllowed",
  rejected: "sync.refused.rejected",
  "possible-duplicate": "sync.refused.possibleDuplicate",
};

export const refusalMessageKey = (reason: RefusedReason): MessageKey => REFUSAL_KEYS[reason];

/** Calls `cb` with the status now, once the file is read, and on every change. */
export function watchSyncStatus(
  offline: TodosOffline,
  cb: (status: SyncStatus) => void,
): () => void {
  const emit = () => cb(offline.status());
  const stop = offline.onChange(emit);
  emit();
  void offline.ready().then(emit);
  return stop;
}

export function useSyncStatus(machineId: MachineId | null): {
  status: SyncStatus;
  dismiss(id: string): void;
} {
  const [status, setStatus] = useState<SyncStatus>({ waiting: 0, refused: [] });
  useEffect(() => {
    if (machineId === null) {
      setStatus({ waiting: 0, refused: [] });
      return;
    }
    return watchSyncStatus(sharedTodosOffline(machineId), setStatus);
  }, [machineId]);
  return {
    status,
    dismiss: (id) => {
      if (machineId !== null) sharedTodosOffline(machineId).dismiss(id);
    },
  };
}
