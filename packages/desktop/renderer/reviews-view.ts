import type { DeliveryWait, LinkResult, QueuedComment } from "@jarvis/core";
import type { RendererApi } from "../src/ipc.js";
import { MESSAGES, PRIMARY_LANGUAGE } from "../src/messages.js";
import { fileIcon } from "./file-icons.js";
import type {
  PollOutcome,
  ReviewListItem,
  ReviewStatus,
  ReviewThread,
} from "../src/review-service.js";
import { detectLanguage, formatAgo } from "./format.js";
import { cleanText } from "./collab-text.js";
import { renderReviewBody } from "./review-markdown.js";

/** core's REVIEW_MARKER (reviews/types.ts), which the renderer cannot import
 *  as a value; reviews-view.test.ts pins the two equal. */
export const JARVIS_MARKER = "<!-- jarvis:auto -->";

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
};

export type ReviewsView = {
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
/** GitHub's own limit on a comment body; longer is refused before IPC. */
export const REVIEW_REPLY_MAX = 65_536;
/** While the page is visible, `reviewsStatus` is re-read this often (the
 *  listening line and the banners only), so a dead poller reads stale. */
export const REVIEWS_STATUS_POLL_MS = 30_000;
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
  let notice: { text: string; bad: boolean } | undefined;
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
  const poll = $("reviews-poll");
  poll.setAttribute("aria-label", MESSAGES.reviewsCheckNow(L));
  poll.title = MESSAGES.reviewsCheckNow(L);
  poll.addEventListener("click", () => void pollNow());
  syncPollButtons();
  search.addEventListener("input", () => renderList());
  repoSelect.addEventListener("change", () => renderList());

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
    cursor = prKey;
    renderList();
    await loadThread(prKey);
  }

  function renderBadge(): void {
    const badge = document.getElementById("nav-reviews-count");
    if (badge === null) return;
    // The number of PRs that need you, the same count the phone's Home shows.
    const total = items.filter((item) => item.attention !== null).length;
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
  function filtered(role: RoleTab = roleTab): ReviewListItem[] {
    const query = search.value.trim().toLowerCase();
    const repo = repoSelect.value;
    return items.filter((item) => {
      if (repo !== "" && item.pr.repo !== repo) return false;
      if (role !== "" && item.pr.role !== role) return false;
      if (query === "") return true;
      const haystack = `#${item.pr.number} ${item.pr.title} ${item.pr.repo} ${item.pr.headRef}`;
      return haystack.toLowerCase().includes(query);
    });
  }

  function renderRepoOptions(): void {
    const repos = [...new Set(items.map((item) => item.pr.repo))].sort();
    const current = repoSelect.value;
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
          items.length === 0 ? MESSAGES.reviewsEmpty(L) : MESSAGES.reviewsNoMatch(L),
        ),
      );
      return;
    }
    const box = el("div", "reviews-rows");
    box.setAttribute("role", "listbox");
    box.setAttribute("aria-label", MESSAGES.reviewsListLabel(L));
    list.append(box);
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
      for (const item of members) section.append(renderRow(item));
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
      signals.append(
        el("span", undefined, MESSAGES.reviewsOpened(formatAgo(createdAt, now(), L), L)),
      );
    }
    if (updatedAt !== undefined) {
      signals.append(
        el("span", undefined, MESSAGES.reviewsUpdated(formatAgo(updatedAt, now(), L), L)),
      );
    }
    if (signals.childNodes.length > 0) main.append(signals);

    const state = stateOf(item);
    const stateCell = el("span", `reviews-state mono reviews-state--${state.kind}`);
    stateCell.append(dot(state.kind), el("span", undefined, state.text));

    const last = el(
      "span",
      "reviews-last mono",
      item.lastActivity === 0 ? "—" : formatAgo(item.lastActivity, now(), L),
    );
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

  function showNotice(text: string, bad: boolean): void {
    notice = { text, bad };
    const node = document.getElementById("reviews-notice");
    if (node === null) return;
    node.hidden = false;
    node.classList.toggle("reviews-notice--bad", bad);
    setText(node, text);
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
        showNotice(outcome.error === "" ? MESSAGES.reviewsActionFailed(L) : outcome.error, true);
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
      if (!outcome.ok)
        showNotice(outcome.error === "" ? MESSAGES.reviewsActionFailed(L) : outcome.error, true);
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

  function commentNode(
    prKey: string,
    entry: QueuedComment,
    all: QueuedComment[],
    threadInfos: readonly { id: string; resolved: boolean; rootCommentId: string }[],
  ): HTMLElement {
    const { comment, state } = entry;
    const article = el("article", `reviews-comment reviews-comment--${state}`);
    if (comment.inReplyTo !== undefined) article.classList.add("reviews-comment--reply");

    const head = el("div", "reviews-comment-head");
    const own = state === "own";
    head.append(
      el(
        "span",
        `mono reviews-author${own ? " reviews-author--own" : ""}`,
        own ? MESSAGES.reviewsYou(L) : `@${comment.author}`,
      ),
    );
    const where =
      comment.kind === "review-inline" && comment.path !== undefined
        ? `${comment.path}${comment.line === undefined ? "" : `:${comment.line}`}`
        : comment.kind === "review-body"
          ? MESSAGES.reviewsKindReview(L)
          : MESSAGES.reviewsKindIssue(L);
    if (comment.kind === "review-inline" && comment.path !== undefined) {
      const parts = comment.path.split("/");
      const folder = parts.length > 1 ? parts[parts.length - 2] : undefined;
      head.append(
        fileIcon(
          parts[parts.length - 1] ?? comment.path,
          folder === undefined ? {} : { parent: folder },
        ),
      );
    }
    head.append(
      el(
        "span",
        `mono reviews-where${comment.kind === "review-inline" ? " reviews-where--path" : ""}`,
        where,
      ),
    );
    head.append(el("span", "reviews-spacer"));
    if (roomAcceptsFindings(thread?.fixRoom) && sendableFinding(entry)) {
      const box = document.createElement("input");
      box.type = "checkbox";
      box.className = "reviews-pick";
      box.checked = pickedFindings?.prKey === prKey && pickedFindings.ids.has(comment.id);
      box.setAttribute("aria-label", MESSAGES.reviewsIncludeFinding(L));
      box.addEventListener("change", () => {
        if (pickedFindings?.prKey !== prKey) pickedFindings = { prKey, ids: new Set() };
        if (box.checked) pickedFindings.ids.add(comment.id);
        else pickedFindings.ids.delete(comment.id);
        renderThread();
      });
      head.append(box);
    }

    if (state === "queued") {
      head.append(
        el(
          "span",
          "mono reviews-state--queued",
          MESSAGES.reviewsCommentQueued(hhmm(comment.createdAt), L),
        ),
      );
      head.append(
        button(
          MESSAGES.reviewsDeliverNow(L),
          "reviews-btn reviews-btn--small reviews-btn--accent",
          () => {
            void deliver(() => api.reviewsDeliverNow(prKey));
          },
        ),
      );
    } else if (state === "delivered") {
      const replied = all.some(
        (other) => other.state === "own" && other.comment.inReplyTo === comment.id,
      );
      const text = MESSAGES.reviewsCommentDelivered(
        hhmm(entry.deliveredAt ?? comment.createdAt),
        L,
      );
      head.append(
        el(
          "span",
          "mono reviews-muted",
          replied ? `${text} · ${MESSAGES.reviewsCommentReplied(L)}` : text,
        ),
      );
    } else if (state === "history" && comment.body.includes(JARVIS_MARKER)) {
      // Never queued (core trigger.ts): Jarvis's own marker, so no Send.
      head.append(el("span", "mono reviews-muted", MESSAGES.reviewsCommentSkippedMarker(L)));
    } else if (state === "history") {
      if (entry.held === true) {
        const chip = el("span", "mono reviews-chip reviews-held", MESSAGES.reviewsHeld(L));
        chip.title = MESSAGES.reviewsHeldHint(L);
        head.append(
          chip,
          el("span", "reviews-muted reviews-held-hint", MESSAGES.reviewsHeldHint(L)),
        );
      } else {
        head.append(el("span", "mono reviews-muted", MESSAGES.reviewsCommentHistory(L)));
      }
      head.append(
        button(
          MESSAGES.reviewsSendToSession(L),
          "reviews-btn reviews-btn--small reviews-btn--accent",
          () => {
            void requeue(prKey, comment.id);
          },
        ),
      );
    } else {
      head.append(el("span", "mono reviews-muted", hhmm(comment.createdAt)));
    }
    if (!own && comment.kind === "review-inline") {
      head.append(
        button(MESSAGES.reviewsReply(L), "reviews-btn reviews-btn--small", () => {
          replyTo = { id: replyTargetOf(comment), author: comment.author };
          renderThread();
          document.getElementById("reviews-reply-input")?.focus();
        }),
      );
    }
    const info =
      comment.kind === "review-inline" && comment.inReplyTo === undefined
        ? threadInfos.find((t) => t.rootCommentId === comment.id)
        : undefined;
    if (!own && info !== undefined) {
      head.append(
        button(
          info.resolved ? MESSAGES.reviewsUnresolve(L) : MESSAGES.reviewsResolve(L),
          "reviews-btn reviews-btn--small",
          () => void resolveThread(prKey, info),
        ),
      );
    }
    article.append(head);

    if (comment.diffHunk !== undefined && comment.diffHunk !== "") {
      const hunk = el("pre", "reviews-hunk mono");
      for (const line of comment.diffHunk.split("\n").slice(-6)) {
        const span = el(
          "span",
          line.startsWith("+")
            ? "reviews-hunk-add"
            : line.startsWith("-")
              ? "reviews-hunk-del"
              : undefined,
        );
        span.textContent = `${cleanText(line)}\n`;
        hunk.append(span);
      }
      article.append(hunk);
    }
    const expandKey = `${prKey}:${comment.id}`;
    const expanded = expandedBodies.has(expandKey);
    const toggle = (): void => {
      if (expandedBodies.has(expandKey)) expandedBodies.delete(expandKey);
      else expandedBodies.add(expandKey);
      renderThread();
    };
    const rendered = renderReviewBody(cleanText(comment.body), {
      onLink: (href) => {
        api.plansOpenLink(href).catch(() => showNotice(MESSAGES.reviewsActionFailed(L), true));
      },
      expanded,
      isBot: comment.isBot,
    });
    if (comment.isBot && !expanded) {
      const line = el("div", "reviews-bot-line");
      line.append(
        el("span", "reviews-muted", MESSAGES.reviewsBotCollapsed(comment.author, L)),
        button(MESSAGES.reviewsShowMore(L), "reviews-link", toggle),
      );
      article.append(line);
      return article;
    }
    const body = el("div", "reviews-body");
    const bodyLanguage = detectLanguage(comment.body);
    body.dir = bodyLanguage === "ar" ? "rtl" : "ltr";
    body.classList.toggle("arabic", bodyLanguage === "ar");
    body.append(rendered.node);
    article.append(body);
    if (rendered.collapsible) {
      article.append(
        button(
          expanded ? MESSAGES.reviewsShowLess(L) : MESSAGES.reviewsShowMore(L),
          "reviews-link",
          toggle,
        ),
      );
    }
    return article;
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

  /** The ids to send: those ticked, else every sendable comment. */
  function findingIds(prKey: string, entries: readonly QueuedComment[]): string[] {
    const sendable = entries.filter(sendableFinding).map((e) => e.comment.id);
    const ticked = pickedFindings?.prKey === prKey ? pickedFindings.ids : undefined;
    const chosen = sendable.filter((id) => ticked?.has(id) === true);
    return chosen.length > 0 ? chosen : sendable;
  }

  async function sendFindings(prKey: string, team: string, ids: string[]): Promise<void> {
    if (ids.length === 0 || actionBusy) return;
    actionBusy = true;
    try {
      const outcome = await api.reviewsSendFindings(prKey, team, ids);
      if (outcome.ok) {
        pickedFindings = undefined;
        showNotice(MESSAGES.reviewsFindingsSent(L), false);
      } else {
        showNotice(outcome.error === "" ? MESSAGES.reviewsActionFailed(L) : outcome.error, true);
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
    sending.add(prKey);
    syncSending(prKey);
    try {
      await api.reviewsReply(prKey, body, target);
      drafts.delete(prKey);
      if (selected === prKey) {
        input.value = "";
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
        const ids = findingIds(prKey, current.comments);
        if (ids.length > 0) {
          head.append(
            button(MESSAGES.reviewsSendFindings(ids.length, L), "reviews-btn", () => {
              void sendFindings(prKey, room.team, ids);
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
      setText(noticeNode, notice.text);
    }

    const rows = current.comments
      .filter((entry) => !(hideBots && entry.comment.isBot))
      .map((entry) => commentNode(prKey, entry, current.comments, current.threads ?? []));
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
  return { refresh: () => refresh(null), open };
}

/** GitHub only takes replies to a thread's top-level comment. */
export function replyTargetOf(comment: { id: string; inReplyTo?: string }): string {
  return comment.inReplyTo ?? comment.id;
}
