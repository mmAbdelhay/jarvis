// The Threads view (design/collab/beta2/chat-round.html, screen 2): every thread I started,
// replied in or was mentioned in, across all conversations, newest activity first. It takes the
// middle column (like the Calls page) while a "Threads" row in the People list is chosen.
//
// Filters live in THREAD_FILTERS. "PR reviews" shows once a thread tracks a pull request; with it
// chosen, "Waiting on me" / "Waiting on them" / "Done" narrow the list by whose turn it is.
import type { ThreadView } from "../src/core/collab-chat.js";
import type { TaskView } from "../src/core/collab-tasks.js";
import { MESSAGES, PRIMARY_LANGUAGE, type TaskUiKey } from "../src/messages.js";
import { hideMarkerLines } from "./chat-markup.js";
import { cleanText } from "./collab-text.js";
import { isTracked, prPill } from "./people-pr.js";
import { taskCard } from "./people-task.js";
import { avatar, badge, bdi } from "./collab-ui.js";
import { type Ctx, T, at, clock, convLabel, dayLabel, el, isSelf } from "./people-shared.js";

export type ThreadFilter = {
  id: string;
  label(): string;
  match(t: ThreadView): boolean;
  /** False hides the chip (nothing to show yet). */
  available(items: readonly ThreadView[]): boolean;
};

const tracked = (t: ThreadView): boolean => isTracked(t.pr);
const done = (t: ThreadView): boolean => t.pr?.status === "merged" || t.pr?.status === "closed";

/** The PR narrowing chips, shown while "PR reviews" is chosen. */
export const PR_FILTERS: ThreadFilter[] = [
  {
    id: "pr-me",
    label: () => T().threadsWaitMe,
    match: (t) => tracked(t) && !done(t) && t.pr?.turn === "me",
    available: () => true,
  },
  {
    id: "pr-them",
    label: () => T().threadsWaitThem,
    match: (t) => tracked(t) && !done(t) && t.pr?.turn === "them",
    available: () => true,
  },
  {
    id: "pr-done",
    label: () => T().threadsDone,
    match: (t) => tracked(t) && done(t),
    available: () => true,
  },
];

/** The shared-task narrowing chips (same turn rules as the core's chat:taskThreads filter). */
export const TASK_FILTERS: {
  id: string;
  key: TaskUiKey;
  match(t: TaskView): boolean;
}[] = [
  { id: "task-me", key: "waitingOnMe", match: (t) => t.waiting === "me" },
  { id: "task-them", key: "waitingOnThem", match: (t) => t.waiting === "them" },
  { id: "task-done", key: "done", match: (t) => t.status === "done" || t.state === "unshared" },
];
const taskText = (key: TaskUiKey): string => MESSAGES.taskUi(key, PRIMARY_LANGUAGE);

export const THREAD_FILTERS: ThreadFilter[] = [
  { id: "all", label: () => T().threadsAll, match: () => true, available: () => true },
  {
    id: "unread",
    label: () => T().threadsUnread,
    match: (t) => t.unread > 0,
    available: () => true,
  },
  {
    id: "pr",
    label: () => T().threadsPr,
    match: tracked,
    available: (items) => items.some(tracked),
  },
];

export type PeopleThreads = {
  el: HTMLElement;
  render(): void;
  /** Reads the list again (the view is open, or a push says a thread changed). */
  refresh(): Promise<void>;
};

export function createThreadsView(ctx: Ctx): PeopleThreads {
  const { s } = ctx;
  const root = el("section", "people-main people-threads");
  root.hidden = true;
  const head = el("div", "thr-head");
  const chips = el("div", "thr-chips");
  const list = el("div", "thr-list");
  root.append(head, chips, list);
  let items: ThreadView[] = [];
  let tasks: TaskView[] = [];
  let filter = "all";
  let loaded = false;
  let gen = 0;

  const when = (ms: number): string =>
    new Date(ms).toDateString() === new Date().toDateString() ? clock(ms) : dayLabel(ms);

  const who = (login: string): string => (isSelf(s, login) ? T().threadsYou : at(login));

  const card = (t: ThreadView): HTMLElement => {
    const b = el("button", `thr-card${t.unread > 0 ? " is-unread" : ""}`);
    b.type = "button";
    b.dataset["root"] = t.root;
    b.setAttribute("aria-label", `${T().threadsOpen}: ${cleanText(hideMarkerLines(t.text), 80)}`);
    b.append(avatar(t.last?.from ?? t.from, { size: "md" }));
    const body = el("span", "thr-body");
    const top = el("span", "thr-top");
    const name = el("b", undefined);
    name.append(bdi(who(t.from)));
    const where = el("span", undefined);
    where.append(T().threadsIn(""), bdi(convLabel(s, t.conv)));
    top.append(name, where);
    const pr = isTracked(t.pr) ? t.pr : undefined;
    if (pr !== undefined) top.append(el("span", "pr-ref mono", `${pr.repo} #${pr.number}`));
    const title = el("span", "thr-title");
    title.dir = "auto";
    title.textContent =
      (pr?.title !== undefined ? cleanText(pr.title, 160) : "") ||
      cleanText(hideMarkerLines(t.text), 160) ||
      (t.text.trim() === "" ? T().deleted : "");
    body.append(top, title);
    if (t.last !== undefined) {
      const last = el("span", "thr-last");
      last.dir = "auto";
      last.append(bdi(who(t.last.from)), `: ${cleanText(hideMarkerLines(t.last.text), 160)}`);
      body.append(last);
    }
    const foot = el("span", "thr-foot");
    if (pr !== undefined) {
      const line = prPill(pr);
      line.classList.add("pr-line--card");
      foot.append(line);
    } else foot.append(el("span", undefined, T().replies(t.replies)));
    if (t.unread > 0) {
      const pill = badge(t.unread);
      pill.classList.add("people-unread");
      pill.setAttribute("aria-label", T().threadUnreadAria(t.unread));
      foot.append(pill);
    }
    foot.append(el("span", "thr-when", when(t.lastReplyAt)));
    body.append(foot);
    b.append(body);
    if (pr !== undefined && done(t)) b.classList.add("is-done");
    b.addEventListener("click", () => ctx.openThread(t.conv, t.root));
    return b;
  };

  const taskRow = (t: TaskView): HTMLElement => {
    const b = el("button", "thr-card thr-card--task");
    b.type = "button";
    b.dataset["root"] = t.root;
    b.dataset["task"] = t.taskId;
    b.setAttribute("aria-label", `${T().threadsOpen}: ${cleanText(t.title, 80)}`);
    const body = el("span", "thr-body");
    const where = el("span", "thr-top");
    where.append(T().threadsIn(""), bdi(convLabel(s, t.conv)));
    const self = s.status?.state === "signed-in" ? s.status.login.toLowerCase() : undefined;
    body.append(where, taskCard(t, { self }));
    b.append(body);
    b.addEventListener("click", () => ctx.openThread(t.conv, t.root));
    return b;
  };

  const render = (): void => {
    const shown = THREAD_FILTERS.filter((f) => f.available(items));
    const inPr = filter === "pr" || filter.startsWith("pr-");
    const inTasks = filter === "tasks" || filter.startsWith("task-");
    if (
      inTasks ? tasks.length === 0 : !shown.some((f) => f.id === filter || (inPr && f.id === "pr"))
    )
      filter = "all";
    const unread = items.filter((t) => t.unread > 0);
    head.replaceChildren(el("div", "thr-heading", T().threadsTitle), el("span", "thr-sp"));
    const markAll = el("button", "thr-mark", T().threadsMarkAll);
    markAll.type = "button";
    markAll.disabled = unread.length === 0;
    markAll.addEventListener("click", () => {
      // One call, so one refresh (not one per thread).
      void ctx.api.chatMarkThreadsRead({}).then(
        () => refresh(),
        () => refresh(),
      );
    });
    head.append(markAll);
    const chipOf = (
      f: { id: string; label(): string },
      count: number,
      on: boolean,
      onClick: () => void,
    ): HTMLElement => {
      const chip = el("button", `thr-chip${on ? " is-on" : ""}`);
      chip.type = "button";
      chip.dataset["filter"] = f.id;
      chip.setAttribute("aria-pressed", String(on));
      chip.append(f.label(), " ", el("span", "thr-count mono", String(count)));
      chip.addEventListener("click", onClick);
      return chip;
    };
    const chipFor = (f: ThreadFilter, on: boolean, onClick: () => void): HTMLElement =>
      chipOf(f, items.filter(f.match).length, on, onClick);
    const taskNarrow = (inTasks ? TASK_FILTERS : []).map((f) =>
      chipOf(
        { id: f.id, label: () => taskText(f.key) },
        tasks.filter(f.match).length,
        f.id === filter,
        () => {
          // The chosen narrowing again goes back to every task.
          filter = f.id === filter ? "tasks" : f.id;
          render();
        },
      ),
    );
    const family = (f: ThreadFilter): boolean => f.id === filter || (f.id === "pr" && inPr);
    const narrow = inTasks
      ? [el("span", "thr-sp"), ...taskNarrow]
      : inPr
        ? [
            el("span", "thr-sp"),
            ...PR_FILTERS.map((f) =>
              chipFor(f, f.id === filter, () => {
                // The chosen narrowing again goes back to every PR review.
                filter = f.id === filter ? "pr" : f.id;
                render();
              }),
            ),
          ]
        : [];
    chips.replaceChildren(
      ...shown.map((f) =>
        chipFor(f, family(f), () => {
          filter = f.id;
          render();
        }),
      ),
      ...(tasks.length === 0
        ? []
        : [
            chipOf({ id: "tasks", label: () => taskText("tasks") }, tasks.length, inTasks, () => {
              filter = "tasks";
              render();
            }),
          ]),
      ...narrow,
    );
    if (inTasks) {
      const active = TASK_FILTERS.find((f) => f.id === filter);
      const rows = tasks.filter((t) => active?.match(t) ?? true);
      list.replaceChildren(
        ...(rows.length > 0
          ? rows.map(taskRow)
          : loaded
            ? [el("div", "people-note", taskText("noTasks"))]
            : []),
      );
      return;
    }
    const active =
      [...THREAD_FILTERS, ...PR_FILTERS].find((f) => f.id === filter) ?? THREAD_FILTERS[0];
    const rows = items.filter((t) => active?.match(t) ?? true);
    list.replaceChildren(
      ...(rows.length > 0
        ? rows.map(card)
        : loaded
          ? [
              el(
                "div",
                "people-note",
                inPr
                  ? T().threadsNoPr
                  : filter === "unread"
                    ? T().threadsNoUnread
                    : T().threadsEmpty,
              ),
            ]
          : []),
    );
  };

  async function refresh(): Promise<void> {
    const mine = ++gen;
    try {
      const next = await ctx.api.chatThreads({ limit: 200 });
      if (mine !== gen) return;
      items = next;
      loaded = true;
      // The shared tasks ride along; without them the Tasks chip simply stays away.
      tasks = await ctx.api.chatTaskThreads({ limit: 200 }).catch(() => tasks);
    } catch {
      // Keep what is shown; the next push retries.
    }
    if (mine === gen && s.threadsOpen) render();
  }

  return { el: root, render, refresh };
}
