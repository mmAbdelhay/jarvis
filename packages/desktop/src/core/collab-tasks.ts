// Shared todos on the desktop core: turns chat thread messages carrying `jarvis-task*` markers into
// shared points. The pure format and rules live in @jarvis/core's task-threads.ts; this holds the
// state (the point_shares rows in the todo store) and the trust rules.
//
// Owner side: the owner's point is the truth. Local edits and members' ops are batched for 1 s and
// posted as one `set` (the diff against the last posted snapshot) naming the ops it applied.
//
// Trust: markers count only from members of the conversation, inside the thread whose root this
// laptop bound to the task (the share row), and ownership-bearing ones only from the current owner.
import {
  applyTaskOp,
  checkTaskCaps,
  formatTaskMessage,
  isTaskText,
  loudFor,
  newTaskId,
  parseTaskMessage,
  type Point,
  TaskCapError,
  type TaskFields,
  type TaskLoud,
  type TaskMessage,
  type TaskOp,
  type TaskSnapshot,
  type TaskStatus,
  taskWaiting,
} from "@jarvis/core";
import type { PointShare, TodoStore } from "@jarvis/platform";
import { createMirror, RESYNC_GAP_MS } from "./collab-tasks-mirror.js";

export type TaskView = {
  taskId: string;
  pointId?: string;
  conv: string;
  root: string;
  title: string;
  status: TaskStatus;
  owner: string;
  assignee?: string;
  subtasks: { done: number; total: number };
  due?: string;
  waiting: "me" | "them" | "none";
  pending: number;
  state: "active" | "unshared";
  unreachable: string[];
  role: "owner" | "mirror";
};

export type OwnerEdit = {
  title?: string;
  /** null or "" clears the notes. */
  notes?: string | null;
  subtask?: { id?: string; title: string };
};

export type TaskLineKey =
  | "shared"
  | "assigned"
  | "unassigned"
  | "status"
  | "done"
  | "title"
  | "subAdded"
  | "subDone"
  | "subRemoved"
  | "owner"
  | "unshared"
  | "dropped"
  | "resync"
  | "edited";

export type TasksDeps = {
  store: TodoStore;
  self: () => string | undefined;
  send: (i: {
    conv: string;
    text: string;
    thread?: string;
    /** The thread root may be gone from the chat log (pruned): reply by its id anyway. */
    allowPrunedRoot?: boolean;
  }) => Promise<{ conv: string; id: string }>;
  thread: (
    conv: string,
    root: string,
  ) => { id: string; from: string; at: string | number; text: string; deleted?: boolean }[];
  conversation: (conv: string) => { id: string; members: string[] } | undefined;
  reachable: (login: string) => boolean;
  /** The readable first line, in the sender's language (messages.ts). */
  readable: (key: TaskLineKey, vars: Record<string, string>) => string;
  loud: (e: { kind: TaskLoud; conv: string; root: string; by: string; title: string }) => void;
  /** A line for the Activity log. `quiet` ones are logged as already read (only the loud events
   *  count as unread). */
  activity: (e: {
    kind: "task";
    conv: string;
    root: string;
    by: string;
    text: string;
    quiet: boolean;
  }) => void;
  /** Push chat:update {conv} + todos:changed. */
  changed: (conv: string) => void;
  /** Failures worth a line in the log (default console.warn). */
  log?: (line: string) => void;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => () => void;
};

export type TasksService = {
  share(i: {
    pointId: string;
    conv: string;
    assignee?: string;
    owner: "me" | "assignee";
    confirmDeep?: boolean;
  }): Promise<{ taskId: string; root: string }>;
  makeOwner(i: { pointId: string; login: string }): Promise<void>;
  unshare(i: { pointId: string }): Promise<void>;
  assign(i: { pointId: string; assignee: string | null }): Promise<void>;
  /** Called by the todo service after a local mutation of an owned shared point (coalesced 1 s). */
  ownerEdited(pointId: string): void;
  /** Why an owner's edit of a shared point must be refused: it would put the snapshot over a share
   *  cap, which the mirrors could never receive. undefined when it fits (or the point is not an
   *  active owner share). Pure: nothing is written. `subtask` without an id is a new one. */
  checkOwnerEdit(pointId: string, edit: OwnerEdit): string | undefined;
  /** Mirror-side local edit: sent to the owner as an op and applied here at once, pending until
   *  the owner lists it. False when the point is not an active mirror, the op is not valid, or the
   *  send failed. */
  forward(pointId: string, op: Omit<TaskOp, "opId">): Promise<boolean>;
  /** Why `forward` would refuse this edit outright (not an active mirror, invalid, over a cap);
   *  undefined when it would go through (or is a no-op). Pure: nothing is sent or written. */
  checkForward(pointId: string, op: Omit<TaskOp, "opId">): string | undefined;
  /** The user deleted a mirror point: remember the task as left (before the delete, the share row
   *  goes with the point), then delete it. No message is sent. Throws for an active owner share. */
  leave(pointId: string): void;
  /** From the chat service for every accepted message. handled = a task line: skip normal notify. */
  onMessage(m: {
    conv: string;
    id: string;
    sender: string;
    at: number;
    text: string;
    thread?: string;
  }): { handled: boolean; quiet: boolean };
  forConv(conv: string): Map<string, TaskView>;
  list(filter?: "me" | "them" | "done"): TaskView[];
  /** The shares were rewritten underneath (another of my devices, "People on phone"): later
   *  edits are compared with what they hold now. */
  reload(): void;
  dispose(): void;
};

export class TaskShareError extends Error {
  reason:
    | "conv"
    | "assignee"
    | "unreachable"
    | "shared"
    | "subtask"
    | "deep"
    | "notShared"
    | "notOwner"
    | "self";
  constructor(reason: TaskShareError["reason"]) {
    super(`cannot share task: ${reason}`);
    this.name = "TaskShareError";
    this.reason = reason;
  }
}

const COALESCE_MS = 1000;
const RECENT_APPLIED = 50;
const READABLE_MAX = 200;
const SEND_ATTEMPTS = 3;
const blank = (t: string): boolean => t.trim() === "";
const IGNORED = { handled: true, quiet: true } as const;

/** What chat gets when there is no tasks service (todos.db did not open): a task line is still
 *  quiet, never a notification for a teammate's sync noise; any other text is not ours. */
export const whenTasksUnavailable = (text: string): { handled: boolean; quiet: boolean } =>
  isTaskText(text) ? IGNORED : { handled: false, quiet: false };

const lc = (s: string): string => s.toLowerCase();
const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** The fields that differ, or undefined when nothing does. */
function diffFields(prev: TaskSnapshot, cur: TaskSnapshot): TaskFields | undefined {
  const f: TaskFields = {};
  if (prev.title !== cur.title) f.title = cur.title;
  if (prev.notes !== cur.notes) f.notes = cur.notes ?? null;
  if (prev.status !== cur.status) f.status = cur.status;
  if (prev.priority !== cur.priority) f.priority = cur.priority;
  if (prev.due !== cur.due) f.due = cur.due ?? null;
  if (prev.assignee !== cur.assignee) f.assignee = cur.assignee ?? null;
  if (!sameJson(prev.subtasks, cur.subtasks)) f.subtasks = cur.subtasks;
  if (!sameJson(prev.tags, cur.tags)) f.tags = cur.tags;
  return Object.keys(f).length === 0 ? undefined : f;
}

/** Which readable line describes a change, with its variables. */
export function describe(
  prev: TaskSnapshot,
  cur: TaskSnapshot,
): { key: TaskLineKey; vars: Record<string, string> } {
  const vars: Record<string, string> = {
    title: cur.title,
    status: cur.status,
    assignee: cur.assignee ?? "",
    owner: cur.owner,
  };
  if (prev.status !== cur.status) return { key: cur.status === "done" ? "done" : "status", vars };
  if (prev.assignee !== cur.assignee)
    return { key: cur.assignee ? "assigned" : "unassigned", vars };
  if (prev.title !== cur.title) return { key: "title", vars: { ...vars, old: prev.title } };
  const before = new Map(prev.subtasks.map((s) => [s.id, s]));
  const after = new Map(cur.subtasks.map((s) => [s.id, s]));
  for (const s of cur.subtasks) {
    const old = before.get(s.id);
    if (!old) return { key: "subAdded", vars: { ...vars, sub: s.title } };
    if (old.status !== s.status && s.status === "done") {
      return { key: "subDone", vars: { ...vars, sub: s.title } };
    }
  }
  for (const s of prev.subtasks) {
    if (!after.has(s.id)) return { key: "subRemoved", vars: { ...vars, sub: s.title } };
  }
  return { key: "edited", vars };
}

export function createTasksService(deps: TasksDeps): TasksService {
  const { store } = deps;
  const now = deps.now ?? Date.now;
  const setTimer =
    deps.setTimer ??
    ((fn: () => void, ms: number) => {
      const t = setTimeout(fn, ms);
      return () => clearTimeout(t);
    });

  /** The last snapshot posted for each task I own. */
  const posted = new Map<string, TaskSnapshot>();
  /** Op ids applied (or dropped) and not yet announced in a set. */
  const batch = new Map<string, string[]>();
  /** The most recent announced op ids, so a full snapshot can still clear a sender's waiting. */
  const recent = new Map<string, string[]>();
  const timers = new Map<string, () => void>();
  const lastResync = new Map<string, number>();

  const selfLogin = (): string | undefined => {
    const s = deps.self();
    return s === undefined ? undefined : lc(s);
  };

  const line = (key: TaskLineKey, vars: Record<string, string>): string => {
    const text = deps.readable(key, vars).replace(/\s+/g, " ").trim().slice(0, READABLE_MAX);
    return text === "" || /^jarvis-/.test(text) ? key : text;
  };

  // ---- the point as a snapshot -------------------------------------------------------------

  const childrenOf = (p: Point): Point[] =>
    store.points(p.listId).filter((c) => c.parentId === p.id);

  const snapOfPoint = (
    p: Point,
    v: number,
    owner: string,
    assignee: string | undefined,
  ): TaskSnapshot => {
    const snap: TaskSnapshot = {
      v,
      owner,
      title: p.title,
      status: p.status,
      priority: p.priority,
      subtasks: childrenOf(p).map((c) => ({ id: c.id, title: c.title, status: c.status })),
      tags: p.tags,
    };
    if (assignee) snap.assignee = assignee;
    if (p.notes) snap.notes = p.notes;
    if (p.due) snap.due = p.due;
    return snap;
  };

  const buildSnap = (share: PointShare): TaskSnapshot | undefined => {
    const p = store.point(share.pointId);
    return p ? snapOfPoint(p, share.v, share.owner, share.assignee) : undefined;
  };

  /** Whether a snapshot can be written without the store refusing part of it. */
  const writable = (share: PointShare, snap: TaskSnapshot): boolean => {
    if (blank(snap.title) || snap.subtasks.some((t) => blank(t.title))) return false;
    const mine = new Set(
      store
        .points()
        .filter((c) => c.parentId === share.pointId)
        .map((c) => c.id),
    );
    const seen = new Set<string>();
    for (const t of snap.subtasks) {
      if (seen.has(t.id) || t.id === share.pointId) return false;
      seen.add(t.id);
      if (!mine.has(t.id) && store.point(t.id) !== undefined) return false;
    }
    return true;
  };

  /** Makes the direct children of the point match `subs` (ids kept). */
  const reconcileSubs = (p: Point, subs: TaskSnapshot["subtasks"]): void => {
    const have = new Map(childrenOf(p).map((c) => [c.id, c]));
    const want = new Set(subs.map((s) => s.id));
    for (const c of have.values()) if (!want.has(c.id)) store.deletePoint(c.id);
    for (const s of subs) {
      const c = have.get(s.id);
      if (c) {
        if (c.title !== s.title || c.status !== s.status) {
          store.updatePoint(c.id, { title: s.title, status: s.status });
        }
        continue;
      }
      store.addPointWithId({ id: s.id, listId: p.listId, parentId: p.id, title: s.title });
      if (s.status !== "todo") store.updatePoint(s.id, { status: s.status });
    }
  };

  /** Writes a snapshot's content into the point and its children; returns the updated share. */
  const writeSnapshot = (share: PointShare, snap: TaskSnapshot): PointShare => {
    const p = store.point(share.pointId);
    if (!p) return share;
    const patch: Record<string, unknown> = {
      title: snap.title,
      notes: snap.notes ?? "",
      status: snap.status,
      priority: snap.priority,
      tags: snap.tags,
    };
    patch.due = snap.due;
    store.updatePoint(p.id, patch);
    reconcileSubs(p, snap.subtasks);
    const next: PointShare = { ...share, v: snap.v };
    if (snap.assignee) next.assignee = snap.assignee;
    else delete next.assignee;
    store.putShare(next);
    return next;
  };

  // ---- posting -----------------------------------------------------------------------------

  const remember = (taskId: string, ids: string[]): void => {
    if (ids.length === 0) return;
    recent.set(taskId, [...(recent.get(taskId) ?? []), ...ids].slice(-RECENT_APPLIED));
  };

  const log = (line: string): void => (deps.log ?? console.warn)(`tasks: ${line}`);

  /** Every reply into a task thread goes by the root's id: a pruned root must not strand the task. */
  const send: TasksDeps["send"] = (i) =>
    deps.send(i.thread === undefined ? i : { ...i, allowPrunedRoot: true });

  /** Formats a message with as many `applied` ids as fit: the oldest are dropped first, and if
   *  even none fit it is built without. Throws only when the message itself is too big. */
  const fit = (build: (applied: string[] | undefined) => string, ids: string[]) => {
    let list = ids.slice(-100);
    for (;;) {
      try {
        return { text: build(list.length > 0 ? list : undefined), used: list };
      } catch (e) {
        if (!(e instanceof TaskCapError) || list.length === 0) throw e;
        list = list.slice(1);
      }
    }
  };

  /** Every post that moves a task's v runs one after the other, so each reads v after the last. */
  const tails = new Map<string, Promise<unknown>>();
  const serial = <T>(taskId: string, fn: () => Promise<T>): Promise<T> => {
    const run = (tails.get(taskId) ?? Promise.resolve()).then(fn);
    tails.set(
      taskId,
      run.catch(() => {}),
    );
    return run;
  };
  const attempts = new Map<string, number>();

  type Prepared = {
    share: PointShare;
    cur: TaskSnapshot;
    v: number;
    taken: string[];
    text: string;
  };

  /** The set that would be posted now, or undefined when there is nothing to say. */
  const prepareSet = (taskId: string): Prepared | undefined => {
    const share = store.shareByTask(taskId);
    if (share?.role !== "owner" || share.state !== "active") return undefined;
    const cur = buildSnap(share);
    if (!cur) return undefined;
    const prev = posted.get(taskId) ?? cur;
    const fields = diffFields(prev, cur);
    const taken = (batch.get(taskId) ?? []).slice(-100);
    if (fields === undefined && taken.length === 0) return undefined;
    const v = share.v + 1;
    const { key, vars } =
      fields === undefined
        ? { key: "dropped" as const, vars: { title: cur.title } }
        : describe(prev, cur);
    try {
      const sent = fit(
        (applied) =>
          formatTaskMessage({
            readable: line(key, { who: share.owner, ...vars }),
            taskId,
            set: { v, fields: fields ?? {}, ...(applied ? { applied } : {}) },
          }),
        taken,
      );
      return { share, cur, v, taken, text: sent.text };
    } catch (e) {
      // Never wedge: later edits must diff against what the owner has now, or the over-cap field
      // would ride along in every later set and fail the same way.
      log(`set for ${taskId} does not fit, dropped: ${String(e)}`);
      batch.delete(taskId);
      posted.set(taskId, cur);
      return undefined;
    }
  };

  /** A set went out: v moves, what it said is no longer pending. */
  const commitSet = (taskId: string, p: Prepared): void => {
    attempts.delete(taskId);
    batch.set(
      taskId,
      (batch.get(taskId) ?? []).filter((id) => !p.taken.includes(id)),
    );
    remember(taskId, p.taken);
    const fresh = store.shareByTask(taskId) ?? p.share;
    store.putShare({ ...fresh, v: p.v, lastSnapAt: now() });
    posted.set(taskId, { ...p.cur, v: p.v });
    deps.changed(p.share.conv);
  };

  /** Posts the pending batch as one set (v+1; v moves only once the send resolved). Nothing to
   *  say = nothing posted. A failed send keeps the batch for the next tick, three tries at most. */
  const flushNow = async (taskId: string): Promise<void> => {
    timers.get(taskId)?.();
    timers.delete(taskId);
    const p = prepareSet(taskId);
    if (!p) return;
    try {
      await send({ conv: p.share.conv, text: p.text, thread: p.share.root });
    } catch (e) {
      const n = (attempts.get(taskId) ?? 0) + 1;
      log(`send for ${taskId} failed (${n}/${SEND_ATTEMPTS}): ${String(e)}`);
      if (n >= SEND_ATTEMPTS) {
        attempts.delete(taskId);
        batch.delete(taskId);
      } else {
        attempts.set(taskId, n);
        schedule(taskId);
      }
      return;
    }
    commitSet(taskId, p);
  };

  /** At quit: the pending set goes out without waiting for the send (the store is about to close,
   *  so v moves first). A lost send leaves mirrors with a gap, which they resync from. */
  const flushAtQuit = (taskId: string): void => {
    timers.get(taskId)?.();
    timers.delete(taskId);
    const p = prepareSet(taskId);
    if (!p) return;
    commitSet(taskId, p);
    send({ conv: p.share.conv, text: p.text, thread: p.share.root }).catch((e) =>
      log(`last set for ${taskId} not sent: ${String(e)}`),
    );
  };

  /** Posts a full snapshot of my copy (v+1) with `extra` markers; the share moves on success. */
  const postFullNow = async (
    s: PointShare,
    key: TaskLineKey,
    over: Partial<TaskSnapshot>,
    extra: { owner?: string },
  ): Promise<PointShare> => {
    await flushNow(s.taskId);
    const fresh = store.shareByTask(s.taskId) ?? s;
    const cur = buildSnap(fresh);
    if (!cur) throw new TaskShareError("notShared");
    const v = fresh.v + 1;
    const { text } = fit(
      (applied) =>
        formatTaskMessage({
          readable: line(key, {
            who: deps.self() ?? "",
            title: cur.title,
            owner: extra.owner ?? "",
          }),
          taskId: s.taskId,
          ...extra,
          snap: { ...cur, ...over, v, ...(applied ? { applied } : {}) },
        }),
      recent.get(s.taskId) ?? [],
    );
    await send({ conv: s.conv, text, thread: s.root });
    const next = { ...(store.shareByTask(s.taskId) ?? fresh), v, lastSnapAt: now() };
    store.putShare(next);
    deps.changed(s.conv);
    return next;
  };

  const flush = (taskId: string): Promise<void> => serial(taskId, () => flushNow(taskId));
  const postFull: typeof postFullNow = (s, ...rest) =>
    serial(s.taskId, () => postFullNow(s, ...rest));

  function schedule(taskId: string): void {
    if (timers.has(taskId)) return;
    timers.set(
      taskId,
      setTimer(() => void flush(taskId), COALESCE_MS),
    );
  }

  // ---- members -----------------------------------------------------------------------------

  const members = (conv: string): string[] => (deps.conversation(conv)?.members ?? []).map(lc);

  const checkAssignee = (conv: string, assignee: string, me: string): void => {
    if (!members(conv).includes(assignee)) throw new TaskShareError("assignee");
    if (assignee !== me && !deps.reachable(assignee)) throw new TaskShareError("unreachable");
  };

  // ---- owner actions -----------------------------------------------------------------------

  const share: TasksService["share"] = async (i) => {
    const me = selfLogin();
    if (me === undefined) throw new TaskShareError("self");
    const p = store.point(i.pointId);
    if (!p) throw new TaskShareError("notShared");
    if (p.parentId !== undefined) throw new TaskShareError("subtask");
    const old = store.share(i.pointId);
    if (old && !(old.role === "owner" && old.state === "unshared")) {
      throw new TaskShareError("shared");
    }
    if (!members(i.conv).includes(me)) throw new TaskShareError("conv");
    const assignee = i.assignee === undefined ? undefined : lc(i.assignee);
    if (assignee !== undefined) checkAssignee(i.conv, assignee, me);
    if (i.owner === "assignee" && assignee === undefined) throw new TaskShareError("assignee");
    const owner = i.owner === "assignee" && assignee !== undefined ? assignee : me;

    const kids = childrenOf(p);
    const kidIds = new Set(kids.map((c) => c.id));
    const deep = store
      .points(p.listId)
      .some((c) => c.parentId !== undefined && kidIds.has(c.parentId));
    if (deep && i.confirmDeep !== true) throw new TaskShareError("deep");

    const snap = snapOfPoint(p, 1, owner, assignee);
    checkTaskCaps(snap);

    const taskId = newTaskId();
    const text = formatTaskMessage({
      readable: line("shared", { who: me, title: p.title, owner, assignee: assignee ?? "" }),
      taskId,
      owner,
      snap,
    });
    const sent = await send({ conv: i.conv, text });
    const role = owner === me ? "owner" : "mirror";
    store.putShare({
      pointId: p.id,
      taskId,
      conv: i.conv,
      root: sent.id,
      owner,
      ...(assignee ? { assignee } : {}),
      v: 1,
      role,
      state: "active",
      lastSnapAt: now(),
    });
    if (role === "owner") posted.set(taskId, snap);
    deps.changed(i.conv);
    return { taskId, root: sent.id };
  };

  const ownedShare = (pointId: string): PointShare => {
    const s = store.share(pointId);
    if (!s || s.state === "left") throw new TaskShareError("notShared");
    if (s.role !== "owner" || s.state !== "active") throw new TaskShareError("notOwner");
    return s;
  };

  const makeOwner: TasksService["makeOwner"] = async ({ pointId, login }) => {
    const me = selfLogin();
    const s = ownedShare(pointId);
    const to = lc(login);
    if (to === me || !members(s.conv).includes(to)) throw new TaskShareError("assignee");
    if (!deps.reachable(to)) throw new TaskShareError("unreachable");
    const next = await postFull(s, "owner", { owner: to }, { owner: to });
    store.putShare({ ...next, owner: to, role: "mirror" });
    posted.delete(s.taskId);
    batch.delete(s.taskId);
    recent.delete(s.taskId);
    deps.changed(s.conv);
  };

  const unshare: TasksService["unshare"] = async ({ pointId }) => {
    const me = selfLogin();
    const s = ownedShare(pointId);
    await flush(s.taskId);
    const title = store.point(pointId)?.title ?? "";
    const text = formatTaskMessage({
      readable: line("unshared", { who: me ?? "", title }),
      taskId: s.taskId,
      unshared: true,
    });
    try {
      await send({ conv: s.conv, text, thread: s.root });
    } catch (e) {
      // The conversation is gone: nobody is left to tell, and the task must still be stoppable.
      if (!(e instanceof Error) || !/No such conversation/.test(e.message)) throw e;
      log(`unshare for ${s.taskId}: conversation is gone, archived without a message`);
    }
    const fresh = store.shareByTask(s.taskId) ?? s;
    store.putShare({ ...fresh, state: "unshared" });
    posted.delete(s.taskId);
    deps.changed(s.conv);
  };

  const assign: TasksService["assign"] = async ({ pointId, assignee }) => {
    const me = selfLogin();
    const s = ownedShare(pointId);
    const next = assignee === null ? undefined : lc(assignee);
    if (next !== undefined) checkAssignee(s.conv, next, me ?? "");
    const { assignee: _old, ...rest } = s;
    store.putShare(next === undefined ? rest : { ...rest, assignee: next });
    schedule(s.taskId);
    deps.changed(s.conv);
  };

  const checkOwnerEdit: TasksService["checkOwnerEdit"] = (pointId, edit) => {
    const s = store.share(pointId);
    if (s?.role !== "owner" || s.state !== "active") return undefined;
    const snap = buildSnap(s);
    if (!snap) return undefined;
    const next: TaskSnapshot = { ...snap };
    if (edit.title !== undefined) next.title = edit.title;
    if (edit.notes !== undefined) {
      if (edit.notes === null || edit.notes === "") delete next.notes;
      else next.notes = edit.notes;
    }
    const sub = edit.subtask;
    if (sub !== undefined) {
      const known = sub.id !== undefined && snap.subtasks.some((t) => t.id === sub.id);
      next.subtasks = known
        ? snap.subtasks.map((t) => (t.id === sub.id ? { ...t, title: sub.title } : t))
        : [...snap.subtasks, { id: "new", title: sub.title, status: "todo" }];
    }
    try {
      checkTaskCaps(next);
    } catch (e) {
      if (e instanceof TaskCapError) return `over the limit for a shared point (${e.reason})`;
      throw e;
    }
    return undefined;
  };

  const ownerEdited = (pointId: string): void => {
    const p = store.point(pointId);
    const s = store.share(p?.parentId ?? pointId);
    if (s?.role !== "owner" || s.state !== "active" || store.hasLeft(s.taskId)) return;
    schedule(s.taskId);
  };

  // ---- incoming ----------------------------------------------------------------------------

  /** An op that must be dropped whatever the caps say: blank title, non-member assignee, a
   *  sub-task id another point already uses. */
  const invalidOp = (s: PointShare, op: TaskOp): boolean =>
    ("assign" in op && op.assign !== null && !members(s.conv).includes(op.assign)) ||
    ("addSubtask" in op && (store.point(op.id) !== undefined || blank(op.addSubtask))) ||
    ("subtask" in op && op.title !== undefined && blank(op.title)) ||
    ("set" in op && op.set === "title" && typeof op.to === "string" && blank(op.to));

  /** Applies a member's op to the owned point. Always records the id so its sender stops waiting. */
  const applyIncomingOp = (
    taskId: string,
    op: TaskOp,
  ): { prev: TaskSnapshot; next?: TaskSnapshot } | undefined => {
    const s = store.shareByTask(taskId);
    const prev = s ? buildSnap(s) : undefined;
    const p = s ? store.point(s.pointId) : undefined;
    if (!s || !prev || !p) return undefined;
    let res = applyTaskOp(prev, op);
    if ("next" in res) {
      if (invalidOp(s, op)) res = { dropped: "caps" };
    }
    batch.set(taskId, [...(batch.get(taskId) ?? []), op.opId]);
    schedule(taskId);
    if (!("next" in res)) return { prev };
    const n = res.next;
    try {
      writeOp(s, p, prev, n);
    } catch (e) {
      log(`op ${op.opId} refused by the store: ${String(e)}`);
      return { prev };
    }
    return { prev, next: n };
  };

  const writeOp = (s: PointShare, p: Point, prev: TaskSnapshot, n: TaskSnapshot): void => {
    const patch: Record<string, unknown> = {};
    if (n.title !== prev.title) patch.title = n.title;
    if (n.notes !== prev.notes) patch.notes = n.notes ?? "";
    if (n.status !== prev.status) patch.status = n.status;
    if (n.priority !== prev.priority) patch.priority = n.priority;
    if (n.due !== prev.due) patch.due = n.due;
    if (Object.keys(patch).length > 0) store.updatePoint(p.id, patch);
    if (!sameJson(n.subtasks, prev.subtasks)) reconcileSubs(p, n.subtasks);
    if (n.assignee !== prev.assignee) {
      const { assignee: _old, ...rest } = s;
      store.putShare(n.assignee ? { ...rest, assignee: n.assignee } : rest);
    }
  };

  const alert = (
    share: PointShare,
    by: string,
    prev: TaskSnapshot | undefined,
    next: TaskSnapshot,
    me: string,
    text: string,
  ): boolean => {
    const kind = loudFor(prev, next, me);
    deps.activity({
      kind: "task",
      conv: share.conv,
      root: share.root,
      by,
      text,
      quiet: kind === undefined,
    });
    if (kind === undefined) return false;
    deps.loud({ kind, conv: share.conv, root: share.root, by, title: next.title });
    return true;
  };

  /** I was named the new owner: take the shared shape and apply what the old owner never saw. */
  const becomeOwner = (
    old: PointShare,
    msg: TaskMessage,
    me: string,
    sender: string,
    messageId: string,
  ): boolean => {
    const before = buildSnap(old);
    // The role flips first, whatever happens to the content.
    let s: PointShare = { ...old, owner: me, role: "owner", state: "active" };
    store.putShare(s);
    let keep = msg.snap === undefined || msg.snap.v <= old.v;
    try {
      if (!keep && msg.snap && writable(s, msg.snap)) {
        s = writeSnapshot(s, msg.snap);
        keep = true;
      }
    } catch (e) {
      log(`ownership snapshot for ${s.taskId} not written: ${String(e)}`);
    }
    const base = buildSnap(s);
    if (!base) return false;
    posted.set(s.taskId, base);
    if (!keep && msg.snap) {
      // Keep my copy and tell everyone what it is, above the version the old owner announced.
      s = { ...s, v: Math.max(s.v, msg.snap.v) };
      store.putShare(s);
      postFull(s, "resync", {}, {}).catch((e) =>
        log(`snapshot after handover failed: ${String(e)}`),
      );
    }

    // What the old owner never listed: every member's op in the thread since its previous post
    // (a handover cannot know which of them reached it), minus whatever any post already lists.
    // Ops are idempotent, so one that did land is a no-op here.
    const thread = deps.thread(s.conv, s.root);
    const ok = new Set(members(s.conv));
    const taskMsg = (t: (typeof thread)[number]): TaskMessage | undefined => {
      if (t.deleted) return undefined;
      const m = parseTaskMessage(t.text);
      return m && (m.taskId === undefined || m.taskId === s.taskId) ? m : undefined;
    };
    const handoverAt = thread.findIndex((t) => t.id === messageId);
    const until = handoverAt < 0 ? thread.length : handoverAt;
    let from = -1;
    const listed = new Set<string>(msg.snap?.applied ?? []);
    thread.forEach((t, idx) => {
      const m = taskMsg(t);
      const set = t.id === messageId ? msg.snap : (m?.snap ?? m?.set);
      if (!set || !ok.has(lc(t.from))) return;
      for (const id of set.applied ?? []) listed.add(id);
      if (idx < until && lc(t.from) === sender) from = idx;
    });
    const replayed: string[] = [];
    thread.slice(from + 1).forEach((t) => {
      if (!ok.has(lc(t.from))) return;
      const m = taskMsg(t);
      if (!m?.op) return;
      if (listed.has(m.op.opId) || replayed.includes(m.op.opId)) return;
      replayed.push(m.op.opId);
      const r = applyIncomingOp(s.taskId, m.op);
      if (r?.next && lc(t.from) !== me) {
        deps.activity({
          kind: "task",
          conv: s.conv,
          root: s.root,
          by: lc(t.from),
          text: m.readable,
          quiet: true,
        });
      }
    });
    // My own ops the handover lists were applied by the old owner: nothing left to wait for.
    store.clearPending(s.taskId, [...replayed, ...(msg.snap?.applied ?? [])]);
    deps.changed(s.conv);
    const after = buildSnap(store.shareByTask(s.taskId) ?? s) ?? base;
    return alert(s, sender, before, { ...after, owner: me }, me, msg.readable);
  };

  const mirror = createMirror({
    store,
    selfLogin,
    members,
    send,
    changed: deps.changed,
    log,
    now,
    line,
    describe,
    buildSnap,
    writable,
    writeSnapshot,
    invalidOp,
    alert,
    ownerCopied: (taskId, snap) => posted.set(taskId, snap),
  });

  const onMessage: TasksService["onMessage"] = (m) => {
    try {
      return handle(m);
    } catch (e) {
      log(`message ${m.id} failed: ${String(e)}`);
      return isTaskText(m.text) ? IGNORED : { handled: false, quiet: false };
    }
  };

  const handle: TasksService["onMessage"] = (m) => {
    if (!isTaskText(m.text)) return { handled: false, quiet: false };
    const msg = parseTaskMessage(m.text);
    if (!msg) return IGNORED;
    const me = selfLogin();
    const sender = lc(m.sender);
    if (me === undefined || sender === me) return IGNORED;
    if (msg.taskId !== undefined && store.hasLeft(msg.taskId)) return IGNORED;
    if (m.thread === undefined) {
      return mirror.onRoot({ conv: m.conv, id: m.id, sender }, msg, me);
    }
    const s = store.shares().find((x) => x.conv === m.conv && x.root === m.thread);
    if (!s || s.state === "left" || store.hasLeft(s.taskId)) return IGNORED;
    if (msg.taskId !== undefined && msg.taskId !== s.taskId) return IGNORED;
    const ok = members(m.conv);
    if (!ok.includes(sender)) return IGNORED;

    if (msg.owner !== undefined) {
      // Ownership moves only by the current owner's marker, to a member.
      if (sender !== s.owner || s.state !== "active" || !ok.includes(msg.owner)) return IGNORED;
      if (msg.snap && msg.snap.owner !== msg.owner) return IGNORED;
      if (msg.owner === me) {
        const loud = becomeOwner(s, msg, me, sender, m.id);
        return { handled: true, quiet: !loud };
      }
      if (s.role === "mirror") {
        const next = { ...s, owner: msg.owner };
        store.putShare(next);
        deps.changed(m.conv);
        if (msg.snap) return mirror.onSnapshot(next, msg, sender, me);
      }
      return IGNORED;
    }

    if (s.state !== "active") return IGNORED;
    if (s.role === "mirror") return mirror.onThread(s, msg, sender, me);
    if (msg.op) {
      const r = applyIncomingOp(s.taskId, msg.op);
      if (!r) return IGNORED;
      deps.changed(m.conv);
      if (!r.next) return IGNORED;
      return { handled: true, quiet: !alert(s, sender, r.prev, r.next, me, msg.readable) };
    }
    if (msg.resync !== undefined) {
      if (now() - (lastResync.get(s.taskId) ?? -Infinity) < RESYNC_GAP_MS) return IGNORED;
      lastResync.set(s.taskId, now());
      postFull(s, "resync", {}, {}).catch((e) =>
        log(`resync for ${s.taskId} failed: ${String(e)}`),
      );
    }
    // Snapshots, sets and unshare markers from anyone but the current owner (me) are ignored.
    return IGNORED;
  };

  // ---- views -------------------------------------------------------------------------------

  const viewOf = (s: PointShare): TaskView | undefined => {
    const me = selfLogin();
    const snap = buildSnap(s);
    if (!snap || s.state === "left" || me === undefined) return undefined;
    const unshared = s.state === "unshared";
    const logins = [s.owner, s.assignee].filter((l): l is string => l !== undefined && l !== me);
    return {
      taskId: s.taskId,
      pointId: s.pointId,
      conv: s.conv,
      root: s.root,
      title: snap.title,
      status: snap.status,
      owner: s.owner,
      ...(s.assignee ? { assignee: s.assignee } : {}),
      subtasks: {
        done: snap.subtasks.filter((t) => t.status === "done").length,
        total: snap.subtasks.length,
      },
      ...(snap.due ? { due: snap.due } : {}),
      waiting: taskWaiting(snap, me, unshared),
      pending: store.pending(s.taskId).length,
      state: unshared ? "unshared" : "active",
      unreachable: [...new Set(logins)].filter((l) => !deps.reachable(l)),
      role: s.role,
    };
  };

  const views = (): TaskView[] =>
    store
      .shares()
      .map(viewOf)
      .filter((v): v is TaskView => v !== undefined);

  // Rebuild what was last posted for every task I own, so later edits diff against it. A point
  // (or sub-task) edited after the last post was never sent (quit, crash): one full snapshot says
  // what it is now, since the rebuilt `posted` would hide that difference from every later set.
  const startup: (() => void)[] = [];
  for (const s of store.shares()) {
    if (s.role !== "owner" || s.state !== "active") continue;
    const p = store.point(s.pointId);
    const snap = buildSnap(s);
    if (snap) posted.set(s.taskId, snap);
    if (!p) continue;
    const since = s.lastSnapAt ?? 0;
    if (![p, ...childrenOf(p)].some((x) => x.updatedAt > since)) continue;
    startup.push(
      setTimer(() => {
        const cur = store.shareByTask(s.taskId);
        if (cur?.role !== "owner" || cur.state !== "active") return;
        postFull(cur, "resync", {}, {}).catch((e) =>
          log(`snapshot after restart for ${s.taskId} failed: ${String(e)}`),
        );
      }, COALESCE_MS),
    );
  }

  /** An edit still waiting out its second keeps the snapshot it is compared with. */
  const reload = (): void => {
    for (const s of store.shares()) {
      if (s.role !== "owner" || s.state !== "active" || timers.has(s.taskId)) continue;
      const snap = buildSnap(s);
      if (snap) posted.set(s.taskId, snap);
    }
  };

  return {
    reload,
    share,
    makeOwner,
    unshare,
    assign,
    ownerEdited,
    checkOwnerEdit,
    forward: mirror.forward,
    checkForward: mirror.check,
    leave: mirror.leave,
    onMessage,
    forConv: (conv) =>
      new Map(
        views()
          .filter((v) => v.conv === conv)
          .map((v) => [v.root, v]),
      ),
    list: (filter) =>
      views().filter((v) =>
        filter === undefined
          ? true
          : filter === "done"
            ? v.status === "done" || v.state === "unshared"
            : v.waiting === filter,
      ),
    dispose: () => {
      for (const cancel of startup) cancel();
      startup.length = 0;
      // Edits still inside the coalescing window go out now (best effort), not into the void.
      for (const taskId of new Set([...timers.keys(), ...batch.keys()])) {
        try {
          flushAtQuit(taskId);
        } catch (e) {
          log(`flush at quit for ${taskId} failed: ${String(e)}`);
        }
      }
      for (const cancel of timers.values()) cancel();
      timers.clear();
    },
  };
}
