// Moving a project or a conversation between the laptop's Jarvis and the phone's own. The two
// cannot reach each other, so the app reads from one and appends to the other: one request at a
// time, one chunk in memory. The receiver says how much it has, so running a transfer again after
// a lost connection or a restart carries on from there.

import { PART_CHANNEL, callInParts } from "@jarvis/wire";
import {
  type CopyFailed,
  type Read,
  readAppend,
  readBegin,
  readChunk,
  readConfirm,
  readInfo,
  readOffer,
  readReceived,
  readSessionOffer,
  readSessionReceived,
} from "./copy-replies";
import type { CallOptions, RpcClient } from "./rpc-client";

export type Side = "laptop" | "phone";
export type Core = Pick<RpcClient, "call"> & Partial<Pick<RpcClient, "capabilities">>;

export type TransferJob = {
  project: string;
  from: Side;
  /** What the receiver calls the sender (refs/jarvis/<name>/). */
  deviceName: string;
} & (
  | {
      kind: "project";
      /** Unfinished changes to bring along, as move:hold named them. */
      work?: string;
    }
  | {
      kind: "session";
      sessionId: string;
      targetAgentId?: string;
      /** A chat still open may come too, when its Claude waits for a message. */
      idle?: boolean;
    }
);

export type TransferResult =
  | {
      kind: "project";
      size: number;
      note?: string;
      /** What the receiver calls the sender. */
      from: string;
    }
  | { kind: "session"; size: number; sessionId: string; keptBoth: boolean; text: string };

export type TransferDeps = {
  /** A signed-in connection to that side. Throws when there is none to be had. */
  core(side: Side): Promise<Core>;
  sleep(ms: number): Promise<void>;
  progress(done: number, total: number): void;
  cancelled(): boolean;
};

/** `interrupted`: run it again and it carries on. Anything else is the machine's own refusal. */
export class TransferFailed extends Error {
  constructor(
    readonly reason: string,
    readonly text = "",
    readonly agents?: string[],
  ) {
    super(reason);
  }
}

export class TransferStopped extends Error {}

const ATTEMPTS = 6;
const SLOW_DOWN_ATTEMPTS = 30;
const MAX_WAIT_MS = 15_000;
const STUCK = 3;
/** A forgotten or damaged transfer is begun again this often. */
const RESTARTS = 2;
/** For the steps where a machine works through a whole project or a year of messages. The client's
 *  usual limit would send the same work again on top of it. A lost connection still ends it. */
export const LONG_CALL_MS = 600_000;
const CANCEL_CHECK_MS = 250;

const wait = (attempt: number) => Math.min(MAX_WAIT_MS, 1000 * 2 ** (attempt - 1));

/** One call, sent and answered in parts when it is long, waited out when told to slow down or when the connection drops. A refusal throws. */
export async function askCore<T>(
  deps: Pick<TransferDeps, "core" | "sleep">,
  side: Side,
  channel: string,
  args: unknown[],
  read: Read<T>,
  options: { timeoutMs?: number; cancelled?(): boolean } = {},
): Promise<{ ok: true } & T> {
  const { timeoutMs, cancelled } = options;
  let lost = 0;
  let slowed = 0;
  for (;;) {
    if (cancelled?.()) throw new TransferStopped();
    const core = await deps.core(side);
    const callOptions: CallOptions = {
      whenNotOpen: "reject",
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
    };
    const supported = core.capabilities?.().includes(PART_CHANNEL) === true;
    const result = await callInParts(
      (ch, a, o?: CallOptions) => core.call(ch, a, o),
      channel,
      args,
      callOptions,
      supported,
    );
    if (result.ok) {
      const parsed = read(result.value);
      if (parsed.ok) return parsed;
      const failed = parsed as CopyFailed;
      throw new TransferFailed(failed.reason, failed.text, failed.agents);
    }
    const { error } = result;
    if (error.kind === "remote" && error.code === "rate-limited") {
      slowed += 1;
      if (slowed > SLOW_DOWN_ATTEMPTS) throw new TransferFailed("interrupted");
      await deps.sleep(wait(slowed));
    } else if (
      error.kind === "offline" ||
      error.kind === "timeout" ||
      (error.kind === "remote" && error.code === "locked")
    ) {
      lost += 1;
      if (lost >= ATTEMPTS) throw new TransferFailed("interrupted");
      await deps.sleep(wait(lost));
    } else {
      throw new TransferFailed("failed", error.kind === "remote" ? error.text : "");
    }
  }
}

export async function runTransfer(job: TransferJob, deps: TransferDeps): Promise<TransferResult> {
  const sender: Side = job.from;
  const receiver: Side = job.from === "laptop" ? "phone" : "laptop";
  const prefix = job.kind === "project" ? "copy" : "sessionCopy";

  const ask = <T>(side: Side, channel: string, args: unknown[], read: Read<T>) =>
    askCore(deps, side, channel, args, read);

  /** A step that can take minutes, left at once on Cancel. */
  async function askLong<T>(side: Side, channel: string, args: unknown[], read: Read<T>) {
    let watch: ReturnType<typeof setInterval> | undefined;
    const stopped = new Promise<never>((_resolve, reject) => {
      watch = setInterval(() => {
        if (deps.cancelled()) reject(new TransferStopped());
      }, CANCEL_CHECK_MS);
    });
    const { cancelled } = deps;
    const options = { timeoutMs: LONG_CALL_MS, cancelled };
    try {
      return await Promise.race([askCore(deps, side, channel, args, read, options), stopped]);
    } finally {
      clearInterval(watch);
    }
  }

  /** Closing and cancelling are courtesies: the cores drop both on their own later. */
  async function tidy(side: Side, channel: string, id: string): Promise<void> {
    try {
      await (await deps.core(side)).call(channel, [id], { whenNotOpen: "reject" });
    } catch {
      // Nothing to do about it.
    }
  }

  function stopIfAsked(): void {
    if (deps.cancelled()) throw new TransferStopped();
  }

  async function move(offerId: string, receiveId: string, from: number, size: number) {
    let received = from;
    let stuck = 0;
    deps.progress(received, size);
    while (received < size) {
      stopIfAsked();
      const part = await ask(sender, `${prefix}:read`, [offerId, received], readChunk);
      const next = await ask(
        receiver,
        `${prefix}:receiveAppend`,
        [receiveId, part.offset, part.data],
        readAppend,
      );
      stuck = next.received > received ? 0 : stuck + 1;
      if (stuck >= STUCK) throw new TransferFailed("failed");
      received = next.received;
      deps.progress(Math.min(received, size), size);
    }
    stopIfAsked();
  }

  async function once(): Promise<TransferResult> {
    let offerId: string | null = null;
    let receiveId: string | undefined;
    let finishing = false;
    try {
      if (job.kind === "project") {
        const info = await ask(receiver, "copy:info", [job.project], readInfo);
        const offer = await askLong(
          sender,
          "copy:offer",
          [job.project, { have: info.have, ...(job.work === undefined ? {} : { work: job.work }) }],
          readOffer,
        );
        offerId = offer.offerId;
        const { size, sha256, branches, tags, currentBranch, origin } = offer;
        const { identity, agent, githubUser, work } = offer;
        const start = await ask(
          receiver,
          "copy:receiveBegin",
          [
            {
              project: job.project,
              size,
              sha256,
              branches,
              tags,
              currentBranch,
              origin,
              from: job.deviceName,
              ...(identity === undefined ? {} : { identity }),
              ...(agent === undefined ? {} : { agent }),
              ...(typeof githubUser === "string" ? { githubUser } : {}),
              ...(work === undefined ? {} : { work }),
            },
          ],
          readBegin,
        );
        receiveId = start.receiveId;
        if (offerId !== null) await move(offerId, receiveId, start.received, size);
        finishing = true;
        const done = await askLong(receiver, "copy:receiveFinish", [receiveId], readReceived);
        receiveId = undefined;
        // So the phone stops counting them as work the laptop does not have.
        if (job.from === "phone") {
          await ask("phone", "copy:confirm", [job.project, done.shas], readConfirm);
        }
        return {
          kind: "project",
          size,
          from: done.from,
          ...(done.note === "" ? {} : { note: done.note }),
        };
      }
      const offer = await askLong(
        sender,
        "sessionCopy:offer",
        [job.project, job.sessionId, ...(job.idle === true ? [{ idle: true }] : [])],
        readSessionOffer,
      );
      offerId = offer.offerId;
      const { size, sha256, agentId } = offer;
      const start = await ask(
        receiver,
        "sessionCopy:receiveBegin",
        [
          {
            project: job.project,
            sessionId: job.sessionId,
            agentId,
            size,
            sha256,
            ...(job.targetAgentId === undefined ? {} : { targetAgentId: job.targetAgentId }),
          },
        ],
        readBegin,
      );
      receiveId = start.receiveId;
      await move(offer.offerId, receiveId, start.received, size);
      finishing = true;
      const done = await askLong(
        receiver,
        "sessionCopy:receiveFinish",
        [receiveId],
        readSessionReceived,
      );
      receiveId = undefined;
      return {
        kind: "session",
        size,
        sessionId: done.sessionId,
        keptBoth: done.keptBoth,
        text: done.text,
      };
    } catch (error) {
      // An interrupted one is kept: the receiver's half file is what resuming carries on from.
      const resumable = error instanceof TransferFailed && error.reason === "interrupted";
      // One being put in place is not pulled away: the receiver ends it and clears up by itself.
      const placing = finishing && error instanceof TransferStopped;
      if (!resumable && !placing && receiveId !== undefined) {
        await tidy(receiver, `${prefix}:receiveCancel`, receiveId);
      }
      throw error;
    } finally {
      if (offerId !== null) await tidy(sender, `${prefix}:close`, offerId);
    }
  }

  for (let restarts = 0; ; restarts += 1) {
    stopIfAsked();
    try {
      return await once();
    } catch (error) {
      const again =
        error instanceof TransferFailed &&
        (error.reason === "not-found" || error.reason === "bad-hash");
      if (!again || restarts >= RESTARTS) throw error;
    }
  }
}
