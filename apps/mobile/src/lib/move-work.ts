// "Move work": a project's branch, unfinished changes and Claude chats from one machine to the
// other, over the two connections the app holds. Each step can be asked again, and the first side
// keeps everything until the other has it, so a move that was cut is simply run again.

import { readHeld, readLanded, readSettled } from "./move-replies";
import { readDone } from "./copy-replies";
import {
  LONG_CALL_MS,
  type Side,
  type TransferDeps,
  TransferFailed,
  TransferStopped,
  askCore,
  runTransfer,
} from "./transfer";

export type MoveJob = {
  kind: "move";
  project: string;
  from: Side;
  deviceName: string;
  chats: string[];
  /** The answer when both sides changed: set one aside, lose neither. */
  beside?: boolean;
  /** The laptop's own button asked for it: its id there. */
  asked?: string;
  /** Opens the newest chat over there when it has arrived. */
  open?: boolean;
};

export type MoveResult = {
  kind: "move";
  size: number;
  /** What it is on now, there. */
  branch: string;
  /** That side's own changes were set aside. */
  saved: boolean;
  /** Branches that went their own way on both sides, left for review. */
  review: string[];
  /** False: the files are still on the first side too. */
  cleared: boolean;
  why?: string;
  /** Chats that did not come along, with the machine's words. */
  chatsLeft: string[];
  /** Chats still open on the first side. */
  open: string[];
  /** The newest chat that came, to open there. */
  chat?: string;
  /** The terminal that shows it there. */
  tabId?: string;
  note?: string;
};

export async function runMove(job: MoveJob, deps: TransferDeps): Promise<MoveResult> {
  const { project, from, deviceName } = job;
  const to: Side = from === "laptop" ? "phone" : "laptop";
  const long = { timeoutMs: LONG_CALL_MS };
  const held = await askCore(deps, from, "move:hold", [project], readHeld, long);
  const copied = await runTransfer(
    {
      kind: "project",
      project,
      from,
      deviceName,
      ...(held.work === null ? {} : { work: held.id }),
    },
    deps,
  );
  if (copied.kind !== "project") throw new TransferFailed("failed");

  const arrived: { id: string; as: string }[] = [];
  const chatsLeft: string[] = [];
  for (const sessionId of job.chats) {
    try {
      const chat = await runTransfer(
        { kind: "session", project, sessionId, from, deviceName, idle: true },
        deps,
      );
      if (chat.kind === "session") arrived.push({ id: sessionId, as: chat.sessionId });
    } catch (error) {
      // A chat that cannot come is no reason to leave the work behind.
      const refused = error instanceof TransferFailed && error.reason !== "interrupted";
      if (!refused || error instanceof TransferStopped) throw error;
      chatsLeft.push(error.text || error.reason);
    }
  }
  if (deps.cancelled()) throw new TransferStopped();

  const landed = await askCore(
    deps,
    to,
    "move:land",
    [
      project,
      {
        id: held.id,
        from: copied.from,
        branch: held.branch,
        head: held.head,
        work: held.work,
        ...(job.beside === true ? { beside: true } : {}),
      },
    ],
    readLanded,
    long,
  );
  if (landed.result === "both") throw new TransferFailed("both", landed.why);
  const settled = await askCore(
    deps,
    from,
    "move:settle",
    [
      project,
      { id: held.id, to: to === "phone" ? "phone" : deviceName, chats: arrived.map((c) => c.id) },
    ],
    readSettled,
    long,
  );
  const chat = arrived[0]?.as;
  return {
    kind: "move",
    size: copied.size,
    branch: landed.branch,
    saved: landed.saved,
    review: landed.review,
    cleared: settled.cleared,
    ...(settled.why === undefined ? {} : { why: settled.why }),
    chatsLeft,
    open: settled.open,
    ...(chat === undefined ? {} : { chat }),
    ...(copied.note === undefined ? {} : { note: copied.note }),
  };
}

/** Says this app carries it. One that was taken back at the laptop is dropped. */
export async function takeAsk(
  deps: Pick<TransferDeps, "core" | "sleep">,
  id: string,
): Promise<void> {
  try {
    await askCore(deps, "laptop", "move:take", [id], readDone);
  } catch (error) {
    if (error instanceof TransferFailed && error.reason === "not-found")
      throw new TransferStopped();
    throw error;
  }
}

/** What the laptop's own button asked for hears how it ended. */
export async function finishAsk(
  deps: Pick<TransferDeps, "core" | "sleep">,
  id: string,
  state: "done" | "both" | "failed",
  text = "",
): Promise<void> {
  await askCore(deps, "laptop", "move:finish", [id, { state, text }], readDone);
}
