import type { Comment, Point, PointStatus, Priority, Session, TodoList } from "@jarvis/core";
import type { RendererApi } from "../src/ipc.js";
import {
  MESSAGES,
  PRIMARY_LANGUAGE,
  type TaskRefusalReason,
  type TaskUiKey,
} from "../src/messages.js";
import { searchPoints } from "../src/todo-search.js";
import type {
  LinkedSession,
  PointDetail,
  ShareInfo,
  ShareTargets,
  ThreadLine,
  TodoSnapshot,
} from "../src/todo-service.js";
import { formatAgo } from "./format.js";

// The Todos page: a rail of lists on the left, the grouped points in the
// middle, the selected point on the right. Titles, notes and comments are
// user text: no innerHTML anywhere in this file, every string goes in through
// textContent. Grouping and due states come from the snapshot (the renderer
// cannot import core values); the only date work here is the due label.
//
// Every input lives in index.html and is never replaced: a push re-renders
// the rail, the rows, the sub-task tree and the comment list, and writes a
// field's value only when that field is not the one being typed in.

export type TodosApi = Pick<
  RendererApi,
  | "todosSnapshot"
  | "todosDetail"
  | "todosCreateList"
  | "todosRenameList"
  | "todosDeleteList"
  | "todosQuickAdd"
  | "todosAddPoint"
  | "todosUpdatePoint"
  | "todosDeletePoint"
  | "todosAddComment"
  | "todosEditComment"
  | "todosDeleteComment"
  | "todosLink"
  | "todosUnlink"
  | "todosShare"
  | "todosAssign"
  | "todosMakeOwner"
  | "todosUnshare"
  | "todosShareTargets"
  | "listSessions"
  | "getHistory"
  | "onTodosChanged"
>;

export type TodosView = {
  /** Re-reads the snapshot (and the open point's detail) and redraws. */
  refresh(): Promise<void>;
  /** Shows the point's detail panel. */
  open(pointId: string): Promise<void>;
  /** The registry's agent ids: the "Agent account" choices. */
  setAgents(agents: string[]): void;
};

type Scope =
  | { kind: "today" }
  | { kind: "upcoming" }
  | { kind: "shared" }
  | { kind: "list"; id: string };
type Group = { key: string; label: string; points: Point[]; tone?: "bad" };

const L = PRIMARY_LANGUAGE;
/** The sub-task levels the detail panel draws under the open point. */
const MAX_DEPTH = 3;
/**
 * A tag word, the renderer's copy of core's TAG_WORD (the renderer cannot
 * value-import core); todos-view.test.ts pins the two to the same cases.
 */
export const TAG_WORD = /^(?=[\p{N}\p{M}_-]*\p{L})[\p{L}\p{M}\p{N}_-]{1,32}$/u;
const MAX_TAGS = 10;
/** Tag chips a row shows before "+N". */
const ROW_TAGS = 3;
const WIDTH_KEY = "jarvis.todos.detailWidth";
const MIN_WIDTH = 320;
const DEFAULT_WIDTH = 420;
const WIDTH_STEP = 24;
const STATUSES: readonly PointStatus[] = ["todo", "doing", "blocked", "done"];
const PRIORITIES: readonly Priority[] = [1, 2, 3];

const $ = (id: string): HTMLElement => {
  const element = document.getElementById(id);
  if (element === null) throw new Error(`Missing element #${id}`);
  return element;
};

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className !== undefined) node.className = className;
  if (text !== undefined) setText(node, text);
  return node;
}

/** Text and direction together: dir="auto" lets each line of Arabic read RTL. */
function setText(node: HTMLElement, text: string): void {
  node.dir = "auto";
  node.textContent = text;
}

/**
 * Sets the text with every case-insensitive occurrence of `needle` wrapped in
 * a <mark>. Built from text nodes and elements, never markup, so a title
 * holding "<b>" stays text. A case fold that changes the length (a rare
 * letter) falls back to plain text rather than mis-cut the title.
 */
function setMarked(node: HTMLElement, text: string, needle: string): void {
  node.dir = "auto";
  const folded = text.toLocaleLowerCase("en");
  const want = needle.toLocaleLowerCase("en");
  if (want === "" || folded.length !== text.length || !folded.includes(want)) {
    node.textContent = text;
    return;
  }
  node.textContent = "";
  let at = 0;
  for (;;) {
    const hit = folded.indexOf(want, at);
    if (hit === -1) break;
    if (hit > at) node.append(document.createTextNode(text.slice(at, hit)));
    const mark = document.createElement("mark");
    mark.textContent = text.slice(hit, hit + want.length);
    node.append(mark);
    at = hit + want.length;
  }
  if (at < text.length) node.append(document.createTextNode(text.slice(at)));
}

function statusLabel(status: PointStatus): string {
  switch (status) {
    case "todo":
      return MESSAGES.todosStatusTodo(L);
    case "doing":
      return MESSAGES.todosStatusDoing(L);
    case "blocked":
      return MESSAGES.todosStatusBlocked(L);
    case "done":
      return MESSAGES.todosStatusDone(L);
  }
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

function dayKey(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** The local day a `due` falls on: `YYYY-MM-DD`, or a full ISO datetime. */
function dueDay(due: string): { key: string; time?: string } {
  if (due.length <= 10) return { key: due };
  const at = new Date(due);
  if (Number.isNaN(at.getTime())) return { key: due.slice(0, 10) };
  return {
    key: dayKey(at),
    time: `${pad(at.getHours())}:${pad(at.getMinutes())}`,
  };
}

function dayNumber(key: string): number {
  const [y, m, d] = key.split("-").map(Number);
  return Math.round(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1) / 86_400_000);
}

/** "Today 17:00", "Yesterday", "Mon", "9 Dec": what the row's right edge says. */
function dueLabel(due: string, now: Date): { text: string; overdue: boolean } {
  const { key, time } = dueDay(due);
  const diff = dayNumber(key) - dayNumber(dayKey(now));
  const at = new Date(dayNumber(key) * 86_400_000);
  let text: string;
  if (diff === 0) text = MESSAGES.todosDueToday(L);
  else if (diff === 1) text = MESSAGES.todosDueTomorrow(L);
  else if (diff === -1) text = MESSAGES.todosDueYesterday(L);
  else if (Math.abs(diff) < 7)
    text = at.toLocaleDateString(L, { weekday: "short", timeZone: "UTC" });
  else
    text = at.toLocaleDateString(L, {
      day: "numeric",
      month: "short",
      timeZone: "UTC",
    });
  if (time !== undefined && diff === 0) text = time;
  // A datetime due earlier today is overdue too, as the Overdue group says.
  const late = diff === 0 && time !== undefined && new Date(due).getTime() < now.getTime();
  return { text, overdue: diff < 0 || late };
}

function byUrgency(a: Point, b: Point): number {
  if (a.priority !== b.priority) return a.priority - b.priority;
  if (a.due !== b.due) return (a.due ?? "9999") < (b.due ?? "9999") ? -1 : 1;
  return a.createdAt - b.createdAt;
}

/** First 4 and last 3 characters: enough to tell two sessions apart. */
function shortId(id: string): string {
  return id.length <= 8 ? id : `${id.slice(0, 4)}…${id.slice(-3)}`;
}

function dotKind(state: LinkedSession["state"]): "running" | "ended" | "missing" {
  if (state === "missing") return "missing";
  return state === "done" || state === "dead" ? "ended" : "running";
}

/** At most this many sessions in the picker, newest first within each group. */
const PICKER_LIMIT = 40;

/** The refusal codes the share channels throw (MESSAGES.taskShareRefusal words each). */
const REFUSAL_CODES: readonly TaskRefusalReason[] = [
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
];
/** Refusals that only the point itself can fix: the dialog's Share stays off until it is reopened. */
const CAP_CODES: readonly string[] = ["tooLarge", "title", "notes", "subtasks", "subTitle", "tags"];

/**
 * A share channel's refusal. The error text is "<channel>: <code>" (or
 * "<channel>: <free text>"); IPC may prefix it, so only what follows the last
 * ": " counts. A known code gets its worded reason, anything else is shown as is.
 */
function refusalOf(error: unknown): { code?: string; text: string } {
  const message = error instanceof Error ? error.message : String(error);
  const at = message.lastIndexOf(": ");
  const tail = (at === -1 ? message : message.slice(at + 2)).trim();
  const code = REFUSAL_CODES.find((c) => c === tail);
  return code === undefined
    ? { text: tail }
    : { code, text: MESSAGES.taskShareRefusal(code, PRIMARY_LANGUAGE) };
}

export function initTodos(deps: {
  api: TodosApi;
  now?: () => Date;
  /** Opens a session in the Session view (the existing open-session path). */
  openSession?: (session: Session) => void | Promise<void>;
  /** Opens the chat at a message (the "From chat" link); wired by the chat side. */
  openMessage?: (conv: string, messageId: string) => void;
}): TodosView {
  const { api } = deps;
  const now = deps.now ?? (() => new Date());

  let snap: TodoSnapshot | undefined;
  let scope: Scope = { kind: "today" };
  let groupBy: "urgency" | "project" = "urgency";
  let selectedId: string | null = null;
  let detail: PointDetail | undefined;
  let readSeq = 0;
  let filledFor: string | null = null;
  let titleBase = "";
  let notesBase = "";
  // Typed title/notes whose save failed, by point id: put back when it reopens.
  const unsaved = new Map<string, { title?: string; notes?: string }>();
  let deleteArmed = false;
  let agents: string[] = [];
  let pickerOpen = false;
  let pickerSessions: Session[] = [];
  let archivedOpen = false;
  let pickerQuery = "";
  let confirmListDelete = false;
  let renamingList = false;
  let editingCommentId: string | null = null;
  let editingDraft = "";
  let confirmingCommentId: string | null = null;
  // Search and tag filters, and the rows opened in place: all kept in memory,
  // so a push or a refresh redraws them as they were.
  let searchText = "";
  let searchAll = false;
  let tagFilter: string[] = [];
  const expanded = new Set<string>();

  const quick = $("todos-quick") as HTMLInputElement;
  const quickWrap = $("todos-quick-wrap");
  const newListButton = $("todos-new-list");
  const newListInput = $("todos-new-list-input") as HTMLInputElement;
  const priority = $("todos-priority") as HTMLSelectElement;
  const status = $("todos-status") as HTMLSelectElement;
  const account = $("todos-account") as HTMLSelectElement;
  const due = $("todos-due") as HTMLInputElement;
  const titleInput = $("todos-detail-title") as HTMLInputElement;
  const notes = $("todos-notes") as HTMLTextAreaElement;
  const subtaskAdd = $("todos-subtask-add") as HTMLInputElement;
  const commentBox = $("todos-comment") as HTMLTextAreaElement;
  const deleteButton = $("todos-detail-delete");
  const listActions = $("todos-list-actions");
  const listRename = $("todos-list-rename");
  const listRenameInput = $("todos-list-rename-input") as HTMLInputElement;
  const listDelete = $("todos-list-delete");
  const listConfirm = $("todos-list-confirm");
  const search = $("todos-search") as HTMLInputElement;
  const tagInput = $("todos-tag-input") as HTMLInputElement;
  const tagAdd = $("todos-tag-add");
  const tagError = $("todos-tag-error");
  const page = $("view-todos");
  const handle = $("todos-resize");
  const widenButton = $("todos-widen");
  const shareOpen = $("todos-share-open");
  const makeOwnerButton = $("todos-make-owner");
  const unshareButton = $("todos-unshare");
  const assigneeSelect = $("todos-assignee") as HTMLSelectElement;
  const commentSend = $("todos-comment-send") as HTMLButtonElement;

  const taskUi = (key: TaskUiKey, login = ""): string => MESSAGES.taskUi(key, L, login);

  // ---- static labels ------------------------------------------------------
  $("todos-group").setAttribute("aria-label", MESSAGES.todosGroupBy(L));
  $("todos-group-urgency").textContent = MESSAGES.todosByUrgency(L);
  $("todos-group-project").textContent = MESSAGES.todosByProject(L);
  quick.placeholder = MESSAGES.todosQuickAddPlaceholder(L);
  quick.setAttribute("aria-label", MESSAGES.todosQuickAddLabel(L));
  newListButton.textContent = MESSAGES.todosNewList(L);
  newListInput.placeholder = MESSAGES.todosNewListLabel(L);
  newListInput.setAttribute("aria-label", MESSAGES.todosNewListLabel(L));
  $("todos-detail-empty").textContent = MESSAGES.todosEmptyDetail(L);
  $("todos-detail-close").setAttribute("aria-label", MESSAGES.todosClose(L));
  $("todos-detail-close").title = MESSAGES.todosClose(L);
  deleteButton.textContent = MESSAGES.todosDelete(L);
  listRename.textContent = MESSAGES.todosRenameList(L);
  listRenameInput.setAttribute("aria-label", MESSAGES.todosRenameListLabel(L));
  listDelete.textContent = MESSAGES.todosDeleteList(L);
  $("todos-list-confirm-yes").textContent = MESSAGES.todosConfirmYesDelete(L);
  $("todos-list-confirm-no").textContent = MESSAGES.todosCancel(L);
  priority.setAttribute("aria-label", MESSAGES.todosPriorityLabel(L));
  status.setAttribute("aria-label", MESSAGES.todosStatusLabel(L));
  account.setAttribute("aria-label", MESSAGES.todosAgentAccount(L));
  due.setAttribute("aria-label", MESSAGES.todosDueLabel(L));
  titleInput.setAttribute("aria-label", MESSAGES.todosTitleLabel(L));
  $("todos-status-label").textContent = MESSAGES.todosStatusLabel(L);
  $("todos-priority-label").textContent = MESSAGES.todosPriorityLabel(L);
  $("todos-due-label").textContent = MESSAGES.todosDueLabel(L);
  $("todos-account-label").textContent = MESSAGES.todosAgentAccount(L);
  $("todos-tags-row-label").textContent = MESSAGES.todosTags(L);
  $("todos-tags-label").textContent = MESSAGES.todosTags(L);
  $("todos-crumb-point").textContent = MESSAGES.todosPoint(L);
  tagAdd.textContent = MESSAGES.todosAddTag(L);
  tagAdd.setAttribute("aria-label", MESSAGES.todosAddTagLabel(L));
  tagInput.placeholder = MESSAGES.todosAddTagLabel(L);
  tagInput.setAttribute("aria-label", MESSAGES.todosAddTagLabel(L));
  search.placeholder = MESSAGES.todosSearchPoints(L);
  search.setAttribute("aria-label", MESSAGES.todosSearchPoints(L));
  $("todos-scope").setAttribute("aria-label", MESSAGES.todosSearchScope(L));
  $("todos-scope-list").textContent = MESSAGES.todosScopeList(L);
  $("todos-scope-all").textContent = MESSAGES.todosScopeAll(L);
  handle.setAttribute("aria-label", MESSAGES.todosResizeLabel(L));
  $("todos-link-session").textContent = MESSAGES.todosLinkShort(L);
  $("todos-link-session").setAttribute("aria-label", MESSAGES.todosLinkSession(L));
  $("todos-notes-label").textContent = MESSAGES.todosNotes(L);
  notes.placeholder = MESSAGES.todosNotesPlaceholder(L);
  $("todos-subtasks-label").textContent = MESSAGES.todosSubtasks(L);
  subtaskAdd.placeholder = MESSAGES.todosAddSubtaskHint(L);
  subtaskAdd.setAttribute("aria-label", MESSAGES.todosAddSubtask(L));
  $("todos-sessions-label").textContent = MESSAGES.todosLinkedSessions(L);
  $("todos-thread-label").textContent = MESSAGES.todosThread(L);
  commentBox.placeholder = MESSAGES.todosCommentPlaceholder(L);
  commentBox.setAttribute("aria-label", MESSAGES.todosCommentPlaceholder(L));
  $("todos-comment-send").textContent = MESSAGES.todosSend(L);
  shareOpen.textContent = taskUi("shareWith");
  makeOwnerButton.textContent = taskUi("makeOwner");
  unshareButton.textContent = taskUi("stopSharing");
  $("todos-owner-label").textContent = taskUi("owner");
  $("todos-assignee-label").textContent = taskUi("assignee");
  assigneeSelect.setAttribute("aria-label", taskUi("assignee"));
  $("todos-source-label").textContent = taskUi("source");
  $("todos-from-chat").textContent = taskUi("fromChat");
  $("todos-private-label").textContent = taskUi("privateNotes");
  $("todos-stopped-note").textContent = taskUi("stoppedNote");
  $("todos-share-sub").textContent = taskUi("shareSub");
  $("todos-share-assign-label").textContent = taskUi("assignTo");
  $("todos-share-owner-label").textContent = taskUi("owner");
  $("todos-share-owner-me-text").textContent = taskUi("ownerMe");
  $("todos-share-owner-assignee-text").textContent = taskUi("ownerAssignee");
  $("todos-share-confirm-title").textContent = taskUi("deepTitle");
  $("todos-share-confirm-body").textContent = taskUi("deepBody");
  $("todos-share-cancel").textContent = MESSAGES.todosCancel(L);
  for (const p of PRIORITIES) {
    priority.append(new Option(`P${p} · ${MESSAGES.todosPriorityName(p, L)}`, String(p)));
  }
  for (const s of STATUSES) status.append(new Option(statusLabel(s), s));

  // ---- helpers ------------------------------------------------------------
  function showError(message: string | null): void {
    const box = $("todos-error");
    box.hidden = message === null;
    box.textContent = message ?? "";
  }

  /** Runs a bridge call; a failure shows a line instead of an unhandled rejection. */
  async function run<T>(call: () => Promise<T>): Promise<T | undefined> {
    try {
      const result = await call();
      showError(null);
      return result;
    } catch {
      showError(MESSAGES.todosError(L));
      return undefined;
    }
  }

  /** Live (and external) sessions plus history, by id; the live entry wins. */
  async function knownSessions(): Promise<Session[]> {
    const [live, history] = await Promise.all([api.listSessions(), api.getHistory()]);
    const byId = new Map<string, Session>();
    for (const s of [...history, ...live]) byId.set(s.id, s);
    return [...byId.values()];
  }

  function update(id: string, patch: Parameters<TodosApi["todosUpdatePoint"]>[1]): void {
    void run(() => api.todosUpdatePoint(id, patch));
  }

  function childrenOf(): Map<string, Point[]> {
    const map = new Map<string, Point[]>();
    for (const p of snap?.points ?? []) {
      if (p.parentId === undefined) continue;
      const siblings = map.get(p.parentId) ?? [];
      siblings.push(p);
      map.set(p.parentId, siblings);
    }
    return map;
  }

  function descendants(id: string, tree: Map<string, Point[]>): Point[] {
    const out: Point[] = [];
    for (const child of tree.get(id) ?? []) out.push(child, ...descendants(child.id, tree));
    return out;
  }

  function depthOf(point: Point): number {
    const byId = new Map((snap?.points ?? []).map((p) => [p.id, p]));
    let depth = 0;
    let cursor = point;
    while (cursor.parentId !== undefined && depth < 16) {
      const parent = byId.get(cursor.parentId);
      if (parent === undefined) break;
      cursor = parent;
      depth += 1;
    }
    return depth;
  }

  function openCount(listId: string): number {
    return (snap?.points ?? []).filter(
      (p) => p.listId === listId && p.parentId === undefined && p.status !== "done",
    ).length;
  }

  /**
   * A point's sharing, as the page treats it. An owner's share that ended is a
   * plain point again (editable, shareable once more), so it counts as none.
   */
  function shareById(id: string): ShareInfo | undefined {
    const found = snap?.shares[id];
    return found !== undefined && found.role === "owner" && found.state !== "active"
      ? undefined
      : found;
  }

  /** My own login, known once any point of mine is shared (the owner of my shares). */
  function selfLogin(): string | undefined {
    for (const share of Object.values(snap?.shares ?? {})) {
      if (share.role === "owner") return share.owner;
    }
    return undefined;
  }

  /** The sharing state of a point, or of the shared point it is a sub-task of. */
  function shareFor(point: Point): ShareInfo | undefined {
    const byId = new Map((snap?.points ?? []).map((p) => [p.id, p]));
    let cursor: Point | undefined = point;
    for (let depth = 0; cursor !== undefined && depth < 16; depth++) {
      const found = shareById(cursor.id);
      if (found !== undefined) return found;
      cursor = cursor.parentId === undefined ? undefined : byId.get(cursor.parentId);
    }
    return undefined;
  }
  /** A mirror whose sharing ended (or that I left): nothing on it can change. */
  const readOnlyOf = (point: Point): boolean => {
    const share = shareFor(point);
    return share !== undefined && share.role === "mirror" && share.state !== "active";
  };
  /** A direct sub-task of a shared point: the sharing is one level deep. */
  const isSharedSub = (point: Point): boolean =>
    point.parentId !== undefined && shareById(point.parentId) !== undefined;

  function sharedPoints(): Point[] {
    return (snap?.points ?? []).filter(
      (p) => p.parentId === undefined && shareById(p.id) !== undefined,
    );
  }
  function openSharedCount(): number {
    return sharedPoints().filter((p) => shareById(p.id)?.state === "active" && p.status !== "done")
      .length;
  }

  // ---- rail ---------------------------------------------------------------
  function railItem(label: string, count: number, on: boolean, go: () => void): HTMLElement {
    const item = el("button", on ? "todos-rail-item todos-rail-item--on" : "todos-rail-item");
    item.type = "button";
    if (on) item.setAttribute("aria-current", "page");
    item.append(
      el("span", "todos-rail-name", label),
      el("span", "todos-rail-count mono", String(count)),
    );
    item.addEventListener("click", go);
    return item;
  }

  function renderRail(): void {
    const rail = $("todos-rail-items");
    rail.replaceChildren();
    if (snap === undefined) return;
    const today = snap.counts.openToday + snap.counts.overdue;
    rail.append(
      railItem(MESSAGES.todosToday(L), today, scope.kind === "today", () =>
        setScope({ kind: "today" }),
      ),
      railItem(MESSAGES.todosUpcoming(L), snap.upcoming.length, scope.kind === "upcoming", () =>
        setScope({ kind: "upcoming" }),
      ),
      railItem(taskUi("shared"), openSharedCount(), scope.kind === "shared", () =>
        setScope({ kind: "shared" }),
      ),
    );
    for (const [kind, heading] of [
      ["project", MESSAGES.todosProjects(L)],
      ["custom", MESSAGES.todosLists(L)],
    ] as const) {
      // The shared list has its own rail item above.
      const lists = snap.lists.filter((l) => l.kind === kind);
      if (lists.length === 0) continue;
      rail.append(el("div", "todos-lbl", heading));
      for (const list of lists) {
        rail.append(
          railItem(
            list.name,
            openCount(list.id),
            scope.kind === "list" && scope.id === list.id,
            () => setScope({ kind: "list", id: list.id }),
          ),
        );
      }
    }
    renderArchivedRail(rail);
  }

  /** A tag as a chip: "+name", with its count when it has one. */
  function tagChip(
    tag: string,
    opts: { count?: number; on?: boolean; onClick?: () => void } = {},
  ): HTMLElement {
    const chipEl = opts.onClick === undefined ? el("span", "todos-tag") : el("button", "todos-tag");
    if (chipEl instanceof HTMLButtonElement) {
      chipEl.type = "button";
      chipEl.setAttribute("aria-pressed", String(opts.on === true));
      chipEl.title = MESSAGES.todosFilterOn(tag, opts.on === true, L);
    }
    chipEl.classList.toggle("todos-tag--on", opts.on === true);
    chipEl.append(el("span", "todos-tag-name", `+${tag}`));
    if (opts.count !== undefined) chipEl.append(el("span", "todos-tag-n", String(opts.count)));
    const go = opts.onClick;
    if (go !== undefined) {
      chipEl.addEventListener("click", (event) => {
        event.stopPropagation();
        go();
      });
    }
    return chipEl;
  }

  /** Up to `max` clickable tag chips, then "+N". */
  function tagChips(tags: readonly string[], max: number): HTMLElement[] {
    const out = tags
      .slice(0, max)
      .map((tag) =>
        tagChip(tag, { on: tagFilter.includes(tag), onClick: () => toggleTagFilter(tag) }),
      );
    if (tags.length > max)
      out.push(el("span", "todos-tag todos-tag--more", `+${tags.length - max}`));
    return out;
  }

  function toggleTagFilter(tag: string): void {
    hushed.clear();
    tagFilter = tagFilter.includes(tag) ? tagFilter.filter((t) => t !== tag) : [...tagFilter, tag];
    renderTags();
    renderCentre();
    if (detail !== undefined) renderSubtasks(detail.point);
  }

  function renderTags(): void {
    const tags = snap?.tags ?? [];
    $("todos-tags").hidden = tags.length === 0;
    $("todos-tags-count").textContent = tags.length === 0 ? "" : String(tags.length);
    const list = $("todos-tags-list");
    list.replaceChildren();
    for (const { tag, count } of tags) {
      list.append(
        tagChip(tag, { count, on: tagFilter.includes(tag), onClick: () => toggleTagFilter(tag) }),
      );
    }
  }

  function renderArchivedRail(rail: HTMLElement): void {
    if (snap === undefined || snap.archivedLists.length === 0) return;
    const open = archivedOpen;
    const head = el("button", "todos-lbl todos-rail-archived", MESSAGES.todosArchived(L));
    head.type = "button";
    head.setAttribute("aria-expanded", String(open));
    head.addEventListener("click", () => {
      archivedOpen = !archivedOpen;
      renderRail();
    });
    rail.append(head);
    if (!open) return;
    for (const list of snap.archivedLists) {
      rail.append(
        railItem(list.name, openCount(list.id), scope.kind === "list" && scope.id === list.id, () =>
          setScope({ kind: "list", id: list.id }),
        ),
      );
    }
  }

  function setScope(next: Scope): void {
    openSeq++;
    void flushEdits();
    scope = next;
    resetListActions();
    // Selecting an archived list opens the section once; the header can close it.
    if (next.kind === "list" && snap?.archivedLists.some((l) => l.id === next.id)) {
      archivedOpen = true;
    }
    renderRail();
    renderCentre();
  }

  // ---- centre -------------------------------------------------------------
  function buildGroups(): Group[] {
    if (snap === undefined) return [];
    if (scope.kind === "upcoming") {
      return [
        {
          key: "upcoming",
          label: MESSAGES.todosUpcoming(L),
          points: snap.upcoming,
        },
      ];
    }
    if (scope.kind === "shared") {
      const shares = snap.shares;
      const mine = sharedPoints().sort(byUrgency);
      const live = mine.filter((p) => shares[p.id]?.state === "active");
      return [
        {
          key: "open",
          label: MESSAGES.todosGroupOpen(L),
          points: live.filter((p) => p.status !== "done"),
        },
        {
          key: "done",
          label: MESSAGES.todosGroupDone(L),
          points: live.filter((p) => p.status === "done"),
        },
        {
          key: "stopped",
          label: taskUi("stoppedSharing"),
          points: mine.filter((p) => shares[p.id]?.state !== "active"),
        },
      ];
    }
    if (scope.kind === "list") {
      const id = scope.id;
      const mine = snap.points.filter((p) => p.listId === id && p.parentId === undefined);
      return [
        {
          key: "open",
          label: MESSAGES.todosGroupOpen(L),
          points: mine.filter((p) => p.status !== "done").sort(byUrgency),
        },
        {
          key: "done",
          label: MESSAGES.todosGroupDone(L),
          points: mine.filter((p) => p.status === "done").sort(byUrgency),
        },
      ];
    }
    const t = snap.today;
    if (groupBy === "urgency") {
      return [
        {
          key: "overdue",
          label: MESSAGES.todosGroupOverdue(L),
          points: t.overdue,
          tone: "bad",
        },
        { key: "today", label: MESSAGES.todosGroupToday(L), points: t.today },
        { key: "doing", label: MESSAGES.todosGroupDoing(L), points: t.doing },
        {
          key: "blocked",
          label: MESSAGES.todosGroupBlocked(L),
          points: t.blocked,
        },
      ];
    }
    const seen = new Set<string>();
    const all = [...t.overdue, ...t.today, ...t.doing, ...t.blocked].filter((p) => {
      if (seen.has(p.id)) return false;
      seen.add(p.id);
      return true;
    });
    const open = snap.lists.map((list) => ({
      key: list.id,
      label: list.name,
      points: all.filter((p) => p.listId === list.id).sort(byUrgency),
    }));
    // An archived list's open points all show, dated or not: the rail's
    // "Archived" section is the other way in.
    const archived = snap.archivedLists.map((list) => ({
      key: list.id,
      label: MESSAGES.todosArchivedListLabel(list.name, L),
      points:
        snap?.points
          .filter((p) => p.listId === list.id && p.parentId === undefined && p.status !== "done")
          .sort(byUrgency) ?? [],
    }));
    return [...open, ...archived];
  }

  function chip(text: string, className: string): HTMLElement {
    return el("span", `todos-chip ${className}`, text);
  }

  type Ctx = { tree: Map<string, Point[]>; matched?: Set<string>; expand: Set<string> };
  const searching = (): boolean => searchText.trim() !== "" || tagFilter.length > 0;
  /** Rows the search forced open that the person closed again, until the search changes. */
  const hushed = new Set<string>();
  const isOpen = (id: string, ctx: Ctx): boolean =>
    expanded.has(id) || (ctx.expand.has(id) && !hushed.has(id));

  /** The ▸/▾ at a row's start; a row with nothing to open gets an empty spacer of the same width. */
  function toggleCell(point: Point, ctx: Ctx, canOpen: boolean): HTMLElement {
    if (!canOpen) {
      const spacer = el("span", "todos-tw");
      spacer.setAttribute("aria-hidden", "true");
      return spacer;
    }
    const open = isOpen(point.id, ctx);
    const button = el("button", "todos-tw", open ? "▾" : "▸");
    button.dir = "ltr";
    button.type = "button";
    button.dataset["for"] = point.id;
    button.setAttribute("aria-expanded", String(open));
    button.setAttribute(
      "aria-label",
      open ? MESSAGES.todosHideSubtasks(L) : MESSAGES.todosShowSubtasks(L),
    );
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      if (open) {
        expanded.delete(point.id);
        if (ctx.expand.has(point.id)) hushed.add(point.id);
      } else {
        expanded.add(point.id);
        hushed.delete(point.id);
      }
      renderCentre();
      document.querySelector<HTMLElement>(`.todos-tw[data-for="${point.id}"]`)?.focus();
    });
    return button;
  }

  /** The sub-tasks of a point opened in place, up to MAX_DEPTH levels. */
  function renderSubs(parentId: string, level: number, ctx: Ctx): HTMLElement {
    const box = el("div", "todos-subs");
    for (const child of ctx.tree.get(parentId) ?? []) {
      const done = child.status === "done";
      const row = el("div", "todos-subrow");
      row.dataset["id"] = child.id;
      row.style.marginInlineStart = `${(level - 1) * 18}px`;
      row.classList.toggle("todos-subrow--done", done);
      row.classList.toggle("todos-subrow--on", child.id === selectedId);
      row.classList.toggle(
        "todos-subrow--context",
        ctx.matched !== undefined && !ctx.matched.has(child.id),
      );
      const grand = level < MAX_DEPTH && (ctx.tree.get(child.id)?.length ?? 0) > 0;
      const check = el("button", "todos-check");
      check.type = "button";
      check.setAttribute("aria-label", MESSAGES.todosMarkDone(child.title, done, L));
      check.setAttribute("aria-pressed", String(done));
      check.disabled = readOnlyOf(child);
      check.addEventListener("click", () => update(child.id, { status: done ? "todo" : "done" }));
      const name = el("button", "todos-sub-title");
      name.type = "button";
      setMarked(name, child.title, searchText.trim());
      name.addEventListener("click", () => void open(child.id));
      row.append(toggleCell(child, ctx, grand), check, name, ...tagChips(child.tags, ROW_TAGS));
      box.append(row);
      if (grand && isOpen(child.id, ctx)) box.append(renderSubs(child.id, level + 1, ctx));
    }
    return box;
  }

  /** "from @owner" (a mirror) or "with @assignee" (mine), plus waiting and stopped. */
  function shareChips(share: ShareInfo): HTMLElement[] {
    const out: HTMLElement[] = [];
    if (share.state !== "active") out.push(chip(taskUi("stoppedSharing"), "todos-chip--stopped"));
    else if (share.pending > 0) out.push(chip(taskUi("waiting"), "todos-chip--waiting"));
    if (share.role === "mirror") {
      out.push(chip(taskUi("fromLogin", share.owner), "todos-chip--from"));
    } else if (share.assignee !== undefined) {
      out.push(chip(taskUi("withLogin", share.assignee), "todos-chip--with"));
    } else {
      out.push(chip(taskUi("shared"), "todos-chip--with"));
    }
    return out;
  }

  function renderRow(point: Point, ctx: Ctx): HTMLElement {
    const done = point.status === "done";
    const item = el("div", "todos-item");
    const row = el("div", "todos-row");
    row.dataset["id"] = point.id;
    row.tabIndex = 0;
    row.classList.toggle("todos-row--on", point.id === selectedId);
    row.classList.toggle("todos-row--done", done);
    row.classList.toggle(
      "todos-row--context",
      ctx.matched !== undefined && !ctx.matched.has(point.id),
    );

    const kids = ctx.tree.get(point.id) ?? [];
    const check = el("button", "todos-check");
    check.type = "button";
    check.setAttribute("aria-label", MESSAGES.todosMarkDone(point.title, done, L));
    check.setAttribute("aria-pressed", String(done));
    check.disabled = readOnlyOf(point);
    check.addEventListener("click", (event) => {
      event.stopPropagation();
      update(point.id, { status: done ? "todo" : "done" });
    });
    const title = el("span", "todos-row-title");
    setMarked(title, point.title, searchText.trim());

    row.append(
      toggleCell(point, ctx, kids.length > 0),
      check,
      chip(`P${point.priority}`, `todos-chip--p${point.priority}`),
      title,
      ...tagChips(point.tags, ROW_TAGS),
    );
    if (point.ticket !== undefined) row.append(chip(point.ticket.key, "todos-chip--ticket"));
    row.append(chip(statusLabel(point.status), `todos-chip--${point.status}`));
    const share = shareById(point.id);
    if (share !== undefined) {
      row.classList.toggle("todos-row--readonly", share.state !== "active");
      row.classList.toggle("todos-row--waiting", share.pending > 0);
      row.append(...shareChips(share));
    }
    if (point.agentAccount !== undefined) {
      row.append(chip(point.agentAccount.agentId, "todos-chip--account"));
    }
    const subs = descendants(point.id, ctx.tree);
    if (subs.length > 0) {
      const finished = subs.filter((s) => s.status === "done").length;
      row.append(
        chip(MESSAGES.todosSubtaskProgress(finished, subs.length), "todos-chip--progress"),
      );
    }
    if (point.due !== undefined) {
      const label = dueLabel(point.due, now());
      row.append(
        el("span", label.overdue && !done ? "todos-due todos-due--bad" : "todos-due", label.text),
      );
    }
    row.addEventListener("click", () => void open(point.id));
    row.addEventListener("keydown", (event) => {
      if (event.target === row && event.key === "Enter") void open(point.id);
    });
    item.append(row);
    if (kids.length > 0 && isOpen(point.id, ctx)) item.append(renderSubs(point.id, 1, ctx));
    return item;
  }

  function resetListActions(): void {
    confirmListDelete = false;
    renamingList = false;
    listRenameInput.hidden = true;
    listRenameInput.value = "";
  }

  /** Rename and delete, for a custom list only: a project list has neither. */
  function renderListActions(): void {
    const id = scope.kind === "list" ? scope.id : undefined;
    const list: TodoList | undefined = snap?.lists.find((l) => l.id === id);
    if (list === undefined || list.kind !== "custom") {
      listActions.hidden = true;
      listConfirm.hidden = true;
      return;
    }
    listActions.hidden = false;
    listRename.hidden = renamingList;
    listRenameInput.hidden = !renamingList;
    listConfirm.hidden = !confirmListDelete;
    if (confirmListDelete) {
      const count = (snap?.points ?? []).filter((p) => p.listId === list.id).length;
      setText($("todos-list-confirm-text"), MESSAGES.todosConfirmDeleteList(list.name, count, L));
    }
  }

  function renderCentre(): void {
    const title = $("todos-title");
    const sub = $("todos-sub");
    const list = $("todos-list");
    list.replaceChildren();
    if (snap === undefined) return;

    if (scope.kind === "today") {
      listActions.hidden = true;
      listConfirm.hidden = true;
      title.textContent = MESSAGES.todosToday(L);
      sub.textContent = MESSAGES.todosSubtitle(snap.counts.openToday, snap.counts.overdue, L);
    } else if (scope.kind === "upcoming") {
      listActions.hidden = true;
      listConfirm.hidden = true;
      title.textContent = MESSAGES.todosUpcoming(L);
      sub.textContent = "";
    } else if (scope.kind === "shared") {
      listActions.hidden = true;
      listConfirm.hidden = true;
      title.textContent = taskUi("shared");
      sub.textContent = "";
    } else {
      const id = scope.id;
      const found = [...snap.lists, ...snap.archivedLists].find((l) => l.id === id);
      if (found === undefined) {
        scope = { kind: "today" };
        renderRail();
        renderCentre();
        return;
      }
      setText(title, found.name);
      sub.textContent = "";
    }
    renderListActions();
    // quickAdd never files into Shared: no field there.
    quickWrap.hidden = scope.kind === "shared";
    const toggle = $("todos-group");
    toggle.hidden = scope.kind !== "today";
    for (const [id, mode] of [
      ["todos-group-urgency", "urgency"],
      ["todos-group-project", "project"],
    ] as const) {
      const on = groupBy === mode;
      $(id).classList.toggle("todos-seg-btn--on", on);
      $(id).setAttribute("aria-pressed", String(on));
    }

    const tree = childrenOf();
    const groups = searching() && searchAll ? allListGroups() : buildGroups();
    let ctx: Ctx = { tree, expand: new Set() };
    let matches: number | undefined;
    let visible = groups;
    if (searching()) {
      // The scope is what the page would list: those points and their sub-tasks.
      const inScope = new Map<string, Point>();
      for (const g of groups) {
        for (const p of g.points) {
          inScope.set(p.id, p);
          for (const d of descendants(p.id, tree)) inScope.set(d.id, d);
        }
      }
      const found = searchPoints([...inScope.values()], { text: searchText, tags: tagFilter });
      ctx = { tree, matched: found.matched, expand: found.expand };
      matches = found.matched.size;
      visible = groups.map((g) => ({
        ...g,
        points: g.points.filter((p) => found.matched.has(p.id) || found.expand.has(p.id)),
      }));
    }
    renderSearchBar(matches);
    let shown = 0;
    for (const group of visible) {
      if (group.points.length === 0) continue;
      shown += group.points.length;
      const section = el("section", "todos-group");
      const label = el(
        "div",
        group.tone === "bad"
          ? "todos-lbl todos-group-label todos-lbl--bad"
          : "todos-lbl todos-group-label",
      );
      setText(label, `${group.label} · ${group.points.length}`);
      section.append(label);
      for (const point of group.points) section.append(renderRow(point, ctx));
      list.append(section);
    }
    if (scope.kind === "today" && snap.today.stale.length > 0 && !searching()) {
      list.append(el("div", "todos-stale", MESSAGES.todosStale(snap.today.stale.length, L)));
    }
    if (shown === 0 && snap.unavailable !== true) {
      list.append(
        el(
          "div",
          "todos-empty",
          searching() ? MESSAGES.todosNoMatchingPoints(L) : MESSAGES.todosEmpty(L),
        ),
      );
    }
  }

  /** Every open list's top-level points, one group per list: "All lists" search. */
  function allListGroups(): Group[] {
    const points = snap?.points ?? [];
    return (snap?.lists ?? []).map((list) => ({
      key: list.id,
      label: list.name,
      points: points
        .filter((p) => p.listId === list.id && p.parentId === undefined)
        .sort(byUrgency),
    }));
  }

  function renderSearchBar(matches: number | undefined): void {
    $("todos-search-count").textContent =
      matches === undefined || snap?.unavailable === true ? "" : MESSAGES.todosMatches(matches, L);
    const box = $("todos-search-tags");
    box.replaceChildren();
    for (const tag of tagFilter) {
      const filterChip = tagChip(tag, { on: true, onClick: () => toggleTagFilter(tag) });
      filterChip.append(el("span", "todos-tag-mark", "×"));
      filterChip.setAttribute("aria-label", MESSAGES.todosFilterOn(tag, true, L));
      box.append(filterChip);
    }
    for (const [id, on] of [
      ["todos-scope-list", !searchAll],
      ["todos-scope-all", searchAll],
    ] as const) {
      $(id).classList.toggle("todos-seg-btn--on", on);
      $(id).setAttribute("aria-pressed", String(on));
    }
  }

  function renderBadge(): void {
    const badge = document.getElementById("nav-todos-count");
    if (badge === null || snap === undefined) return;
    const total = snap.counts.openToday + snap.counts.overdue;
    badge.hidden = total === 0;
    badge.textContent = total === 0 ? "" : String(total);
    // The tile's aria-label is its name; the pill's number joins it there.
    const tile = badge.closest("button");
    const label = tile?.querySelector(".nav-label")?.textContent ?? "";
    if (tile !== null && tile !== undefined && label !== "") {
      tile.setAttribute("aria-label", total === 0 ? label : `${label} (${total})`);
    }
  }

  // ---- detail -------------------------------------------------------------
  /** Writes a field's value unless the person is typing in it (or it is already right). */
  function fill(
    field: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement,
    value: string,
    force: boolean,
  ): void {
    if (field.value === value) return;
    if (!force && document.activeElement === field) return;
    field.value = value;
  }

  function renderSubtasks(point: Point): void {
    const box = $("todos-subtasks");
    box.replaceChildren();
    const tree = childrenOf();
    let total = 0;
    let finished = 0;
    const walk = (parentId: string, level: number): void => {
      if (level > MAX_DEPTH) return;
      for (const child of tree.get(parentId) ?? []) {
        const done = child.status === "done";
        total += 1;
        if (done) finished += 1;
        const row = el("div", done ? "todos-subtask todos-subtask--done" : "todos-subtask");
        row.style.paddingInlineStart = `${(level - 1) * 18}px`;
        const check = el("button", "todos-check");
        check.type = "button";
        check.setAttribute("aria-label", MESSAGES.todosMarkDone(child.title, done, L));
        check.setAttribute("aria-pressed", String(done));
        check.disabled = readOnlyOf(child);
        check.addEventListener("click", () => update(child.id, { status: done ? "todo" : "done" }));
        const name = el("button", "todos-subtask-title", child.title);
        name.type = "button";
        name.addEventListener("click", () => void open(child.id));
        row.append(check, name, ...tagChips(child.tags, ROW_TAGS));
        box.append(row);
        walk(child.id, level + 1);
      }
    };
    walk(point.id, 1);
    $("todos-subtasks-count").textContent =
      total === 0 ? "" : MESSAGES.todosSubtasksOf(finished, total, L);
    $("todos-subtasks-bar").hidden = total === 0;
    $("todos-subtasks-fill").style.width =
      `${total === 0 ? 0 : Math.round((finished * 100) / total)}%`;
    // A shared point's sub-tasks are one level deep, and a stopped one is read-only.
    subtaskAdd.hidden = depthOf(point) >= MAX_DEPTH || isSharedSub(point) || readOnlyOf(point);
  }

  // The tag set this page last asked for, until the push brings it back: a
  // second change builds on it instead of on the stale set (and drops the first).
  let pendingTags: { id: string; tags: string[] } | undefined;
  const tagsOf = (point: Point): string[] =>
    pendingTags?.id === point.id ? pendingTags.tags : point.tags;

  /** Tag saves still in flight, by point: the pending set stands until the last one lands. */
  const tagSaves = new Map<string, number>();

  function saveTags(id: string, tags: string[]): void {
    pendingTags = { id, tags };
    tagSaves.set(id, (tagSaves.get(id) ?? 0) + 1);
    void run(() => api.todosUpdatePoint(id, { tags })).then(() => {
      const left = (tagSaves.get(id) ?? 1) - 1;
      if (left > 0) {
        tagSaves.set(id, left);
        return;
      }
      tagSaves.delete(id);
      // The last save is done, worked or not: what the point says (the next
      // push, or the one this save caused) wins over the local set.
      if (pendingTags?.id === id) {
        pendingTags = undefined;
        if (detail !== undefined) renderPointTags(detail.point);
      }
    });
    if (detail !== undefined && detail.point.id === id) renderPointTags(detail.point);
  }

  /** The point's tags as removable chips; "+ add" opens the input (see submitTag). */
  function renderPointTags(point: Point): void {
    const box = $("todos-point-tags");
    box.replaceChildren();
    const tags = tagsOf(point);
    for (const tag of tags) {
      const chipEl = tagChip(tag);
      const remove = el("button", "todos-tag-x", "×");
      remove.type = "button";
      remove.setAttribute("aria-label", MESSAGES.todosRemoveTag(tag, L));
      remove.addEventListener("click", () =>
        saveTags(
          point.id,
          tagsOf(point).filter((t) => t !== tag),
        ),
      );
      chipEl.append(remove);
      box.append(chipEl);
    }
  }

  function renderAccount(point: Point): void {
    const current = point.agentAccount?.agentId ?? "";
    const ids = current !== "" && !agents.includes(current) ? [...agents, current] : agents;
    const want = ["", ...ids].join("\n");
    if (account.dataset["options"] !== want) {
      account.dataset["options"] = want;
      account.replaceChildren(new Option(MESSAGES.todosNoAccount(L), ""));
      for (const id of ids) account.append(new Option(id, id));
    }
    account.value = current;
  }

  function sessionRow(link: LinkedSession): HTMLElement {
    const kind = dotKind(link.state);
    const row = el("div", `todos-session todos-session--${kind}`);
    const dot = el("span", `todos-dot todos-dot--${kind}`);
    const state =
      kind === "missing"
        ? MESSAGES.todosSessionMissing(L)
        : kind === "ended"
          ? MESSAGES.todosSessionEnded(L)
          : MESSAGES.todosSessionRunning(L);
    dot.setAttribute("aria-label", state);
    // Two lines: the summary (one line, ellipsis), then agent · short id · state age.
    const meta = el("span", "todos-session-meta");
    meta.append(
      el("span", "todos-session-agent", link.agentId),
      el("span", "todos-session-id", shortId(link.sessionId)),
      el(
        "span",
        "todos-session-age",
        `${state.toLocaleLowerCase(L)} ${formatAgo(link.linkedAt, now().getTime(), L)}`,
      ),
    );
    const body: HTMLElement[] = [];
    // Nothing for a missing session, or one with no summary.
    if (kind !== "missing" && link.summary !== undefined && link.summary.trim() !== "") {
      body.push(el("span", "todos-session-summary", link.summary));
    }
    body.push(meta);
    if (kind === "missing") {
      const text = el("span", "todos-session-main");
      text.append(...body);
      row.append(dot, text);
    } else {
      const open = el("button", "todos-session-main");
      open.type = "button";
      open.append(...body);
      if (link.summary !== undefined && link.summary !== "") open.title = link.summary;
      open.addEventListener("click", () => void openLinked(link.sessionId));
      row.append(dot, open);
    }
    const unlink = el("button", "todos-link-btn todos-link-btn--bad", MESSAGES.todosUnlink(L));
    unlink.type = "button";
    unlink.addEventListener("click", () => {
      void run(() => api.todosUnlink(link.pointId, link.sessionId));
    });
    row.append(unlink);
    return row;
  }

  async function openLinked(sessionId: string): Promise<void> {
    const sessions = await run(knownSessions);
    const found = sessions?.find((s) => s.id === sessionId);
    if (found === undefined) return;
    await deps.openSession?.(found);
  }

  /** Sessions in the point's project first, then the rest; each by recency. */
  function pickerOrder(sessions: Session[], linked: Set<string>, query: string): Session[] {
    const list = snap?.lists.find((l) => l.id === detail?.point.listId);
    const project = list?.kind === "project" ? list.project : undefined;
    const fresh = (a: Session, b: Session): number => b.lastActivityAt - a.lastActivityAt;
    const needle = query.trim().toLowerCase();
    const matches = (s: Session): boolean =>
      needle === "" ||
      [s.summary, s.project ?? "", s.agentId].some((field) => field.toLowerCase().includes(needle));
    const open = sessions.filter((s) => !linked.has(s.id) && matches(s));
    const same = open.filter((s) => project !== undefined && s.project === project).sort(fresh);
    const rest = open.filter((s) => !same.includes(s)).sort(fresh);
    return [...same, ...rest].slice(0, PICKER_LIMIT);
  }

  let focusPickerSearch = false;

  /** "+ Link" in the sessions header: opens or closes the picker. */
  function togglePicker(): void {
    pickerOpen = !pickerOpen;
    pickerQuery = "";
    if (!pickerOpen) {
      renderSessions();
      return;
    }
    focusPickerSearch = true;
    void run(knownSessions).then((sessions) => {
      pickerSessions = sessions ?? [];
      renderSessions();
    });
  }

  function renderSessions(): void {
    const box = $("todos-sessions");
    // A push redraws this box: keep the caret in the search field if it was there.
    const hadFocus = box.querySelector(".todos-picker-search") === document.activeElement;
    box.replaceChildren();
    if (detail === undefined) return;
    const linked = detail.sessions;
    for (const link of linked) box.append(sessionRow(link));
    if (!pickerOpen) return;
    const point = detail.point;
    const taken = new Set(linked.map((l) => l.sessionId));
    const search = el("input", "todos-picker-search");
    search.type = "search";
    search.value = pickerQuery;
    search.placeholder = MESSAGES.todosSearchSessions(L);
    search.setAttribute("aria-label", MESSAGES.todosSearchSessions(L));
    const picker = el("div", "todos-picker");
    const drawOptions = (): void => {
      const options = pickerOrder(pickerSessions, taken, pickerQuery);
      picker.replaceChildren();
      if (options.length === 0) {
        picker.append(
          el(
            "div",
            "todos-empty",
            pickerQuery.trim() === ""
              ? MESSAGES.todosNoSessionsToLink(L)
              : MESSAGES.todosNoMatchingSessions(L),
          ),
        );
      }
      for (const session of options) {
        const item = el("button", "todos-picker-item");
        item.type = "button";
        item.append(
          el("span", "todos-session-agent", session.agentId),
          el("span", "todos-session-id", shortId(session.id)),
          el("span", "todos-session-summary", session.summary),
        );
        item.addEventListener("click", () => {
          pickerOpen = false;
          void run(() =>
            api.todosLink({ pointId: point.id, sessionId: session.id, agentId: session.agentId }),
          ).then(() => renderSessions());
        });
        picker.append(item);
      }
    };
    search.addEventListener("input", () => {
      pickerQuery = search.value;
      drawOptions();
    });
    drawOptions();
    box.append(search, picker);
    if (hadFocus || focusPickerSearch) search.focus();
    focusPickerSearch = false;
  }

  function redrawComments(): void {
    renderConversation();
  }

  /** A shared point shows its chat thread (and the pre-share comments apart); others their comments. */
  function renderConversation(): void {
    if (detail === undefined) return;
    const shared = shareById(detail.point.id) !== undefined;
    const readOnly = readOnlyOf(detail.point);
    commentBox.disabled = readOnly;
    commentSend.disabled = readOnly;
    const hint = shared ? taskUi("replyInThread") : MESSAGES.todosCommentPlaceholder(L);
    commentBox.placeholder = hint;
    commentBox.setAttribute("aria-label", hint);
    $("todos-private-sec").hidden = !shared || detail.comments.length === 0;
    if (shared) {
      renderThread(detail.thread ?? []);
      renderPrivateNotes(detail.comments);
    } else {
      renderComments(detail.comments);
    }
  }

  function renderThread(lines: ThreadLine[]): void {
    const box = $("todos-comments");
    box.replaceChildren();
    $("todos-thread-label").textContent = MESSAGES.todosThread(L);
    if (lines.length === 0) box.append(el("div", "todos-empty", MESSAGES.todosNoComments(L)));
    for (const line of lines) {
      if (line.quiet) {
        // A routine change: one dim line, no bubble.
        const row = el("div", "todos-tline");
        row.append(
          el("span", "todos-tline-dot"),
          el("span", "todos-tline-text", line.text),
          el("span", "todos-comment-at mono", formatAgo(line.at, now().getTime(), L)),
        );
        box.append(row);
        continue;
      }
      const item = el("div", "todos-comment");
      const head = el("div", "todos-comment-head");
      head.append(
        el(
          "span",
          "todos-comment-author",
          line.from === selfLogin() ? taskUi("you") : `@${line.from}`,
        ),
        el("span", "todos-comment-at mono", formatAgo(line.at, now().getTime(), L)),
      );
      item.append(head, el("div", "todos-comment-text", line.text));
      box.append(item);
    }
  }

  /** The comments from before the point was shared: only mine, never sent. */
  function renderPrivateNotes(comments: Comment[]): void {
    const box = $("todos-private");
    box.replaceChildren();
    for (const c of comments) {
      const item = el("div", "todos-comment");
      const head = el("div", "todos-comment-head");
      head.append(el("span", "todos-comment-at mono", formatAgo(c.at, now().getTime(), L)));
      item.append(head, el("div", "todos-comment-text", c.text));
      box.append(item);
    }
  }

  // ---- sharing: owner/assignee rows, bar buttons ---------------------------------
  const targetsFor = new Map<string, ShareTargets>();

  async function loadTargets(pointId: string): Promise<void> {
    try {
      targetsFor.set(pointId, await api.todosShareTargets({ pointId }));
    } catch (error) {
      showError(refusalOf(error).text);
      return;
    }
    if (detail?.point.id === pointId) renderAssignee(detail.point);
  }

  /** A shared point's sharing refusals read as their reason, anything else as its own text. */
  async function runShare<T>(call: () => Promise<T>): Promise<T | undefined> {
    try {
      const result = await call();
      showError(null);
      return result;
    } catch (error) {
      showError(refusalOf(error).text);
      return undefined;
    }
  }

  function renderAssignee(point: Point): void {
    const share = shareById(point.id);
    const row = $("todos-assignee-row");
    const text = $("todos-assignee-text");
    row.hidden = share === undefined;
    if (share === undefined) return;
    const editable = share.role === "owner" && share.state === "active";
    assigneeSelect.hidden = !editable;
    text.hidden = editable;
    text.textContent =
      share.assignee === undefined
        ? taskUi("nobody")
        : share.assignee === selfLogin()
          ? `@${share.assignee} (${taskUi("you")})`
          : `@${share.assignee}`;
    if (!editable) return;
    const members = [
      ...(targetsFor.get(point.id)?.convs.find((c) => c.conv === share.conv)?.members ?? []),
    ];
    const logins = members.map((m) => m.login);
    if (share.assignee !== undefined && !logins.includes(share.assignee)) {
      members.push({ login: share.assignee, reachable: true });
    }
    const want = members.map((m) => `${m.login}:${m.reachable}`).join("\n");
    if (assigneeSelect.dataset["options"] !== want) {
      assigneeSelect.dataset["options"] = want;
      assigneeSelect.replaceChildren(new Option(taskUi("nobody"), ""));
      for (const m of members) {
        const option = new Option(
          m.reachable ? `@${m.login}` : `@${m.login} · ${taskUi("cantReach")}`,
          m.login,
        );
        // Someone already assigned stays pickable even when they cannot be reached now.
        option.disabled = !m.reachable && m.login !== share.assignee;
        assigneeSelect.append(option);
      }
    }
    fill(assigneeSelect, share.assignee ?? "", false);
  }

  function renderShare(point: Point, force: boolean): void {
    const share = shareById(point.id);
    const owning = share?.role === "owner" && share.state === "active";
    shareOpen.hidden = share !== undefined || point.parentId !== undefined;
    makeOwnerButton.hidden = !owning;
    unshareButton.hidden = !owning;
    if (force || !owning) {
      unshareArmed = false;
      unshareButton.textContent = taskUi("stopSharing");
      closeOwnerPick();
    }
    const badge = $("todos-detail-badge");
    badge.hidden = share === undefined;
    badge.replaceChildren(...(share === undefined ? [] : shareChips(share)));
    const ownerRow = $("todos-owner-row");
    ownerRow.hidden = share === undefined;
    if (share !== undefined) {
      const me = MESSAGES.todosMe(L);
      setText(
        $("todos-owner"),
        share.role === "owner"
          ? me.charAt(0).toLocaleUpperCase(L) + me.slice(1)
          : `@${share.owner}`,
      );
    }
    renderAssignee(point);
    if (force && owning) void loadTargets(point.id);
    const source = snap?.sources[point.id];
    $("todos-source-row").hidden = source === undefined || deps.openMessage === undefined;
    const ro = readOnlyOf(point);
    $("todos-stopped-note").hidden = !ro;
    // A mirror's tags and the fields of a stopped point cannot change.
    $("todos-tags-row").hidden = shareFor(point)?.role === "mirror";
    for (const field of [priority, status, due, account]) field.disabled = ro;
    titleInput.readOnly = ro;
    notes.readOnly = ro;
    ($("todos-detail-check") as HTMLButtonElement).disabled = ro;
  }

  function cancelCommentEdit(): void {
    editingCommentId = null;
    editingDraft = "";
    redrawComments();
  }

  function saveCommentEdit(comment: Comment): void {
    const text = editingDraft.trim();
    if (text === "" || text.length > 5000) return;
    if (text === comment.text) {
      cancelCommentEdit();
      return;
    }
    void run(() => api.todosEditComment(comment.id, text)).then((saved) => {
      if (saved !== undefined && editingCommentId === comment.id) cancelCommentEdit();
    });
  }

  function commentActions(c: Comment): HTMLElement {
    const actions = el("div", "todos-comment-actions");
    const edit = el("button", "todos-link-btn", MESSAGES.todosEditComment(L));
    edit.type = "button";
    edit.addEventListener("click", () => {
      editingCommentId = c.id;
      editingDraft = c.text;
      confirmingCommentId = null;
      redrawComments();
      document.querySelector<HTMLTextAreaElement>("#todos-comments .todos-comment-edit")?.focus();
    });
    const remove = el(
      "button",
      "todos-link-btn todos-link-btn--bad",
      MESSAGES.todosDeleteComment(L),
    );
    remove.type = "button";
    remove.addEventListener("click", () => {
      confirmingCommentId = c.id;
      redrawComments();
    });
    actions.append(edit, remove);
    return actions;
  }

  function commentConfirm(c: Comment): HTMLElement {
    const row = el("div", "todos-confirm");
    row.setAttribute("role", "alert");
    const yes = el(
      "button",
      "todos-link-btn todos-link-btn--bad",
      MESSAGES.todosConfirmYesDelete(L),
    );
    yes.type = "button";
    yes.addEventListener("click", () => {
      confirmingCommentId = null;
      void run(() => api.todosDeleteComment(c.id)).then(() => redrawComments());
    });
    const no = el("button", "todos-link-btn", MESSAGES.todosCancel(L));
    no.type = "button";
    no.addEventListener("click", () => {
      confirmingCommentId = null;
      redrawComments();
    });
    row.append(el("span", "todos-confirm-text", MESSAGES.todosConfirmDeleteComment(L)), yes, no);
    return row;
  }

  function commentEditor(c: Comment, hadFocus: boolean): HTMLElement {
    const wrap = el("div", "todos-comment-editor");
    const area = el("textarea", "todos-comment-edit");
    area.dir = "auto";
    area.rows = 3;
    area.maxLength = 5000;
    area.value = editingDraft;
    area.setAttribute("aria-label", MESSAGES.todosEditCommentLabel(L));
    area.addEventListener("input", () => {
      editingDraft = area.value;
    });
    area.addEventListener("keydown", (event) => {
      if (event.isComposing) return;
      if (event.key === "Escape") {
        event.stopPropagation();
        cancelCommentEdit();
      } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        saveCommentEdit(c);
      }
    });
    const save = el("button", "todos-link-btn", MESSAGES.todosSaveComment(L));
    save.type = "button";
    save.addEventListener("click", () => saveCommentEdit(c));
    const cancel = el("button", "todos-link-btn", MESSAGES.todosCancel(L));
    cancel.type = "button";
    cancel.addEventListener("click", cancelCommentEdit);
    const actions = el("div", "todos-comment-actions");
    actions.append(save, cancel);
    wrap.append(area, actions);
    // A push redraws the list mid-edit: the draft survives and so does the caret.
    if (hadFocus) queueMicrotask(() => area.focus());
    return wrap;
  }

  function renderComments(comments: Comment[]): void {
    const box = $("todos-comments");
    const hadFocus = box.querySelector(".todos-comment-edit") === document.activeElement;
    box.replaceChildren();
    $("todos-thread-label").textContent =
      comments.length === 0
        ? MESSAGES.todosThread(L)
        : `${MESSAGES.todosThread(L)} · ${comments.length}`;
    if (comments.length === 0) box.append(el("div", "todos-empty", MESSAGES.todosNoComments(L)));
    for (const c of comments) {
      // Only the person's own comments can be changed from here.
      const mine = c.author === "me";
      const item = el("div", "todos-comment");
      const head = el("div", "todos-comment-head");
      head.append(
        el("span", "todos-comment-author", mine ? MESSAGES.todosMe(L) : c.author),
        el("span", "todos-comment-at mono", formatAgo(c.at, now().getTime(), L)),
      );
      item.append(head);
      if (mine && editingCommentId === c.id) {
        item.append(commentEditor(c, hadFocus));
      } else {
        item.append(el("div", "todos-comment-text", c.text));
        if (mine) item.append(confirmingCommentId === c.id ? commentConfirm(c) : commentActions(c));
      }
      box.append(item);
    }
  }

  function renderDetail(): void {
    const empty = $("todos-detail-empty");
    const body = $("todos-detail-body");
    if (detail === undefined) {
      empty.hidden = false;
      body.hidden = true;
      filledFor = null;
      return;
    }
    empty.hidden = true;
    body.hidden = false;
    const point = detail.point;
    const force = filledFor !== point.id;
    if (force) {
      filledFor = point.id;
      deleteArmed = false;
      deleteButton.textContent = MESSAGES.todosDelete(L);
      closeTagInput();
    }
    const listName = [...(snap?.lists ?? []), ...(snap?.archivedLists ?? [])].find(
      (l) => l.id === point.listId,
    )?.name;
    setText($("todos-crumb-list"), listName ?? "");
    const finished = point.status === "done";
    const mark = $("todos-detail-check");
    mark.setAttribute("aria-label", MESSAGES.todosMarkDone(point.title, finished, L));
    mark.setAttribute("aria-pressed", String(finished));
    due.classList.toggle(
      "todos-select--bad",
      point.due !== undefined && !finished && dueLabel(point.due, now()).overdue,
    );
    fill(priority, String(point.priority), force);
    fill(status, point.status, force);
    fill(due, point.due === undefined ? "" : dueDay(point.due).key, force);
    const pendingHere = unsaved.get(point.id);
    if (
      (force || document.activeElement !== titleInput) &&
      (force || pendingHere?.title === undefined)
    ) {
      fill(titleInput, point.title, force);
      titleBase = point.title;
    }
    if (
      (force || document.activeElement !== notes) &&
      (force || pendingHere?.notes === undefined)
    ) {
      fill(notes, point.notes ?? "", force);
      notesBase = point.notes ?? "";
    }
    // A save that failed earlier: the typed text comes back, still unsaved.
    const held = force ? unsaved.get(point.id) : undefined;
    if (held?.title !== undefined) titleInput.value = held.title;
    if (held?.notes !== undefined) notes.value = held.notes;
    const parentButton = $("todos-detail-parent");
    const parentId = point.parentId;
    parentButton.hidden = parentId === undefined;
    parentButton.textContent = `← ${MESSAGES.todosBack(L)}`;
    parentButton.onclick = () => {
      if (parentId !== undefined) void open(parentId);
    };
    if (force) {
      pickerOpen = false;
      pickerQuery = "";
      editingCommentId = null;
      confirmingCommentId = null;
    }
    renderAccount(point);
    // The push caught up with the pending set (or moved to another point).
    if (
      pendingTags !== undefined &&
      (pendingTags.id !== point.id ||
        [...pendingTags.tags].sort().join("\n") === [...point.tags].sort().join("\n"))
    ) {
      pendingTags = undefined;
    }
    renderPointTags(point);
    renderSubtasks(point);
    renderSessions();
    renderShare(point, force);
    renderConversation();
  }

  // ---- reading ------------------------------------------------------------
  /** Never rejects: a failed read shows the error line and keeps the last draw. */
  async function refresh(): Promise<void> {
    const seq = ++readSeq;
    let next: TodoSnapshot;
    let nextDetail: PointDetail | undefined;
    try {
      next = await api.todosSnapshot();
      nextDetail = selectedId === null ? undefined : await api.todosDetail(selectedId);
    } catch {
      if (seq === readSeq) showError(MESSAGES.todosError(L));
      return;
    }
    if (seq !== readSeq) return;
    showError(null);
    const down = next.unavailable === true;
    const gone = $("todos-unavailable");
    gone.hidden = !down;
    gone.textContent = down ? MESSAGES.todosUnavailable(L) : "";
    // Nothing can be written while the database is down: only the one line shows.
    for (const control of [
      quick,
      newListButton,
      $("todos-group-urgency"),
      $("todos-group-project"),
      search,
      $("todos-scope-list"),
      $("todos-scope-all"),
      tagAdd,
    ] as Array<HTMLInputElement | HTMLButtonElement>) {
      control.disabled = down;
    }
    if (down) {
      newListInput.hidden = true;
      showError(null);
    }
    snap = next;
    detail = nextDetail;
    if (selectedId !== null && detail === undefined) selectedId = null;
    // Unsaved text of a point that no longer exists has nowhere to go.
    const alive = new Set(next.points.map((p) => p.id));
    for (const id of [...unsaved.keys()]) if (!alive.has(id)) unsaved.delete(id);
    renderBadge();
    renderRail();
    renderTags();
    renderCentre();
    renderDetail();
    // The page may have just been shown: measure it again.
    applyWidth();
  }

  let openSeq = 0;
  async function open(pointId: string): Promise<void> {
    const seq = ++openSeq;
    await flushEdits();
    // A later open while this one was saving wins.
    if (seq !== openSeq) return;
    selectedId = pointId;
    await refresh();
  }

  // ---- events (wired once; the inputs are never replaced) -----------------
  api.onTodosChanged(() => {
    void refresh();
  });

  $("todos-group-urgency").addEventListener("click", () => {
    groupBy = "urgency";
    renderCentre();
  });
  $("todos-group-project").addEventListener("click", () => {
    groupBy = "project";
    renderCentre();
  });

  quick.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.isComposing || quick.disabled) return;
    const text = quick.value.trim();
    if (text === "") return;
    const listId = scope.kind === "list" ? scope.id : undefined;
    void run(() => api.todosQuickAdd(text, listId)).then((added) => {
      if (added !== undefined && quick.value.trim() === text) quick.value = "";
    });
  });

  newListButton.addEventListener("click", () => {
    newListInput.hidden = false;
    newListInput.focus();
  });
  newListInput.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      newListInput.value = "";
      newListInput.hidden = true;
      return;
    }
    if (event.key !== "Enter" || event.isComposing) return;
    const name = newListInput.value.trim();
    if (name === "") return;
    void run(() => api.todosCreateList(name)).then((created) => {
      if (created === undefined) return;
      newListInput.value = "";
      newListInput.hidden = true;
      scope = { kind: "list", id: created.id };
      void refresh();
    });
  });

  function currentCustomList(): TodoList | undefined {
    const id = scope.kind === "list" ? scope.id : undefined;
    const list = snap?.lists.find((l) => l.id === id);
    return list?.kind === "custom" ? list : undefined;
  }
  listRename.addEventListener("click", () => {
    const list = currentCustomList();
    if (list === undefined) return;
    renamingList = true;
    confirmListDelete = false;
    listRenameInput.value = list.name;
    renderListActions();
    listRenameInput.focus();
    listRenameInput.select();
  });
  function endRename(save: boolean): void {
    // Enter, then the blur its hiding causes, must save once.
    if (!renamingList) return;
    const list = currentCustomList();
    const name = listRenameInput.value.trim();
    renamingList = false;
    listRenameInput.hidden = true;
    listRename.hidden = false;
    if (!save || list === undefined || name === "" || name === list.name) return;
    void run(() => api.todosRenameList(list.id, name));
  }
  listRenameInput.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "Enter") {
      endRename(true);
      listRename.focus();
    } else if (event.key === "Escape") {
      event.stopPropagation();
      endRename(false);
      listRename.focus();
    }
  });
  listRenameInput.addEventListener("blur", () => endRename(true));
  listDelete.addEventListener("click", () => {
    if (currentCustomList() === undefined) return;
    resetListActions();
    confirmListDelete = true;
    renderListActions();
  });
  $("todos-list-confirm-no").addEventListener("click", () => {
    confirmListDelete = false;
    renderListActions();
  });
  $("todos-list-confirm-yes").addEventListener("click", () => {
    const list = currentCustomList();
    confirmListDelete = false;
    if (list === undefined) return;
    void run(async () => {
      await api.todosDeleteList(list.id);
      return true;
    }).then((gone) => {
      if (gone) setScope({ kind: "today" });
      else renderListActions();
    });
  });

  account.addEventListener("change", () => {
    if (detail === undefined) return;
    update(detail.point.id, {
      agentAccount: account.value === "" ? null : { agentId: account.value },
    });
  });
  priority.addEventListener("change", () => {
    if (detail !== undefined)
      update(detail.point.id, { priority: Number(priority.value) as Priority });
  });
  status.addEventListener("change", () => {
    if (detail !== undefined) update(detail.point.id, { status: status.value as PointStatus });
  });
  due.addEventListener("change", () => {
    if (detail === undefined) return;
    let next: string | null = due.value === "" ? null : due.value;
    // A due with a time keeps its time when only the day is changed.
    const current = detail.point.due;
    const time = current === undefined ? undefined : dueDay(current).time;
    if (next !== null && time !== undefined) {
      const at = new Date(`${next}T${time}:00`);
      if (!Number.isNaN(at.getTime())) next = at.toISOString();
    }
    update(detail.point.id, { due: next });
  });

  type Edits = {
    patch: { title?: string; notes?: string | null };
    typed: { title?: string; notes?: string };
    prev: { title: string; notes: string };
  };

  /**
   * The typed title and notes of the open point that are a change and valid
   * (an invalid title or over-long notes are discarded). The saved values
   * move on at once, so a blur followed by a click saves once; `persist`
   * moves them back if the save fails.
   */
  function takeEdits(): Edits | undefined {
    const edits: Edits = {
      patch: {},
      typed: {},
      prev: { title: titleBase, notes: notesBase },
    };
    const id = detail?.point.id;
    // A field back at its saved value has nothing left to retry.
    const forget = (field: "title" | "notes"): void => {
      const held = id === undefined ? undefined : unsaved.get(id);
      if (id === undefined || held === undefined) return;
      delete held[field];
      if (held.title === undefined && held.notes === undefined) unsaved.delete(id);
    };
    const title = titleInput.value.trim();
    if (title === titleBase) forget("title");
    else {
      if (title === "" || title.length > 500) {
        titleInput.value = titleBase;
        forget("title");
      } else {
        edits.patch.title = title;
        edits.typed.title = title;
        titleBase = title;
      }
    }
    if (notes.value === notesBase) forget("notes");
    else {
      if (notes.value.length > 20_000) {
        notes.value = notesBase;
        forget("notes");
      } else {
        edits.patch.notes = notes.value.trim() === "" ? null : notes.value;
        edits.typed.notes = notes.value;
        notesBase = notes.value;
      }
    }
    return Object.keys(edits.patch).length === 0 ? undefined : edits;
  }

  /** Saves the edits; on failure the text stays dirty, here and for a later reopen. */
  async function persist(id: string, edits: Edits): Promise<void> {
    const ok = await run(async () => {
      await api.todosUpdatePoint(id, edits.patch);
      return true;
    });
    if (ok) {
      const held = unsaved.get(id);
      if (held !== undefined) {
        if (edits.typed.title !== undefined) held.title = undefined;
        if (edits.typed.notes !== undefined) held.notes = undefined;
        if (held.title === undefined && held.notes === undefined) unsaved.delete(id);
      }
      return;
    }
    unsaved.set(id, { ...unsaved.get(id), ...edits.typed });
    if (detail?.point.id === id && filledFor === id) {
      if (edits.typed.title !== undefined) titleBase = edits.prev.title;
      if (edits.typed.notes !== undefined) notesBase = edits.prev.notes;
    }
  }

  /** Saves a pending title or notes edit of the open point, before the view moves off it. */
  async function flushEdits(): Promise<void> {
    if (detail === undefined) return;
    const id = detail.point.id;
    const edits = takeEdits();
    if (edits !== undefined) await persist(id, edits);
  }

  function saveEdits(): void {
    if (detail === undefined) return;
    const edits = takeEdits();
    if (edits !== undefined) void persist(detail.point.id, edits);
  }
  titleInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.isComposing) saveEdits();
  });
  titleInput.addEventListener("blur", saveEdits);
  notes.addEventListener("blur", saveEdits);

  subtaskAdd.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.isComposing || detail === undefined) return;
    const text = subtaskAdd.value.trim();
    if (text === "") return;
    const { id, listId } = detail.point;
    void run(() => api.todosAddPoint({ listId, parentId: id, title: text })).then((added) => {
      if (added !== undefined && subtaskAdd.value.trim() === text) subtaskAdd.value = "";
    });
  });

  function sendComment(): void {
    if (detail === undefined) return;
    const text = commentBox.value.trim();
    if (text === "") return;
    const id = detail.point.id;
    void run(() => api.todosAddComment(id, text)).then((added) => {
      if (added !== undefined && commentBox.value.trim() === text) commentBox.value = "";
    });
  }
  $("todos-comment-send").addEventListener("click", sendComment);
  commentBox.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !event.isComposing) {
      event.preventDefault();
      sendComment();
    }
  });

  $("todos-detail-close").addEventListener("click", () => {
    openSeq++;
    void flushEdits();
    selectedId = null;
    detail = undefined;
    renderCentre();
    renderDetail();
  });
  deleteButton.addEventListener("click", () => {
    if (detail === undefined) return;
    if (!deleteArmed) {
      deleteArmed = true;
      deleteButton.textContent = MESSAGES.todosConfirmDelete(L);
      return;
    }
    const id = detail.point.id;
    deleteArmed = false;
    deleteButton.textContent = MESSAGES.todosDelete(L);
    void run(() => api.todosDeletePoint(id));
  });

  // ---- sharing: bar buttons and the Share with… dialog ----------------------------
  assigneeSelect.addEventListener("change", () => {
    if (detail === undefined) return;
    const assignee = assigneeSelect.value === "" ? null : assigneeSelect.value;
    void runShare(() => api.todosAssign({ pointId: detail?.point.id ?? "", assignee })).then(
      (done) => {
        // A refused pick must not stay on the select.
        if (done === undefined && detail !== undefined) {
          assigneeSelect.value = shareById(detail.point.id)?.assignee ?? "";
        }
      },
    );
  });
  // Make owner: a small picker of the members I can reach (never me), the assignee first.
  const ownerPick = $("todos-owner-pick");
  const ownerPickSelect = $("todos-owner-pick-select") as HTMLSelectElement;
  const ownerPickGo = $("todos-owner-pick-go") as HTMLButtonElement;
  $("todos-owner-pick-cancel").textContent = MESSAGES.todosCancel(L);
  let unshareArmed = false;
  let sharing = false;

  function closeOwnerPick(): void {
    ownerPick.hidden = true;
  }
  function labelOwnerGo(): void {
    ownerPickGo.textContent = taskUi("makeLoginOwner", ownerPickSelect.value);
    ownerPickGo.disabled = ownerPickSelect.value === "";
  }
  makeOwnerButton.addEventListener("click", async () => {
    if (detail === undefined) return;
    const { id } = detail.point;
    const share = shareById(id);
    if (share === undefined) return;
    if (!ownerPick.hidden) {
      closeOwnerPick();
      return;
    }
    let targets = targetsFor.get(id);
    if (targets === undefined) {
      targets = await runShare(() => api.todosShareTargets({ pointId: id }));
      if (targets === undefined) return;
      targetsFor.set(id, targets);
    }
    if (detail?.point.id !== id) return;
    const members = targets.convs.find((c) => c.conv === share.conv)?.members ?? [];
    ownerPickSelect.replaceChildren();
    for (const m of members) {
      const option = new Option(
        m.reachable ? `@${m.login}` : `@${m.login} · ${taskUi("cantReach")}`,
        m.login,
      );
      option.disabled = !m.reachable;
      ownerPickSelect.append(option);
    }
    const preferred = members.find((m) => m.login === share.assignee && m.reachable);
    ownerPickSelect.value = (preferred ?? members.find((m) => m.reachable))?.login ?? "";
    labelOwnerGo();
    ownerPick.hidden = false;
    ownerPickSelect.focus();
  });
  ownerPickSelect.addEventListener("change", labelOwnerGo);
  $("todos-owner-pick-cancel").addEventListener("click", closeOwnerPick);
  ownerPickGo.addEventListener("click", () => {
    if (detail === undefined || ownerPickSelect.value === "" || sharing) return;
    const pointId = detail.point.id;
    const login = ownerPickSelect.value;
    sharing = true;
    closeOwnerPick();
    void runShare(() => api.todosMakeOwner({ pointId, login })).then(() => {
      sharing = false;
    });
  });
  unshareButton.addEventListener("click", () => {
    if (detail === undefined || sharing) return;
    // It ends the syncing for everyone: ask once.
    if (!unshareArmed) {
      unshareArmed = true;
      unshareButton.textContent = taskUi("confirmStop");
      return;
    }
    const pointId = detail.point.id;
    unshareArmed = false;
    unshareButton.textContent = taskUi("stopSharing");
    sharing = true;
    void runShare(() => api.todosUnshare({ pointId })).then(() => {
      sharing = false;
    });
  });
  $("todos-from-chat").addEventListener("click", () => {
    const source = detail === undefined ? undefined : snap?.sources[detail.point.id];
    if (source !== undefined) deps.openMessage?.(source.conv, source.messageId);
  });

  type ShareDraft = {
    pointId: string;
    title: string;
    targets: ShareTargets;
    conv: string;
    assignee: string;
    owner: "me" | "assignee";
    error: string | null;
    /** A refusal only the point itself can fix: Share stays off. */
    locked: boolean;
    /** The deeper-levels warning is up: the next Share goes with confirmDeep. */
    deep: boolean;
    busy: boolean;
  };
  let draft: ShareDraft | undefined;
  const dialog = $("todos-share-dlg");
  const shareAssignee = $("todos-share-assignee") as HTMLSelectElement;
  const shareGo = $("todos-share-go") as HTMLButtonElement;
  const ownerMe = $("todos-share-owner-me") as HTMLInputElement;
  const ownerAssignee = $("todos-share-owner-assignee") as HTMLInputElement;

  function membersOf(d: ShareDraft): { login: string; reachable: boolean }[] {
    return d.targets.convs.find((c) => c.conv === d.conv)?.members ?? [];
  }

  /** Picks a conversation: a direct message assigns its other person, a group assigns nobody. */
  function pickConv(d: ShareDraft, conv: string): void {
    d.conv = conv;
    const members = membersOf(d);
    const only = members.length === 1 ? members[0] : undefined;
    d.assignee = only?.reachable ? only.login : "";
    if (d.assignee === "") d.owner = "me";
    d.error = null;
    d.locked = false;
    d.deep = false;
  }

  function renderShareDialog(): void {
    const d = draft;
    dialog.hidden = d === undefined;
    if (d === undefined) return;
    setText($("todos-share-title"), taskUi("shareTitle", d.title));
    const convs = $("todos-share-convs");
    convs.replaceChildren();
    if (d.targets.convs.length === 0) {
      convs.append(el("div", "todos-empty", taskUi("noConversations")));
    }
    for (const c of d.targets.convs) {
      const on = c.conv === d.conv;
      const button = el("button", on ? "todos-dlg-conv todos-dlg-conv--on" : "todos-dlg-conv");
      button.type = "button";
      button.dataset["conv"] = c.conv;
      button.setAttribute("aria-pressed", String(on));
      const kind =
        c.members.length === 1
          ? taskUi("directMessage")
          : `${taskUi("group")} · ${c.members.length}`;
      button.append(
        el("span", "todos-dlg-conv-name", c.title),
        el("span", "todos-dlg-conv-kind", kind),
      );
      button.addEventListener("click", () => {
        pickConv(d, c.conv);
        renderShareDialog();
      });
      convs.append(button);
    }
    shareAssignee.replaceChildren(new Option(taskUi("nobody"), ""));
    for (const m of membersOf(d)) {
      const option = new Option(
        m.reachable ? `@${m.login}` : `@${m.login} · ${taskUi("cantReach")}`,
        m.login,
      );
      option.disabled = !m.reachable;
      shareAssignee.append(option);
    }
    shareAssignee.value = d.assignee;
    // Handing the task to nobody makes no sense: the radio needs an assignee.
    ownerAssignee.disabled = d.assignee === "";
    if (d.assignee === "") d.owner = "me";
    ownerMe.checked = d.owner === "me";
    ownerAssignee.checked = d.owner === "assignee";
    $("todos-share-confirm").hidden = !d.deep;
    const err = $("todos-share-error");
    err.hidden = d.error === null;
    err.textContent = d.error ?? "";
    shareGo.textContent = d.deep ? taskUi("shareAnyway") : taskUi("share");
    shareGo.disabled = d.busy || d.locked || d.conv === "";
  }

  function closeShareDialog(): void {
    draft = undefined;
    renderShareDialog();
    shareOpen.focus();
  }

  async function openShareDialog(): Promise<void> {
    if (detail === undefined) return;
    const { id, title } = detail.point;
    const targets = await runShare(() => api.todosShareTargets({ pointId: id }));
    if (targets === undefined) return;
    const d: ShareDraft = {
      pointId: id,
      title,
      targets,
      conv: "",
      assignee: "",
      owner: "me",
      error: null,
      locked: false,
      deep: false,
      busy: false,
    };
    const first = targets.convs[0];
    if (first !== undefined) pickConv(d, first.conv);
    draft = d;
    renderShareDialog();
    shareGo.focus();
  }

  async function submitShare(): Promise<void> {
    const d = draft;
    if (d === undefined || d.busy || d.locked || d.conv === "") return;
    d.busy = true;
    renderShareDialog();
    try {
      await api.todosShare({
        pointId: d.pointId,
        conv: d.conv,
        ...(d.assignee === "" ? {} : { assignee: d.assignee }),
        owner: d.owner,
        ...(d.deep ? { confirmDeep: true } : {}),
      });
      showError(null);
      if (draft === d) closeShareDialog();
    } catch (error) {
      const refused = refusalOf(error);
      d.busy = false;
      if (refused.code === "deep" && !d.deep) {
        d.deep = true;
        d.error = null;
      } else {
        d.error = refused.text;
        d.locked = refused.code !== undefined && CAP_CODES.includes(refused.code);
      }
      if (draft === d) renderShareDialog();
    }
  }

  shareOpen.addEventListener("click", () => void openShareDialog());
  shareGo.addEventListener("click", () => void submitShare());
  $("todos-share-cancel").addEventListener("click", closeShareDialog);
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) closeShareDialog();
  });
  dialog.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.isComposing) return;
    event.stopPropagation();
    closeShareDialog();
  });
  shareAssignee.addEventListener("change", () => {
    if (draft === undefined) return;
    draft.assignee = shareAssignee.value;
    renderShareDialog();
  });
  for (const radio of [ownerMe, ownerAssignee]) {
    radio.addEventListener("change", () => {
      if (draft === undefined) return;
      draft.owner = ownerAssignee.checked ? "assignee" : "me";
    });
  }

  // ---- search and tag filters ---------------------------------------------
  search.addEventListener("input", () => {
    searchText = search.value;
    hushed.clear();
    renderCentre();
  });
  search.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.isComposing) return;
    event.stopPropagation();
    // First the text, then (on another press) the tag filters.
    if (search.value !== "") {
      search.value = "";
      searchText = "";
    } else {
      tagFilter = [];
    }
    hushed.clear();
    renderTags();
    renderCentre();
  });
  for (const [id, all] of [
    ["todos-scope-list", false],
    ["todos-scope-all", true],
  ] as const) {
    $(id).addEventListener("click", () => {
      searchAll = all;
      renderCentre();
    });
  }

  // ---- detail: title checkbox, tags, linking -----------------------------------
  $("todos-detail-check").addEventListener("click", () => {
    if (detail === undefined) return;
    update(detail.point.id, { status: detail.point.status === "done" ? "todo" : "done" });
  });
  $("todos-link-session").addEventListener("click", togglePicker);

  function closeTagInput(): void {
    tagInput.hidden = true;
    tagInput.value = "";
    tagError.hidden = true;
    tagError.textContent = "";
  }
  function tagProblem(message: string): void {
    tagError.hidden = false;
    tagError.textContent = message;
  }
  /** Validates the typed tag like core does, then saves the point's whole set. */
  function submitTag(): void {
    if (detail === undefined) return;
    const typed = tagInput.value
      .trim()
      .replace(/^\+/, "")
      .replace(/[.,;:!?،؛]+$/u, "")
      .normalize("NFC");
    if (!TAG_WORD.test(typed)) {
      tagProblem(MESSAGES.todosBadTag(L));
      return;
    }
    const tag = typed.toLocaleLowerCase("en");
    const current = tagsOf(detail.point);
    if (!current.includes(tag)) {
      if (current.length >= MAX_TAGS) {
        tagProblem(MESSAGES.todosTooManyTags(L));
        return;
      }
      saveTags(detail.point.id, [...current, tag]);
    }
    closeTagInput();
  }
  tagAdd.addEventListener("click", () => {
    tagInput.hidden = false;
    tagError.hidden = true;
    tagInput.focus();
  });
  tagInput.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      submitTag();
    } else if (event.key === "Escape") {
      event.stopPropagation();
      closeTagInput();
      tagAdd.focus();
    }
  });

  // ---- the resizable detail panel ----------------------------------------------
  // The width lives in --todos-detail-w on the page element. What the person
  // chose is kept as typed; what is applied is that, clamped to the room the
  // page has now (so a smaller window narrows it and a bigger one gives it back).
  function storedWidth(): number {
    try {
      const n = Number(localStorage.getItem(WIDTH_KEY));
      return Number.isFinite(n) && n > 0 ? n : DEFAULT_WIDTH;
    } catch {
      return DEFAULT_WIDTH;
    }
  }
  let preferred = storedWidth();
  let widened = false;
  let appliedWidth = DEFAULT_WIDTH;
  let dragging: { x: number; width: number } | undefined;

  const pageWidth = (): number => {
    const w = page.getBoundingClientRect().width;
    return w > 0 ? w : window.innerWidth;
  };
  // At most 60% of the page, and always leaving the centre 240px beside the rail
  // and the 9px handle, so the page never scrolls sideways; never under 320.
  const maxWidth = (): number => {
    const room = pageWidth() - $("todos-rail").getBoundingClientRect().width - 9 - 240;
    return Math.max(MIN_WIDTH, Math.min(Math.floor(pageWidth() * 0.6), Math.floor(room)));
  };
  const clampWidth = (w: number): number =>
    Math.min(maxWidth(), Math.max(MIN_WIDTH, Math.round(w)));
  const isRtl = (): boolean => getComputedStyle(page).direction === "rtl";

  function applyWidth(): void {
    appliedWidth = widened ? maxWidth() : clampWidth(preferred);
    page.style.setProperty("--todos-detail-w", `${appliedWidth}px`);
    handle.setAttribute("aria-valuenow", String(appliedWidth));
    handle.setAttribute("aria-valuemax", String(maxWidth()));
    widenButton.setAttribute("aria-pressed", String(widened));
    const label = widened ? MESSAGES.todosRestoreWidth(L) : MESSAGES.todosWiden(L);
    widenButton.setAttribute("aria-label", label);
    widenButton.title = label;
  }
  function saveWidth(): void {
    try {
      localStorage.setItem(WIDTH_KEY, String(preferred));
    } catch {
      // Private mode or a full disk: the width just is not remembered.
    }
  }
  function setWidth(w: number): void {
    widened = false;
    preferred = clampWidth(w);
    applyWidth();
  }

  handle.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    dragging = { x: event.clientX, width: appliedWidth };
    page.classList.add("todos-resizing");
    try {
      handle.setPointerCapture(event.pointerId);
    } catch {
      // No capture (or a synthetic pointer): the move events still reach the handle.
    }
  });
  handle.addEventListener("pointermove", (event) => {
    if (dragging === undefined) return;
    // The panel sits at the inline end: dragging toward the start widens it.
    const toward = isRtl() ? event.clientX - dragging.x : dragging.x - event.clientX;
    setWidth(dragging.width + toward);
  });
  const endDrag = (): void => {
    if (dragging === undefined) return;
    dragging = undefined;
    page.classList.remove("todos-resizing");
    saveWidth();
  };
  handle.addEventListener("pointerup", endDrag);
  handle.addEventListener("pointercancel", endDrag);
  handle.addEventListener("lostpointercapture", endDrag);
  handle.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const wider = (event.key === "ArrowLeft") !== isRtl();
    setWidth(appliedWidth + (wider ? WIDTH_STEP : -WIDTH_STEP));
    saveWidth();
  });
  handle.addEventListener("dblclick", () => {
    setWidth(DEFAULT_WIDTH);
    saveWidth();
  });
  widenButton.addEventListener("click", () => {
    widened = !widened;
    applyWidth();
  });
  window.addEventListener("resize", applyWidth);
  applyWidth();

  return {
    refresh,
    open,
    setAgents(next) {
      agents = [...next].sort();
      if (detail !== undefined) renderAccount(detail.point);
    },
  };
}
