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
  type TaskFields,
  type TaskLoud,
  type TaskMessage,
  type TaskOp,
  type TaskSnapshot,
  type TaskStatus,
  taskWaiting,
} from "@jarvis/core";
import type { PointShare, TodoStore } from "@jarvis/platform";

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
  activity: (e: { kind: "task"; conv: string; root: string; by: string; text: string }) => void;
  /** Push chat:update {conv} + todos:changed. */
  changed: (conv: string) => void;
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
  /** Mirror-side local edit: becomes an op (Task 5). Returns false when the point is not a mirror. */
  forward(pointId: string, op: Omit<TaskOp, "opId">): Promise<boolean>;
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
const RESYNC_GAP_MS = 60_000;
const RECENT_APPLIED = 50;
const READABLE_MAX = 200;
const IGNORED = { handled: true, quiet: true } as const;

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
function describe(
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

  const buildSnap = (share: PointShare): TaskSnapshot | undefined => {
    const p = store.point(share.pointId);
    if (!p) return undefined;
    const snap: TaskSnapshot = {
      v: share.v,
      owner: share.owner,
      title: p.title,
      status: p.status,
      priority: p.priority,
      subtasks: childrenOf(p).map((c) => ({ id: c.id, title: c.title, status: c.status })),
      tags: p.tags,
    };
    if (share.assignee) snap.assignee = share.assignee;
    if (p.notes) snap.notes = p.notes;
    if (p.due) snap.due = p.due;
    return snap;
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

  /** Posts the pending batch as one set (v+1). Nothing to say = nothing posted. */
  const flush = (taskId: string): void => {
    timers.get(taskId)?.();
    timers.delete(taskId);
    const share = store.shareByTask(taskId);
    if (share?.role !== "owner" || share.state !== "active") return;
    const cur = buildSnap(share);
    if (!cur) return;
    const prev = posted.get(taskId) ?? cur;
    const fields = diffFields(prev, cur);
    const applied = (batch.get(taskId) ?? []).slice(-100);
    if (fields === undefined && applied.length === 0) return;
    const v = share.v + 1;
    const { key, vars } =
      fields === undefined
        ? { key: "dropped" as const, vars: { title: cur.title } }
        : describe(prev, cur);
    let text: string;
    try {
      text = formatTaskMessage({
        readable: line(key, { who: share.owner, ...vars }),
        taskId,
        set: { v, fields: fields ?? {}, ...(applied.length > 0 ? { applied } : {}) },
      });
    } catch {
      return; // over a cap: nothing is truncated or sent; the next edit retries
    }
    batch.delete(taskId);
    remember(taskId, applied);
    store.putShare({ ...share, v, lastSnapAt: now() });
    posted.set(taskId, { ...cur, v });
    deps.send({ conv: share.conv, text, thread: share.root }).catch(() => {});
    deps.changed(share.conv);
  };

  const schedule = (taskId: string): void => {
    if (timers.has(taskId)) return;
    timers.set(
      taskId,
      setTimer(() => flush(taskId), COALESCE_MS),
    );
  };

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

    const snap: TaskSnapshot = {
      v: 1,
      owner,
      title: p.title,
      status: p.status,
      priority: p.priority,
      subtasks: kids.map((c) => ({ id: c.id, title: c.title, status: c.status })),
      tags: p.tags,
    };
    if (assignee) snap.assignee = assignee;
    if (p.notes) snap.notes = p.notes;
    if (p.due) snap.due = p.due;
    checkTaskCaps(snap);

    const taskId = newTaskId();
    const text = formatTaskMessage({
      readable: line("shared", { who: me, title: p.title, owner, assignee: assignee ?? "" }),
      taskId,
      owner,
      snap,
    });
    const sent = await deps.send({ conv: i.conv, text });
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
    flush(s.taskId);
    const fresh = store.shareByTask(s.taskId) ?? s;
    const cur = buildSnap(fresh);
    if (!cur) throw new TaskShareError("notShared");
    const v = fresh.v + 1;
    const applied = recent.get(s.taskId);
    const snap: TaskSnapshot = { ...cur, v, owner: to, ...(applied?.length ? { applied } : {}) };
    const text = formatTaskMessage({
      readable: line("owner", { who: me ?? "", title: cur.title, owner: to }),
      taskId: s.taskId,
      owner: to,
      snap,
    });
    await deps.send({ conv: s.conv, text, thread: s.root });
    store.putShare({ ...fresh, v, owner: to, role: "mirror", lastSnapAt: now() });
    posted.delete(s.taskId);
    deps.changed(s.conv);
  };

  const unshare: TasksService["unshare"] = async ({ pointId }) => {
    const me = selfLogin();
    const s = ownedShare(pointId);
    flush(s.taskId);
    const title = store.point(pointId)?.title ?? "";
    const text = formatTaskMessage({
      readable: line("unshared", { who: me ?? "", title }),
      taskId: s.taskId,
      unshared: true,
    });
    await deps.send({ conv: s.conv, text, thread: s.root });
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
  };

  const ownerEdited = (pointId: string): void => {
    const p = store.point(pointId);
    const s = store.share(p?.parentId ?? pointId);
    if (s?.role !== "owner" || s.state !== "active" || store.hasLeft(s.taskId)) return;
    schedule(s.taskId);
  };

  // ---- incoming ----------------------------------------------------------------------------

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
      const bad =
        ("assign" in op && op.assign !== null && !members(s.conv).includes(op.assign)) ||
        ("addSubtask" in op && store.point(op.id) !== undefined);
      if (bad) res = { dropped: "caps" };
    }
    batch.set(taskId, [...(batch.get(taskId) ?? []), op.opId]);
    schedule(taskId);
    if (!("next" in res)) return { prev };
    const n = res.next;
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
    return { prev, next: n };
  };

  const alert = (
    share: PointShare,
    by: string,
    prev: TaskSnapshot | undefined,
    next: TaskSnapshot,
    me: string,
    text: string,
  ): boolean => {
    deps.activity({ kind: "task", conv: share.conv, root: share.root, by, text });
    const kind = loudFor(prev, next, me);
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
    let s = old;
    if (msg.snap && msg.snap.v > old.v) s = writeSnapshot(s, msg.snap);
    s = { ...s, owner: me, role: "owner", state: "active" };
    store.putShare(s);
    const base = buildSnap(s);
    if (!base) return false;
    posted.set(s.taskId, base);

    const thread = deps.thread(s.conv, s.root);
    const ok = new Set(members(s.conv));
    let from = -1;
    let applied: string[] = [];
    thread.forEach((t, idx) => {
      if (t.deleted || lc(t.from) !== sender) return;
      const m = parseTaskMessage(t.text);
      const set = t.id === messageId ? msg.snap : (m?.snap ?? m?.set);
      if (set && (m === undefined || m.taskId === undefined || m.taskId === s.taskId)) {
        from = idx;
        applied = set.applied ?? [];
      }
    });
    const replayed: string[] = [];
    thread.slice(from + 1).forEach((t) => {
      if (t.deleted || !ok.has(lc(t.from))) return;
      const m = parseTaskMessage(t.text);
      if (!m?.op || (m.taskId !== undefined && m.taskId !== s.taskId)) return;
      if (applied.includes(m.op.opId) || replayed.includes(m.op.opId)) return;
      replayed.push(m.op.opId);
      const r = applyIncomingOp(s.taskId, m.op);
      if (r?.next && lc(t.from) !== me) {
        deps.activity({
          kind: "task",
          conv: s.conv,
          root: s.root,
          by: lc(t.from),
          text: m.readable,
        });
      }
    });
    store.clearPending(s.taskId, replayed);
    deps.changed(s.conv);
    const after = buildSnap(store.shareByTask(s.taskId) ?? s) ?? base;
    return alert(s, sender, before, { ...after, owner: me }, me, msg.readable);
  };

  const onMessage: TasksService["onMessage"] = (m) => {
    if (!isTaskText(m.text)) return { handled: false, quiet: false };
    const msg = parseTaskMessage(m.text);
    if (!msg) return { handled: false, quiet: false };
    const me = selfLogin();
    const sender = lc(m.sender);
    if (me === undefined || sender === me || m.thread === undefined) return IGNORED;
    if (msg.taskId !== undefined && store.hasLeft(msg.taskId)) return IGNORED;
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
        store.putShare({ ...s, owner: msg.owner });
        deps.changed(m.conv);
      }
      return IGNORED;
    }

    if (s.role !== "owner" || s.state !== "active") return IGNORED;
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
      flush(s.taskId);
      const fresh = store.shareByTask(s.taskId) ?? s;
      const cur = buildSnap(fresh);
      if (!cur) return IGNORED;
      const v = fresh.v + 1;
      const applied = recent.get(s.taskId);
      const snap: TaskSnapshot = { ...cur, v, ...(applied?.length ? { applied } : {}) };
      try {
        const text = formatTaskMessage({
          readable: line("resync", { title: cur.title }),
          taskId: s.taskId,
          snap,
        });
        store.putShare({ ...fresh, v, lastSnapAt: now() });
        posted.set(s.taskId, { ...cur, v });
        deps.send({ conv: m.conv, text, thread: s.root }).catch(() => {});
      } catch {
        // over a cap: nothing sent
      }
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

  // Rebuild what was last posted for every task I own, so later edits diff against it.
  for (const s of store.shares()) {
    if (s.role !== "owner" || s.state !== "active") continue;
    const snap = buildSnap(s);
    if (snap) posted.set(s.taskId, snap);
  }

  return {
    share,
    makeOwner,
    unshare,
    assign,
    ownerEdited,
    forward: async () => false, // mirror side: Task 5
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
      for (const cancel of timers.values()) cancel();
      timers.clear();
    },
  };
}
