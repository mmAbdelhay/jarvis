// Shared todos, mirror side: the copy a member who is not the owner keeps. The owner's snapshots
// and sets replace it (higher v only), a local edit is sent to the owner as an op and applied
// optimistically, and the op stays "pending" until a later owner message lists its id in `applied`.
// The owner-side service (collab-tasks.ts) hands in the helpers it shares with this file.
import {
  applyTaskOp,
  applyTaskSet,
  checkTaskCaps,
  formatTaskMessage,
  newTaskId,
  TodoInputError,
  type TaskMessage,
  type TaskOp,
  type TaskSnapshot,
} from "@jarvis/core";
import type { PointShare, TodoStore } from "@jarvis/platform";
import { randomUUID } from "node:crypto";
import type { TaskLineKey } from "./collab-tasks.js";

export const RESYNC_GAP_MS = 60_000;
/** An op the owner has not listed after this long, when a full snapshot arrives, is sent again. */
const REFORWARD_AFTER_MS = 30_000;

type Result = { handled: boolean; quiet: boolean };
const IGNORED: Result = { handled: true, quiet: true };

export type MirrorCtx = {
  store: TodoStore;
  selfLogin: () => string | undefined;
  members: (conv: string) => string[];
  send: (i: { conv: string; text: string; thread?: string }) => Promise<unknown>;
  changed: (conv: string) => void;
  log: (line: string) => void;
  now: () => number;
  line: (key: TaskLineKey, vars: Record<string, string>) => string;
  describe: (
    prev: TaskSnapshot,
    cur: TaskSnapshot,
  ) => { key: TaskLineKey; vars: Record<string, string> };
  buildSnap: (share: PointShare) => TaskSnapshot | undefined;
  writable: (share: PointShare, snap: TaskSnapshot) => boolean;
  writeSnapshot: (share: PointShare, snap: TaskSnapshot) => PointShare;
  /** True when an op must be dropped (blank title, non-member assignee, taken sub-task id). */
  invalidOp: (share: PointShare, op: TaskOp) => boolean;
  /** Activity line plus the loud alert when `next` is news for me; true when it was loud. */
  alert: (
    share: PointShare,
    by: string,
    prev: TaskSnapshot | undefined,
    next: TaskSnapshot,
    me: string,
    text: string,
  ) => boolean;
  /** A root named me the owner: the owner side starts diffing against this snapshot. */
  ownerCopied: (taskId: string, snap: TaskSnapshot) => void;
};

export type Mirror = {
  /** A thread root from someone else: creates the point in the Shared list. */
  onRoot(m: { conv: string; id: string; sender: string }, msg: TaskMessage, me: string): Result;
  /** A snapshot (alone or with an owner marker) for a mirror. */
  onSnapshot(s: PointShare, msg: TaskMessage, sender: string, me: string): Result;
  /** Any other trusted thread message for an active mirror. */
  onThread(s: PointShare, msg: TaskMessage, sender: string, me: string): Result;
  forward(pointId: string, op: Omit<TaskOp, "opId">): Promise<boolean>;
  check(pointId: string, op: Omit<TaskOp, "opId">): string | undefined;
  leave(pointId: string): void;
};

export function createMirror(ctx: MirrorCtx): Mirror {
  const { store } = ctx;
  /** The owner's last state I applied, so a set never builds on my own unconfirmed edits. */
  const auth = new Map<string, TaskSnapshot>();
  const lastResync = new Map<string, number>();

  const base = (s: PointShare): TaskSnapshot | undefined => {
    const known = auth.get(s.taskId);
    return known !== undefined && known.v === s.v ? known : ctx.buildSnap(s);
  };

  const unanchored = (s: PointShare): boolean =>
    !auth.has(s.taskId) && store.pending(s.taskId).length > 0;

  const clearPending = (taskId: string, ids: string[] | undefined): void => {
    if (ids === undefined || ids.length === 0) return;
    store.clearPending(taskId, ids);
  };

  /** Asks the owner for a full snapshot; at most once a minute per task. */
  const resync = (s: PointShare): Result => {
    const at = ctx.now();
    if (at - (lastResync.get(s.taskId) ?? -Infinity) < RESYNC_GAP_MS) return IGNORED;
    lastResync.set(s.taskId, at);
    try {
      const text = formatTaskMessage({
        readable: ctx.line("resync", {
          who: ctx.selfLogin() ?? "",
          title: store.point(s.pointId)?.title ?? "",
        }),
        taskId: s.taskId,
        resync: s.v,
      });
      ctx
        .send({ conv: s.conv, text, thread: s.root })
        .catch((e) => ctx.log(`resync request for ${s.taskId} failed: ${String(e)}`));
    } catch (e) {
      ctx.log(`resync request for ${s.taskId} not built: ${String(e)}`);
    }
    return IGNORED;
  };

  const reforwarded = new Set<string>();

  /** A full snapshot that does not list one of my old pending ops: the owner never saw it (it quit,
   *  or the op sat in a lost batch). Send it once more (ops are idempotent); when the snapshot
   *  already has its effect, or the owner could not take it, stop waiting for it. */
  const reforward = (s: PointShare, snap: TaskSnapshot): void => {
    const me = ctx.selfLogin();
    for (const p of store.pending(s.taskId)) {
      if (ctx.now() - p.at < REFORWARD_AFTER_MS || reforwarded.has(p.opId)) continue;
      let op: TaskOp | undefined;
      try {
        op = JSON.parse(p.op) as TaskOp;
      } catch {}
      const res = op === undefined ? undefined : applyTaskOp(snap, op);
      if (op === undefined || res === undefined || !("next" in res)) {
        clearPending(s.taskId, [p.opId]);
        if (res === undefined || !("dropped" in res) || res.dropped !== "same") {
          ctx.log(`pending op ${p.opId} for ${s.taskId} dropped: the owner cannot take it`);
        }
        continue;
      }
      reforwarded.add(p.opId);
      try {
        const { key, vars } = ctx.describe(snap, res.next);
        const text = formatTaskMessage({
          readable: ctx.line(key, { who: me ?? "", ...vars }),
          taskId: s.taskId,
          op,
        });
        ctx
          .send({ conv: s.conv, text, thread: s.root })
          .catch((e) => ctx.log(`op ${p.opId} for ${s.taskId} not re-sent: ${String(e)}`));
      } catch (e) {
        clearPending(s.taskId, [p.opId]);
        ctx.log(`pending op ${p.opId} for ${s.taskId} dropped: ${String(e)}`);
      }
    }
  };

  /** Replaces my copy with the owner's snapshot, when it is newer and can be written whole. */
  const adopt = (
    s: PointShare,
    snap: TaskSnapshot,
    text: string,
    by: string,
    me: string,
    full = false,
  ) => {
    if (snap.v <= s.v || snap.owner !== s.owner) return IGNORED;
    if (!ctx.writable(s, snap)) return resync(s);
    const before = ctx.buildSnap(s);
    let next: PointShare;
    try {
      next = ctx.writeSnapshot(s, snap);
    } catch (e) {
      ctx.log(`snapshot for ${s.taskId} refused by the store: ${String(e)}`);
      return resync(s);
    }
    auth.set(s.taskId, snap);
    clearPending(s.taskId, snap.applied);
    if (full) reforward(s, snap);
    ctx.changed(s.conv);
    return { handled: true, quiet: !ctx.alert(next, by, before, snap, me, text) };
  };

  /** Fresh ids for the direct sub-tasks of a point (content, comments and order kept). */
  const reidChildren = (pointId: string): void => {
    for (const c of store.points().filter((p) => p.parentId === pointId)) {
      try {
        store.reidPoint(c.id, randomUUID());
      } catch (e) {
        ctx.log(`sub-task ${c.id} of ${pointId} could not take a new id: ${String(e)}`);
      }
    }
  };

  /** The sub-task ids of `snap` that a stopped mirror's children hold, when nothing else does. */
  const staleHolders = (snap: TaskSnapshot): string[] | undefined => {
    const held = snap.subtasks.map((t) => t.id).filter((id) => store.point(id) !== undefined);
    const stale = held.filter((id) => {
      const parent = store.point(id)?.parentId;
      const sh = parent === undefined ? undefined : store.share(parent);
      return sh?.role === "mirror" && sh.state === "unshared";
    });
    return stale.length === held.length ? stale : undefined;
  };

  const onSnapshot: Mirror["onSnapshot"] = (s, msg, sender, me) => {
    // The caller checked the sender (the owner, or the old owner handing over).
    if (msg.snap === undefined) return IGNORED;
    return adopt(s, msg.snap, msg.readable, sender, me, true);
  };

  const onThread: Mirror["onThread"] = (s, msg, sender, me) => {
    if (sender !== s.owner) return IGNORED;
    if (msg.snap) return onSnapshot(s, msg, sender, me);
    if (msg.unshared) {
      const cur = ctx.buildSnap(s);
      const archived: PointShare = { ...s, state: "unshared" };
      store.putShare(archived);
      // A stopped copy stays in Shared, read-only. Its sub-tasks give up the owner's ids, so a
      // later share of the same point (same ids) is not blocked by them.
      reidChildren(s.pointId);
      clearPending(
        s.taskId,
        store.pending(s.taskId).map((p) => p.opId),
      );
      auth.delete(s.taskId);
      ctx.changed(s.conv);
      if (cur) ctx.alert(archived, sender, cur, cur, me, msg.readable);
      return IGNORED;
    }
    if (msg.set) {
      if (msg.set.v <= s.v) return IGNORED;
      // After a restart `auth` is gone while my unconfirmed edits are still in the point: a set
      // would confirm them. Only a full snapshot can say what the owner's copy is.
      if (unanchored(s)) return resync(s);
      const from = base(s);
      if (!from) return IGNORED;
      const next = applyTaskSet(from, msg.set);
      if (next === "gap") return resync(s);
      try {
        checkTaskCaps(next);
      } catch {
        return resync(s);
      }
      return adopt(s, next, msg.readable, sender, me);
    }
    return IGNORED;
  };

  const onRoot: Mirror["onRoot"] = (m, msg, me) => {
    const { taskId, snap, owner } = msg;
    if (taskId === undefined || snap === undefined || owner === undefined) return IGNORED;
    if (snap.owner !== owner) return IGNORED;
    const ok = ctx.members(m.conv);
    if (![me, m.sender, owner].every((l) => ok.includes(l))) return IGNORED;
    // The sharer names itself or the assignee as the owner, nobody else.
    if (owner !== m.sender && owner !== snap.assignee) return IGNORED;
    if (store.shareByTask(taskId) !== undefined) return IGNORED;
    if (store.shares().some((x) => x.conv === m.conv && x.root === m.id)) return IGNORED;
    const role = owner === me ? "owner" : "mirror";
    const draft: PointShare = {
      pointId: "",
      taskId,
      conv: m.conv,
      root: m.id,
      owner,
      v: 0,
      role,
      state: "active",
    };
    // Sharing again after Stop sharing reuses the sub-task ids that stopped copies still hold
    // (copies archived before they gave their ids up): those make room first.
    const stale = staleHolders(snap);
    if (stale !== undefined) {
      for (const id of stale) {
        try {
          store.reidPoint(id, randomUUID());
        } catch (e) {
          ctx.log(`stopped sub-task ${id} could not take a new id: ${String(e)}`);
        }
      }
    }
    if (!ctx.writable(draft, snap)) return IGNORED;
    let point: string | undefined;
    let share: PointShare;
    try {
      point = store.addPoint({ listId: store.sharedList().id, title: snap.title }).id;
      share = { ...draft, pointId: point, lastSnapAt: ctx.now() };
      store.putShare(share);
      share = ctx.writeSnapshot(share, snap);
    } catch (e) {
      ctx.log(`root ${m.id} not written: ${String(e)}`);
      if (point !== undefined) {
        try {
          store.deletePoint(point);
        } catch {}
      }
      return IGNORED;
    }
    if (role === "mirror") auth.set(taskId, snap);
    else ctx.ownerCopied(taskId, ctx.buildSnap(share) ?? snap);
    ctx.changed(m.conv);
    return { handled: true, quiet: !ctx.alert(share, m.sender, undefined, snap, me, msg.readable) };
  };

  const forward: Mirror["forward"] = async (pointId, partial) => {
    try {
      const s = store.share(pointId);
      const me = ctx.selfLogin();
      if (!s || me === undefined) return false;
      if (s.role !== "mirror" || s.state !== "active" || store.hasLeft(s.taskId)) return false;
      const op = { opId: newTaskId(), ...partial } as TaskOp;
      const cur = ctx.buildSnap(s);
      if (!cur || ctx.invalidOp(s, op)) return false;
      const res = applyTaskOp(cur, op);
      if (!("next" in res)) return false;
      const { key, vars } = ctx.describe(cur, res.next);
      const text = formatTaskMessage({
        readable: ctx.line(key, { who: me, ...vars }),
        taskId: s.taskId,
        op,
      });
      // Pending first: the owner's answer can arrive before send() resolves.
      store.addPending(s.taskId, op.opId, JSON.stringify(op), ctx.now());
      try {
        await ctx.send({ conv: s.conv, text, thread: s.root });
      } catch (e) {
        store.clearPending(s.taskId, [op.opId]);
        ctx.log(`op ${op.opId} for ${s.taskId} not sent: ${String(e)}`);
        return false;
      }
      // Apply optimistically, unless the owner already answered or the point moved on.
      const fresh = store.share(pointId);
      const now = fresh && ctx.buildSnap(fresh);
      if (fresh && now && store.pending(s.taskId).some((p) => p.opId === op.opId)) {
        const again = applyTaskOp(now, op);
        if ("next" in again && ctx.writable(fresh, again.next)) {
          ctx.writeSnapshot(fresh, { ...again.next, v: fresh.v });
        }
      }
      ctx.changed(s.conv);
      return true;
    } catch (e) {
      ctx.log(`forward for ${pointId} failed: ${String(e)}`);
      return false;
    }
  };

  const check: Mirror["check"] = (pointId, partial) => {
    const s = store.share(pointId);
    if (!s || ctx.selfLogin() === undefined) return "not a shared point";
    if (s.role !== "mirror" || s.state !== "active" || store.hasLeft(s.taskId)) {
      return "not an active shared point";
    }
    const op = { opId: "check", ...partial } as TaskOp;
    const cur = ctx.buildSnap(s);
    if (!cur) return "not a shared point";
    if (ctx.invalidOp(s, op)) return "that change is not valid for a shared point";
    const res = applyTaskOp(cur, op);
    if ("dropped" in res && res.dropped === "caps") return "over the limit for a shared point";
    return undefined;
  };

  const leave: Mirror["leave"] = (pointId) => {
    const s = store.share(pointId);
    if (!s) throw new TodoInputError("not a shared point");
    if (s.role === "owner" && s.state === "active") throw new Error("stop sharing first");
    // Before the delete: the share row (and with it the task id) goes with the point.
    store.markLeft(s.taskId);
    clearPending(
      s.taskId,
      store.pending(s.taskId).map((p) => p.opId),
    );
    auth.delete(s.taskId);
    lastResync.delete(s.taskId);
    store.deletePoint(pointId);
    ctx.changed(s.conv);
  };

  // After a restart: mirrors with unconfirmed edits ask the owner for a full snapshot.
  for (const s of store.shares()) {
    if (s.role === "mirror" && s.state === "active" && unanchored(s)) resync(s);
  }

  return { onRoot, onSnapshot, onThread, forward, check, leave };
}
