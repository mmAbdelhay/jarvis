// Offline screens stay open for 7 days after the last signed-in contact with a
// laptop, then lock: a phone the laptop removed while it was out of reach can
// only be limited this way. Locking deletes nothing.

import type { MachineId } from "./machine-index";
import type { ClientState, RpcClient } from "./rpc-client";
import type { SecureStore } from "./secure-store";

export const OFFLINE_GRACE_MS = 7 * 24 * 60 * 60 * 1000;
/** An ordinary clock correction is not someone turning the clock back. */
const CLOCK_SLACK_MS = 5 * 60 * 1000;

export type GraceRecord = {
  contactAt: number;
  /** The highest time this phone has shown since. */
  seenAt: number;
};

export function offlineGraceState(record: GraceRecord | undefined, now: number): "open" | "locked" {
  if (record === undefined) return "locked";
  // Counting from the highest time alone would freeze, not stop, a clock that
  // is set back: locking until the next contact is what gives nothing away.
  if (now < record.seenAt - CLOCK_SLACK_MS) return "locked";
  return Math.max(now, record.seenAt) - record.contactAt < OFFLINE_GRACE_MS ? "open" : "locked";
}

export type OfflineGrace = {
  /** A signed-in contact just happened. */
  contact(id: MachineId): Promise<void>;
  /** `unavailable`: secure storage did not answer, so nothing is known. */
  check(id: MachineId): Promise<"open" | "locked" | "unavailable">;
  forget(id: MachineId): Promise<void>;
};

const keyOf = (id: MachineId): string => `jarvis.m.${id}.grace`;

function parseRecord(text: string | undefined): GraceRecord | undefined {
  if (text === undefined) return undefined;
  try {
    const raw = JSON.parse(text) as Record<string, unknown> | null;
    const contactAt = raw?.contactAt;
    const seenAt = raw?.seenAt;
    if (!Number.isFinite(contactAt) || !Number.isFinite(seenAt)) return undefined;
    return { contactAt: contactAt as number, seenAt: seenAt as number };
  } catch {
    return undefined;
  }
}

export function createOfflineGrace(secrets: SecureStore, now: () => number): OfflineGrace {
  // One at a time: a record written late must not come back after a forget.
  let tail: Promise<unknown> = Promise.resolve();
  function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = tail.then(task);
    tail = run.catch(() => undefined);
    return run;
  }
  const write = (id: MachineId, record: GraceRecord) =>
    secrets.set(keyOf(id), JSON.stringify(record));

  return {
    contact: (id) => {
      const at = now();
      return enqueue(() => write(id, { contactAt: at, seenAt: at }));
    },
    check: (id) =>
      enqueue(async () => {
        let record: GraceRecord | undefined;
        try {
          record = parseRecord(await secrets.get(keyOf(id)));
        } catch {
          return "unavailable" as const;
        }
        const at = now();
        const state = offlineGraceState(record, at);
        if (record !== undefined && at > record.seenAt) {
          await write(id, { ...record, seenAt: at }).catch(() => undefined);
        }
        return state;
      }),
    forget: (id) => enqueue(() => secrets.delete(keyOf(id))),
  };
}

/** Records contact while a machine's client is signed in: on getting there and
 *  on leaving, so a connection held for days counts up to its end. */
export function trackContact(
  client: Pick<RpcClient, "state" | "onState">,
  id: MachineId | null,
  grace: Pick<OfflineGrace, "contact">,
): () => void {
  if (id === null) return () => undefined;
  let signedIn = false;
  const note = (state: ClientState): void => {
    const next = state === "open";
    // Leaving for "unpaired" is the laptop refusing this phone: no contact.
    if (next || (signedIn && state !== "unpaired")) {
      grace.contact(id).catch(() => undefined);
    }
    signedIn = next;
  };
  note(client.state());
  return client.onState(note);
}
