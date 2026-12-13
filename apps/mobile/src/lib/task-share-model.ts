// Shared todos on the phone, as pure data (design/collab/beta2/shared-todos.html, phone tabs):
// the wire shapes the laptop sends (a point's sharing, a task card), the badge and waiting
// wording, which controls a role and state allow, the Tasks chip's filters and the refusal
// codes the share channels throw. The laptop derives everything; the screens only draw this.
// The app never imports desktop code, so the shapes are declared here and every value is
// rebuilt field by field from `unknown` (a malformed entry is dropped, never thrown on).
import type { Point } from "@jarvis/core";
import { type Language, type MessageKey, t } from "./i18n";

type Raw = Record<string, unknown>;
const record = (v: unknown): Raw | undefined =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Raw) : undefined;
const str = (v: unknown): v is string => typeof v === "string" && v !== "";
const count = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;
const lc = (s: string): string => s.toLowerCase();

// ---- wire shapes ---------------------------------------------------------------

export type TaskStatus = "todo" | "doing" | "blocked" | "done";
const STATUSES: readonly string[] = ["todo", "doing", "blocked", "done"];

/** One shared point's state, by point id (the laptop's `ShareInfo`). */
export type ShareInfo = {
  taskId: string;
  role: "owner" | "mirror";
  owner: string;
  assignee?: string;
  state: "active" | "unshared";
  /** Edits of mine the owner has not confirmed yet. */
  pending: number;
  conv: string;
  root: string;
};

/** A shared task as the chat shows it (the laptop's `TaskView`). */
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

/** The chat message a point was made from. */
export type SourceRef = { conv: string; messageId: string };

/** One reply of a shared point's chat thread (a quiet one is a routine change). */
export type ThreadLine = { id: string; from: string; at: number; text: string; quiet: boolean };

export type ShareMember = { login: string; reachable: boolean };
export type ShareTarget = { conv: string; title: string; members: ShareMember[] };
export type ShareTargets = { convs: ShareTarget[] };

export function parseShareInfo(value: unknown): ShareInfo | undefined {
  const raw = record(value);
  if (raw === undefined) return undefined;
  const { taskId, role, owner, assignee, state, pending, conv, root } = raw;
  if (!str(taskId) || !str(owner) || !str(conv) || !str(root)) return undefined;
  if (role !== "owner" && role !== "mirror") return undefined;
  if (state !== "active" && state !== "unshared") return undefined;
  return {
    taskId,
    role,
    owner,
    state,
    pending: count(pending) ? pending : 0,
    conv,
    root,
    ...(str(assignee) ? { assignee } : {}),
  };
}

export function parseShares(value: unknown): Record<string, ShareInfo> {
  const out: Record<string, ShareInfo> = {};
  const raw = record(value);
  if (raw === undefined) return out;
  for (const [pointId, entry] of Object.entries(raw)) {
    const parsed = parseShareInfo(entry);
    if (parsed !== undefined) out[pointId] = parsed;
  }
  return out;
}

export function parseSources(value: unknown): Record<string, SourceRef> {
  const out: Record<string, SourceRef> = {};
  const raw = record(value);
  if (raw === undefined) return out;
  for (const [pointId, entry] of Object.entries(raw)) {
    const src = record(entry);
    if (src !== undefined && str(src.conv) && str(src.messageId)) {
      out[pointId] = { conv: src.conv, messageId: src.messageId };
    }
  }
  return out;
}

export function parseThreadLines(value: unknown): ThreadLine[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: ThreadLine[] = [];
  for (const entry of value) {
    const raw = record(entry);
    if (raw === undefined) continue;
    const { id, from, at, text, quiet } = raw;
    if (!str(id) || !str(from) || typeof at !== "number" || !Number.isFinite(at)) continue;
    if (typeof text !== "string") continue;
    out.push({ id, from, at, text, quiet: quiet === true });
  }
  return out;
}

export function parseTaskView(value: unknown): TaskView | undefined {
  const raw = record(value);
  if (raw === undefined) return undefined;
  const { taskId, pointId, conv, root, title, status, owner, assignee, subtasks, due } = raw;
  if (!str(taskId) || !str(conv) || !str(root) || typeof title !== "string" || !str(owner)) {
    return undefined;
  }
  if (typeof status !== "string" || !STATUSES.includes(status)) return undefined;
  if (raw.state !== "active" && raw.state !== "unshared") return undefined;
  if (raw.role !== "owner" && raw.role !== "mirror") return undefined;
  const sub = record(subtasks);
  return {
    taskId,
    conv,
    root,
    title,
    status: status as TaskStatus,
    owner,
    subtasks: {
      done: count(sub?.done) ? sub.done : 0,
      total: count(sub?.total) ? sub.total : 0,
    },
    waiting: raw.waiting === "me" || raw.waiting === "them" ? raw.waiting : "none",
    pending: count(raw.pending) ? raw.pending : 0,
    state: raw.state,
    role: raw.role,
    unreachable: Array.isArray(raw.unreachable) ? raw.unreachable.filter(str) : [],
    ...(str(pointId) ? { pointId } : {}),
    ...(str(assignee) ? { assignee } : {}),
    ...(str(due) ? { due } : {}),
  };
}

export function parseTaskViews(value: unknown): TaskView[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.flatMap((entry) => {
    const parsed = parseTaskView(entry);
    return parsed === undefined ? [] : [parsed];
  });
}

export function parseShareTargets(value: unknown): ShareTargets | undefined {
  const raw = record(value);
  if (raw === undefined || !Array.isArray(raw.convs)) return undefined;
  const convs: ShareTarget[] = [];
  for (const entry of raw.convs) {
    const c = record(entry);
    if (c === undefined || !str(c.conv) || typeof c.title !== "string") continue;
    const members: ShareMember[] = [];
    for (const m of Array.isArray(c.members) ? c.members : []) {
      const member = record(m);
      if (member !== undefined && str(member.login)) {
        members.push({ login: member.login, reachable: member.reachable === true });
      }
    }
    convs.push({ conv: c.conv, title: c.title, members });
  }
  return { convs };
}

// ---- refusals ------------------------------------------------------------------

/** The codes the share channels throw ("<channel>: <code>"). */
export const REFUSAL_CODES = [
  "conv",
  "assignee",
  "unreachable",
  "shared",
  "subtask",
  "deep",
  "notShared",
  "notOwner",
  "self",
  "tooLarge",
  "title",
  "notes",
  "subtasks",
  "subTitle",
  "tags",
] as const;
export type RefusalCode = (typeof REFUSAL_CODES)[number];

/** Refusals only the point itself can fix: Share stays off until it changes. */
export const CAP_CODES: readonly RefusalCode[] = [
  "tooLarge",
  "title",
  "notes",
  "subtasks",
  "subTitle",
  "tags",
];

/**
 * A share channel's refusal. The remote error text is "<channel>: <code>" (or
 * "<channel>: <free text>"); only what follows the last ": " counts. A known code gets its
 * worded reason, anything else is shown as the laptop sent it.
 */
export function refusalOf(
  errorText: string,
  language: Language,
): { code?: RefusalCode; text: string } {
  const at = errorText.lastIndexOf(": ");
  const tail = (at === -1 ? errorText : errorText.slice(at + 2)).trim();
  const code = REFUSAL_CODES.find((c) => c === tail);
  return code === undefined
    ? { text: tail }
    : { code, text: t(language, `task.refusal.${code}` as MessageKey) };
}

/** The line shown for a failed sharing call: offline explains itself, a refusal reads as its
 *  reason (or the laptop's own words), anything else is a plain "did not work". */
export function failureText(
  failure: { reason: "offline" | "refused"; text?: string },
  language: Language,
): string {
  if (failure.reason === "offline") return t(language, "task.onlineOnly");
  const text = refusalOf(failure.text ?? "", language).text;
  return text === "" ? t(language, "task.failed") : text;
}

// ---- how a point's sharing is read ---------------------------------------------

/**
 * A point's own sharing. An owner's share that ended is a plain point again (editable,
 * shareable once more), so it counts as none.
 */
export function shareOf(
  shares: Readonly<Record<string, ShareInfo>>,
  id: string,
): ShareInfo | undefined {
  const found = shares[id];
  return found !== undefined && found.role === "owner" && found.state !== "active"
    ? undefined
    : found;
}

/** The sharing of a point, or of the shared point it is a sub-task of. */
export function shareFor(
  shares: Readonly<Record<string, ShareInfo>>,
  points: readonly Point[],
  point: Point,
): ShareInfo | undefined {
  const byId = new Map(points.map((p) => [p.id, p]));
  let cursor: Point | undefined = point;
  for (let depth = 0; cursor !== undefined && depth < 16; depth++) {
    const found = shareOf(shares, cursor.id);
    if (found !== undefined) return found;
    cursor = cursor.parentId === undefined ? undefined : byId.get(cursor.parentId);
  }
  return undefined;
}

/** A mirror whose sharing ended: nothing on it can change. */
export function isReadOnly(share: ShareInfo | undefined): boolean {
  return share !== undefined && share.role === "mirror" && share.state !== "active";
}

export type ShareChip =
  | { kind: "stopped" }
  | { kind: "waiting" }
  | { kind: "from"; login: string }
  | { kind: "with"; login: string }
  | { kind: "shared" };

/** The badge of a shared row: stopped or waiting first, then "from @owner" (a mirror) or
 *  "with @assignee" (mine), else a plain "Shared". */
export function shareChips(share: ShareInfo): ShareChip[] {
  const out: ShareChip[] = [];
  if (share.state !== "active") out.push({ kind: "stopped" });
  else if (share.pending > 0) out.push({ kind: "waiting" });
  if (share.role === "mirror") out.push({ kind: "from", login: share.owner });
  else if (share.assignee !== undefined) out.push({ kind: "with", login: share.assignee });
  else out.push({ kind: "shared" });
  return out;
}

export function chipLabel(chip: ShareChip, language: Language): string {
  switch (chip.kind) {
    case "stopped":
      return t(language, "task.stoppedSharing");
    case "waiting":
      return t(language, "task.waiting");
    case "from":
      return t(language, "task.fromLogin", { login: chip.login });
    case "with":
      return t(language, "task.withLogin", { login: chip.login });
    case "shared":
      return t(language, "task.shared");
  }
}

/** Which controls the detail screen shows for a point and its sharing. */
export type ShareControls = {
  /** "Share with…" (an unshared top-level point). */
  canShare: boolean;
  /** The Owner and Assignee rows at all. */
  showRows: boolean;
  /** The assignee row is a picker (the owner of an active share). */
  canAssign: boolean;
  canMakeOwner: boolean;
  canUnshare: boolean;
  /** A stopped mirror: its fields and thread are read-only. */
  readOnly: boolean;
  /** A mirror's tags are the owner's. */
  tagsLocked: boolean;
};

export function controlsFor(point: Point, share: ShareInfo | undefined): ShareControls {
  const owning = share?.role === "owner" && share.state === "active";
  return {
    canShare: share === undefined && point.parentId === undefined,
    showRows: share !== undefined,
    canAssign: owning,
    canMakeOwner: owning,
    canUnshare: owning,
    readOnly: isReadOnly(share),
    tagsLocked: share?.role === "mirror",
  };
}

/** The sharing rows of the detail screen are shown for a top-level shared point only. */
export function isSharedSub(shares: Readonly<Record<string, ShareInfo>>, point: Point): boolean {
  return point.parentId !== undefined && shareOf(shares, point.parentId) !== undefined;
}

/** Shared points of the Shared pill: top-level and shared, live ones first (open before done),
 *  then the ones whose sharing stopped. */
export type SharedGroups = { open: Point[]; done: Point[]; stopped: Point[] };

export function sharedGroups(
  points: readonly Point[],
  shares: Readonly<Record<string, ShareInfo>>,
): SharedGroups {
  const mine = points.filter(
    (p) => p.parentId === undefined && shareOf(shares, p.id) !== undefined,
  );
  const live = mine.filter((p) => shares[p.id]?.state === "active");
  return {
    open: live.filter((p) => p.status !== "done"),
    done: live.filter((p) => p.status === "done"),
    stopped: mine.filter((p) => shares[p.id]?.state !== "active"),
  };
}

/** The Shared pill's count: open points of live shares. */
export function openSharedCount(
  points: readonly Point[],
  shares: Readonly<Record<string, ShareInfo>>,
): number {
  return sharedGroups(points, shares).open.length;
}

/** The people a share can be assigned to: the picked conversation's members, plus the one
 *  already assigned (who stays pickable even when they cannot be reached now). */
export function assignOptions(targets: ShareTargets | undefined, share: ShareInfo): ShareMember[] {
  const members = [...(targets?.convs.find((c) => c.conv === share.conv)?.members ?? [])];
  if (
    share.assignee !== undefined &&
    !members.some((m) => lc(m.login) === lc(share.assignee ?? ""))
  ) {
    members.push({ login: share.assignee, reachable: true });
  }
  return members;
}

/** Whom "Make owner" can name: reachable members other than me and the current owner. */
export function ownerOptions(
  targets: ShareTargets | undefined,
  share: ShareInfo,
  self: string | undefined,
): ShareMember[] {
  return assignOptions(targets, share).filter(
    (m) => m.reachable && lc(m.login) !== self?.toLowerCase() && lc(m.login) !== lc(share.owner),
  );
}

// ---- the share sheet -----------------------------------------------------------

export type ShareDraft = {
  conv: string;
  assignee: string;
  owner: "me" | "assignee";
};

/** A direct message assigns its other person (when they can be reached), a group nobody. */
export function pickConversation(targets: ShareTargets, conv: string): ShareDraft {
  const members = targets.convs.find((c) => c.conv === conv)?.members ?? [];
  const only = members.length === 1 ? members[0] : undefined;
  return { conv, assignee: only?.reachable === true ? only.login : "", owner: "me" };
}

/** Handing the task to nobody makes no sense: the owner stays me without an assignee. */
export function withAssignee(draft: ShareDraft, assignee: string): ShareDraft {
  return { ...draft, assignee, owner: assignee === "" ? "me" : draft.owner };
}

/** The `todos:share` argument for a draft. */
export function shareArgs(
  pointId: string,
  draft: ShareDraft,
  confirmDeep: boolean,
): {
  pointId: string;
  conv: string;
  assignee?: string;
  owner: "me" | "assignee";
  confirmDeep?: true;
} {
  return {
    pointId,
    conv: draft.conv,
    ...(draft.assignee === "" ? {} : { assignee: draft.assignee }),
    owner: draft.assignee === "" ? "me" : draft.owner,
    ...(confirmDeep ? { confirmDeep: true as const } : {}),
  };
}

/** What a refused share does to the sheet: the deep warning asks to confirm once; anything else
 *  shows its reason, and a cap refusal turns Share off. */
export function shareOutcome(
  refused: { code?: RefusalCode; text: string },
  alreadyConfirming: boolean,
): { kind: "confirmDeep" } | { kind: "error"; text: string; locked: boolean } {
  if (refused.code === "deep" && !alreadyConfirming) return { kind: "confirmDeep" };
  return {
    kind: "error",
    text: refused.text,
    locked: refused.code !== undefined && CAP_CODES.includes(refused.code),
  };
}

// ---- the task card -------------------------------------------------------------

export type TurnLine = { who: "me" | "them"; label: string };

/** "Waiting on you" / "Waiting on @x": the person who is not me, owner first. */
export function turnLine(
  task: Pick<TaskView, "waiting" | "owner" | "assignee">,
  self: string | undefined,
  language: Language,
): TurnLine | undefined {
  if (task.waiting === "me") return { who: "me", label: t(language, "task.waitingOnYou") };
  if (task.waiting !== "them") return undefined;
  const them = [task.owner, task.assignee].find(
    (l): l is string => l !== undefined && lc(l) !== self?.toLowerCase(),
  );
  return them === undefined
    ? undefined
    : { who: "them", label: t(language, "task.waitingOnLogin", { login: them }) };
}

/** The "from @owner" corner of a card; a stopped share says so instead. */
export function cardFrom(
  task: Pick<TaskView, "state" | "owner">,
  self: string | undefined,
  language: Language,
): { stopped: boolean; label: string } {
  if (task.state === "unshared") {
    return { stopped: true, label: t(language, "task.stoppedSharing") };
  }
  const mine = self !== undefined && lc(task.owner) === lc(self);
  return {
    stopped: false,
    label: mine
      ? t(language, "task.fromYou")
      : t(language, "task.fromLogin", { login: task.owner }),
  };
}

export type TaskCardModel = {
  status: TaskStatus;
  statusLabel: string;
  title: string;
  from: { stopped: boolean; label: string };
  assignee?: { login: string; cantReach: boolean };
  progress?: { text: string; fraction: number };
  due?: string;
  turn?: TurnLine;
  /** Changes of mine the owner has not confirmed yet. */
  waiting: boolean;
  /** Members who cannot be reached and are not the assignee (the assignee carries its own). */
  otherUnreachable: string[];
  /** "@x hasn't got this yet". */
  notDelivered?: string;
};

export function taskCardModel(
  task: TaskView,
  self: string | undefined,
  language: Language,
): TaskCardModel {
  const unreachable = new Set(task.unreachable.map(lc));
  const turn = turnLine(task, self, language);
  const stuck = task.unreachable[0];
  return {
    status: task.status,
    statusLabel: t(language, `todos.status.${task.status}`),
    title: task.title,
    from: cardFrom(task, self, language),
    ...(task.assignee === undefined
      ? {}
      : { assignee: { login: task.assignee, cantReach: unreachable.has(lc(task.assignee)) } }),
    ...(task.subtasks.total > 0
      ? {
          progress: {
            text: `${task.subtasks.done}/${task.subtasks.total}`,
            fraction: task.subtasks.done / task.subtasks.total,
          },
        }
      : {}),
    ...(task.due === undefined ? {} : { due: t(language, "task.due", { due: task.due }) }),
    ...(turn === undefined ? {} : { turn }),
    waiting: task.pending > 0,
    otherUnreachable: task.unreachable.filter(
      (l) => task.assignee === undefined || lc(l) !== lc(task.assignee),
    ),
    ...(stuck === undefined
      ? {}
      : { notDelivered: t(language, "task.notDelivered", { login: stuck }) }),
  };
}

// ---- the Tasks chip in Threads -------------------------------------------------

/** Ids are prefixed so they never clash with the PR chips ("me" / "them") in one filter state. */
export type TaskFilter = "tasks" | "task-me" | "task-them" | "task-done";
/** The narrowing chips under the Tasks chip. */
export const TASK_NARROW: readonly Exclude<TaskFilter, "tasks">[] = [
  "task-me",
  "task-them",
  "task-done",
];

export function taskMatches(task: TaskView, filter: TaskFilter): boolean {
  switch (filter) {
    case "tasks":
      return true;
    case "task-me":
      return task.waiting === "me";
    case "task-them":
      return task.waiting === "them";
    case "task-done":
      return task.status === "done" || task.state === "unshared";
  }
}

export const filterTasks = (tasks: readonly TaskView[], filter: TaskFilter): TaskView[] =>
  tasks.filter((x) => taskMatches(x, filter));

export const taskFilterCount = (tasks: readonly TaskView[], filter: TaskFilter): number =>
  filterTasks(tasks, filter).length;

/** The Tasks chip only shows once there is a task. */
export const hasTasks = (tasks: readonly TaskView[]): boolean => tasks.length > 0;

export function taskFilterLabel(filter: TaskFilter, language: Language): string {
  switch (filter) {
    case "tasks":
      return t(language, "task.tasks");
    case "task-me":
      return t(language, "task.onMe");
    case "task-them":
      return t(language, "task.onThem");
    case "task-done":
      return t(language, "task.done");
  }
}

export const isTaskFilter = (f: string): f is TaskFilter =>
  f === "tasks" || f === "task-me" || f === "task-them" || f === "task-done";
