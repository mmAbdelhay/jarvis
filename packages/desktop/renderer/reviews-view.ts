import type { DeliveryWait, LinkResult, QueuedComment } from "@jarvis/core";
import type { RendererApi } from "../src/ipc.js";
import { MESSAGES, PRIMARY_LANGUAGE } from "../src/messages.js";
import type {
  PollOutcome,
  ReviewListItem,
  ReviewStatus,
  ReviewThread,
} from "../src/review-service.js";
import { t } from "./context-ui.js";
import { detectLanguage, formatAgo } from "./format.js";
import { cleanText } from "./collab-text.js";
import { renderReviewBody } from "./review-markdown.js";
import {
  JARVIS_MARKER,
  REVIEW_REPLY_MAX,
  type ReviewCommentCtx,
  renderThreadSections,
  replyTargetOf,
} from "./review-comment.js";
import { buildThreadModel } from "./review-thread-model.js";

// These moved into review-comment.ts (the shared renderer) so that module has
// no import cycle with this one; they stay importable from here.
export { JARVIS_MARKER, REVIEW_REPLY_MAX, replyTargetOf };

// The Reviews page (Task 11): every PR the poller knows on the left, the
// selected one's comments on the right, with its link to a Terminal pane
// and the actions that paste into it. Comment bodies, diff hunks, titles
// and logins all come from GitHub and are untrusted: no HTML-string assignment anywhere
// in this file — every string goes in through textContent.

export type ReviewsApi = Pick<
  RendererApi,
  | "reviewsStatus"
  | "reviewsList"
  | "reviewsThread"
  | "reviewsReply"
  | "reviewsLink"
  | "reviewsDeliverNow"
  | "reviewsSendReview"
  | "reviewsPostSummary"
  | "reviewsPollNow"
  | "reviewsRequeue"
  | "reviewsCancelInstruction"
  | "reviewsOpenOnGithub"
  | "reviewsSubmitReview"
  | "reviewsResolveThread"
  | "reviewsCheckout"
  | "reviewsSendFindings"
  | "plansOpenLink"
  | "onReviewsChanged"
>;

export type ReviewsPane = { paneKey: string; label: string };

export type ReviewsViewDeps = {
  api: ReviewsApi;
  /** The open Terminal panes a PR can be linked to, labelled for people. */
  panes(): Promise<ReviewsPane[]>;
  /** Shows a Terminal pane (Workspace route, its tab active). */
  openPane(paneKey: string): void;
  /** Settings on its Reviews section; the Off card's button. */
  openSettings?(): void;
  /** Shows the People thread of a tracked PR. */
  openPrThread?(conv: string, root: string): void;
  /** Shows that PR thread's fix room pane (People route). */
  openFixRoom?(conv: string, root: string): void;
  /** Opens the People "open fix room" dialog for a PR thread; `onOpened` runs once a room exists. */
  startFixRoom?(o: {
    conv: string;
    root: string;
    repo: string;
    number: number;
    fail(text: string): void;
    onOpened(team: string): void;
  }): void;
  now?(): number;
  /** Where the page keeps its view state (default: window.localStorage). */
  storage?: Pick<Storage, "getItem" | "setItem">;
};

export type ReviewsView = {
  /** A configured GitHub repository, or null when the project has no match. */
  scope(repo: string | null): void;
  /** Re-reads status, the PR list and the open thread. */
  refresh(): Promise<void>;
  /** Selects a PR and reads its thread. */
  open(prKey: string): Promise<void>;
};

/** Every core delivery wait, including detected agents without idle markers. */
export const REVIEW_WAIT_LABEL_KEYS: readonly DeliveryWait[] = [
  "no-link",
  "ambiguous",
  "no-agent",
  "approval-prompt",
  "busy",
  "typing",
  "batching",
  "paused",
  "nothing",
  "unsupported",
];

/** Waits that will not clear on their own: the user has to act. */
const STUCK: ReadonlySet<string> = new Set([
  "no-link",
  "ambiguous",
  "no-agent",
  "paused",
  "unsupported",
]);

const UNLINK = "__unlink";
/** A reviews:changed push waits this long, so a burst becomes one refresh. */
export const REVIEWS_VIEW_DEBOUNCE_MS = 150;
/** While the page is visible, `reviewsStatus` is re-read this often (the
 *  listening line and the banners only), so a dead poller reads stale. */
export const REVIEWS_STATUS_POLL_MS = 30_000;
/** localStorage: { search, repo, tab, selected, collapsed: ReviewGroup[], hideBots }. */
export const REVIEWS_VIEW_STATE_KEY = "jarvis.reviews.view.v1";
export const REVIEWS_SEARCH_DEBOUNCE_MS = 120;
/** Rows drawn before "Show more"; each press adds this many again. */
export const REVIEWS_RENDER_CAP = 200;
/** While the page is visible, relative times are rewritten this often. */
export const REVIEWS_TICK_MS = 30_000;
const L = PRIMARY_LANGUAGE;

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

/** Text and direction together, so an Arabic title or comment reads RTL. */
function setText(node: HTMLElement, raw: string): void {
  // SEC-3: titles, logins, paths and branches come from other people.
  const clean = cleanText(raw);
  const language = detectLanguage(clean);
  node.dir = language === "ar" ? "rtl" : "ltr";
  node.classList.toggle("arabic", language === "ar");
  node.textContent = clean;
}

/** A chip whose message carries one outside name: only that name is isolated. */
function chipWithName(
  className: string,
  message: (name: string) => string,
  name: string,
): HTMLElement {
  const node = el("span", className);
  const [before = "", after = ""] = message("\u0000").split("\u0000");
  const inner = document.createElement("bdi");
  inner.textContent = cleanText(name);
  node.append(before, inner, after);
  return node;
}

/** A name from outside (repo, branch, tab) isolated, so right-to-left text cannot reorder its neighbours. */
function isolated(className: string, text: string): HTMLElement {
  const node = el("span", className);
  const inner = document.createElement("bdi");
  inner.textContent = cleanText(text);
  node.append(inner);
  return node;
}

/** A button whose label carries one outside name (a branch): only that name is isolated. */
function buttonWithName(
  message: (name: string) => string,
  name: string,
  className: string,
  onClick: () => void,
): HTMLButtonElement {
  const node = button("", className, onClick);
  const [before = "", after = ""] = message("\u0000").split("\u0000");
  const inner = document.createElement("bdi");
  inner.textContent = cleanText(name);
  node.replaceChildren(before, inner, after);
  return node;
}

/** A link Copy link may put on the clipboard: https and exactly github.com, no credentials. */
function safeGithubUrl(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" &&
      parsed.host === "github.com" &&
      parsed.username === "" &&
      parsed.password === ""
      ? url
      : undefined;
  } catch {
    return undefined;
  }
}

function button(text: string, className: string, onClick: () => void): HTMLButtonElement {
  const node = el("button", className, text);
  node.type = "button";
  node.addEventListener("click", onClick);
  return node;
}

function dot(state: string): HTMLElement {
  return el("span", `reviews-dot reviews-dot--${state}`);
}

const CI_GLYPH = { success: "✓", failure: "✗", pending: "●" } as const;

function hhmm(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function keyOf(item: { pr: { repo: string; number: number } }): string {
  return `${item.pr.repo}#${item.pr.number}`;
}

function safeLocalStorage(): Pick<Storage, "getItem" | "setItem"> | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

const VIEW_TABS = ["", "mine", "review-requested", "reviewed"] as const;
const VIEW_GROUPS: readonly string[] = [
  "needs-review",
  "changes-requested",
  "approved",
  "waiting",
  "reviewed",
  "drafts",
];

type ViewState = {
  search: string;
  repo: string;
  tab: (typeof VIEW_TABS)[number];
  selected: string | undefined;
  collapsed: string[];
  hideBots: boolean;
};

/** What the page saved last time; anything malformed is ignored field by field. */
function readViewState(
  storage: Pick<Storage, "getItem" | "setItem"> | undefined,
): ViewState | undefined {
  let raw: unknown;
  try {
    const text = storage?.getItem(REVIEWS_VIEW_STATE_KEY);
    if (text === null || text === undefined) return undefined;
    raw = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof raw !== "object" || raw === null) return undefined;
  const r = raw as Record<string, unknown>;
  const tab = VIEW_TABS.find((t) => t === r.tab) ?? "";
  return {
    search: typeof r.search === "string" ? r.search.slice(0, 200) : "",
    repo: typeof r.repo === "string" ? r.repo.slice(0, 200) : "",
    tab,
    selected:
      typeof r.selected === "string" && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+#\d+$/.test(r.selected)
        ? r.selected
        : undefined,
    collapsed: Array.isArray(r.collapsed)
      ? r.collapsed.filter((g): g is string => typeof g === "string" && VIEW_GROUPS.includes(g))
      : ["drafts"],
    hideBots: r.hideBots === true,
  };
}

function repoName(repo: string): string {
  return repo.split("/").pop() ?? repo;
}

/** The STATE column: what the row's dot and words say. */
function stateOf(item: ReviewListItem): { kind: string; text: string } {
  if (item.queued > 0) {
    const stuck =
      item.link.kind !== "linked" || (item.waitReason !== null && STUCK.has(item.waitReason));
    return stuck
      ? { kind: "waiting", text: MESSAGES.reviewsStateWaiting(item.queued, L) }
      : { kind: "queued", text: MESSAGES.reviewsStateQueued(item.queued, L) };
  }
  if (item.pr.role === "review-requested") {
    return { kind: "review", text: MESSAGES.reviewsStateToReview(L) };
  }
  if (item.delivered > 0) return { kind: "delivered", text: MESSAGES.reviewsStateDelivered(L) };
  return { kind: "none", text: MESSAGES.reviewsStateNone(L) };
}

/** The live panes of every open Terminal tab, labelled "project — tab",
 *  with a pane number when a tab is split — built on the laptop
 *  (reviews:panes) so the phone shows the same names. */
export async function listTerminalPanes(
  api: Pick<RendererApi, "reviewsPanes">,
): Promise<ReviewsPane[]> {
  return api.reviewsPanes();
}

/** The page's keys (R20). They act only on the visible page, never while typing
 *  (except Escape), and never with Ctrl, Meta or Alt held. */
export const REVIEWS_KEYMAP: Readonly<
  Record<string, "next" | "prev" | "open" | "reply" | "deliver" | "github" | "search" | "escape">
> = {
  j: "next",
  ArrowDown: "next",
  k: "prev",
  ArrowUp: "prev",
  Enter: "open",
  r: "reply",
  d: "deliver",
  o: "github",
  "/": "search",
  Escape: "escape",
};

/** The page is built once; a second `initReviews` (tests) replaces its key listener. */
let detachKeys: (() => void) | undefined;

function isTyping(node: Element | null): boolean {
  return (
    node !== null &&
    node.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])') !==
      null
  );
}

type RoleTab = "" | ReviewListItem["pr"]["role"];

/** Section order. The renderer cannot value-import `@jarvis/core`, so this copy is pinned equal
 *  to core's `REVIEW_GROUP_ORDER` by src/review-group-order.test.ts. */
export const REVIEW_GROUP_ORDER: readonly ReviewListItem["group"][] = [
  "needs-review",
  "changes-requested",
  "approved",
  "waiting",
  "reviewed",
  "drafts",
];

export function initReviews(deps: ReviewsViewDeps): ReviewsView {
  const { api } = deps;
  const now = deps.now ?? (() => Date.now());

  let status: ReviewStatus | undefined;
  let items: ReviewListItem[] = [];
  /** The role tab on show; "" is All. */
  let roleTab: RoleTab = "";
  /** Drafts stay folded until their header is clicked. */
  let draftsOpen = false;
  let selected: string | undefined;
  /** The row the keyboard is on; opening a PR moves it there too. */
  let cursor: string | undefined;
  let thread: ReviewThread | undefined;
  let paneLabels = new Map<string, string>();
  /** When the renderer last loaded the list successfully (the banner's "data from"). */
  let checkedAt: number | undefined;
  /** The last refresh failed: the data on screen is older than it looks. */
  let refreshFailed = false;
  /** Why the open PR has no thread: the read threw, or the PR is no longer there. */
  let threadError: "failed" | "gone" | undefined;
  /** The review comment the composer answers, or top level. */
  let replyTo: { id: string; author: string } | undefined;
  /** PRs with a reply in flight; read on render so the guard survives a patch. */
  const sending = new Set<string>();
  /** Unsent reply text per PR, so a draft never follows the user to
   *  another PR and switching back restores it. */
  const drafts = new Map<string, string>();
  /** Change link picker open for the selected PR. */
  let picking = false;
  /** Comments the reader expanded (`prKey:id`), kept across renders; bots hidden outright. */
  const expandedBodies = new Set<string>();
  let hideBots = false;
  /** Comments ticked for "Send these findings to the fix room", for one PR at a time. */
  let pickedFindings: { prKey: string; ids: Set<string> } | undefined;
  /** Rows shown before "Show more"; reset whenever the filters change. */
  let renderCap = REVIEWS_RENDER_CAP;
  /** The repo set the select was last built for, so it is rebuilt only on change. */
  let repoSetKey: string | undefined;
  /** A restored repo waits here until the select has its options. */
  let pendingRepo: string | undefined;
  /** A restored selection is checked against the first list, then dropped if gone. */
  let selectionUnverified = false;
  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  const storage = deps.storage ?? safeLocalStorage();
  let notice: { text: string; bad: boolean; detail?: string } | undefined;
  /** The inline confirm step (approve / request changes / check out) open for one PR. */
  let confirming: { kind: "approve" | "request-changes" | "checkout"; prKey: string } | undefined;
  let confirmBody = "";
  let actionBusy = false;
  /** Bumped by every refresh (list, status, badge); an answer that is no longer
   *  the newest request is dropped, so a slow old read never overwrites. */
  let listSeq = 0;
  /** Bumped by every thread load, apart from the list's, so neither cancels the other. */
  let threadSeq = 0;
  /** Bumped by every status-only read; touches neither listSeq nor threadSeq. */
  let statusSeq = 0;
  /** The PR the thread pane was last built for: the same PR is patched in
   *  place (reply box, scroll, picker survive), another is rebuilt. */
  let renderedPr: string | undefined;
  /** Keys of the pushes waiting out the debounce; `null` wins over keys. */
  let pushed: { key: string | null } | undefined;
  let pushTimer: ReturnType<typeof setTimeout> | undefined;

  /** Check now is running (its call is pending). */
  let pollBusy = false;
  /** A check ran moments ago: Check now stays off until then (epoch ms). */
  let pollBlockedUntil = 0;
  let pollBlockTimer: ReturnType<typeof setTimeout> | undefined;
  /** The setup card's "Check again", rebuilt with the card; it follows the same rules. */
  let setupPoll: HTMLButtonElement | undefined;

  // Static labels: the skeleton in index.html carries ids, not words.
  setText($("reviews-title"), MESSAGES.reviewsTitle(L));
  setText($("reviews-search-label"), MESSAGES.reviewsSearch(L));
  setText($("reviews-repo-label"), MESSAGES.reviewsRepoLabel(L));
  $("reviews-tabs").setAttribute("aria-label", MESSAGES.reviewsRoleLabel(L));
  const search = $("reviews-search") as HTMLInputElement;
  search.placeholder = MESSAGES.reviewsSearch(L);
  const repoSelect = $("reviews-repo") as HTMLSelectElement;
  let scopedRepo: string | null | undefined;
  const repoLabel = el("span", "scope-note");
  repoLabel.hidden = true;
  const browse = button(t("All repositories", "جميع المستودعات"), "scope-link", () => {
    scopedRepo = undefined;
    repoSelect.hidden = false;
    repoLabel.hidden = true;
    browse.hidden = true;
    renderList();
    renderBadge();
  });
  browse.hidden = true;
  repoSelect.after(repoLabel, browse);
  function scope(repo: string | null) {
    if (scopedRepo === repo) return;
    scopedRepo = repo;
    repoSelect.hidden = true;
    browse.hidden = false;
    repoLabel.hidden = false;
    repoLabel.textContent = repo ?? t("No linked GitHub repository", "لا يوجد مستودع GitHub مرتبط");
    pendingRepo = undefined;
    repoSelect.value = "";
    selected = undefined;
    cursor = undefined;
    selectionUnverified = false;
    thread = undefined;
    threadError = undefined;
    replyTo = undefined;
    confirming = undefined;
    picking = false;
    notice = undefined;
    renderThread();
    renderList();
    renderBadge();
  }
  const poll = $("reviews-poll");
  poll.setAttribute("aria-label", MESSAGES.reviewsCheckNow(L));
  poll.title = MESSAGES.reviewsCheckNow(L);
  poll.addEventListener("click", () => void pollNow());
  syncPollButtons();
  const restored = readViewState(storage);
  if (restored !== undefined) {
    search.value = restored.search;
    pendingRepo = restored.repo;
    roleTab = restored.tab;
    hideBots = restored.hideBots;
    draftsOpen = !restored.collapsed.includes("drafts");
    if (restored.selected !== undefined) {
      selected = restored.selected;
      cursor = restored.selected;
      selectionUnverified = true;
    }
  }
  function saveViewState(): void {
    try {
      storage?.setItem(
        REVIEWS_VIEW_STATE_KEY,
        JSON.stringify({
          search: search.value,
          repo: pendingRepo ?? repoSelect.value,
          tab: roleTab,
          selected,
          collapsed: draftsOpen ? [] : ["drafts"],
          hideBots,
        }),
      );
    } catch {
      // Storage full or blocked: the page just forgets next time.
    }
  }
  search.addEventListener("input", () => {
    if (searchTimer !== undefined) clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      searchTimer = undefined;
      renderCap = REVIEWS_RENDER_CAP;
      renderList();
      saveViewState();
    }, REVIEWS_SEARCH_DEBOUNCE_MS);
  });
  repoSelect.addEventListener("change", () => {
    renderCap = REVIEWS_RENDER_CAP;
    renderList();
    saveViewState();
  });
  // UX-15: relative times move on their own while the page is on show.
  setInterval(() => {
    if (document.getElementById("view-reviews")?.hidden !== false) return;
    if (document.visibilityState === "hidden") return;
    for (const node of document.querySelectorAll<HTMLElement>("#view-reviews [data-at]")) {
      node.textContent = agoText(node.dataset.kind ?? "last", Number(node.dataset.at));
    }
  }, REVIEWS_TICK_MS);
  function agoText(kind: string, at: number): string {
    const ago = formatAgo(at, now(), L);
    return kind === "opened"
      ? MESSAGES.reviewsOpened(ago, L)
      : kind === "updated"
        ? MESSAGES.reviewsUpdated(ago, L)
        : kind === "pushed"
          ? MESSAGES.reviewsLastPushed(ago, L)
          : ago;
  }
  /** A span whose text is a relative time and carries what the tick needs to redo it. */
  function agoNode(kind: string, at: number, className?: string): HTMLElement {
    const node = el("span", className, agoText(kind, at));
    node.dataset.at = String(at);
    node.dataset.kind = kind;
    return node;
  }

  api.onReviewsChanged((prKey) => {
    pushed = pushed === undefined ? { key: prKey } : { key: pushed.key === prKey ? prKey : null };
    if (pushTimer !== undefined) return;
    pushTimer = setTimeout(() => {
      pushTimer = undefined;
      const key = pushed?.key ?? null;
      pushed = undefined;
      void refresh(key);
    }, REVIEWS_VIEW_DEBOUNCE_MS);
  });

  // R2: the poller's last good tick is only known by asking, so while the page
  // is visible the status is re-read; only the listening line and banners redraw.
  async function readStatusOnly(): Promise<void> {
    if ($("view-reviews").hidden) return;
    const seq = ++statusSeq;
    try {
      const next = await api.reviewsStatus();
      if (seq !== statusSeq) return;
      status = next;
    } catch {
      if (seq !== statusSeq) return;
      // Redraw anyway: the listening line turns stale as time passes.
    }
    renderStatus();
    renderBanner();
  }
  setInterval(() => void readStatusOnly(), REVIEWS_STATUS_POLL_MS);

  /** Re-reads the Terminal panes the labels and the picker come from. */
  async function readPanes(): Promise<void> {
    const panes = await deps.panes().catch(() => undefined);
    if (panes === undefined) return;
    paneLabels = new Map(panes.map((pane) => [pane.paneKey, pane.label]));
  }

  function paneLabel(paneKey: string): string {
    return paneLabels.get(paneKey) ?? MESSAGES.reviewsPaneFallback(L);
  }

  function syncPollButtons(): void {
    const blocked = !pollBusy && now() < pollBlockedUntil;
    const title = pollBusy
      ? MESSAGES.reviewsChecking(L)
      : blocked
        ? MESSAGES.reviewsCheckCooldown(
            Math.max(1, Math.ceil((pollBlockedUntil - now()) / 1000)),
            L,
          )
        : MESSAGES.reviewsCheckNow(L);
    for (const node of [poll, setupPoll]) {
      if (node === undefined) continue;
      const target = node as HTMLButtonElement;
      target.disabled = pollBusy || blocked;
      target.classList.toggle("reviews-poll--busy", pollBusy);
      if (pollBusy) target.setAttribute("aria-busy", "true");
      else target.removeAttribute("aria-busy");
      target.title = title;
    }
  }

  async function pollNow(): Promise<void> {
    if (pollBusy || now() < pollBlockedUntil) return;
    pollBusy = true;
    syncPollButtons();
    let outcome: PollOutcome | undefined;
    try {
      outcome = await api.reviewsPollNow();
    } catch {
      // The status line below says what gh is doing; a failed poll is not
      // the page's to report.
    }
    pollBusy = false;
    if (outcome !== undefined && outcome.ran === false) {
      pollBlockedUntil = outcome.retryAt;
      if (pollBlockTimer !== undefined) clearTimeout(pollBlockTimer);
      pollBlockTimer = setTimeout(
        () => {
          pollBlockTimer = undefined;
          syncPollButtons();
        },
        Math.max(0, outcome.retryAt - now()),
      );
    }
    syncPollButtons();
    await refresh(null);
  }

  /** `changed`: the PR a reviews:changed push named (null: any). */
  async function refresh(
    changed: string | null = null,
    options: { panes?: boolean } = {},
  ): Promise<void> {
    const seq = ++listSeq;
    // A full refresh reads a newer status than any status-only read in flight.
    statusSeq += 1;
    // Panes change rarely: a push naming one PR does not re-read them.
    const withPanes = changed === null || options.panes === true;
    try {
      const [nextStatus, nextItems, panes] = await Promise.all([
        api.reviewsStatus(),
        api.reviewsList(),
        withPanes ? deps.panes().catch(() => [] as ReviewsPane[]) : Promise.resolve(undefined),
      ]);
      if (seq !== listSeq) return;
      status = nextStatus;
      items = nextItems;
      if (panes !== undefined)
        paneLabels = new Map(panes.map((pane) => [pane.paneKey, pane.label]));
      checkedAt = now();
      refreshFailed = false;
    } catch {
      if (seq !== listSeq) return;
      refreshFailed = true;
      renderBanner();
      return;
    }
    // A selection restored from last time that is no longer listed: dropped, no notice.
    if (selectionUnverified) {
      selectionUnverified = false;
      if (selected !== undefined && !items.some((item) => keyOf(item) === selected)) {
        selected = undefined;
        cursor = undefined;
        saveViewState();
      }
    }
    // A PR that is gone from the list loses its selection.
    if (
      selected !== undefined &&
      threadError === "gone" &&
      !items.some((item) => keyOf(item) === selected)
    ) {
      selected = undefined;
      thread = undefined;
      threadError = undefined;
      replyTo = undefined;
      picking = false;
      renderThread();
    }
    renderBadge();
    renderStatus();
    renderBanner();
    renderList();
    if (selected !== undefined && (changed === null || changed === selected)) {
      await loadThread(selected);
    }
  }

  async function loadThread(prKey: string): Promise<void> {
    const seq = ++threadSeq;
    try {
      const next = await api.reviewsThread(prKey);
      if (selected !== prKey || seq !== threadSeq) return;
      thread = next;
      // No thread for a PR the page lists (or listed): it was merged or closed.
      threadError = next === undefined ? "gone" : undefined;
    } catch {
      if (selected !== prKey || seq !== threadSeq) return;
      thread = undefined;
      threadError = "failed";
    }
    renderThread();
  }

  async function open(prKey: string): Promise<void> {
    if (selected !== prKey) {
      replyTo = undefined;
      picking = false;
      confirming = undefined;
      confirmBody = "";
      notice = undefined;
      thread = undefined;
      threadError = undefined;
    }
    selected = prKey;
    selectionUnverified = false;
    cursor = prKey;
    saveViewState();
    renderList();
    await loadThread(prKey);
  }

  function renderBadge(): void {
    const badge = document.getElementById("nav-reviews-count");
    if (badge === null) return;
    // The number of PRs that need you, the same count the phone's Home shows.
    const total = items.filter((item) => matchesScope(item) && item.attention !== null).length;
    badge.hidden = total === 0;
    badge.textContent = total === 0 ? "" : String(total);
    // The tile's aria-label is its name; the pill's number joins it there,
    // since an aria-label hides the tile's own text from a screen reader.
    const tile = badge.closest("button");
    const label = tile?.querySelector(".nav-label")?.textContent ?? "";
    if (tile !== null && tile !== undefined && label !== "") {
      tile.setAttribute(
        "aria-label",
        total === 0 ? label : `${label} (${MESSAGES.reviewsNeedsYou(total, L)})`,
      );
    }
  }

  function renderStatus(): void {
    const setup = $("reviews-setup");
    const board = $("reviews-board");
    const listening = $("reviews-listening");
    const gh = status?.gh ?? null;
    const off = status?.enabled === false;
    const ok = gh !== null && gh.kind === "ok";
    // Precedence: off (whatever gh says), then gh's own state. An unreachable gh keeps the last
    // board when there is one: its data is the last good tick's.
    const keepBoard = !off && gh !== null && gh.kind === "unreachable" && items.length > 0;
    setup.hidden = ok && !off;
    board.hidden = off || !(ok || keepBoard);
    if (ok && !off) {
      const lastOkAt = status?.lastOkAt ?? null;
      const interval = status?.intervalSeconds ?? 60;
      const stale = lastOkAt !== null && now() - lastOkAt > 3 * interval * 1000;
      listening.classList.toggle("reviews-listening--stale", stale);
      setText(
        listening,
        lastOkAt === null
          ? MESSAGES.reviewsNotChecked(L)
          : stale
            ? MESSAGES.reviewsStale(hhmm(lastOkAt), L)
            : MESSAGES.reviewsListeningAt(gh.login, hhmm(lastOkAt), L),
      );
    } else {
      listening.classList.remove("reviews-listening--stale");
      listening.textContent = "";
      if (off) renderOff(setup);
      else renderSetup(setup, gh);
    }
    const errors = $("reviews-errors");
    errors.replaceChildren();
    const entries = Object.entries(status?.repoErrors ?? {});
    const limitedUntil = status?.rateLimitedUntil ?? null;
    const truncated = status?.truncated ?? [];
    errors.hidden = entries.length === 0 && limitedUntil === null && truncated.length === 0;
    if (limitedUntil !== null) {
      errors.append(el("div", undefined, MESSAGES.reviewsRateLimited(hhmm(limitedUntil), L)));
    }
    for (const [repo, message] of entries)
      errors.append(el("div", undefined, `${repo}: ${message}`));
    for (const repo of truncated)
      errors.append(el("div", "reviews-muted", MESSAGES.reviewsTruncated(repo, L)));
  }

  function renderBanner(): void {
    const banner = $("reviews-banner");
    banner.replaceChildren();
    banner.hidden = !refreshFailed;
    if (!refreshFailed) return;
    banner.append(
      el(
        "span",
        undefined,
        MESSAGES.reviewsRefreshFailed(checkedAt === undefined ? "—" : hhmm(checkedAt), L),
      ),
      button(MESSAGES.reviewsRetry(L), "reviews-btn reviews-btn--small", () => void refresh(null)),
    );
  }

  function renderOff(setup: HTMLElement): void {
    setup.replaceChildren();
    const head = el("div", "reviews-setup-title");
    head.append(dot("waiting"), el("span", undefined, MESSAGES.reviewsOffTitle(L)));
    setup.append(head, el("div", "reviews-setup-hint", MESSAGES.reviewsOffHint(L)));
    if (deps.openSettings !== undefined) {
      const open = deps.openSettings;
      setup.append(button(MESSAGES.reviewsOpenSettings(L), "reviews-btn", () => open()));
    }
  }

  function renderSetup(setup: HTMLElement, gh: ReviewStatus["gh"]): void {
    setup.replaceChildren();
    const [title, hint] =
      gh === null
        ? [MESSAGES.reviewsSetupChecking(L), ""]
        : gh.kind === "no-gh"
          ? [MESSAGES.reviewsSetupNoGh(L), MESSAGES.reviewsSetupNoGhHint(L)]
          : gh.kind === "unreachable"
            ? [
                MESSAGES.reviewsSetupUnreachable(gh.reason, L),
                MESSAGES.reviewsSetupUnreachableHint(L),
              ]
            : [MESSAGES.reviewsSetupLoggedOut(L), MESSAGES.reviewsSetupLoggedOutHint(L)];
    const head = el("div", "reviews-setup-title");
    head.append(dot(gh === null ? "queued" : "waiting"), el("span", undefined, title));
    setup.append(head);
    if (hint !== "") setup.append(el("div", "reviews-setup-hint mono", hint));
    setup.append(el("div", "reviews-setup-note", MESSAGES.reviewsSetupNote(L)));
    setupPoll = button(MESSAGES.reviewsCheckAgain(L), "reviews-btn", () => void pollNow());
    setup.append(setupPoll);
    syncPollButtons();
  }

  /** Items matching the repo select and the search box; `role` narrows by the active tab. */
  function matchesScope(item: ReviewListItem) {
    return scopedRepo === undefined || item.pr.repo.toLowerCase() === scopedRepo?.toLowerCase();
  }

  function filtered(role: RoleTab = roleTab): ReviewListItem[] {
    const query = search.value.trim().toLowerCase();
    const repo = repoSelect.value;
    return items.filter((item) => {
      if (!matchesScope(item) || (scopedRepo === undefined && repo !== "" && item.pr.repo !== repo))
        return false;
      if (role !== "" && item.pr.role !== role) return false;
      if (query === "") return true;
      const haystack = `#${item.pr.number} ${item.pr.title} ${item.pr.repo} ${item.pr.headRef}`;
      return haystack.toLowerCase().includes(query);
    });
  }

  function renderRepoOptions(): void {
    const repos = [...new Set(items.map((item) => item.pr.repo))].sort();
    const setKey = repos.join("\n");
    if (setKey === repoSetKey) return;
    repoSetKey = setKey;
    const current = pendingRepo ?? repoSelect.value;
    // A restored repo is only trusted once there are repos to check it against.
    if (items.length > 0) pendingRepo = undefined;
    repoSelect.replaceChildren();
    const all = el("option", undefined, MESSAGES.reviewsAllRepos(L));
    all.value = "";
    repoSelect.append(all);
    for (const repo of repos) {
      const option = el("option", undefined, repo);
      option.value = repo;
      repoSelect.append(option);
    }
    repoSelect.value = repos.includes(current) ? current : "";
  }

  function linkChip(item: ReviewListItem): HTMLElement {
    if (item.pr.role === "review-requested") {
      return chipWithName(
        "reviews-chip reviews-chip--linked",
        (name) => MESSAGES.reviewsChipRequested(name, L),
        item.pr.author,
      );
    }
    if (item.link.kind === "linked") {
      return chipWithName(
        "reviews-chip reviews-chip--linked",
        (name) => MESSAGES.reviewsChipLinked(name, L),
        paneLabel(item.link.paneKey),
      );
    }
    if (item.link.kind === "ambiguous") {
      return el("span", "reviews-chip reviews-chip--ambiguous", MESSAGES.reviewsChipAmbiguous(L));
    }
    return el("span", "reviews-chip", MESSAGES.reviewsChipNone(L));
  }

  const TABS: readonly { role: RoleTab; label: (n: number) => string }[] = [
    { role: "", label: (n) => MESSAGES.reviewsTabAll(n, L) },
    { role: "mine", label: (n) => MESSAGES.reviewsTabMine(n, L) },
    { role: "review-requested", label: (n) => MESSAGES.reviewsTabRequests(n, L) },
    { role: "reviewed", label: (n) => MESSAGES.reviewsTabReviewed(n, L) },
  ];

  function selectTab(role: RoleTab, focus = false): void {
    roleTab = role;
    renderCap = REVIEWS_RENDER_CAP;
    saveViewState();
    renderList();
    if (focus) document.querySelector<HTMLElement>("#reviews-tabs [aria-selected=true]")?.focus();
  }

  function renderTabs(): void {
    const tabs = $("reviews-tabs");
    tabs.replaceChildren();
    for (const [at, tab] of TABS.entries()) {
      const count = filtered(tab.role).length;
      const node = button(tab.label(count), "reviews-tab", () => selectTab(tab.role));
      node.setAttribute("role", "tab");
      node.dataset.role = tab.role;
      node.setAttribute("aria-selected", String(tab.role === roleTab));
      node.tabIndex = tab.role === roleTab ? 0 : -1;
      node.addEventListener("keydown", (event) => {
        const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
        const rtl = document.documentElement.dir === "rtl" ? -1 : 1;
        if (step === 0) return;
        event.preventDefault();
        const next = TABS[(at + step * rtl + TABS.length) % TABS.length];
        if (next !== undefined) selectTab(next.role, true);
      });
      tabs.append(node);
    }
  }

  /** Which tab or drafts header holds focus, so a rebuild can hand it back. */
  function focusedChrome(): { tab?: string; drafts?: true } {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement)) return {};
    if (active.closest("#reviews-tabs") !== null) {
      return { tab: active.dataset.role ?? "" };
    }
    if (active.classList.contains("reviews-group-head")) return { drafts: true };
    return {};
  }

  function restoreChrome(was: { tab?: string; drafts?: true }): void {
    if (was.tab !== undefined) {
      document.querySelector<HTMLElement>(`#reviews-tabs [data-role="${was.tab}"]`)?.focus();
    } else if (was.drafts) {
      document.querySelector<HTMLElement>(".reviews-group--drafts .reviews-group-head")?.focus();
    }
  }

  function renderList(): void {
    const chrome = focusedChrome();
    renderList0();
    restoreChrome(chrome);
  }

  function renderList0(): void {
    renderRepoOptions();
    renderTabs();
    const list = $("reviews-list");
    // Rebuilding the rows destroys the focused one: put focus back on its successor.
    const hadFocus = document.activeElement?.closest("#reviews-list .reviews-row") != null;
    list.replaceChildren();
    const head = el("div", "reviews-grid reviews-head");
    head.append(
      el("span", undefined, MESSAGES.reviewsColPr(L)),
      el("span", undefined, MESSAGES.reviewsColState(L)),
      el("span", undefined, MESSAGES.reviewsColLast(L)),
    );
    list.append(head);
    const rows = filtered();
    if (rows.length === 0) {
      list.append(
        el(
          "div",
          "reviews-empty",
          scopedRepo === null
            ? t(
                "Set a GitHub origin for this project to see its pull requests.",
                "اربط المشروع بمستودع GitHub لعرض طلبات السحب.",
              )
            : !items.some(matchesScope)
              ? MESSAGES.reviewsEmpty(L)
              : MESSAGES.reviewsNoMatch(L),
        ),
      );
      return;
    }
    const box = el("div", "reviews-rows");
    box.setAttribute("role", "listbox");
    box.setAttribute("aria-label", MESSAGES.reviewsListLabel(L));
    list.append(box);
    let drawn = 0;
    for (const group of REVIEW_GROUP_ORDER) {
      const members = rows.filter((item) => item.group === group);
      if (members.length === 0) continue;
      const section = el("div", `reviews-group reviews-group--${group}`);
      section.setAttribute("role", "group");
      const title = `${MESSAGES.reviewsGroup(group, L)} · ${members.length}`;
      section.setAttribute("aria-label", title);
      const collapsed = group === "drafts" && !draftsOpen;
      if (group === "drafts") {
        const toggle = button(title, "reviews-group-head", () => {
          draftsOpen = !draftsOpen;
          saveViewState();
          renderList();
          document
            .querySelector<HTMLElement>(".reviews-group--drafts .reviews-group-head")
            ?.focus();
        });
        toggle.setAttribute("aria-expanded", String(!collapsed));
        section.append(toggle);
      } else {
        section.append(el("div", "reviews-group-head", title));
      }
      box.append(section);
      if (collapsed) continue;
      for (const item of members) {
        // The selected row is always drawn, even past the cap.
        if (drawn >= renderCap && keyOf(item) !== selected) continue;
        section.append(renderRow(item));
        drawn += 1;
      }
    }
    const hidden = rows.filter((item) => item.group !== "drafts" || draftsOpen).length - drawn;
    if (hidden > 0) {
      const more = button(
        MESSAGES.reviewsShowMoreRows(Math.min(REVIEWS_RENDER_CAP, hidden), L),
        "reviews-btn reviews-more",
        () => {
          renderCap += REVIEWS_RENDER_CAP;
          renderList();
          document.querySelector<HTMLElement>(".reviews-more")?.focus();
        },
      );
      list.append(more);
    }
    syncRows(hadFocus);
  }

  function renderRow(item: ReviewListItem): HTMLElement {
    const key = keyOf(item);
    const row = el("button", "reviews-grid reviews-row");
    row.type = "button";
    row.dataset.key = key;
    row.setAttribute("role", "option");
    row.addEventListener("click", () => void open(key));

    const main = el("span", "reviews-row-main");
    const title = el("span", "reviews-row-title");
    title.append(
      el("span", "mono reviews-num", `#${item.pr.number}`),
      el("span", undefined, item.pr.title),
    );
    const chips = el("span", "reviews-chips");
    chips.append(isolated("reviews-repo mono", repoName(item.pr.repo)), linkChip(item));
    if (item.pr.isDraft) chips.append(el("span", "reviews-chip", MESSAGES.reviewsDraft(L)));
    const ci = item.pr.checks;
    if (ci !== undefined) {
      chips.append(
        el(
          "span",
          `reviews-chip reviews-chip--ci-${ci}`,
          `${CI_GLYPH[ci]} ${MESSAGES.reviewsCi(ci, L)}`,
        ),
      );
    }
    if (item.pr.mergeable === "CONFLICTING") {
      chips.append(
        el("span", "reviews-chip reviews-chip--conflicts", MESSAGES.reviewsConflicts(L)),
      );
    }
    if (item.prThread !== undefined) {
      chips.append(
        el(
          "span",
          `reviews-chip reviews-chip--prthread-${item.prThread.turn}`,
          MESSAGES.reviewsPrThread(item.prThread.turn, L, item.prThread.status),
        ),
      );
    }
    if (
      item.fixRoom !== undefined &&
      (item.fixRoom.state === "joined" ||
        item.fixRoom.state === "open" ||
        item.fixRoom.state === "closed")
    ) {
      chips.append(
        el(
          "span",
          `reviews-chip reviews-chip--fixroom reviews-chip--fixroom-${item.fixRoom.state}`,
          MESSAGES.reviewsFixRoom(item.fixRoom.state, L),
        ),
      );
    }
    if (item.stale) {
      row.classList.add("reviews-row--stale");
      chips.append(el("span", "reviews-chip reviews-chip--stale", MESSAGES.reviewsStaleRequest(L)));
    }
    main.append(title, chips);
    const signals = el("span", "reviews-signals");
    const { additions, deletions, changedFiles, createdAt, updatedAt } = item.pr;
    if (additions !== undefined && deletions !== undefined && changedFiles !== undefined) {
      signals.append(
        el("span", undefined, MESSAGES.reviewsSize(additions, deletions, changedFiles, L)),
      );
    }
    if (createdAt !== undefined) {
      signals.append(agoNode("opened", createdAt));
    }
    if (updatedAt !== undefined) {
      signals.append(agoNode("updated", updatedAt));
    }
    if (signals.childNodes.length > 0) main.append(signals);

    const state = stateOf(item);
    const stateCell = el("span", `reviews-state mono reviews-state--${state.kind}`);
    stateCell.append(dot(state.kind), el("span", undefined, state.text));

    const last =
      item.lastActivity === 0
        ? el("span", "reviews-last mono", "—")
        : agoNode("last", item.lastActivity, "reviews-last mono");
    row.append(main, stateCell, last);
    return row;
  }

  /** The row the keyboard is on, if it is still in the visible list. */
  function rowKeys(): string[] {
    return [...document.querySelectorAll<HTMLElement>("#reviews-list .reviews-row")].map(
      (row) => row.dataset.key ?? "",
    );
  }

  /** Selected state, the one tab stop and (optionally) focus, in place. */
  function syncRows(focus: boolean): void {
    const keys = rowKeys();
    const current =
      cursor !== undefined && keys.includes(cursor)
        ? cursor
        : selected !== undefined && keys.includes(selected)
          ? selected
          : undefined;
    const stop = current ?? keys[0];
    for (const row of document.querySelectorAll<HTMLElement>("#reviews-list .reviews-row")) {
      const key = row.dataset.key;
      row.setAttribute("aria-selected", String(key === current));
      row.classList.toggle("reviews-row--on", key === selected);
      row.tabIndex = key === stop ? 0 : -1;
      if (focus && key === current) row.focus();
    }
  }

  function moveCursor(delta: 1 | -1): void {
    const keys = rowKeys();
    if (keys.length === 0) return;
    const at = cursor !== undefined && keys.includes(cursor) ? keys.indexOf(cursor) : -1;
    const base = at >= 0 ? at : selected !== undefined ? keys.indexOf(selected) : -1;
    const next = base < 0 ? (delta === 1 ? 0 : keys.length - 1) : base + delta;
    cursor = keys[Math.min(keys.length - 1, Math.max(0, next))];
    syncRows(true);
  }

  function openOnGithub(prKey: string): void {
    void api
      .reviewsOpenOnGithub(prKey)
      .catch(() => showNotice(MESSAGES.reviewsOpenGithubFailed(L), true));
  }

  function onKeydown(event: KeyboardEvent): void {
    const action = REVIEWS_KEYMAP[event.key];
    if (action === undefined || event.defaultPrevented) return;
    const page = document.getElementById("view-reviews");
    if (page === null || page.hidden) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target instanceof Element ? event.target : document.activeElement;
    const composer = document.getElementById("reviews-reply-input");
    if (action === "escape") {
      if (replyTo !== undefined) {
        replyTo = undefined;
        renderThread();
      } else if (picking) {
        picking = false;
        renderThread();
      } else if (composer !== null && document.activeElement === composer) {
        composer.blur();
      } else return;
      event.preventDefault();
      return;
    }
    if (isTyping(target) || isTyping(document.activeElement)) return;
    switch (action) {
      case "next":
      case "prev":
        event.preventDefault();
        moveCursor(action === "next" ? 1 : -1);
        return;
      case "open": {
        // Only a row: Enter on Reply or Approve keeps its own activation.
        const row = target?.closest<HTMLElement>(".reviews-row") ?? null;
        if (row?.dataset.key === undefined) return;
        event.preventDefault();
        void open(row.dataset.key);
        return;
      }
      case "reply":
        if (composer === null || selected === undefined) return;
        event.preventDefault();
        if (replyTo !== undefined) {
          replyTo = undefined;
          renderThread();
        }
        document.getElementById("reviews-reply-input")?.focus();
        return;
      case "deliver": {
        const prKey = selected;
        if (prKey === undefined || !thread?.comments.some((c) => c.state === "queued")) return;
        event.preventDefault();
        void deliver(() => api.reviewsDeliverNow(prKey));
        return;
      }
      case "github":
        if (selected === undefined) return;
        event.preventDefault();
        openOnGithub(selected);
        return;
      case "search":
        event.preventDefault();
        search.focus();
        return;
    }
  }
  detachKeys?.();
  document.addEventListener("keydown", onKeydown);
  detachKeys = () => document.removeEventListener("keydown", onKeydown);

  function showNotice(text: string, bad: boolean, detail?: string): void {
    notice = detail === undefined ? { text, bad } : { text, bad, detail };
    const node = document.getElementById("reviews-notice");
    if (node === null) return;
    node.hidden = false;
    node.classList.toggle("reviews-notice--bad", bad);
    fillNotice(node, notice);
  }

  /** The notice line, plus gh's own words (cleaned, capped) as a muted second line. */
  function fillNotice(node: HTMLElement, value: { text: string; detail?: string }): void {
    setText(node, value.text);
    if (value.detail === undefined || value.detail === "") return;
    const line = el("div", "reviews-notice-detail");
    setText(line, value.detail.slice(0, 300));
    node.append(line);
  }

  /** A refused action: the known refusals in words, anything else as "did not work" with the raw text underneath. */
  function showFailure(error: string): void {
    const known = MESSAGES.reviewsKnownError(error, L);
    if (known !== undefined) showNotice(known, true);
    else {
      const detail = cleanText(error).trim();
      showNotice(MESSAGES.reviewsActionFailed(L), true, detail === "" ? undefined : detail);
    }
  }

  /** Runs a delivery action and says whether it went out, or why not. An
   *  instruction (`queues`) that cannot go out now stays queued and pastes later. */
  async function deliver(
    run: () => Promise<
      { sent: true } | { sent: false; wait: DeliveryWait; pendingId?: string; duplicate?: boolean }
    >,
    queues = false,
  ) {
    try {
      const outcome = await run();
      if (outcome.sent) showNotice(MESSAGES.reviewsSent(L), false);
      else if (queues && outcome.duplicate === true) {
        showNotice(MESSAGES.reviewsAlreadyWaiting(L), false);
      } else if (queues) showNotice(MESSAGES.reviewsInstructionQueued(L), false);
      else showNotice(MESSAGES.reviewsNotSent(MESSAGES.reviewsWait(outcome.wait, L), L), true);
    } catch {
      showNotice(MESSAGES.reviewsActionFailed(L), true);
    }
  }

  async function cancelPending(prKey: string, id: string): Promise<void> {
    try {
      await api.reviewsCancelInstruction(prKey, id);
    } catch {
      showNotice(MESSAGES.reviewsActionFailed(L), true);
      return;
    }
    await refresh(prKey);
  }

  async function link(prKey: string, paneKey: string | null): Promise<void> {
    picking = false;
    try {
      await api.reviewsLink(prKey, paneKey);
    } catch {
      showNotice(MESSAGES.reviewsActionFailed(L), true);
    }
    await refresh(prKey, { panes: true });
  }

  function picker(prKey: string, options: ReviewsPane[], unlink: boolean): HTMLSelectElement {
    const select = el("select", "reviews-select reviews-picker");
    select.setAttribute("aria-label", MESSAGES.reviewsChooseTab(L));
    const placeholder = el("option", undefined, MESSAGES.reviewsChooseTab(L));
    placeholder.value = "";
    select.append(placeholder);
    for (const pane of options) {
      const option = el("option", undefined, pane.label);
      option.value = pane.paneKey;
      select.append(option);
    }
    if (unlink) {
      const option = el("option", undefined, MESSAGES.reviewsUnlink(L));
      option.value = UNLINK;
      select.append(option);
    }
    select.addEventListener("change", () => {
      if (select.value === "") return;
      void link(prKey, select.value === UNLINK ? null : select.value);
    });
    return select;
  }

  function linkBar(prKey: string, current: ReviewThread): HTMLElement {
    const bar = el("div", "reviews-linkbar");
    const linkResult: LinkResult = current.link;
    if (linkResult.kind === "linked") {
      bar.append(isolated("reviews-chip reviews-chip--linked mono", paneLabel(linkResult.paneKey)));
      bar.append(
        el(
          "span",
          "reviews-muted",
          linkResult.how === "auto"
            ? MESSAGES.reviewsLinkedAuto(current.pr.headRef, L)
            : MESSAGES.reviewsLinkedManual(L),
        ),
      );
    } else if (linkResult.kind === "ambiguous") {
      bar.append(el("span", "reviews-muted", MESSAGES.reviewsAmbiguous(L)));
      bar.append(
        picker(
          prKey,
          linkResult.paneKeys.map((paneKey) => ({ paneKey, label: paneLabel(paneKey) })),
          false,
        ),
      );
    } else {
      bar.append(el("span", "reviews-chip mono", MESSAGES.reviewsChipNone(L)));
    }
    if (current.waitReason !== null) {
      const stuck = STUCK.has(current.waitReason);
      const wait = el("span", `reviews-wait mono reviews-state--${stuck ? "waiting" : "queued"}`);
      wait.append(
        dot(stuck ? "waiting" : "queued"),
        el("span", undefined, MESSAGES.reviewsWait(current.waitReason, L)),
      );
      bar.append(wait);
    }
    for (const waiting of current.pending) {
      const row = el("div", "reviews-pending");
      row.append(
        el(
          "span",
          "reviews-muted",
          waiting.kind === "review"
            ? MESSAGES.reviewsPendingReview(hhmm(waiting.at), L)
            : MESSAGES.reviewsPendingSummary(hhmm(waiting.at), L),
        ),
        button(MESSAGES.reviewsCancelPending(L), "reviews-link", () => {
          void cancelPending(prKey, waiting.id);
        }),
      );
      bar.append(row);
    }
    bar.append(el("span", "reviews-spacer"));
    if (linkResult.kind === "linked") {
      const paneKey = linkResult.paneKey;
      bar.append(button(MESSAGES.reviewsOpenTab(L), "reviews-link", () => deps.openPane(paneKey)));
    }
    if (linkResult.kind !== "ambiguous") {
      bar.append(
        button(
          linkResult.kind === "linked" ? MESSAGES.reviewsChangeLink(L) : MESSAGES.reviewsLinkTab(L),
          "reviews-btn reviews-btn--small",
          () => {
            picking = !picking;
            renderThread();
            if (picking) {
              // The choices are the panes open right now.
              void readPanes().then(() => {
                if (picking && selected === prKey) renderThread();
              });
            }
          },
        ),
      );
    }
    if (picking && linkResult.kind !== "ambiguous") {
      const choices = [...paneLabels].map(([paneKey, label]) => ({ paneKey, label }));
      const row = el("div", "reviews-pickrow");
      if (choices.length === 0) row.append(el("span", "reviews-muted", MESSAGES.reviewsNoTabs(L)));
      row.append(picker(prKey, choices, linkResult.kind === "linked"));
      bar.append(row);
    }
    return bar;
  }

  function loginOf(): string {
    return status?.gh?.kind === "ok" ? status.gh.login : "";
  }

  function openConfirm(kind: "approve" | "request-changes" | "checkout", prKey: string): void {
    confirming = { kind, prKey };
    confirmBody = "";
    renderThread();
    document.getElementById("reviews-confirm-body")?.focus();
  }

  function closeConfirm(): void {
    confirming = undefined;
    confirmBody = "";
    renderThread();
  }

  /** The inline step before a GitHub write or a branch switch: never one click. */
  function confirmPanel(prKey: string, current: ReviewThread): HTMLElement | null {
    if (confirming?.prKey !== prKey) return null;
    const kind = confirming.kind;
    const panel = el("div", "reviews-confirm");
    panel.setAttribute("role", "group");
    const { pr } = current;
    let primary: HTMLButtonElement;
    if (kind === "checkout") {
      // The branch name is someone else's text: isolated, so it cannot reorder the sentence.
      panel.append(
        chipWithName(
          "reviews-confirm-text",
          (name) =>
            MESSAGES.reviewsConfirmCheckout(cleanText(current.checkoutProject ?? ""), name, L),
          pr.headRef,
        ),
      );
      primary = buttonWithName(
        (name) => MESSAGES.reviewsCheckout(name, L),
        pr.headRef,
        "reviews-btn reviews-btn--accent",
        () => {
          void runCheckout(prKey);
        },
      );
    } else {
      panel.append(
        el(
          "div",
          "reviews-confirm-text",
          kind === "approve"
            ? MESSAGES.reviewsConfirmApprove(pr.number, loginOf(), L)
            : MESSAGES.reviewsConfirmRequestChanges(pr.number, loginOf(), L),
        ),
      );
      const field = el("textarea", "reviews-confirm-body mono");
      field.id = "reviews-confirm-body";
      field.rows = 4;
      field.maxLength = 65_536;
      field.placeholder = MESSAGES.reviewsReviewBody(L);
      field.setAttribute("aria-label", MESSAGES.reviewsReviewBody(L));
      field.value = confirmBody;
      panel.append(field);
      primary = button(
        MESSAGES.reviewsSubmitOnGithub(kind, L),
        "reviews-btn reviews-btn--accent",
        () => void submitReview(prKey, kind),
      );
      const sync = (): void => {
        confirmBody = field.value;
        primary.disabled = actionBusy || (kind === "request-changes" && field.value.trim() === "");
      };
      field.addEventListener("input", sync);
      sync();
    }
    if (kind === "checkout") primary.disabled = actionBusy;
    panel.append(primary, button(MESSAGES.reviewsCancel(L), "reviews-btn", closeConfirm));
    return panel;
  }

  async function submitReview(prKey: string, kind: "approve" | "request-changes"): Promise<void> {
    if (actionBusy) return;
    const body = confirmBody;
    actionBusy = true;
    try {
      const outcome = await api.reviewsSubmitReview(prKey, kind, body);
      if (outcome.ok) {
        confirming = undefined;
        confirmBody = "";
        showNotice(MESSAGES.reviewsReviewSubmitted(L), false);
      } else {
        showFailure(outcome.error);
      }
    } catch {
      showNotice(MESSAGES.reviewsActionFailed(L), true);
    }
    actionBusy = false;
    await refresh(prKey);
  }

  async function runCheckout(prKey: string): Promise<void> {
    if (actionBusy) return;
    actionBusy = true;
    confirming = undefined;
    try {
      const outcome = await api.reviewsCheckout(prKey);
      if (outcome.ok) deps.openPane(outcome.paneKey);
      else {
        showNotice(
          outcome.reason === "no-project"
            ? MESSAGES.reviewsNoProject(L)
            : MESSAGES.reviewsActionFailed(L),
          true,
        );
      }
    } catch {
      showNotice(MESSAGES.reviewsActionFailed(L), true);
    }
    actionBusy = false;
    await refresh(prKey, { panes: true });
  }

  async function resolveThread(
    prKey: string,
    info: { id: string; resolved: boolean },
  ): Promise<void> {
    try {
      const outcome = await api.reviewsResolveThread(prKey, info.id, !info.resolved);
      if (!outcome.ok) showFailure(outcome.error);
    } catch {
      showNotice(MESSAGES.reviewsActionFailed(L), true);
    }
    await refresh(prKey);
  }

  async function copyLink(url: string): Promise<void> {
    const safe = safeGithubUrl(url);
    if (safe === undefined) {
      showNotice(MESSAGES.reviewsActionFailed(L), true);
      return;
    }
    try {
      await navigator.clipboard.writeText(safe);
      showNotice(MESSAGES.reviewsCopied(L), false);
    } catch {
      showNotice(MESSAGES.reviewsActionFailed(L), true);
    }
  }

  function commentCtx(prKey: string): ReviewCommentCtx {
    return {
      prKey,
      language: L,
      expanded: expandedBodies,
      findingPick: {
        enabled: (entry) => roomAcceptsFindings(thread?.fixRoom) && sendableFinding(entry),
        checked: (id) => pickedFindings?.prKey === prKey && pickedFindings.ids.has(id),
        toggle: (id, on) => {
          if (pickedFindings?.prKey !== prKey) pickedFindings = { prKey, ids: new Set() };
          if (on) pickedFindings.ids.add(id);
          else pickedFindings.ids.delete(id);
          renderThread();
        },
      },
      onToggle: (key) => {
        if (expandedBodies.has(key)) expandedBodies.delete(key);
        else expandedBodies.add(key);
        renderThread();
      },
      onLink: (href) => {
        api.plansOpenLink(href).catch(() => showNotice(MESSAGES.reviewsActionFailed(L), true));
      },
      onReply: (target, author) => {
        replyTo = { id: target, author };
        renderThread();
        document.getElementById("reviews-reply-input")?.focus();
      },
      onDeliver: () => {
        void deliver(() => api.reviewsDeliverNow(prKey));
      },
      onRequeue: (id) => {
        void requeue(prKey, id);
      },
      onResolve: (id, resolved) => {
        void resolveThread(prKey, { id, resolved: !resolved });
      },
    };
  }

  /** Who, where it merges, when it last moved, labels, assignees and the description. */
  function threadMeta(prKey: string, current: ReviewThread): HTMLElement {
    const pr = current.pr;
    const meta = el("div", "reviews-thread-meta");
    const line = el("div", "reviews-meta-line");
    line.append(el("span", "reviews-muted", MESSAGES.reviewsAuthorLine(pr.author, L)));
    if (pr.isDraft) line.append(el("span", "mono reviews-chip", MESSAGES.reviewsDraft(L)));
    if (pr.baseRef !== undefined && pr.baseRef !== "") {
      line.append(
        el("span", "mono reviews-muted", MESSAGES.reviewsBaseHead(pr.baseRef, pr.headRef, L)),
      );
    }
    if (pr.lastCommitAt !== undefined) {
      line.append(agoNode("pushed", pr.lastCommitAt, "reviews-muted"));
    }
    meta.append(line);
    const labels = pr.labels ?? [];
    if (labels.length > 0) {
      const row = el("div", "reviews-meta-line");
      row.setAttribute("aria-label", MESSAGES.reviewsLabels(L));
      row.append(...labels.map((name) => el("span", "mono reviews-chip", name)));
      meta.append(row);
    }
    const assignees = pr.assignees ?? [];
    if (assignees.length > 0) {
      const row = el("div", "reviews-meta-line");
      row.append(
        el(
          "span",
          "reviews-muted",
          `${MESSAGES.reviewsAssignees(L)}: ${assignees.map((a) => `@${a}`).join(", ")}`,
        ),
      );
      meta.append(row);
    }
    if (pr.body !== undefined && pr.body.trim() !== "") {
      const key = `${prKey}:__desc`;
      const open = expandedBodies.has(key);
      const toggle = button(MESSAGES.reviewsDescription(L), "reviews-link", () => {
        if (expandedBodies.has(key)) expandedBodies.delete(key);
        else expandedBodies.add(key);
        renderThread();
      });
      toggle.setAttribute("aria-expanded", String(open));
      meta.append(toggle);
      if (open) {
        const rendered = renderReviewBody(cleanText(pr.body), {
          onLink: (href) => {
            api.plansOpenLink(href).catch(() => showNotice(MESSAGES.reviewsActionFailed(L), true));
          },
          expanded: true,
          isBot: false,
          language: L,
        });
        const body = el("div", "reviews-body reviews-desc");
        const bodyLanguage = detectLanguage(pr.body);
        body.dir = bodyLanguage === "ar" ? "rtl" : "ltr";
        body.append(rendered.node);
        meta.append(body);
      }
    }
    return meta;
  }

  async function requeue(prKey: string, commentId: string): Promise<void> {
    try {
      const ok = await api.reviewsRequeue(prKey, commentId);
      showNotice(ok ? MESSAGES.reviewsRequeued(L) : MESSAGES.reviewsActionFailed(L), !ok);
    } catch {
      showNotice(MESSAGES.reviewsActionFailed(L), true);
    }
  }

  /** Only a joined or open room takes findings; a closed, offered or denied one does not. */
  function roomAcceptsFindings(room: { state: string } | undefined): boolean {
    return room !== undefined && (room.state === "joined" || room.state === "open");
  }

  /** A comment the fix room may be sent: waiting or history, not held back, not Jarvis's own. */
  function sendableFinding(entry: QueuedComment): boolean {
    return (
      (entry.state === "queued" || entry.state === "history") &&
      entry.held !== true &&
      !entry.comment.body.includes(JARVIS_MARKER)
    );
  }

  /** What Send findings will post: the ticked comments (`ids`), or with none ticked the service's
   *  default set (`ids` empty: the service picks it again, so the count here is what it sends). */
  function findingPlan(prKey: string, current: ReviewThread): { ids: string[]; count: number } {
    const ticked = pickedFindings?.prKey === prKey ? pickedFindings.ids : undefined;
    const chosen = current.comments
      .filter((e) => sendableFinding(e) && ticked?.has(e.comment.id) === true)
      .map((e) => e.comment.id);
    if (chosen.length > 0) return { ids: chosen, count: chosen.length };
    return { ids: [], count: current.defaultFindings?.length ?? 0 };
  }

  async function sendFindings(prKey: string, team: string, ids: string[]): Promise<void> {
    if (actionBusy) return;
    actionBusy = true;
    try {
      const outcome = await api.reviewsSendFindings(prKey, team, ids);
      if (outcome.ok) {
        pickedFindings = undefined;
        showNotice(MESSAGES.reviewsFindingsSent(L), false);
      } else {
        showFailure(outcome.error);
      }
    } catch {
      showNotice(MESSAGES.reviewsActionFailed(L), true);
    }
    actionBusy = false;
    renderThread();
  }

  async function sendReply(prKey: string, input: HTMLTextAreaElement): Promise<void> {
    const body = input.value.trim();
    if (body === "") return;
    if (body.length > REVIEW_REPLY_MAX) {
      showNotice(MESSAGES.reviewsReplyTooLong(REVIEW_REPLY_MAX, L), true);
      return;
    }
    if (sending.has(prKey)) return;
    const target = replyTo?.id;
    const sent = input.value;
    sending.add(prKey);
    syncSending(prKey);
    try {
      await api.reviewsReply(prKey, body, target);
      // The composer may have been rebuilt while the post was in flight, so
      // clear the stored draft and whichever box now shows this PR, but only
      // if it still holds what was sent.
      if (drafts.get(prKey) === sent) drafts.delete(prKey);
      if (input.value === sent) input.value = "";
      if (selected === prKey) {
        const visible = document.getElementById("reviews-reply-input");
        if (visible instanceof HTMLTextAreaElement && visible.value === sent) visible.value = "";
        replyTo = undefined;
        notice = undefined;
        renderThread();
      }
    } catch {
      showNotice(MESSAGES.reviewsReplyFailed(L), true);
    } finally {
      sending.delete(prKey);
      syncSending(prKey);
    }
  }

  /** Disables the composer while a reply to this PR is posting. */
  function syncSending(prKey: string, node?: HTMLElement): void {
    if (selected !== prKey) return;
    const form = node ?? document.getElementById("reviews-reply");
    if (form === null) return;
    const busy = sending.has(prKey);
    const submit = form.querySelector<HTMLButtonElement>("button[type=submit]");
    if (submit !== null) {
      submit.disabled = busy;
      if (busy) submit.setAttribute("aria-busy", "true");
      else submit.removeAttribute("aria-busy");
    }
    const input = form.querySelector("textarea");
    if (input !== null) input.readOnly = busy;
  }

  /** The "Replying to" row and the placeholder follow state; the form, its
   *  text, caret and focus are left alone. */
  function syncComposer(form: HTMLElement): void {
    form.querySelector(".reviews-replying")?.remove();
    if (replyTo !== undefined) {
      const target = el("div", "reviews-replying");
      target.append(
        el("span", "mono", MESSAGES.reviewsReplyingTo(replyTo.author, L)),
        button(MESSAGES.reviewsCancel(L), "reviews-link", () => {
          replyTo = undefined;
          renderThread();
        }),
      );
      form.prepend(target);
    }
    if (selected !== undefined) syncSending(selected, form);
    const input = form.querySelector("textarea");
    if (input !== null) {
      const login = status?.gh?.kind === "ok" ? status.gh.login : "";
      input.placeholder = MESSAGES.reviewsReplyPlaceholder(login, L);
    }
  }

  function composer(prKey: string): HTMLElement {
    const form = el("form", "reviews-composer");
    form.id = "reviews-reply";
    const label = el("label", "reviews-sr", MESSAGES.reviewsReplyLabel(L));
    label.htmlFor = "reviews-reply-input";
    // A textarea: replies are often several lines. Enter is a newline;
    // Cmd/Ctrl+Enter (or the Reply button) sends.
    const input = el("textarea", "reviews-input reviews-reply-input");
    input.id = "reviews-reply-input";
    input.dir = "auto";
    input.rows = 2;
    input.maxLength = REVIEW_REPLY_MAX;
    input.value = drafts.get(prKey) ?? "";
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
    const submit = el("button", "reviews-btn reviews-btn--primary", MESSAGES.reviewsReply(L));
    submit.type = "submit";
    form.append(label, input, submit);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      void sendReply(prKey, input);
    });
    syncComposer(form);
    return form;
  }

  function renderThread(): void {
    const pane = $("reviews-thread");
    // A half-typed reply survives re-renders through `drafts`, keyed by PR;
    // for the PR already on screen the form node itself is kept too.
    if (selected === undefined) {
      renderedPr = undefined;
      pane.replaceChildren(el("div", "reviews-empty", MESSAGES.reviewsPickPr(L)));
      return;
    }
    if (thread === undefined) {
      renderedPr = undefined;
      if (threadError === undefined) {
        pane.replaceChildren();
        return;
      }
      const failed = threadError === "failed";
      const box = el(
        "div",
        "reviews-empty reviews-thread-error",
        failed ? MESSAGES.reviewsThreadFailed(L) : MESSAGES.reviewsThreadGone(L),
      );
      box.setAttribute("role", "alert");
      if (failed) {
        const prKey = selected;
        box.append(
          " ",
          button(
            MESSAGES.reviewsRetry(L),
            "reviews-btn reviews-btn--small",
            () => void loadThread(prKey),
          ),
        );
      }
      pane.replaceChildren(box);
      return;
    }
    const prKey = selected;
    const current = thread;

    const head = el("div", "reviews-thread-head");
    const title = el("span", "reviews-thread-title");
    title.append(
      el("span", "mono reviews-num", `#${current.pr.number}`),
      el("span", undefined, current.pr.title),
    );
    head.append(
      title,
      isolated("mono reviews-muted", current.pr.headRef),
      el("span", "reviews-spacer"),
    );
    if (current.pr.role === "review-requested" && current.link.kind === "linked") {
      const paneKey = current.link.paneKey;
      head.append(
        button(MESSAGES.reviewsAskReview(L), "reviews-btn", () => {
          void deliver(() => api.reviewsSendReview(prKey, paneKey), true);
        }),
      );
    }
    const prThread = current.prThread;
    if (prThread !== undefined && deps.openPrThread !== undefined) {
      const open = deps.openPrThread;
      head.append(
        button(MESSAGES.reviewsOpenPrThread(L), "reviews-btn", () =>
          open(prThread.conv, prThread.root),
        ),
      );
    }
    const room = current.fixRoom;
    if (prThread !== undefined && room !== undefined) {
      if (room.state === "joined" || room.state === "open" || room.state === "closed") {
        const openRoom = deps.openFixRoom;
        if (openRoom !== undefined) {
          head.append(
            button(MESSAGES.reviewsOpenFixRoom(L), "reviews-btn", () =>
              openRoom(prThread.conv, prThread.root),
            ),
          );
        }
      }
      if (roomAcceptsFindings(room)) {
        const plan = findingPlan(prKey, current);
        if (plan.count > 0) {
          head.append(
            button(MESSAGES.reviewsSendFindings(plan.count, L), "reviews-btn", () => {
              void sendFindings(prKey, room.team, plan.ids);
            }),
          );
        }
      }
    } else if (
      prThread !== undefined &&
      room === undefined &&
      prThread.canOpenFixRoom !== false &&
      prThread.status !== "merged" &&
      prThread.status !== "closed" &&
      deps.startFixRoom !== undefined
    ) {
      const start = deps.startFixRoom;
      head.append(
        button(MESSAGES.reviewsStartFixRoom(L), "reviews-btn", () =>
          start({
            conv: prThread.conv,
            root: prThread.root,
            repo: current.pr.repo,
            number: current.pr.number,
            fail: (text) => showNotice(text, true),
            onOpened: () => void refresh(prKey),
          }),
        ),
      );
    }
    const bots = button(MESSAGES.reviewsHideBots(L), "reviews-btn reviews-btn--small", () => {
      hideBots = !hideBots;
      saveViewState();
      renderThread();
    });
    bots.setAttribute("aria-pressed", String(hideBots));
    bots.classList.toggle("reviews-btn--on", hideBots);
    head.append(
      bots,
      button(MESSAGES.reviewsPostSummary(L), "reviews-btn", () => {
        void deliver(() => api.reviewsPostSummary(prKey), true);
      }),
      button(MESSAGES.reviewsOpenGithub(L), "reviews-btn", () => openOnGithub(prKey)),
      button(MESSAGES.reviewsCopyLink(L), "reviews-btn", () => void copyLink(current.pr.url)),
    );
    if (current.link.kind !== "linked") {
      head.append(
        buttonWithName(
          (name) => MESSAGES.reviewsCheckout(name, L),
          current.pr.headRef,
          "reviews-btn",
          () => {
            if (current.checkoutProject === undefined) {
              showNotice(MESSAGES.reviewsNoProject(L), true);
              return;
            }
            openConfirm("checkout", prKey);
          },
        ),
      );
    }
    // Reviewing someone else's PR writes to GitHub: only ever offered on a PR that is not mine.
    if (current.pr.role !== "mine") {
      head.append(
        button(MESSAGES.reviewsApprove(L), "reviews-btn", () => openConfirm("approve", prKey)),
        button(MESSAGES.reviewsRequestChanges(L), "reviews-btn", () =>
          openConfirm("request-changes", prKey),
        ),
      );
    }

    head.append(threadMeta(prKey, current));

    const oldForm = renderedPr === prKey ? pane.querySelector<HTMLElement>("#reviews-reply") : null;
    const oldPicker = pane.querySelector<HTMLSelectElement>("select.reviews-picker");
    const picked = oldPicker?.value;
    const pickerFocused = oldPicker !== null && document.activeElement === oldPicker;
    const bar = linkBar(prKey, current);
    const confirmNode = confirmPanel(prKey, current);
    const bodyField = document.getElementById("reviews-confirm-body") as HTMLTextAreaElement | null;
    const bodyFocused = bodyField !== null && document.activeElement === bodyField;
    const bodyCaret = bodyField?.selectionStart ?? 0;
    const barParts = confirmNode === null ? [bar] : [bar, confirmNode];

    const noticeNode = el("div", "reviews-notice");
    noticeNode.id = "reviews-notice";
    noticeNode.setAttribute("role", "status");
    noticeNode.hidden = notice === undefined;
    if (notice !== undefined) {
      noticeNode.classList.toggle("reviews-notice--bad", notice.bad);
      fillNotice(noticeNode, notice);
    }

    const shown = current.comments.filter((entry) => !(hideBots && entry.comment.isBot));
    const rows = renderThreadSections(buildThreadModel(shown, current.threads), commentCtx(prKey), {
      all: current.comments,
    });
    const oldList = oldForm === null ? null : pane.querySelector<HTMLElement>(".reviews-comments");
    const comments = oldList ?? el("div", "reviews-comments");
    const scrollTop = comments.scrollTop;
    comments.replaceChildren(...rows);

    const newPicker = bar.querySelector<HTMLSelectElement>("select.reviews-picker");
    if (newPicker !== null && picked !== undefined && picked !== "") {
      if ([...newPicker.options].some((option) => option.value === picked)) {
        newPicker.value = picked;
      }
    }

    if (oldForm === null) {
      pane.replaceChildren(head, ...barParts, noticeNode, comments, composer(prKey));
    } else {
      // Everything but the form and the comment list is swapped; the form is
      // never detached, so focus, caret and selection stay put.
      for (const child of [...pane.children]) {
        if (child !== oldForm && child !== comments) child.remove();
      }
      oldForm.before(head, ...barParts, noticeNode, comments);
      syncComposer(oldForm);
      comments.scrollTop = scrollTop;
    }
    if (pickerFocused) newPicker?.focus();
    if (bodyFocused) {
      const next = document.getElementById("reviews-confirm-body") as HTMLTextAreaElement | null;
      next?.focus();
      next?.setSelectionRange(bodyCaret, bodyCaret);
    }
    renderedPr = prKey;
  }

  renderThread();
  renderBanner();
  return { refresh: () => refresh(null), open, scope };
}
