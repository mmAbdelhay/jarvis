// "People on phone", the app's part: it carries the laptop's people data to This phone and what
// This phone did back. The laptop decides whether anything may go, the phone's core decides
// whether it is on the relay; this only copies payloads chunk by chunk and keeps none of them,
// one of which holds the identity key.

import type { Read } from "./copy-replies";
import { LONG_CALL_MS, type Side, type TransferDeps, TransferFailed, askCore } from "./transfer";

export type PeopleState = {
  held: boolean;
  active: boolean;
  laptop: "online" | "offline" | "unknown";
  waiting: number;
  relayLocal: boolean;
  source?: string;
  /** The laptop is back and waiting for this app to carry the two over before it connects. */
  returning?: boolean;
  /** The switch went off and this phone is off the relay: it only waits to be taken back. */
  handedBack?: boolean;
};

export type PeopleDeps = Pick<TransferDeps, "core" | "sleep">;

/** "none": nothing to do with this laptop; "refused": the laptop said no, with why. "handback" and
 *  "handback-version" (its Jarvis is older): switched off, but it did not take back what is here. */
export type PeopleOutcome =
  | { done: "synced" | "wiped" | "none" }
  | { done: "refused"; why: string };

type Xfer = { id: string; parts: number };

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};

/** `{ ok: false, reason }` becomes the failure askCore throws. */
function reply<T>(shape: (raw: Record<string, unknown>) => T): Read<T> {
  return (value) => {
    const raw = record(value);
    if (raw.ok !== true) return { ok: false, reason: String(raw.reason ?? "failed"), text: "" };
    return { ok: true, ...shape(raw) };
  };
}

const nothing = reply(() => ({}));
const xfer = reply((raw) => ({ id: String(raw.id), parts: Number(raw.parts) }));
const chunk = reply((raw) => ({ chunk: String(raw.chunk) }));
const readState = reply((raw) => ({
  state: {
    held: raw.held === true,
    active: raw.active === true,
    laptop: raw.laptop === "online" || raw.laptop === "offline" ? raw.laptop : "unknown",
    waiting: Number(raw.waiting) || 0,
    relayLocal: raw.relayLocal === true,
    ...(typeof raw.source === "string" ? { source: raw.source } : {}),
    ...(raw.returning === true ? { returning: true } : {}),
    ...(raw.handedBack === true ? { handedBack: true } : {}),
  } as PeopleState,
}));

export async function peopleState(deps: PeopleDeps): Promise<PeopleState> {
  return (await askCore(deps, "phone", "people:state", [], readState)).state;
}

async function carry(deps: PeopleDeps, from: Side, to: Side, payload: Xfer): Promise<void> {
  for (let i = 0; i < payload.parts; i += 1) {
    const part = await askCore(deps, from, "people:read", [payload.id, i], chunk);
    await askCore(deps, to, "people:write", [payload.id, i, payload.parts, part.chunk], nothing);
  }
}

/** Both can go through years of messages. */
const long = { timeoutMs: LONG_CALL_MS };
const apply = (deps: PeopleDeps, id: string) =>
  askCore(deps, "laptop", "people:apply", [id], nothing, long);

/** `handedBack`: only if nothing was written here since that hand-back. */
async function wipe(deps: PeopleDeps, laptopId: string, handedBack?: string): Promise<void> {
  const args = handedBack === undefined ? [laptopId] : [laptopId, handedBack];
  await askCore(deps, "phone", "people:wipe", args, nothing);
}

export const wipePeopleFrom = (deps: PeopleDeps, laptopId: string) => wipe(deps, laptopId);

/** Hand-backs in one sync, when something is written on this phone during each. */
const HANDBACKS = 3;

const refusal = (error: unknown): string | undefined =>
  error instanceof TransferFailed && error.reason !== "interrupted" ? error.reason : undefined;

export async function syncPeople(deps: PeopleDeps, laptopId: string): Promise<PeopleOutcome> {
  const state = await peopleState(deps);
  // Another laptop's copy is on this phone: this one has nothing to add to it.
  if (state.held && state.source !== laptopId) return { done: "none" };
  let offered: Xfer;
  try {
    offered = await askCore(deps, "laptop", "people:export", [], xfer);
  } catch (error) {
    const why = refusal(error);
    if (why === undefined) throw error;
    if (why !== "off") return { done: "refused", why };
    if (!state.held) return { done: "none" };
    // Switched off: what happened here goes back first, then everything goes.
    try {
      for (let left = HANDBACKS; ; left -= 1) {
        const back = await askCore(deps, "phone", "people:handback", [laptopId], xfer);
        await carry(deps, "phone", "laptop", back);
        await apply(deps, back.id);
        try {
          await wipe(deps, laptopId, back.id);
          return { done: "wiped" };
        } catch (failure) {
          if (refusal(failure) !== "changed" || left <= 1) throw failure;
        }
      }
    } catch (failure) {
      // Whatever went wrong it is all still here, off the relay, and goes again at the next
      // contact: applying it twice changes nothing.
      const said = refusal(failure);
      if (said === undefined) throw failure;
      return { done: "refused", why: said === "version" ? "handback-version" : "handback" };
    }
  }
  await carry(deps, "laptop", "phone", offered);
  let merged: Xfer;
  try {
    merged = await askCore(deps, "phone", "people:merge", [laptopId, offered.id], xfer, long);
  } catch (error) {
    const why = refusal(error);
    if (why === undefined) throw error;
    return { done: "refused", why };
  }
  await carry(deps, "phone", "laptop", merged);
  await apply(deps, merged.id);
  await askCore(deps, "phone", "people:commit", [merged.id], nothing);
  return { done: "synced" };
}

export type PeopleView = {
  busy: boolean;
  state?: PeopleState;
  refused?: string;
  failed: boolean;
  /** The last sync did not get through: the laptop may lack what was said on this phone. */
  behind?: boolean;
};

export type PeopleController = ReturnType<typeof createPeopleController>;

/** One operation at a time; the automatic ones never prompt and never start Linux. */
export function createPeopleController(deps: {
  sides(mode: "quiet" | "asking", laptopId: string): PeopleDeps;
  release(mode: "quiet" | "asking"): void;
}) {
  const listeners = new Set<(view: PeopleView) => void>();
  let view: PeopleView = { busy: false, failed: false };
  let queue: Promise<unknown> = Promise.resolve();

  function set(patch: Partial<PeopleView>): void {
    view = { ...view, ...patch };
    for (const listener of [...listeners]) listener(view);
  }

  function run(
    mode: "quiet" | "asking",
    laptopId: string,
    work: (sides: PeopleDeps) => Promise<void>,
  ): Promise<boolean> {
    const next = queue.then(async () => {
      set({ busy: true, failed: false });
      try {
        await work(deps.sides(mode, laptopId));
        return true;
      } catch {
        if (mode === "asking") set({ failed: true });
        return false;
      } finally {
        deps.release(mode);
        set({ busy: false });
      }
    });
    queue = next;
    return next;
  }

  return {
    get: () => view,
    subscribe(listener: (next: PeopleView) => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    /** What This phone says, without touching the laptop. */
    glance: () => run("quiet", "", async (sides) => set({ state: await peopleState(sides) })),
    /** "asking" is the user's own tap: only then may the laptop's sign-in ask for a fingerprint. */
    sync: (laptopId: string, mode: "quiet" | "asking" = "quiet") =>
      run(mode, laptopId, async (sides) => {
        // The laptop may be unreachable: This phone's own word is still worth showing.
        set({ state: await peopleState(sides) });
        const outcome = await syncPeople(sides, laptopId).catch((error: unknown) => {
          if (laptopId === view.state?.source) set({ behind: true });
          throw error;
        });
        set({
          ...(outcome.done === "none" ? {} : { behind: false }),
          refused: outcome.done === "refused" ? outcome.why : undefined,
          state: await peopleState(sides),
        });
      }),
    take: () =>
      run("asking", "", async (sides) => {
        const taken = await askCore(sides, "phone", "people:take", [], readState);
        set({ state: taken.state });
      }),
    wipe: (laptopId: string) => run("asking", "", (sides) => wipe(sides, laptopId)),
  };
}
