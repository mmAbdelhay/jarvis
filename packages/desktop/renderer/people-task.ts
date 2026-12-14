// Shared tasks in the chat (design/collab/beta2/shared-todos.html, screens 1 to 3): the card a
// task's first message shows, the header of its thread panel (the controls), and the dim line a
// routine change leaves. All of it only draws what the core derived (TaskView); every button
// writes through the Todos channels using the task's `pointId`.
import type { Point } from "@jarvis/core";
import type { TaskView } from "../src/core/collab-tasks.js";
import { MESSAGES, PRIMARY_LANGUAGE, type TaskUiKey } from "../src/messages.js";
import { cleanText } from "./collab-text.js";
import { avatar, bdi } from "./collab-ui.js";
import { at, clock, el } from "./people-shared.js";

const ui = (key: TaskUiKey, login = ""): string => MESSAGES.taskUi(key, PRIMARY_LANGUAGE, login);

export type TaskActions = {
  /** Opens the Todos page on the task's point. */
  openInTodos(pointId: string): void;
  setStatus(status: TaskView["status"]): void;
  setSubDone(subId: string, done: boolean): void;
  assign(login: string | null): void;
  makeOwner(login: string): void;
  unshare(): void;
};

const STATUSES: TaskView["status"][] = ["todo", "doing", "blocked", "done"];
const STATUS_KEY = {
  todo: "statusTodo",
  doing: "statusDoing",
  blocked: "statusBlocked",
  done: "statusDone",
} as const satisfies Record<TaskView["status"], TaskUiKey>;

const lc = (s: string): string => s.toLowerCase();

function statusPill(task: TaskView): HTMLElement {
  return el("span", `task-st task-st--${task.status}`, ui(STATUS_KEY[task.status]));
}

/** "from @owner" ("from you" for mine); a stopped share says so instead. */
function fromChip(task: TaskView, self: string | undefined): HTMLElement {
  if (task.state === "unshared")
    return el("span", "task-chip task-chip--wait", ui("stoppedSharing"));
  const mine = self !== undefined && lc(task.owner) === self;
  return el(
    "span",
    "task-chip task-chip--from",
    mine ? ui("fromYou") : ui("fromLogin", task.owner),
  );
}

function person(login: string, cant: boolean): HTMLElement {
  const who = el("span", `task-who${cant ? " is-cant" : ""}`);
  who.append(avatar(login, { size: "sm" }), bdi(at(login)));
  if (cant) who.append(el("span", "task-cant", ui("cantReach")));
  return who;
}

function progress(done: number, total: number): HTMLElement {
  const bar = el("span", "task-prog mono");
  const track = el("i");
  const fill = el("b");
  fill.style.width = `${total === 0 ? 0 : Math.round((done / total) * 100)}%`;
  track.append(fill);
  bar.append(track, `${done}/${total}`);
  return bar;
}

/** The card a thread root shows in the feed. */
export function taskCard(
  task: TaskView,
  o: { self: string | undefined; open?: () => void },
): HTMLElement {
  const box = el("div", `task-card${task.state === "unshared" ? " is-stopped" : ""}`);
  box.dataset["task"] = task.taskId;
  const first = el("div", "task-r1");
  first.append(
    statusPill(task),
    el("span", "task-chip", ui("task")),
    el("span", "task-sp"),
    fromChip(task, o.self),
  );
  const title = el("div", "task-title");
  title.dir = "auto";
  title.textContent = cleanText(task.title, 200);
  box.append(first, title);
  const meta = el("div", "task-meta");
  const unreachable = new Set(task.unreachable.map(lc));
  if (task.assignee !== undefined) {
    meta.append(person(task.assignee, unreachable.has(lc(task.assignee))));
  }
  if (task.subtasks.total > 0) meta.append(progress(task.subtasks.done, task.subtasks.total));
  if (task.due !== undefined) meta.append(el("span", "task-chip", `${ui("due")} ${task.due}`));
  const them = [task.owner, task.assignee].find(
    (l): l is string => l !== undefined && lc(l) !== o.self,
  );
  if (task.waiting === "me") meta.append(el("span", "task-turn task-turn--me", ui("waitingOnYou")));
  else if (task.waiting === "them" && them !== undefined) {
    meta.append(el("span", "task-turn task-turn--them", ui("waitingOnLogin", them)));
  }
  // Changes of mine the owner has not confirmed yet.
  if (task.pending > 0) meta.append(el("span", "task-chip task-chip--wait", ui("waiting")));
  // A member who is not the assignee but cannot be reached still shows, so nobody wonders.
  for (const login of task.unreachable) {
    if (task.assignee !== undefined && lc(login) === lc(task.assignee)) continue;
    meta.append(person(login, true));
  }
  box.append(meta);
  const stuck = task.unreachable[0];
  if (stuck !== undefined) box.append(el("div", "task-warn", ui("notDelivered", stuck)));
  if (o.open !== undefined && task.pointId !== undefined) {
    const open = el("button", "pr-btn task-open", ui("openInTodos"));
    open.type = "button";
    open.addEventListener("click", o.open);
    const acts = el("div", "task-acts");
    acts.append(open);
    box.append(acts);
  }
  return box;
}

/** The thread panel's header: the card plus the controls its role allows. */
export function taskHeader(
  task: TaskView,
  o: {
    self: string | undefined;
    actions: TaskActions;
    /** The point's sub-tasks, once read (the chat only carries their counts). */
    subs?: Point[];
    /** Who can be assigned: the conversation's members. */
    members?: string[];
  },
): HTMLElement {
  const box = taskCard(task, { self: o.self });
  box.classList.add("task-card--head");
  const live = task.pointId !== undefined && task.state === "active";
  if (task.state === "unshared") box.append(el("div", "task-warn", ui("stoppedNote")));
  if (!live) return box;
  const owner = task.role === "owner";

  const ctl = el("div", "task-ctl");
  const label = el("label", undefined, ui("statusLabel"));
  const select = el("select", "task-select");
  select.setAttribute("aria-label", ui("statusLabel"));
  for (const status of STATUSES) {
    const opt = el("option", undefined, ui(STATUS_KEY[status]));
    opt.value = status;
    select.append(opt);
  }
  select.value = task.status;
  select.addEventListener("change", () => o.actions.setStatus(select.value as TaskView["status"]));
  ctl.append(label, select);
  box.append(ctl);

  const subs = o.subs ?? [];
  if (subs.length > 0) {
    const list = el("div", "task-subs");
    list.append(el("div", "task-subs-h", ui("subTasks")));
    for (const sub of subs) {
      const row = el("label", `task-sub${sub.status === "done" ? " is-done" : ""}`);
      const cb = el("input") as HTMLInputElement;
      cb.type = "checkbox";
      cb.checked = sub.status === "done";
      cb.addEventListener("change", () => o.actions.setSubDone(sub.id, cb.checked));
      const text = el("span", undefined, cleanText(sub.title, 200));
      text.dir = "auto";
      row.append(cb, text);
      list.append(row);
    }
    box.append(list);
  }

  const acts = el("div", "task-acts");
  if ((o.members ?? []).length > 0) {
    const assign = el("select", "task-select task-assign");
    assign.setAttribute("aria-label", ui("assignEllipsis"));
    const head = el("option", undefined, ui("assignEllipsis"));
    head.value = "";
    head.disabled = true;
    head.selected = true;
    assign.append(head);
    for (const login of new Set(o.members ?? [])) {
      const opt = el(
        "option",
        undefined,
        lc(login) === o.self ? `${at(login)} (${ui("you")})` : at(login),
      );
      opt.value = login;
      assign.append(opt);
    }
    if (task.assignee !== undefined) {
      const none = el("option", undefined, ui("nobody"));
      none.value = "\u0000";
      assign.append(none);
    }
    assign.addEventListener("change", () =>
      o.actions.assign(assign.value === "\u0000" ? null : assign.value),
    );
    acts.append(assign);
  }
  if (owner && task.assignee !== undefined && lc(task.assignee) !== o.self) {
    const login = task.assignee;
    const make = el("button", "pr-btn", ui("makeLoginOwner", login));
    make.type = "button";
    make.addEventListener("click", () => o.actions.makeOwner(login));
    acts.append(make);
  }
  if (owner) {
    const stop = el("button", "pr-btn task-danger", ui("stopSharing"));
    stop.type = "button";
    stop.addEventListener("click", () => {
      const sure = el("button", "pr-btn task-danger", ui("stopSharing"));
      sure.type = "button";
      sure.addEventListener("click", () => o.actions.unshare());
      const cancel = el("button", "pr-btn", MESSAGES.peopleUi(PRIMARY_LANGUAGE).cancel);
      cancel.type = "button";
      cancel.addEventListener("click", () => stopBox.replaceChildren(stop));
      stopBox.replaceChildren(el("span", "task-confirm", ui("confirmStop")), sure, cancel);
    });
    const stopBox = el("span", "task-stop");
    stopBox.append(stop);
    acts.append(stopBox);
  }
  if (task.pointId !== undefined) {
    const id = task.pointId;
    const open = el("button", "pr-btn", `${ui("openInTodos")} ↗`);
    open.type = "button";
    open.addEventListener("click", () => o.actions.openInTodos(id));
    acts.append(open);
  }
  box.append(acts);
  return box;
}

/** A routine change as a dim timeline row (a loud one, one that concerns me, is highlighted). */
export function taskLineRow(text: string, quiet: boolean, when: number): HTMLElement {
  const row = el("div", `task-line${quiet ? "" : " is-loud"}`);
  row.append(el("span", "task-dot"));
  const t = el("span", "task-line-text");
  t.dir = "auto";
  t.textContent = cleanText(text, 300);
  row.append(t, el("span", "task-line-when mono", clock(when)));
  return row;
}
