// The agent's to-do list as one slim row at the top of the pane, in Chat and
// in Term alike: a bar, "done/total" and the item the agent is on. It shows
// only when the session has a to-do list (never a bar made up from nothing).
// The fill is the accent only while the agent works, the good colour once
// everything is done, and muted otherwise. The nodes are built once and only
// their text and width change, so the fill glides and the focus stays.
// The whole row is one button that opens the panel's To-do section.
import type { ChatTodo } from "@jarvis/platform";
import { el, fmt, type Translate } from "./dom.js";

export type ProgressState = "working" | "done" | "idle";

export type ProgressInfo = {
  done: number;
  total: number;
  /** The item marked in progress, when there is one. */
  current?: string;
};

/** The counts of a to-do list; undefined when there is no list to show. */
export function progressOf(todos: readonly ChatTodo[] | undefined): ProgressInfo | undefined {
  if (todos === undefined || todos.length === 0) return undefined;
  const done = todos.filter((todo) => todo.state === "done").length;
  const current = todos.find((todo) => todo.state === "active")?.text;
  return { done, total: todos.length, ...(current === undefined ? {} : { current }) };
}

/** All done wins over working: a finished list is finished, whatever the agent does next. */
export function stateOf(info: ProgressInfo, working: boolean): ProgressState {
  if (info.done >= info.total) return "done";
  return working ? "working" : "idle";
}

/** "Progress 5 of 8: Merge master": what the row says to a screen reader. */
export function labelOf(info: ProgressInfo, t: Translate): string {
  return info.current === undefined
    ? fmt(t("agentChatProgress"), { done: info.done, total: info.total })
    : fmt(t("agentChatProgressItem"), {
        done: info.done,
        total: info.total,
        item: info.current,
      });
}

export type Progress = {
  element: HTMLElement;
  /** The agent's list now; `working`: the agent is busy. */
  update(todos: readonly ChatTodo[] | undefined, working: boolean): void;
  /** Hides the row (no agent). */
  clear(): void;
};

export function createProgress(options: { t: Translate; open(): void }): Progress {
  const { t } = options;
  const element = el("div", "ac-progress");
  element.hidden = true;
  const track = el("div", "ac-progress__track");
  track.setAttribute("role", "progressbar");
  track.setAttribute("aria-valuemin", "0");
  const fill = el("div", "ac-progress__fill");
  track.append(fill);
  const button = el("button", "ac-progress__open");
  button.type = "button";
  const count = el("span", "ac-progress__count");
  count.dir = "ltr";
  const sep = el("span", "ac-progress__sep", "·");
  sep.setAttribute("aria-hidden", "true");
  const item = el("bdi", "ac-progress__item");
  button.append(count, sep, item);
  button.addEventListener("click", () => options.open());
  element.append(track, button);

  return {
    element,
    update(todos, working) {
      const info = progressOf(todos);
      if (info === undefined) {
        element.hidden = true;
        delete element.dataset["state"];
        return;
      }
      const state = stateOf(info, working);
      element.hidden = false;
      element.dataset["state"] = state;
      const percent = Math.round((info.done / info.total) * 100);
      fill.style.inlineSize = `${percent}%`;
      track.setAttribute("aria-valuemax", String(info.total));
      track.setAttribute("aria-valuenow", String(info.done));
      const spoken = fmt(t("agentChatProgress"), { done: info.done, total: info.total });
      track.setAttribute("aria-label", spoken);
      track.setAttribute("aria-valuetext", spoken);
      count.textContent = `${info.done}/${info.total}`;
      const text = info.current ?? (state === "done" ? t("agentChatProgressAllDone") : "");
      item.textContent = text;
      item.title = text;
      sep.hidden = text === "";
      const label = labelOf(info, t);
      button.setAttribute("aria-label", label);
      button.title = label;
    },
    clear() {
      element.hidden = true;
      delete element.dataset["state"];
    },
  };
}
