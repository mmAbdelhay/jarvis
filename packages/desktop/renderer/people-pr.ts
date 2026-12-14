// PR review threads in the chat (design/collab/beta2/chat-round.html, screens 2 and 3): the
// status pill on a tracked thread's first message, the chip a marker reply shows, the offer to
// track, and the header card at the top of the thread panel. All of it only draws what the core
// derived (status, turn, round, timeline); the buttons post marker replies through the api.
import type { PrManualState } from "@jarvis/core";
import type { PrView } from "../src/core/collab-prs.js";
import { cleanText } from "./collab-text.js";
import { bdi } from "./collab-ui.js";
import { T, at, clock, el } from "./people-shared.js";

export type PrActions = {
  track(on: boolean): void;
  /** Posts a manual state; `onGithub` also submits it on GitHub (approve / request changes). */
  setState(state: PrManualState, onGithub: boolean): void;
  open(url: string): void;
};

/** The "Also on GitHub" tick survives the header being redrawn; it starts off. */
/** The "Also on GitHub" tick per PR: off by default, and off again after each action. */
const alsoOnGithub = new Set<string>();

const isDone = (pr: PrView): boolean => pr.status === "merged" || pr.status === "closed";

/** Whether this thread is tracked (polled, shown with status). */
export const isTracked = (pr: PrView | undefined): pr is PrView => pr?.mode === "tracking";

/** "● Changes requested" · "Your turn · re-review" · "Round 2". */
export function prPill(pr: PrView): HTMLElement {
  const line = el("div", "pr-line");
  const status = pr.status ?? "waiting-review";
  line.append(el("span", `pr-status pr-status--${status}`, `● ${T().prStatus(status)}`));
  const turn = pr.turn ?? "none";
  if (turn !== "none" || isDone(pr)) {
    line.append(el("span", `pr-turn pr-turn--${turn}`, T().prTurn(turn, status)));
  }
  line.append(el("span", "pr-round mono", T().prRound(pr.round ?? 1)));
  return line;
}

/** The chip a marker reply shows instead of its text. */
export function prMarkerChip(kind: string): HTMLElement {
  return el("div", `pr-marker pr-marker--${kind}`, `● ${T().prMarker(kind)}`);
}

/** "Track as PR review" under my own lone PR link, and "@x tracks this PR review: Track / Not
 *  now" under an announcement. */
export function prOffer(pr: PrView, mine: boolean, actions: PrActions): HTMLElement | undefined {
  if (pr.mode === "offered") {
    const box = el("div", "pr-offer");
    const who = el("span", "pr-offer-text");
    who.append(bdi(at(pr.offeredBy ?? "")), " ", T().prOffer("").trim());
    box.append(
      who,
      btn(T().prOfferTrack, () => actions.track(true), true),
    );
    box.append(btn(T().prOfferNotNow, () => actions.track(false)));
    return box;
  }
  if ((pr.mode === "none" || pr.mode === "stopped") && mine) {
    const box = el("div", "pr-offer");
    box.append(btn(T().prTrack, () => actions.track(true), true));
    return box;
  }
  return undefined;
}

function btn(label: string, run: () => void, primary = false): HTMLButtonElement {
  const b = el("button", `pr-btn${primary ? " is-primary" : ""}`, label);
  b.type = "button";
  b.addEventListener("click", run);
  return b;
}

const DOT: Record<string, string> = {
  asked: "warn",
  "changes-requested": "bad",
  approved: "good",
  fixed: "accent",
  pushed: "accent",
  merged: "ooo",
  closed: "muted",
};

/** The card at the top of a PR thread's panel: status, title, turn, buttons and the timeline. */
export function prHeader(
  pr: PrView,
  o: { rootText: string; self: string | undefined; actions: PrActions },
): HTMLElement {
  const box = el("div", "pr-head");
  const first = el("div", "pr-head-r1");
  first.append(el("span", "pr-ref mono", `${pr.repo} #${pr.number}`), el("span", "pr-sp"));
  if (pr.mode === "tracking") {
    const status = pr.status ?? "waiting-review";
    first.append(el("span", `pr-status pr-status--${status}`, `● ${T().prStatus(status)}`));
  }
  const title = el("div", "pr-head-title");
  title.dir = "auto";
  title.textContent = pr.title ?? (cleanText(o.rootText, 120) || `${pr.repo} #${pr.number}`);
  box.append(first, title);
  if (pr.mode !== "tracking") {
    const offer = prOffer(pr, false, o.actions);
    if (offer !== undefined) box.append(offer);
    return box;
  }
  const status = pr.status ?? "waiting-review";
  const turn = pr.turn ?? "none";
  const meta = el("div", "pr-head-meta");
  if (turn !== "none" || isDone(pr)) {
    meta.append(el("span", `pr-turn pr-turn--${turn}`, T().prTurn(turn, status)));
  }
  const checked = pr.checkedAt === undefined ? "" : ` · ${T().prChecked(clock(pr.checkedAt))}`;
  meta.append(el("span", "pr-round mono", `${T().prRound(pr.round ?? 1)}${checked}`));
  box.append(meta);
  if (pr.github === "unavailable") box.append(el("div", "pr-note", T().prGhUnavailable));

  const alsoGh = el("input") as HTMLInputElement;
  alsoGh.type = "checkbox";
  alsoGh.checked = alsoOnGithub.has(pr.url);
  alsoGh.addEventListener("change", () => {
    if (alsoGh.checked) alsoOnGithub.add(pr.url);
    else alsoOnGithub.delete(pr.url);
  });
  const submit = (state: "approved" | "changes-requested"): void => {
    const also = alsoGh.checked;
    alsoOnGithub.delete(pr.url);
    alsoGh.checked = false;
    o.actions.setState(state, also);
  };
  const alsoLabel = el("label", "pr-also");
  alsoLabel.append(alsoGh, T().prAlsoGh);
  const acts = el("div", "pr-acts");
  const author = (pr.author ?? "").toLowerCase();
  const iAmAuthor = o.self !== undefined && author === o.self.toLowerCase();
  // Everyone may post any of the three (without gh the "author" is only a guess: whoever
  // shared the link); the one most likely theirs is the primary button.
  if (!isDone(pr)) {
    acts.append(
      btn(T().prApprove, () => submit("approved"), !iAmAuthor),
      btn(T().prRequestChanges, () => submit("changes-requested")),
      btn(T().prFixed, () => o.actions.setState("fixed", false), iAmAuthor),
    );
  }
  acts.append(btn(`${T().prOpenGh} ↗`, () => o.actions.open(pr.url)));
  const more = btn("⋯", () => {
    menu.hidden = !menu.hidden;
  });
  more.setAttribute("aria-label", T().prMore);
  more.setAttribute("aria-haspopup", "menu");
  const menu = el("div", "pr-menu");
  menu.hidden = true;
  menu.setAttribute("role", "menu");
  const item = (label: string, run: () => void): void => {
    const b = el("button", "pr-menu-item", label);
    b.type = "button";
    b.setAttribute("role", "menuitem");
    b.addEventListener("click", () => {
      menu.hidden = true;
      run();
    });
    menu.append(b);
  };
  if (!isDone(pr)) {
    item(T().prMarkMerged, () => o.actions.setState("merged", false));
    item(T().prMarkClosed, () => o.actions.setState("closed", false));
  }
  item(T().prStop, () => o.actions.track(false));
  acts.append(more);
  box.append(acts);
  if (!isDone(pr)) box.append(alsoLabel);
  box.append(menu);
  const events = pr.events ?? [];
  if (events.length > 0) {
    const tl = el("div", "pr-timeline");
    for (const e of events) {
      const row = el("div", "pr-ev");
      row.append(el("span", `pr-dot pr-dot--${DOT[e.kind] ?? "muted"}`));
      const text = el("span", "pr-ev-text");
      text.append(T().prEvent(e.kind, e.by === undefined ? "" : at(e.by), e.comments));
      row.append(text, el("span", "pr-ev-when mono", clock(e.at)));
      tl.append(row);
    }
    box.append(tl);
  }
  return box;
}
