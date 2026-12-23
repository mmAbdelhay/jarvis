// The Terminal tab's Reviews dock and its PR link chip (Reviews, Task 12).
//
// The dock sits beside the Plan panel, one per tab, and shows the comments
// of whichever PR is linked to one of the tab's panes: what was already
// pasted into the session, what is still queued, and — when something is
// waiting — why. The chip sits in the linked pane's own chip row and is the
// way to change that link.
//
// Comment bodies, authors, paths and PR titles are other people's text:
// every one of them lands through textContent, never markup. There is no
// HTML-string assignment anywhere in this file.
import type { RendererApi } from "../src/ipc.js";
import { MESSAGES, PRIMARY_LANGUAGE } from "../src/messages.js";
import { detectLanguage } from "./format.js";
import { cleanText } from "./collab-text.js";
import { REVIEW_REPLY_MAX, type ReviewCommentCtx, renderThreadSections } from "./review-comment.js";
import { buildThreadModel } from "./review-thread-model.js";
import type { ReviewListItem, ReviewThread, ReviewWaitReason } from "../src/review-service.js";

export type ReviewsDockApi = Pick<
  RendererApi,
  | "reviewsList"
  | "reviewsThread"
  | "reviewsLink"
  | "reviewsPause"
  | "reviewsDeliverNow"
  | "reviewsReply"
  | "reviewsOpenOnGithub"
> &
  Partial<Pick<RendererApi, "plansOpenLink">>;

/** `owner/name#n` — the renderer may not value-import core's prKey. */
export function prKeyOf(item: Pick<ReviewListItem, "pr">): string {
  return `${item.pr.repo}#${item.pr.number}`;
}

/** Whether `paneKey` ("tab-1" or "tab-1:p2") is one of `tabId`'s panes. */
export function paneOfTab(paneKey: string, tabId: string): boolean {
  return paneKey === tabId || paneKey.startsWith(`${tabId}:`);
}

/** Every PR linked to any pane of `tabId`, in list order. */
export function linkedItemsFor(items: readonly ReviewListItem[], tabId: string): ReviewListItem[] {
  return items.filter((item) => item.link.kind === "linked" && paneOfTab(item.link.paneKey, tabId));
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) setText(node, text);
  return node;
}

/** Text and direction together, so an Arabic author, path or comment reads RTL. */
function setText(node: HTMLElement, raw: string): void {
  // SEC-3: titles, logins, paths and branches come from other people.
  const clean = cleanText(raw);
  const language = detectLanguage(clean);
  node.dir = language === "ar" ? "rtl" : "ltr";
  node.classList.toggle("arabic", language === "ar");
  node.textContent = clean;
}

// ------------------------------------------------------------------ dock

export type ReviewsDockDeps = {
  api: ReviewsDockApi;
  language?: "ar" | "en";
  /** After every open/close — the caller refits its terminals. */
  onToggle?: (open: boolean) => void;
  /** "Open in Reviews": the top-nav Reviews page, on this PR. */
  onOpenInReviews?: (prKey: string) => void;
};

export type ReviewsDock = {
  element: HTMLElement;
  isOpen(): boolean;
  open(): void;
  close(): void;
  toggle(): void;
  /** The PRs linked to the tab (none, one, or several to choose from); re-reads
   *  the shown PR's thread when open. */
  setItems(items: readonly ReviewListItem[]): Promise<void>;
  /** Re-reads the current PR's thread, if the dock is open. */
  refresh(): Promise<void>;
  dispose(): void;
};

export function createReviewsDock(deps: ReviewsDockDeps): ReviewsDock {
  const language = deps.language ?? PRIMARY_LANGUAGE;
  const root = el("aside", "reviews-dock");
  root.hidden = true;
  root.setAttribute("aria-label", MESSAGES.reviewsDockToggleText(language));

  let items: readonly ReviewListItem[] = [];
  /** The PR picked in the select, kept for the life of the tab's dock. */
  let chosen: string | undefined;
  const currentItem = (): ReviewListItem | undefined =>
    items.find((candidate) => prKeyOf(candidate) === chosen) ?? items[0];
  let item: ReviewListItem | undefined;
  const expandedBodies = new Set<string>();
  /** The inline reply box: under which comment, and where the reply goes. */
  let replyOpen: { commentId: string; target: string; author: string } | undefined;
  const drafts = new Map<string, string>();
  const sending = new Set<string>();
  let notice: string | undefined;
  let thread: ReviewThread | undefined;
  /** A Deliver-now refusal, shown until the next successful read. */
  let refusal: ReviewWaitReason | "failed" | undefined;
  let requestId = 0;
  let disposed = false;

  function setOpen(open: boolean): void {
    if (root.hidden === !open) return;
    root.hidden = !open;
    deps.onToggle?.(open);
    if (open) void refresh();
  }

  async function refresh(): Promise<void> {
    if (disposed) return;
    const current = item;
    if (current === undefined) {
      thread = undefined;
      render();
      return;
    }
    if (root.hidden) {
      render();
      return;
    }
    const id = ++requestId;
    let next: ReviewThread | undefined;
    try {
      next = await deps.api.reviewsThread(prKeyOf(current));
    } catch {
      next = undefined;
    }
    if (id !== requestId || disposed) return; // superseded
    thread = next;
    render();
  }

  async function deliverNow(prKey: string): Promise<void> {
    try {
      const outcome = await deps.api.reviewsDeliverNow(prKey);
      refusal = outcome.sent || outcome.wait === "nothing" ? undefined : outcome.wait;
    } catch {
      refusal = "failed";
    }
    await refresh();
  }

  async function sendReply(prKey: string, input: HTMLTextAreaElement): Promise<void> {
    const body = input.value.trim();
    if (body === "" || replyOpen === undefined) return;
    if (body.length > REVIEW_REPLY_MAX) {
      notice = MESSAGES.reviewsReplyTooLong(REVIEW_REPLY_MAX, language);
      render();
      return;
    }
    if (sending.has(prKey)) return;
    const target = replyOpen.target === "" ? undefined : replyOpen.target;
    sending.add(prKey);
    notice = undefined;
    render();
    let ok = true;
    try {
      await deps.api.reviewsReply(prKey, body, target);
      drafts.delete(prKey);
      replyOpen = undefined;
    } catch {
      ok = false;
      notice = MESSAGES.reviewsReplyFailed(language);
    } finally {
      sending.delete(prKey);
    }
    if (ok) await refresh();
    else render();
  }

  function composer(prKey: string, open: { author: string }): HTMLElement {
    const busy = sending.has(prKey);
    const form = el("form", "reviews-composer reviews-dock__composer");
    const label = el("span", "reviews-replying");
    label.append(el("span", "mono", MESSAGES.reviewsReplyingTo(open.author, language)));
    const cancel = el("button", "reviews-link", MESSAGES.reviewsCancel(language));
    cancel.type = "button";
    cancel.addEventListener("click", () => {
      replyOpen = undefined;
      render();
    });
    label.append(cancel);
    const input = el("textarea", "reviews-input reviews-reply-input");
    input.dir = "auto";
    input.rows = 2;
    input.maxLength = REVIEW_REPLY_MAX;
    input.value = drafts.get(prKey) ?? "";
    input.readOnly = busy;
    input.setAttribute("aria-label", MESSAGES.reviewsReplyLabel(language));
    input.addEventListener("input", () => {
      if (input.value === "") drafts.delete(prKey);
      else drafts.set(prKey, input.value);
    });
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        void sendReply(prKey, input);
      }
    });
    const submit = el(
      "button",
      "reviews-btn reviews-btn--primary",
      MESSAGES.reviewsReply(language),
    );
    submit.type = "submit";
    submit.disabled = busy;
    if (busy) submit.setAttribute("aria-busy", "true");
    form.append(label, input, submit);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      void sendReply(prKey, input);
    });
    return form;
  }

  function commentCtx(prKey: string): ReviewCommentCtx {
    return {
      prKey,
      language,
      expanded: expandedBodies,
      topLevelReply: true,
      onToggle: (key) => {
        if (expandedBodies.has(key)) expandedBodies.delete(key);
        else expandedBodies.add(key);
        render();
      },
      onLink: (href) => {
        deps.api.plansOpenLink?.(href).catch(() => undefined);
      },
      onReply: (target, author, commentId) => {
        replyOpen = { commentId: commentId ?? target, target, author };
        notice = undefined;
        render();
        root.querySelector("textarea")?.focus();
      },
      onDeliver: () => void deliverNow(prKey),
    };
  }

  /** Makes the chosen (or first) PR the shown one; a different PR starts clean. */
  async function select(): Promise<void> {
    const next = currentItem();
    const changedPr =
      (next === undefined ? "" : prKeyOf(next)) !== (item === undefined ? "" : prKeyOf(item));
    item = next;
    if (changedPr) {
      thread = undefined;
      refusal = undefined;
      replyOpen = undefined;
      notice = undefined;
    }
    await refresh();
  }

  function render(): void {
    root.replaceChildren();
    const header = el("div", "reviews-dock__header");
    const close = el("button", "reviews-dock__close", "×");
    close.type = "button";
    close.title = MESSAGES.reviewsDockClose(language);
    close.setAttribute("aria-label", MESSAGES.reviewsDockClose(language));
    close.addEventListener("click", () => setOpen(false));

    const current = item;
    if (current === undefined) {
      header.append(
        el("h2", "reviews-dock__title", MESSAGES.reviewsDockToggleText(language)),
        el("span", "reviews-dock__spacer"),
        close,
      );
      const empty = el("div", "reviews-dock__empty");
      empty.append(
        el("p", "reviews-dock__empty-title", MESSAGES.reviewsDockEmpty(language)),
        el("p", "reviews-dock__empty-hint", MESSAGES.reviewsDockEmptyHint(language)),
      );
      root.append(header, empty);
      return;
    }

    const prKey = prKeyOf(current);
    const open = el("button", "reviews-dock__open", MESSAGES.reviewsDockOpenInReviews(language));
    open.type = "button";
    open.addEventListener("click", () => deps.onOpenInReviews?.(prKey));
    const github = el("button", "reviews-dock__open", MESSAGES.reviewsOpenGithub(language));
    github.type = "button";
    github.addEventListener("click", () => {
      deps.api.reviewsOpenOnGithub(prKey).catch(() => undefined);
    });
    header.append(
      el("h2", "reviews-dock__title", MESSAGES.reviewsDockHeading(current.pr.number, language)),
      el("span", "reviews-dock__spacer"),
      github,
      open,
      close,
    );
    root.append(header);
    if (items.length > 1) {
      const pick = el("select", "reviews-picker reviews-dock__pick");
      pick.setAttribute("aria-label", MESSAGES.reviewsDockPickPr(language));
      for (const candidate of items) {
        const option = document.createElement("option");
        option.value = prKeyOf(candidate);
        option.textContent = cleanText(`#${candidate.pr.number} ${candidate.pr.title}`);
        pick.append(option);
      }
      pick.value = prKey;
      pick.addEventListener("change", () => {
        chosen = pick.value;
        void select();
      });
      root.append(pick);
    }

    const comments = thread?.comments ?? [];
    const wait = refusal ?? thread?.waitReason ?? current.waitReason ?? null;
    const hasQueued = comments.some((c) => c.state === "queued") || current.queued > 0;
    if (wait === "failed") {
      const failed = el("div", "reviews-dock__wait", MESSAGES.reviewsDockDeliverFailed(language));
      failed.setAttribute("role", "alert");
      root.append(failed);
    } else if (wait !== null && (hasQueued || refusal !== undefined)) {
      root.append(el("div", "reviews-dock__wait", MESSAGES.reviewsDockWait(wait, language)));
    }

    const list = el("div", "reviews-dock__list");
    if (comments.length === 0) {
      list.append(el("p", "reviews-dock__none", MESSAGES.reviewsDockNoComments(language)));
    }
    list.append(
      ...renderThreadSections(buildThreadModel(comments, thread?.threads), commentCtx(prKey), {
        all: comments,
        decorate: (entry, article) => {
          if (replyOpen?.commentId === entry.comment.id) {
            article.append(composer(prKey, replyOpen));
          }
        },
      }),
    );
    if (notice !== undefined) {
      const bad = el("div", "reviews-dock__wait", notice);
      bad.setAttribute("role", "alert");
      root.append(bad);
    }
    root.append(list);
  }

  render();

  return {
    element: root,
    isOpen: () => !root.hidden,
    open: () => setOpen(true),
    close: () => setOpen(false),
    toggle: () => setOpen(!!root.hidden),
    async setItems(next) {
      items = next;
      await select();
    },
    refresh,
    dispose() {
      disposed = true;
      root.remove();
    },
  };
}

// ------------------------------------------------------------- link chip

export type LinkChipDeps = {
  api: ReviewsDockApi;
  /** The pane this chip's row belongs to — what Pause and re-link act on. */
  paneKey: string;
  language?: "ar" | "en";
};

export type LinkChip = {
  element: HTMLElement;
  /** `item` is the PR linked to this pane (none hides the chip); `all` is
   *  every PR reviews:list knows — the "Link to another PR…" choices. */
  update(
    item: ReviewListItem | undefined,
    all: readonly ReviewListItem[],
    paused?: readonly string[],
  ): void;
  dispose(): void;
};

export function createLinkChip(deps: LinkChipDeps): LinkChip {
  const language = deps.language ?? PRIMARY_LANGUAGE;
  const wrap = el("span", "reviews-chip-wrap");
  wrap.hidden = true;
  const button = el("button", "terminal-chip reviews-chip");
  button.type = "button";
  button.setAttribute("aria-haspopup", "menu");
  button.setAttribute("aria-expanded", "false");
  const menu = el("div", "reviews-chip__menu");
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", MESSAGES.reviewsDockChipMenu(language));
  menu.hidden = true;
  wrap.append(button, menu);

  let item: ReviewListItem | undefined;
  let all: readonly ReviewListItem[] = [];

  let pausedPanes: readonly string[] = [];
  const paused = (): boolean => pausedPanes.includes(deps.paneKey);

  function closeMenu(): void {
    menu.hidden = true;
    button.setAttribute("aria-expanded", "false");
    document.removeEventListener("mousedown", onOutside, true);
    document.removeEventListener("keydown", onKey, true);
  }
  function onOutside(event: Event): void {
    if (event.target instanceof Node && wrap.contains(event.target)) return;
    closeMenu();
  }
  function onKey(event: KeyboardEvent): void {
    if (event.key !== "Escape") return;
    event.stopPropagation();
    closeMenu();
    button.focus();
  }

  const menuItems = (): HTMLElement[] => [...menu.querySelectorAll<HTMLElement>("[role=menuitem]")];
  function focusItem(index: number): void {
    menuItems()[index]?.focus();
  }
  menu.addEventListener("keydown", (event) => {
    const items = menuItems();
    if (items.length === 0) return;
    const at = items.findIndex((entry) => entry === document.activeElement);
    let next: number;
    if (event.key === "ArrowDown") next = at < 0 ? 0 : (at + 1) % items.length;
    else if (event.key === "ArrowUp")
      next = at < 0 ? items.length - 1 : (at - 1 + items.length) % items.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = items.length - 1;
    else return;
    event.preventDefault();
    focusItem(next);
  });

  function menuItem(text: string, onClick: () => void, extra = ""): HTMLButtonElement {
    const entry = el("button", `reviews-chip__item${extra === "" ? "" : ` ${extra}`}`, text);
    entry.type = "button";
    entry.setAttribute("role", "menuitem");
    entry.addEventListener("click", onClick);
    return entry;
  }

  function act(call: () => Promise<unknown>): void {
    closeMenu();
    void call().catch(() => {
      // The next reviews:changed push redraws whatever is true now.
    });
  }

  function renderMain(): void {
    const current = item;
    menu.replaceChildren();
    if (current === undefined || current.link.kind !== "linked") return;
    menu.append(
      el(
        "div",
        "reviews-chip__how",
        MESSAGES.reviewsDockChipHow(current.link.how, current.pr.number, language),
      ),
      menuItem(MESSAGES.reviewsDockChipLinkOther(language), () => {
        renderPicker();
        focusItem(0);
      }),
      menuItem(MESSAGES.reviewsDockChipPause(paused(), language), () =>
        act(() => deps.api.reviewsPause(deps.paneKey, !paused())),
      ),
      menuItem(
        MESSAGES.reviewsDockChipUnlink(language),
        () => act(() => deps.api.reviewsLink(prKeyOf(current), null)),
        "reviews-chip__item--danger",
      ),
    );
  }

  function renderPicker(): void {
    const current = item;
    menu.replaceChildren();
    const others = all.filter(
      (candidate) => current === undefined || prKeyOf(candidate) !== prKeyOf(current),
    );
    if (others.length === 0) {
      menu.append(el("div", "reviews-chip__how", MESSAGES.reviewsDockChipNoOther(language)));
      return;
    }
    for (const other of others) {
      const key = prKeyOf(other);
      menu.append(
        menuItem(
          `#${other.pr.number} ${other.pr.title} (${other.pr.repo})`,
          () =>
            act(async () => {
              if (current?.link.kind === "linked" && current.link.paneKey === deps.paneKey) {
                await deps.api.reviewsLink(prKeyOf(current), null);
              }
              await deps.api.reviewsLink(key, deps.paneKey);
            }),
          "reviews-chip__pr",
        ),
      );
    }
  }

  button.addEventListener("click", () => {
    if (!menu.hidden) {
      closeMenu();
      return;
    }
    renderMain();
    menu.hidden = false;
    focusItem(0);
    button.setAttribute("aria-expanded", "true");
    document.addEventListener("mousedown", onOutside, true);
    document.addEventListener("keydown", onKey, true);
  });

  return {
    element: wrap,
    update(next, nextAll, nextPaused = []) {
      pausedPanes = nextPaused;
      item = next;
      all = nextAll;
      if (next === undefined || next.link.kind !== "linked") {
        wrap.hidden = true;
        closeMenu();
        return;
      }
      wrap.hidden = false;
      button.textContent = MESSAGES.reviewsDockChipLabel(next.pr.number, paused(), language);
      button.classList.toggle("reviews-chip--paused", paused());
      if (!menu.hidden) renderMain();
    },
    dispose() {
      closeMenu();
      wrap.remove();
    },
  };
}

// --------------------------------------------------------------- tab badge

/** Puts (or clears) the `PR #n` badge on a Workspace tab, by its id —
 *  workspace.ts tags each tab element with data-tab-id. Idempotent: a tab
 *  whose element was rebuilt simply gets a fresh badge on the next call. */
export function applyTabPrBadge(tabId: string, number: number | undefined): void {
  const selector = `.workspace-tab[data-tab-id="${CSS.escape(tabId)}"]`;
  const tab = document.querySelector<HTMLElement>(selector);
  if (tab === null) return;
  let badge = tab.querySelector<HTMLElement>(".workspace-tab-pr");
  if (number === undefined) {
    badge?.remove();
    return;
  }
  if (badge === null) {
    badge = el("span", "workspace-tab-pr");
    const close = tab.querySelector(".workspace-tab-close");
    if (close === null) tab.append(badge);
    else tab.insertBefore(badge, close);
  }
  badge.textContent = MESSAGES.reviewsDockTabBadge(number, PRIMARY_LANGUAGE);
}
