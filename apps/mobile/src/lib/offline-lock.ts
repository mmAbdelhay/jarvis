// Whether cached work may be on screen. offline-grace.ts keeps the record; this
// follows it while the app is up, so a phone that loses the laptop while still
// signed in locks too. Nothing is deleted: a contact opens it again.
import type { MachineId } from "./machine-index";
import type { OfflineGrace } from "./offline-grace";
import type { RpcClient } from "./rpc-client";

/** `checking`: not known yet, so nothing cached is drawn. */
export type OfflineLock = "open" | "checking" | "locked";

const RECHECK_MS = 60_000;

export function watchOfflineLock(
  client: Pick<RpcClient, "state" | "onState">,
  id: MachineId | null,
  grace: Pick<OfflineGrace, "check">,
  cb: (lock: OfflineLock) => void,
): () => void {
  let last: OfflineLock | undefined;
  let stopped = false;
  const emit = (lock: OfflineLock): void => {
    if (stopped || lock === last) return;
    last = lock;
    cb(lock);
  };
  if (id === null) {
    emit("open");
    return () => undefined;
  }
  const check = (): void => {
    if (client.state() === "open") return;
    void grace.check(id).then((state) => {
      // Signed in again while the record was being read.
      if (client.state() === "open") return;
      emit(state === "unavailable" ? "checking" : state);
    });
  };
  if (client.state() === "open") emit("open");
  else {
    emit("checking");
    check();
  }
  const unsubscribe = client.onState((state) => {
    if (state === "open") emit("open");
    else check();
  });
  const timer = setInterval(check, RECHECK_MS);
  return () => {
    stopped = true;
    clearInterval(timer);
    unsubscribe();
  };
}
