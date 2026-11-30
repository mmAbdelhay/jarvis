// The Inbox (design/collab/Inbox.dc.html): a modal sheet over the current view listing everything
// waiting on this person (connect requests, proposed edits, messages to the agent, co-edit
// invitations, missed calls) with a diff review pane for the selected edit. Mounted ONCE: the on*
// pushes cannot be unsubscribed, so state is kept here and the sheet re-renders only while open.
//
// Everything a contact sent (logins, names, titles, message text, paths) is untrusted:
// textContent only, logins in <bdi>. The board's "Room join" item and Rooms chip have no backend
// and are left out.
import type { CollabUpdate } from "../src/core/collab-service.js";
import type { WorkCard } from "../src/core/collab-work.js";
import type { RendererApi } from "../src/ipc.js";
import { MESSAGES, PRIMARY_LANGUAGE } from "../src/messages.js";
import { cleanText } from "./chat-panel.js";
import { icon } from "./collab-icons.js";
import { createModal, rebuildKeepFocus } from "./collab-modal.js";
import { avatar, bdi } from "./collab-ui.js";
import { inboxCount, nextInvitationExpiry } from "./inbox-count.js";
import {
  FILTERS,
  type Filter,
  type InboxSourceData,
  type Item,
  buildItems,
  chipCounts,
  matches,
} from "./inbox-items.js";
import { type ActResult, createReview } from "./inbox-review.js";
import { btn, clock, el, pathBdi } from "./people-shared.js";
import { REASONS } from "./work-panel.js";
import { hostPlatform, keyLabel, matchChord } from "./keys.js";

export type InboxApi = Pick<
  RendererApi,
  | "collabRequests"
  | "collabApprove"
  | "collabDecline"
  | "workCards"
  | "workBody"
  | "workApprove"
  | "workReject"
  | "coeditStatus"
  | "coeditJoin"
  | "callStatus"
  | "onCollab"
  | "onWork"
  | "onCoedit"
  | "onCall"
>;

export type Inbox = {
  open(): void;
  close(): void;
  toggle(): void;
  isOpen(): boolean;
};

const T = () => MESSAGES.inboxUi(PRIMARY_LANGUAGE);

const reasonText = (reason: string | undefined): string => {
  const key = reason ?? "";
  const ar = MESSAGES.peopleUi(PRIMARY_LANGUAGE).reasons[key];
  return ar ?? REASONS[key] ?? T().failed;
};

export function mountInbox(api: InboxApi): Inbox {
  let data: InboxSourceData = { requests: [], cards: [], invitations: [], history: [] };
  let filter: Filter = "all";
  let selected: string | undefined;
  let error: string | undefined;
  let lastShape = "";
  let expiryTimer: ReturnType<typeof setTimeout> | undefined;
  const busy = new Set<string>();
  /** Message text of agent cards, fetched once per card. */
  const texts = new Map<string, string | undefined>();
  const fetching = new Set<string>();
  /** The session picked on an agent card with more than one. */
  const picked = new Map<string, string>();

  const sheet = el("div", "inbox-sheet");
  sheet.hidden = true;
  const panel = el("div", "inbox-panel");
  sheet.append(panel);
  const aside = el("aside", "inbox-aside");
  const main = el("main", "inbox-main");
  panel.append(aside, main);
  document.body.append(sheet);
  panel.setAttribute("aria-label", T().title);

  const bell = (): HTMLElement | null => document.getElementById("inbox-button");

  const modal = createModal({
    host: sheet,
    dialog: panel,
    hostKey: "inbox",
    onClose: () => {
      bell()?.setAttribute("aria-pressed", "false");
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("click", onNavClick, true);
      clearTimeout(expiryTimer);
    },
    fallbackFocus: () => bell(),
  });

  const act = async (
    id: string,
    call: () => Promise<ActResult>,
    quiet: readonly string[] = [],
  ): Promise<ActResult> => {
    if (busy.has(id)) return { ok: false, reason: "busy" };
    busy.add(id);
    error = undefined;
    render();
    try {
      const result = await call();
      if (!result.ok && !quiet.includes(result.reason ?? "")) error = reasonText(result.reason);
      return result;
    } catch {
      error = T().failed;
      return { ok: false, reason: "failed" };
    } finally {
      busy.delete(id);
      void load();
      render(true);
    }
  };

  const review = createReview(api, {
    act,
    isBusy: (id) => busy.has(id),
    changed: () => render(true),
  });

  // --- data -----------------------------------------------------------------------------------
  const keep = <V>(p: Promise<V>, apply: (v: V) => void): Promise<void> =>
    p.then(apply, () => undefined);
  async function load(): Promise<void> {
    await Promise.all([
      keep(api.collabRequests(), (v) => {
        data = { ...data, requests: v };
      }),
      keep(api.workCards(), (v) => {
        data = { ...data, cards: v.cards };
      }),
      keep(api.coeditStatus(), (v) => {
        data = { ...data, invitations: v.invitations };
      }),
      keep(api.callStatus(), (v) => {
        data = { ...data, history: v.history };
      }),
    ]);
    render();
  }

  api.onCollab((update: CollabUpdate) => {
    if (!("requests" in update)) return;
    data = { ...data, requests: update.requests };
    render();
  });
  api.onWork((snapshot) => {
    data = { ...data, cards: snapshot.cards };
    render();
  });
  api.onCoedit((s) => {
    data = { ...data, invitations: s.invitations };
    render();
  });
  api.onCall((event) => {
    if (event.type !== "ended" && event.type !== "history") return;
    void keep(api.callStatus(), (v) => {
      data = { ...data, history: v.history };
      render();
    });
  });
  void load();

  // --- rows -----------------------------------------------------------------------------------
  const agentText = (card: WorkCard): string | undefined => {
    if (!texts.has(card.id) && !fetching.has(card.id)) {
      fetching.add(card.id);
      api
        .workBody({ id: card.id })
        .then((b) => texts.set(card.id, b?.text))
        .catch(() => texts.set(card.id, undefined))
        .finally(() => {
          fetching.delete(card.id);
          render(true);
        });
    }
    return texts.get(card.id);
  };

  const row = (item: Item, now: number): HTMLElement => {
    const t = T();
    const box = el("div", `inbox-item${item.key === selected ? " inbox-item--sel" : ""}`);
    box.dataset["k"] = `item:${item.key}`;
    box.tabIndex = 0;
    box.setAttribute("role", "listitem");
    if (item.key === selected) box.setAttribute("aria-current", "true");
    box.addEventListener("click", () => {
      selected = item.key;
      render(true);
    });
    box.addEventListener("keydown", (event) => {
      if ((event.key === "Enter" || event.key === " ") && event.target === box) {
        event.preventDefault();
        selected = item.key;
        render(true);
      }
    });
    const text = el("div", "inbox-item-text");
    const kind = el("div", "inbox-kind");
    const sub = el("div", "inbox-sub");
    const actions = el("div", "inbox-actions");
    const login = (l: string): HTMLElement => bdi(`@${cleanText(l, 39)}`);
    const run = (id: string, call: () => Promise<ActResult>): void => void act(id, call);
    const disabled = (id: string): boolean => busy.has(id);
    const stop = (b: HTMLButtonElement): HTMLButtonElement => {
      b.addEventListener("click", (e) => e.stopPropagation());
      b.disabled = disabled(item.key);
      return b;
    };

    switch (item.kind) {
      case "edit": {
        const c = item.card;
        const sens = (c.sensitive?.length ?? 0) > 0;
        kind.textContent = sens ? `${t.proposedEdit} · ${t.sensitiveTag}` : t.proposedEdit;
        if (sens) kind.classList.add("inbox-kind--warn");
        text.append(kind, el("div", "inbox-title", cleanText(c.title ?? "", 200)));
        sub.append(login(c.login), " · ", pathBdi(c.projectName, 80));
        const n = c.paths?.length ?? 0;
        if (n > 0) sub.append(` · ${t.files(n)}`);
        sub.append(" · ", Object.assign(el("span", "mono"), { textContent: clock(c.at) }));
        text.append(sub);
        box.append(avatar(c.login), text);
        break;
      }
      case "connect": {
        const r = item.req;
        kind.textContent = t.connectRequest;
        const title = el("div", "inbox-title");
        title.append(login(r.displayLogin), t.wantsToConnect);
        text.append(kind, title, el("div", "inbox-verified", t.verified));
        actions.append(
          stop(
            btn(
              t.approve,
              () =>
                run(item.key, () =>
                  api.collabApprove({ login: r.login }).then(() => ({ ok: true })),
                ),
              "people-btn inbox-btn-good",
            ),
          ),
          stop(
            btn(t.decline, () =>
              run(item.key, () => api.collabDecline({ login: r.login }).then(() => ({ ok: true }))),
            ),
          ),
        );
        text.append(actions);
        box.append(avatar(r.login, r.name === undefined ? {} : { name: r.name }), text);
        break;
      }
      case "agent": {
        const c = item.card;
        kind.textContent = t.agentMessage;
        const q = el("div", "inbox-quote", cleanText(agentText(c) ?? "", 400));
        q.dir = "auto";
        text.append(kind, q);
        sub.append(login(c.login), " · ", pathBdi(c.projectName, 80));
        text.append(sub);
        if (c.guardBlocked === true) {
          text.append(el("div", "inbox-note inbox-note--warn", t.guardBlocked));
        }
        const targets = c.targets ?? [];
        let sessionSel: HTMLSelectElement | undefined;
        if (targets.length > 1) {
          sessionSel = el("select", "collab-control inbox-select");
          for (const tg of targets) {
            const o = el("option", undefined, cleanText(tg.label, 80));
            o.value = tg.id;
            sessionSel.append(o);
          }
          sessionSel.value = picked.get(c.id) ?? targets[0]?.id ?? "";
          sessionSel.addEventListener("click", (e) => e.stopPropagation());
          sessionSel.addEventListener("change", () => picked.set(c.id, sessionSel?.value ?? ""));
          text.append(sessionSel);
        }
        actions.append(
          stop(
            btn(
              t.letAgentAnswer,
              () => {
                const sessionId = sessionSel?.value ?? targets[0]?.id;
                run(item.key, () =>
                  api.workApprove(
                    sessionId === undefined || sessionId === ""
                      ? { id: c.id }
                      : { id: c.id, sessionId },
                  ),
                );
              },
              "people-btn inbox-btn-good",
            ),
          ),
          stop(btn(t.decline, () => run(item.key, () => api.workReject({ id: c.id })))),
        );
        text.append(actions);
        box.append(avatar(c.login), text);
        break;
      }
      case "notice": {
        const c = item.card;
        kind.textContent = t.refused;
        kind.classList.add("inbox-kind--bad");
        text.append(kind, el("div", "inbox-title", t.refusedTitle(cleanText(c.title ?? "", 120))));
        text.append(
          el(
            "div",
            "inbox-sub",
            item.reason === "git-dir" ? t.refusedGit : reasonText(item.reason),
          ),
        );
        box.classList.add("inbox-item--dim");
        box.append(avatar(c.login), text);
        break;
      }
      case "coedit": {
        const inv = item.inv;
        kind.textContent = t.coedit;
        const title = el("div", "inbox-title");
        title.append(login(inv.owner), t.invitedYou);
        sub.append(pathBdi(inv.projectKey, 80), ` · ${t.files(inv.files.length)}`);
        text.append(kind, title, sub);
        actions.append(
          stop(
            btn(
              t.join,
              () =>
                run(item.key, async () => {
                  const r = await api.coeditJoin({ sid: inv.sid });
                  if (r.ok) return r;
                  const joinReasons = t.joinReasons;
                  error = joinReasons[r.reason] ?? t.joinFailed;
                  return { ok: true };
                }),
              "people-btn inbox-btn-good",
            ),
          ),
        );
        text.append(actions);
        box.append(avatar(inv.owner), text);
        break;
      }
      case "call": {
        const r = item.row;
        kind.textContent =
          r.outcome === "declined" ? t.declinedCall : t.missedCall(r.kind === "video");
        kind.classList.add("inbox-kind--bad");
        const title = el("div", "inbox-title");
        title.append(login(r.peer));
        sub.append(Object.assign(el("span", "mono"), { textContent: `${clock(r.startedAt)}` }));
        text.append(kind, title, sub);
        box.append(avatar(r.peer), text);
        break;
      }
    }
    void now;
    return box;
  };

  // --- frame ----------------------------------------------------------------------------------
  const visibleItems = (items: readonly Item[]): Item[] => items.filter((i) => matches(i, filter));

  function renderMain(items: readonly Item[]): HTMLElement[] {
    const t = T();
    const item = items.find((i) => i.key === selected);
    if (item === undefined) {
      return [el("div", "inbox-empty", items.length === 0 ? t.nothing : t.pickItem)];
    }
    if (item.kind === "edit") {
      const part = review.render(item.card);
      return [part.head, part.body, part.foot];
    }
    if (item.kind === "agent") {
      const head = el("div", "inbox-main-head");
      const text = el("div", "inbox-main-text");
      text.append(el("div", "inbox-main-title", t.agentMessage));
      const sub = el("div", "inbox-main-sub");
      sub.append(
        bdi(`@${cleanText(item.card.login, 39)}`),
        " · ",
        pathBdi(item.card.projectName, 80),
      );
      text.append(sub);
      head.append(avatar(item.card.login), text);
      const body = el("div", "inbox-main-body");
      const pre = el("pre", "inbox-message", agentText(item.card) ?? "");
      pre.dir = "auto";
      body.append(pre);
      return [head, body];
    }
    return [el("div", "inbox-empty", t.noDetail)];
  }

  function render(force = false): void {
    if (!modal.isOpen()) return;
    const now = Date.now();
    const shape = JSON.stringify([data, filter, selected, error, [...busy]]);
    if (!force && shape === lastShape) return;
    lastShape = shape;
    const t = T();
    const all = buildItems(data, now);
    review.prune(new Set(data.cards.map((c) => c.id)));
    const items = visibleItems(all);
    if (!items.some((i) => i.key === selected)) selected = items[0]?.key;

    const counts = chipCounts(data, all, now);
    const waiting = inboxCount(data, now);
    const head = el("div", "inbox-head");
    const h = el("h1", "inbox-title-h", t.title);
    head.append(
      h,
      el("span", "inbox-muted", t.waiting(waiting)),
      el("span", "inbox-grow"),
      el("span", "mono inbox-dim", keyLabel("inbox", hostPlatform())),
    );
    const close = el("button", "people-ibtn inbox-x");
    close.type = "button";
    close.dataset["k"] = "close";
    close.setAttribute("aria-label", t.close);
    close.append(icon("close", 16));
    close.addEventListener("click", () => modal.hide());
    head.append(close);

    const chips = el("div", "inbox-chips");
    chips.setAttribute("role", "group");
    chips.setAttribute("aria-label", t.filterAria);
    for (const f of FILTERS) {
      const chip = el("button", `inbox-chip${f === filter ? " inbox-chip--on" : ""}`);
      chip.type = "button";
      chip.dataset["k"] = `chip:${f}`;
      chip.setAttribute("aria-pressed", String(f === filter));
      chip.append(t.filters[f]);
      if (counts[f] > 0) chip.append(" ", el("span", "inbox-chip-n", String(counts[f])));
      chip.addEventListener("click", () => {
        filter = f;
        render(true);
      });
      chips.append(chip);
    }

    const list = el("div", "inbox-list");
    list.setAttribute("role", "list");
    if (items.length === 0) list.append(el("div", "inbox-empty", t.nothing));
    for (const item of items) list.append(row(item, now));
    const parts: HTMLElement[] = [head, chips];
    if (error !== undefined) {
      const err = el("div", "people-error", error);
      err.setAttribute("role", "alert");
      parts.push(err);
    }
    parts.push(list);
    const scroll = aside.querySelector(".inbox-list")?.scrollTop ?? 0;
    rebuildKeepFocus(aside, parts);
    const newList = aside.querySelector(".inbox-list");
    if (newList !== null) newList.scrollTop = scroll;
    rebuildKeepFocus(main, renderMain(items));

    // An invitation lapses with no push: look again when the next one does.
    clearTimeout(expiryTimer);
    const next = nextInvitationExpiry(data.invitations, now);
    if (next !== undefined) {
      expiryTimer = setTimeout(() => render(true), Math.min(next - now + 50, 2 ** 31 - 1));
    }
  }

  // --- keys -----------------------------------------------------------------------------------
  function onKey(event: KeyboardEvent): void {
    if (event.defaultPrevented || event.repeat) return;
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    const target = event.target;
    if (
      target instanceof HTMLElement &&
      (target.closest("input, textarea, select") !== null || target.isContentEditable)
    ) {
      return;
    }
    const key = event.key.toLowerCase();
    if (key === "j" || key === "k") {
      const items = visibleItems(buildItems(data, Date.now()));
      if (items.length === 0) return;
      const at = items.findIndex((i) => i.key === selected);
      const next = items[Math.min(items.length - 1, Math.max(0, at + (key === "j" ? 1 : -1)))];
      if (next === undefined) return;
      event.preventDefault();
      selected = next.key;
      render(true);
      aside.querySelector(".inbox-item--sel")?.scrollIntoView?.({ block: "nearest" });
    } else if (key === "a" || key === "r") {
      const b = main.querySelector<HTMLButtonElement>(
        key === "a" ? ".inbox-apply" : ".inbox-reject",
      );
      if (b === null || b.disabled) return;
      event.preventDefault();
      b.click();
    }
  }

  /** A top-bar tab click leaves the inbox; the bell itself toggles. */
  function onNavClick(event: MouseEvent): void {
    const target = event.target;
    if (target instanceof Element && target.closest(".nav-btn") !== null) modal.hide();
  }

  const inbox: Inbox = {
    open() {
      if (modal.isOpen()) return;
      lastShape = "";
      modal.show(null);
      bell()?.setAttribute("aria-pressed", "true");
      document.addEventListener("keydown", onKey);
      document.addEventListener("click", onNavClick, true);
      render(true);
      // Focus the selected row once the sheet has content.
      (
        aside.querySelector<HTMLElement>(".inbox-item--sel") ??
        aside.querySelector<HTMLElement>("[data-k]")
      )?.focus();
      void load();
    },
    close: () => modal.hide(),
    toggle() {
      if (modal.isOpen()) modal.hide();
      else inbox.open();
    },
    isOpen: () => modal.isOpen(),
  };
  return inbox;
}

/**
 * ⌘⇧A (Ctrl+Shift+A) opens or closes the inbox from anywhere. Capture phase, so a focused
 * terminal or editor never sees the keystroke.
 */
export function wireInboxChord(inbox: Inbox, platform: () => NodeJS.Platform): void {
  document.addEventListener(
    "keydown",
    (event) => {
      if (matchChord(event, platform()) !== "inbox") return;
      event.preventDefault();
      event.stopPropagation();
      inbox.toggle();
    },
    true,
  );
}
