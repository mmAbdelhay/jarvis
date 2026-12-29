// iPhone and iPad: asks the person's own computers to allow Linux here (`apple:wake`). The one that
// put Jarvis on the device can; the others say so. Those that answer are asked one at a time, the
// newest pairing first, over that computer's own kept session and login.

import { APPLE_WAKES, type AppleWake } from "@jarvis/wire";
import type { MachineId } from "./machine-index";
import type { Borrowed } from "./machine-sessions";

const CONNECT_LIMIT_MS = 12_000;
/** Long enough to unlock by hand. */
const UNLOCK_LIMIT_MS = 60_000;
/** A session that holds a login opens by itself within this; else the person is asked. */
const RESUME_GRACE_MS = 2_000;
const STEP_MS = 250;

/** `locked`: its unlock screen is open here and the person has not come to it yet, so ask again. */
export type WakeAnswer = AppleWake | "no-computer" | "locked";

export type WakeDeps = {
  /** The computers that answer now, the newest pairing first. */
  computers(): Promise<MachineId[]>;
  borrow(id: MachineId): Promise<Borrowed | undefined>;
  /** That computer is on screen, where its own unlock screen asks the person. */
  onScreen(id: MachineId): boolean;
  /** The owner of this device was checked to sign in to a computer. */
  ownerPassed(): void;
  now(): number;
  sleep(ms: number): Promise<void>;
};

/** The Mac takes about half a minute, and minutes when it is busy. */
export const ANSWER_LIMIT_MS = 200_000;

/** The answer worth showing when none of them could: the closest to working comes first. */
const TELLING: readonly WakeAnswer[] = [
  "preparing",
  "locked",
  "failed",
  "not-asked",
  "closed",
  "not-here",
  "no-mac",
];

async function askOne(deps: WakeDeps, id: MachineId): Promise<WakeAnswer> {
  const held = await deps.borrow(id);
  if (held === undefined) return "no-computer";
  try {
    const start = deps.now();
    let asked = false;
    for (;;) {
      const state = held.client.state();
      if (state === "open") break;
      if (state === "unpaired" || state === "incompatible") return "no-computer";
      const waited = deps.now() - start;
      if (state === "locked" && !asked && waited >= RESUME_GRACE_MS && !deps.onScreen(id)) {
        asked = true;
        if ((await held.authSession.unlockWithStoredRefresh()) !== "unlocked") return "no-computer";
        deps.ownerPassed();
        continue;
      }
      if (waited >= (state === "locked" || asked ? UNLOCK_LIMIT_MS : CONNECT_LIMIT_MS)) {
        return state === "locked" && deps.onScreen(id) ? "locked" : "no-computer";
      }
      await deps.sleep(STEP_MS);
    }
    const result = await held.client.call("apple:wake", [], { timeoutMs: ANSWER_LIMIT_MS });
    if (!result.ok) {
      const { kind } = result.error;
      // An older Jarvis there knows nothing of it; any other error says nothing about the computer.
      return kind === "remote" || kind === "unsupported" ? "no-mac" : "failed";
    }
    return APPLE_WAKES.find((answer) => answer === result.value) ?? "failed";
  } finally {
    held.release();
  }
}

export async function askComputers(deps: WakeDeps): Promise<WakeAnswer> {
  const answers: WakeAnswer[] = [];
  for (const id of await deps.computers()) {
    const answer = await askOne(deps, id).catch((): WakeAnswer => "failed");
    if (answer === "on") return answer;
    answers.push(answer);
  }
  return TELLING.find((answer) => answers.includes(answer)) ?? "no-computer";
}
