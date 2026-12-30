// @vitest-environment jsdom
//
// The Reviews page (Task 11). The harness lays down the page's own markup
// straight out of index.html — the region between its "Reviews view"
// markers plus the nav button — so the ids this module looks up and the ids
// the page ships with can never drift apart, then drives the module through
// a fake of the reviews:* bridge members only.
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LinkResult, PullRequest, QueuedComment, ReviewComment } from "@jarvis/core";
import { REVIEW_MARKER } from "@jarvis/core";
import type {
  PollOutcome,
  ReviewListItem,
  ReviewStatus,
  ReviewThread,
} from "../src/review-service.js";
import { MESSAGES } from "../src/messages.js";
import { fileIconFor } from "./file-icons.js";
import {
  initReviews,
  JARVIS_MARKER,
  listTerminalPanes,
  REVIEW_REPLY_MAX,
  REVIEW_WAIT_LABEL_KEYS,
  REVIEWS_RENDER_CAP,
  REVIEWS_SEARCH_DEBOUNCE_MS,
  REVIEWS_TICK_MS,
  REVIEWS_VIEW_STATE_KEY,
  REVIEWS_STATUS_POLL_MS,
  REVIEWS_VIEW_DEBOUNCE_MS,
  type ReviewsApi,
} from "./reviews-view.js";

// Relative to the repository root, where vitest runs — jsdom's
// import.meta.url is not a file: URL (app.test.ts reads styles.css the same way).
const html = readFileSync("packages/desktop/renderer/index.html", "utf8");

function region(start: string, end: string): string {
  const from = html.indexOf(start);
  const to = html.indexOf(end);
  if (from === -1 || to === -1) throw new Error(`index.html has no ${start} … ${end} region`);
  return html.slice(from, to + end.length);
}

function navButton(): string {
  const match = /<button id="nav-reviews"[\s\S]*?<\/button>/.exec(html);
  if (match === null) throw new Error("index.html has no #nav-reviews button");
  return match[0];
}

const PR: PullRequest = {
  repo: "mm/jarvis",
  number: 18,
  title: "PR comment listener",
  headRef: "feat/reviews",
  author: "mm",
  url: "https://github.com/mm/jarvis/pull/18",
  isDraft: false,
  role: "mine",
};
const KEY = "mm/jarvis#18";
const LINKED: LinkResult = { kind: "linked", paneKey: "tab-1", how: "auto" };

function comment(over: Partial<ReviewComment> = {}): ReviewComment {
  return {
    id: "c1",
    kind: "issue",
    author: "colleague",
    isBot: false,
    body: "Can the poller skip draft PRs?",
    createdAt: Date.UTC(2026, 9, 18, 14, 5),
    ...over,
  };
}

function queued(state: QueuedComment["state"], over: Partial<ReviewComment> = {}): QueuedComment {
  return { prKey: KEY, comment: comment(over), state };
}

function item(over: Partial<ReviewListItem> = {}): ReviewListItem {
  return {
    pr: PR,
    link: LINKED,
    queued: 1,
    delivered: 0,
    waitReason: null,
    lastActivity: Date.now() - 60_000,
    pending: 0,
    group: "waiting",
    attention: null,
    stale: false,
    ...over,
  };
}

const OK_STATUS: ReviewStatus = {
  paused: [],
  repos: [],
  gh: { kind: "ok", login: "mmAbdelhay" },
  enabled: true,
  repoErrors: {},
  rateLimitedUntil: null,
  lastOkAt: null,
  intervalSeconds: 60,
  truncated: [],
};

function fakeApi(opts: { status?: ReviewStatus; list?: ReviewListItem[]; thread?: ReviewThread }) {
  let onChanged: (prKey: string | null) => void = () => {};
  const api = {
    reviewsStatus: vi.fn<ReviewsApi["reviewsStatus"]>(async () => opts.status ?? OK_STATUS),
    reviewsList: vi.fn<ReviewsApi["reviewsList"]>(async () => opts.list ?? [item()]),
    reviewsThread: vi.fn<ReviewsApi["reviewsThread"]>(async () => opts.thread),
    reviewsReply: vi.fn<ReviewsApi["reviewsReply"]>(async (_k, body) =>
      comment({ id: "r1", body }),
    ),
    reviewsLink: vi.fn<ReviewsApi["reviewsLink"]>(async () => {}),
    reviewsDeliverNow: vi.fn<ReviewsApi["reviewsDeliverNow"]>(async () => ({
      sent: true as const,
    })),
    reviewsSendReview: vi.fn<ReviewsApi["reviewsSendReview"]>(async () => ({
      sent: true as const,
    })),
    reviewsPostSummary: vi.fn<ReviewsApi["reviewsPostSummary"]>(async () => ({
      sent: true as const,
    })),
    reviewsPollNow: vi.fn<ReviewsApi["reviewsPollNow"]>(async () => ({ ran: true as const })),
    reviewsRequeue: vi.fn<ReviewsApi["reviewsRequeue"]>(async () => true),
    reviewsCancelInstruction: vi.fn<ReviewsApi["reviewsCancelInstruction"]>(async () => true),
    reviewsOpenOnGithub: vi.fn<ReviewsApi["reviewsOpenOnGithub"]>(async () => {}),
    reviewsSendFindings: vi.fn<ReviewsApi["reviewsSendFindings"]>(async () => ({
      ok: true as const,
    })),
    reviewsSubmitReview: vi.fn<ReviewsApi["reviewsSubmitReview"]>(async () => ({
      ok: true as const,
    })),
    reviewsResolveThread: vi.fn<ReviewsApi["reviewsResolveThread"]>(async () => ({
      ok: true as const,
    })),
    reviewsCheckout: vi.fn<ReviewsApi["reviewsCheckout"]>(async () => ({
      ok: true as const,
      paneKey: "tab-9",
    })),
    plansOpenLink: vi.fn<ReviewsApi["plansOpenLink"]>(async () => {}),
    onReviewsChanged: vi.fn<ReviewsApi["onReviewsChanged"]>((cb) => {
      onChanged = cb;
    }),
    changed: (prKey: string | null) => onChanged(prKey),
  };
  return api;
}

type Fake = ReturnType<typeof fakeApi>;

const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
};

const panes = [
  { paneKey: "tab-1", label: "jarvis-reviews — Terminal" },
  { paneKey: "tab-2", label: "jarvis — Terminal" },
];

async function start(api: Fake, openPane = vi.fn()) {
  const view = initReviews({
    api,
    panes: async () => panes,
    openPane,
  });
  await view.refresh();
  await flush();
  return { view, openPane };
}

function composerField(): HTMLTextAreaElement {
  return document.getElementById("reviews-reply-input") as HTMLTextAreaElement;
}

function type(field: HTMLTextAreaElement, value: string): void {
  field.value = value;
  field.dispatchEvent(new Event("input"));
}

function text(id: string): string {
  return document.getElementById(id)?.textContent ?? "";
}

beforeEach(() => {
  // The page now remembers its view; tests must not inherit one another's.
  window.localStorage.clear();
  document.body.innerHTML = `<div class="nav">${navButton()}</div>${region(
    "<!-- Reviews view -->",
    "<!-- /Reviews view -->",
  )}`;
});

describe("Reviews page — list", () => {
  it("draws the PULL REQUEST / STATE / LAST table with one row per PR", async () => {
    const api = fakeApi({
      list: [
        item(),
        item({
          pr: { ...PR, number: 16, title: "Mobile home terminal" },
          queued: 0,
          delivered: 2,
        }),
      ],
    });
    await start(api);

    const list = document.getElementById("reviews-list");
    expect(list?.textContent).toContain(MESSAGES.reviewsColPr("en"));
    expect(list?.textContent).toContain(MESSAGES.reviewsColState("en"));
    expect(list?.textContent).toContain(MESSAGES.reviewsColLast("en"));
    const rows = list?.querySelectorAll(".reviews-row") ?? [];
    expect(rows.length).toBe(2);
    expect(rows[0]?.textContent).toContain("#18");
    expect(rows[0]?.textContent).toContain(MESSAGES.reviewsStateQueued(1, "en"));
    expect(rows[0]?.textContent).toContain(
      MESSAGES.reviewsChipLinked("jarvis-reviews — Terminal", "en"),
    );
    expect(rows[1]?.textContent).toContain(MESSAGES.reviewsStateDelivered("en"));
  });

  it("a row shows CI, conflicts, size and age in words", async () => {
    await start(
      fakeApi({
        list: [
          item({
            pr: {
              ...PR,
              checks: "failure",
              mergeable: "CONFLICTING",
              additions: 120,
              deletions: 30,
              changedFiles: 4,
              createdAt: Date.now() - 3 * 86_400_000,
              updatedAt: Date.now() - 2 * 3_600_000,
            },
          }),
        ],
      }),
    );
    const row = document.querySelector(".reviews-row")?.textContent ?? "";
    expect(row).toContain(MESSAGES.reviewsCi("failure", "en"));
    expect(row).toContain(MESSAGES.reviewsConflicts("en"));
    expect(row).toContain("+120 −30 · 4");
    expect(row).toContain(MESSAGES.reviewsOpened("3d ago", "en"));
    expect(row).toContain(MESSAGES.reviewsUpdated("2h ago", "en"));
    expect(row).not.toContain(MESSAGES.reviewsStaleRequest("en"));
  });

  it("a row with no signals shows none, and a stale request is marked", async () => {
    await start(fakeApi({ list: [item({ stale: true })] }));
    const row = document.querySelector(".reviews-row");
    expect(row?.textContent).not.toContain(MESSAGES.reviewsConflicts("en"));
    expect(row?.textContent).not.toContain("CI");
    expect(row?.classList.contains("reviews-row--stale")).toBe(true);
    expect(row?.textContent).toContain(MESSAGES.reviewsStaleRequest("en"));
  });

  it("the badge counts PRs that need you, not queued comments", async () => {
    await start(
      fakeApi({
        list: [
          item({ queued: 5, attention: null, group: "waiting" }),
          item({
            pr: { ...PR, number: 21, role: "review-requested" },
            queued: 0,
            attention: "needs-review",
            group: "needs-review",
          }),
        ],
      }),
    );
    const badge = document.getElementById("nav-reviews-count");
    expect(badge?.hidden).toBe(false);
    expect(badge?.textContent).toBe("1");
    expect(badge?.closest("button")?.getAttribute("aria-label")).toBe(
      `${MESSAGES.reviewsTitle("en")} (${MESSAGES.reviewsNeedsYou(1, "en")})`,
    );
  });

  it("hides the badge when nothing needs you", async () => {
    await start(fakeApi({ list: [item({ queued: 5, attention: null })] }));
    expect(document.getElementById("nav-reviews-count")?.hidden).toBe(true);
  });

  it("renders group headers in order and role tabs with counts", async () => {
    await start(
      fakeApi({
        list: [
          item({ pr: { ...PR, number: 1, isDraft: true }, group: "drafts", attention: null }),
          item({
            pr: { ...PR, number: 2, role: "review-requested" },
            group: "needs-review",
            attention: "needs-review",
          }),
        ],
      }),
    );
    expect([...document.querySelectorAll(".reviews-group-head")].map((n) => n.textContent)).toEqual(
      [
        `${MESSAGES.reviewsGroup("needs-review", "en")} · 1`,
        `${MESSAGES.reviewsGroup("drafts", "en")} · 1`,
      ],
    );
    expect(
      [...document.querySelectorAll("#reviews-tabs [role=tab]")].map((n) => n.textContent),
    ).toEqual([
      MESSAGES.reviewsTabAll(2, "en"),
      MESSAGES.reviewsTabMine(1, "en"),
      MESSAGES.reviewsTabRequests(1, "en"),
      MESSAGES.reviewsTabReviewed(0, "en"),
    ]);
    expect(document.querySelector(".reviews-group--drafts .reviews-row")).toBeNull();
    expect(document.querySelector(".reviews-group--needs-review .reviews-row")).not.toBeNull();
    expect(document.querySelector(".reviews-group--needs-review")?.getAttribute("role")).toBe(
      "group",
    );
  });

  it("a header click opens the drafts group, whose rows carry the draft chip", async () => {
    await start(
      fakeApi({
        list: [item({ pr: { ...PR, number: 1, isDraft: true }, group: "drafts", attention: null })],
      }),
    );
    (document.querySelector(".reviews-group-head") as HTMLElement).click();
    const row = document.querySelector(".reviews-group--drafts .reviews-row");
    expect(row?.textContent).toContain(MESSAGES.reviewsDraft("en"));
    (document.querySelector(".reviews-group-head") as HTMLElement).click();
    expect(document.querySelector(".reviews-group--drafts .reviews-row")).toBeNull();
  });

  it("a refresh keeps focus on the tab or the drafts header", async () => {
    const list = [
      item({ pr: { ...PR, number: 1, isDraft: true }, group: "drafts", attention: null }),
      item({ pr: { ...PR, number: 2 }, group: "waiting" }),
    ];
    const { view } = await start(fakeApi({ list }));
    const tab = document.querySelectorAll<HTMLElement>("#reviews-tabs [role=tab]")[1];
    tab?.focus();
    await view.refresh();
    expect((document.activeElement as HTMLElement | null)?.dataset.role).toBe("mine");
    const head = document.querySelector<HTMLElement>(".reviews-group--drafts .reviews-group-head");
    head?.focus();
    await view.refresh();
    expect(document.activeElement?.classList.contains("reviews-group-head")).toBe(true);
    expect(document.activeElement?.closest(".reviews-group--drafts")).not.toBeNull();
  });

  it("a role tab filters the rows and marks itself selected", async () => {
    await start(
      fakeApi({
        list: [
          item({ pr: { ...PR, number: 1 }, group: "waiting" }),
          item({
            pr: { ...PR, number: 2, role: "review-requested" },
            group: "needs-review",
            attention: "needs-review",
          }),
        ],
      }),
    );
    const tabs = [...document.querySelectorAll<HTMLElement>("#reviews-tabs [role=tab]")];
    expect(tabs[0]?.getAttribute("aria-selected")).toBe("true");
    tabs[2]?.click();
    const rows = [...document.querySelectorAll("#reviews-list .reviews-row")];
    expect(rows.length).toBe(1);
    expect(rows[0]?.textContent).toContain("#2");
    expect(
      document.querySelector<HTMLElement>("#reviews-tabs [role=tab][aria-selected=true]")
        ?.textContent,
    ).toBe(MESSAGES.reviewsTabRequests(1, "en"));
  });

  it("filters rows by the search box", async () => {
    const api = fakeApi({
      list: [item(), item({ pr: { ...PR, number: 21, title: "Docker logs" } })],
    });
    await start(api);
    const search = document.getElementById("reviews-search") as HTMLInputElement;
    search.value = "docker";
    search.dispatchEvent(new Event("input"));
    // The search box is debounced (PERF-6).
    await new Promise((r) => setTimeout(r, REVIEWS_SEARCH_DEBOUNCE_MS));

    const rows = document.querySelectorAll("#reviews-list .reviews-row");
    expect(rows.length).toBe(1);
    expect(rows[0]?.textContent).toContain("#21");
  });

  it("shows the gh setup state instead of the board when gh is not ok", async () => {
    const api = fakeApi({
      status: {
        gh: { kind: "logged-out" },
        enabled: true,
        repoErrors: {},
        rateLimitedUntil: null,
        lastOkAt: null,
        intervalSeconds: 60,
        truncated: [],
        paused: [],
        repos: [],
      },
    });
    await start(api);

    expect(document.getElementById("reviews-setup")?.hidden).toBe(false);
    expect(document.getElementById("reviews-board")?.hidden).toBe(true);
    expect(text("reviews-setup")).toContain(MESSAGES.reviewsSetupLoggedOut("en"));
    expect(text("reviews-setup")).toContain(MESSAGES.reviewsSetupLoggedOutHint("en"));
  });

  it("Reviews off shows the Off card even before gh has answered", async () => {
    const api = fakeApi({ status: { ...OK_STATUS, gh: null, enabled: false } });
    const openSettings = vi.fn();
    const view = initReviews({ api, panes: async () => [], openPane: vi.fn(), openSettings });
    await view.refresh();
    await flush();
    expect(document.getElementById("reviews-setup")?.hidden).toBe(false);
    expect(document.getElementById("reviews-board")?.hidden).toBe(true);
    expect(text("reviews-setup")).toContain(MESSAGES.reviewsOffTitle("en"));
    expect(text("reviews-setup")).toContain(MESSAGES.reviewsOffHint("en"));
    expect(text("reviews-setup")).not.toContain(MESSAGES.reviewsSetupChecking("en"));
    (document.querySelector("#reviews-setup button") as HTMLButtonElement).click();
    expect(openSettings).toHaveBeenCalledTimes(1);
  });

  it("Reviews off wins over a signed-in gh", async () => {
    await start(fakeApi({ status: { ...OK_STATUS, enabled: false } }));
    expect(document.getElementById("reviews-board")?.hidden).toBe(true);
    expect(text("reviews-setup")).toContain(MESSAGES.reviewsOffTitle("en"));
  });

  it("unreachable keeps the last board and says why", async () => {
    await start(
      fakeApi({ status: { ...OK_STATUS, gh: { kind: "unreachable", reason: "network" } } }),
    );
    expect(document.getElementById("reviews-board")?.hidden).toBe(false);
    expect(document.getElementById("reviews-setup")?.hidden).toBe(false);
    expect(text("reviews-setup")).toContain(MESSAGES.reviewsSetupUnreachable("network", "en"));
    expect(text("reviews-setup")).toContain(MESSAGES.reviewsSetupUnreachableHint("en"));
  });

  it("unreachable with no PRs shows the card and an empty board is still hidden", async () => {
    await start(
      fakeApi({
        list: [],
        status: { ...OK_STATUS, gh: { kind: "unreachable", reason: "api" } },
      }),
    );
    expect(document.getElementById("reviews-board")?.hidden).toBe(true);
    expect(text("reviews-setup")).toContain(MESSAGES.reviewsSetupUnreachable("api", "en"));
  });

  it("the rate-limit banner is localised", async () => {
    const until = Date.UTC(2026, 11, 23, 9, 30);
    await start(fakeApi({ status: { ...OK_STATUS, rateLimitedUntil: until } }));
    const d = new Date(until);
    const time = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    expect(text("reviews-errors")).toContain(MESSAGES.reviewsRateLimited(time, "en"));
    expect(MESSAGES.reviewsRateLimited(time, "ar")).toContain(time);
    expect(MESSAGES.reviewsRateLimited(time, "ar")).not.toBe(
      MESSAGES.reviewsRateLimited(time, "en"),
    );
    expect(document.getElementById("reviews-errors")?.hidden).toBe(false);
  });

  it("re-reads the list and the open thread on reviews:changed", async () => {
    const api = fakeApi({
      thread: { pr: PR, link: LINKED, waitReason: null, comments: [], pending: [] },
    });
    const { view } = await start(api);
    await view.open(KEY);
    await flush();
    const lists = api.reviewsList.mock.calls.length;
    const threads = api.reviewsThread.mock.calls.length;

    vi.useFakeTimers();
    api.changed(KEY);
    await vi.advanceTimersByTimeAsync(REVIEWS_VIEW_DEBOUNCE_MS);
    vi.useRealTimers();
    await flush();

    expect(api.reviewsList.mock.calls.length).toBeGreaterThan(lists);
    expect(api.reviewsThread.mock.calls.length).toBeGreaterThan(threads);
  });
});

describe("Reviews page — thread", () => {
  it("Reply on a nested inline reply targets the top-level comment", async () => {
    const api = fakeApi({
      thread: {
        pr: PR,
        link: LINKED,
        waitReason: null,
        pending: [],
        comments: [
          queued("history", { id: "100", kind: "review-inline", path: "a.ts" }),
          queued("history", {
            id: "101",
            kind: "review-inline",
            path: "a.ts",
            inReplyTo: "100",
            author: "other",
          }),
        ],
      },
    });
    const { view } = await start(api);
    await view.open(KEY);
    const replyButtons = [
      ...document.querySelectorAll<HTMLButtonElement>(".reviews-comment button"),
    ].filter((b) => b.textContent === MESSAGES.reviewsReply("en"));
    replyButtons[1]?.click();
    type(composerField(), "ok");
    (document.querySelector("#reviews-reply button[type=submit]") as HTMLButtonElement).click();
    await flush();
    expect(api.reviewsReply).toHaveBeenCalledWith(KEY, "ok", "100");
  });

  it("a second submit while the first is posting does nothing", async () => {
    const api = fakeApi({
      thread: { pr: PR, link: LINKED, waitReason: null, comments: [], pending: [] },
    });
    let finish!: () => void;
    api.reviewsReply.mockImplementation(
      () =>
        new Promise((r) => {
          finish = () => r(comment({ id: "r1" }));
        }),
    );
    const { view } = await start(api);
    await view.open(KEY);
    type(composerField(), "hello");
    const submit = document.querySelector(
      "#reviews-reply button[type=submit]",
    ) as HTMLButtonElement;
    submit.click();
    composerField().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true }));
    submit.click();
    expect(api.reviewsReply).toHaveBeenCalledTimes(1);
    expect(submit.disabled).toBe(true);
    expect(submit.getAttribute("aria-busy")).toBe("true");
    expect(composerField().readOnly).toBe(true);
    finish();
    await flush();
    expect(
      (document.querySelector("#reviews-reply button[type=submit]") as HTMLButtonElement).disabled,
    ).toBe(false);
    expect(composerField().readOnly).toBe(false);
  });

  it("the in-flight guard survives a refresh mid-post", async () => {
    const api = fakeApi({
      thread: { pr: PR, link: LINKED, waitReason: null, comments: [], pending: [] },
    });
    let finish!: () => void;
    api.reviewsReply.mockImplementation(
      () =>
        new Promise((r) => {
          finish = () => r(comment({ id: "r1" }));
        }),
    );
    const { view } = await start(api);
    await view.open(KEY);
    type(composerField(), "hello");
    (document.querySelector("#reviews-reply button[type=submit]") as HTMLButtonElement).click();
    await view.open(KEY);
    await flush();
    const submit = document.querySelector(
      "#reviews-reply button[type=submit]",
    ) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    finish();
    await flush();
  });

  it("never turns a comment body into markup", async () => {
    const evil = `<img src=x onerror="window.__pwned=1">`;
    const api = fakeApi({
      thread: {
        pr: PR,
        link: LINKED,
        waitReason: null,
        pending: [],
        comments: [queued("queued", { body: evil })],
      },
    });
    const { view } = await start(api);
    await view.open(KEY);
    await flush();

    expect(document.querySelector("img")).toBeNull();
    expect(text("reviews-thread")).toContain(evil);
  });

  it("shows the file icon beside an inline comment's path", async () => {
    const api = fakeApi({
      thread: {
        pr: PR,
        link: LINKED,
        waitReason: null,
        pending: [],
        comments: [queued("queued", { kind: "review-inline", path: "src/app.ts", line: 3 })],
      },
    });
    const { view } = await start(api);
    await view.open(KEY);
    await flush();
    const icon = document.querySelector(".reviews-comment-head .file-icon");
    expect(icon?.getAttribute("src")).toBe(
      `vendor/material-icons/icons/${fileIconFor("app.ts", { parent: "src" })}`,
    );
  });

  it("marks each comment with its state's border class", async () => {
    const api = fakeApi({
      thread: {
        pr: PR,
        link: LINKED,
        waitReason: null,
        pending: [],
        comments: [
          queued("delivered", { id: "a" }),
          queued("own", { id: "b", author: "mmAbdelhay" }),
          queued("queued", { id: "c" }),
        ],
      },
    });
    const { view } = await start(api);
    await view.open(KEY);
    await flush();

    const articles = [...document.querySelectorAll("#reviews-thread .reviews-comment")];
    expect(articles.map((a) => a.className)).toEqual([
      "reviews-comment reviews-comment--delivered",
      "reviews-comment reviews-comment--own",
      "reviews-comment reviews-comment--queued",
    ]);
  });

  it.each(REVIEW_WAIT_LABEL_KEYS.filter((k) => k !== "nothing"))(
    "renders the %s wait reason's label in the link bar",
    async (reason) => {
      const api = fakeApi({
        thread: {
          pr: PR,
          link: LINKED,
          waitReason: reason as ReviewThread["waitReason"],
          pending: [],
          comments: [queued("queued")],
        },
      });
      const { view } = await start(api);
      await view.open(KEY);
      await flush();

      expect(text("reviews-thread")).toContain(MESSAGES.reviewsWait(reason, "en"));
    },
  );

  it("has an ar and an en label for every wait reason, including unsupported agents", () => {
    for (const reason of REVIEW_WAIT_LABEL_KEYS) {
      expect(MESSAGES.reviewsWait(reason, "en")).not.toBe(reason);
      expect(MESSAGES.reviewsWait(reason, "ar")).not.toBe(MESSAGES.reviewsWait(reason, "en"));
    }
    expect(MESSAGES.reviewsWait("unsupported", "en")).toBe("agent not supported for auto-delivery");
  });

  it("shows why Deliver now did not send", async () => {
    const api = fakeApi({
      thread: {
        pr: PR,
        link: LINKED,
        waitReason: null,
        comments: [queued("queued")],
        pending: [],
      },
    });
    api.reviewsDeliverNow.mockResolvedValue({ sent: false, wait: "approval-prompt" });
    const { view } = await start(api);
    await view.open(KEY);
    await flush();

    const button = [...document.querySelectorAll<HTMLButtonElement>("#reviews-thread button")].find(
      (b) => b.textContent === MESSAGES.reviewsDeliverNow("en"),
    );
    button?.click();
    await flush();

    expect(api.reviewsDeliverNow).toHaveBeenCalledWith(KEY);
    expect(text("reviews-notice")).toBe(
      MESSAGES.reviewsNotSent(MESSAGES.reviewsWait("approval-prompt", "en"), "en"),
    );
  });

  it("a held comment shows why and offers Send to session", async () => {
    const api = fakeApi({
      thread: {
        pr: PR,
        link: LINKED,
        waitReason: null,
        pending: [],
        comments: [{ ...queued("history", { id: "9" }), held: true }],
      },
    });
    const { view } = await start(api);
    await view.open(KEY);
    await flush();
    expect(document.getElementById("reviews-thread")?.textContent).toContain(
      MESSAGES.reviewsHeld("en"),
    );
    const send = [...document.querySelectorAll<HTMLButtonElement>("#reviews-thread button")].find(
      (b) => b.textContent === MESSAGES.reviewsSendToSession("en"),
    );
    send?.click();
    await flush();
    expect(api.reviewsRequeue).toHaveBeenCalledWith(KEY, "9");
  });

  it("an RLO in a PR title is stripped before display", async () => {
    await start(fakeApi({ list: [item({ pr: { ...PR, title: "safe\u202Etxt.exe" } })] }));
    await flush();
    const title = document.querySelector(".reviews-row-title")?.textContent ?? "";
    expect(title).toContain("safe");
    expect(title).not.toContain("\u202E");
  });

  it("an RLO in a branch name is stripped from the header and the link chip", async () => {
    const evil = { ...PR, headRef: "feat/\u202Egpj.exe" };
    const api = fakeApi({
      list: [item({ pr: evil })],
      thread: { pr: evil, link: LINKED, waitReason: null, pending: [], comments: [] },
    });
    const { view } = await start(api);
    await view.open(KEY);
    const header = document.querySelector(".reviews-thread-head")?.textContent ?? "";
    expect(header).toContain("feat/gpj.exe");
    expect(document.getElementById("reviews-thread")?.textContent).not.toContain("\u202E");
  });

  it("offers Send to session on a first-run history comment", async () => {
    const api = fakeApi({
      thread: {
        pr: PR,
        link: LINKED,
        waitReason: null,
        pending: [],
        comments: [queued("history", { id: "h1" })],
      },
    });
    const { view } = await start(api);
    await view.open(KEY);
    await flush();

    const send = [...document.querySelectorAll<HTMLButtonElement>("#reviews-thread button")].find(
      (b) => b.textContent === MESSAGES.reviewsSendToSession("en"),
    );
    expect(send).toBeDefined();
    send?.click();
    await flush();

    expect(api.reviewsRequeue).toHaveBeenCalledWith(KEY, "h1");
  });

  it("shows a comment carrying the Jarvis marker as skipped, with no Send action", async () => {
    const api = fakeApi({
      thread: {
        pr: PR,
        link: LINKED,
        waitReason: null,
        pending: [],
        comments: [queued("history", { id: "m1", body: `Done. ${REVIEW_MARKER}` })],
      },
    });
    const { view } = await start(api);
    await view.open(KEY);
    await flush();

    const thread = document.getElementById("reviews-thread");
    const buttons = [...(thread?.querySelectorAll("button") ?? [])].map((b) => b.textContent);
    expect(buttons).not.toContain(MESSAGES.reviewsSendToSession("en"));
    expect(thread?.textContent).toContain(MESSAGES.reviewsCommentSkippedMarker("en"));
    expect(thread?.textContent).not.toContain(MESSAGES.reviewsCommentHistory("en"));
  });

  it("matches core's marker", () => {
    expect(JARVIS_MARKER).toBe(REVIEW_MARKER);
  });

  it("a marker hidden in an HTML comment is still detected as skipped", async () => {
    const api = fakeApi({
      thread: {
        pr: PR,
        link: LINKED,
        waitReason: null,
        pending: [],
        comments: [queued("history", { body: `ok ${JARVIS_MARKER}` })],
      },
    });
    const { view } = await start(api);
    await view.open(KEY);
    expect(text("reviews-thread")).toContain(MESSAGES.reviewsCommentSkippedMarker("en"));
    expect(document.querySelector(".reviews-body")?.textContent?.trim()).toBe("ok");
    expect(
      [...document.querySelectorAll("button")].some(
        (b) => b.textContent === MESSAGES.reviewsSendToSession("en"),
      ),
    ).toBe(false);
  });

  it("renders markdown safely, collapses long and bot comments, and hides bots on request", async () => {
    const api = fakeApi({
      thread: {
        pr: PR,
        link: LINKED,
        waitReason: null,
        pending: [],
        comments: [
          queued("history", { id: "a", body: "**bold** <img src=x onerror=alert(1)>" }),
          queued("history", { id: "b", body: "line\n".repeat(40) }),
          queued("history", { id: "c", author: "ci-bot", isBot: true, body: "coverage 91%" }),
        ],
      },
    });
    const { view } = await start(api);
    await view.open(KEY);
    const thread = document.getElementById("reviews-thread") as HTMLElement;
    expect(thread.querySelector("strong")?.textContent).toBe("bold");
    expect(thread.querySelector("img")).toBeNull();
    // The bot is one line, never hidden; its text is not shown.
    expect(thread.textContent).toContain(MESSAGES.reviewsBotCollapsed("ci-bot", "en"));
    expect(thread.textContent).not.toContain("coverage 91%");
    const more = (): HTMLButtonElement[] =>
      [...thread.querySelectorAll<HTMLButtonElement>("button")].filter(
        (b) => b.textContent === MESSAGES.reviewsShowMore("en"),
      );
    expect(more()).toHaveLength(2);
    more()[1]?.click();
    expect(thread.textContent).toContain("coverage 91%");
    // The long one expands and stays expanded across a re-render.
    more()[0]?.click();
    expect(thread.querySelectorAll(".reviews-node:nth-of-type(2) .reviews-body br")).toHaveLength(
      39,
    );
    const hide = [...thread.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent === MESSAGES.reviewsHideBots("en"),
    );
    hide?.click();
    expect(thread.textContent).not.toContain("coverage 91%");
    expect(thread.querySelectorAll(".reviews-comment")).toHaveLength(2);
    expect(thread.textContent).toContain(MESSAGES.reviewsShowLess("en"));
  });

  it("asks which pane to use for an ambiguous link", async () => {
    const api = fakeApi({
      thread: {
        pr: PR,
        link: { kind: "ambiguous", paneKeys: ["tab-1", "tab-2"] },
        waitReason: "ambiguous",
        pending: [],
        comments: [queued("queued")],
      },
    });
    const { view } = await start(api);
    await view.open(KEY);
    await flush();

    const picker = document.querySelector<HTMLSelectElement>(
      "#reviews-thread select.reviews-picker",
    );
    expect(picker).not.toBeNull();
    const values = [...(picker?.options ?? [])].map((o) => o.value).filter((v) => v !== "");
    expect(values).toEqual(["tab-1", "tab-2"]);
    if (picker !== null) {
      picker.value = "tab-2";
      picker.dispatchEvent(new Event("change"));
    }
    await flush();

    expect(api.reviewsLink).toHaveBeenCalledWith(KEY, "tab-2");
  });

  it("Change link lists the open panes and Unlink clears the link", async () => {
    const api = fakeApi({
      thread: { pr: PR, link: LINKED, waitReason: null, comments: [], pending: [] },
    });
    const { view } = await start(api);
    await view.open(KEY);
    await flush();

    const change = [...document.querySelectorAll<HTMLButtonElement>("#reviews-thread button")].find(
      (b) => b.textContent === MESSAGES.reviewsChangeLink("en"),
    );
    change?.click();
    await flush();
    const picker = document.querySelector<HTMLSelectElement>(
      "#reviews-thread select.reviews-picker",
    );
    const labels = [...(picker?.options ?? [])].map((o) => o.textContent);
    expect(labels).toContain("jarvis — Terminal");
    expect(labels).toContain(MESSAGES.reviewsUnlink("en"));
    if (picker !== null) {
      picker.value = "__unlink";
      picker.dispatchEvent(new Event("change"));
    }
    await flush();

    expect(api.reviewsLink).toHaveBeenCalledWith(KEY, null);
  });

  it("Open tab focuses the linked pane", async () => {
    const api = fakeApi({
      thread: { pr: PR, link: LINKED, waitReason: null, comments: [], pending: [] },
    });
    const { view, openPane } = await start(api);
    await view.open(KEY);
    await flush();

    [...document.querySelectorAll<HTMLButtonElement>("#reviews-thread button")]
      .find((b) => b.textContent === MESSAGES.reviewsOpenTab("en"))
      ?.click();

    expect(openPane).toHaveBeenCalledWith("tab-1");
  });

  it("posts the composer's reply on GitHub", async () => {
    const api = fakeApi({
      thread: { pr: PR, link: LINKED, waitReason: null, comments: [], pending: [] },
    });
    const { view } = await start(api);
    await view.open(KEY);
    await flush();

    type(composerField(), "Fixed in a1b2c3d\nAdded a test.");
    document
      .getElementById("reviews-reply")
      ?.dispatchEvent(new Event("submit", { cancelable: true }));
    await flush();

    expect(api.reviewsReply).toHaveBeenCalledWith(
      KEY,
      "Fixed in a1b2c3d\nAdded a test.",
      undefined,
    );
    expect(composerField().value).toBe("");
  });

  it("is a multi-line field: Enter is a newline, Cmd/Ctrl+Enter sends", async () => {
    const api = fakeApi({
      thread: { pr: PR, link: LINKED, waitReason: null, comments: [], pending: [] },
    });
    const { view } = await start(api);
    await view.open(KEY);
    await flush();
    const field = composerField();
    expect(field.tagName).toBe("TEXTAREA");
    expect(field.dir).toBe("auto");
    type(field, "line one");

    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", cancelable: true }));
    await flush();
    expect(api.reviewsReply).not.toHaveBeenCalled();

    field.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, cancelable: true }),
    );
    await flush();
    expect(api.reviewsReply).toHaveBeenCalledWith(KEY, "line one", undefined);
  });

  it("keeps a reply draft per PR: it never follows you to another PR", async () => {
    const other = "mm/jarvis#16";
    const api = fakeApi({});
    api.reviewsThread.mockImplementation(async (key) => ({
      pr: key === other ? { ...PR, number: 16 } : PR,
      link: LINKED,
      waitReason: null,
      comments: [],
      pending: [],
    }));
    const { view } = await start(api);
    await view.open(KEY);
    await flush();
    type(composerField(), "draft for 18");

    await view.open(other);
    await flush();
    expect(composerField().value).toBe("");
    document
      .getElementById("reviews-reply")
      ?.dispatchEvent(new Event("submit", { cancelable: true }));
    await flush();
    expect(api.reviewsReply).not.toHaveBeenCalled();

    await view.open(KEY);
    await flush();
    expect(composerField().value).toBe("draft for 18");
  });

  it("refuses a reply longer than GitHub allows, before any IPC", async () => {
    const api = fakeApi({
      thread: { pr: PR, link: LINKED, waitReason: null, comments: [], pending: [] },
    });
    const { view } = await start(api);
    await view.open(KEY);
    await flush();
    const field = composerField();
    expect(field.maxLength).toBe(REVIEW_REPLY_MAX);

    // A programmatic value bypasses maxLength, as a paste path might.
    type(field, "x".repeat(REVIEW_REPLY_MAX + 1));
    document
      .getElementById("reviews-reply")
      ?.dispatchEvent(new Event("submit", { cancelable: true }));
    await flush();

    expect(api.reviewsReply).not.toHaveBeenCalled();
    expect(text("reviews-notice")).toBe(MESSAGES.reviewsReplyTooLong(REVIEW_REPLY_MAX, "en"));
    expect(MESSAGES.reviewsReplyTooLong(REVIEW_REPLY_MAX, "ar")).not.toBe(
      MESSAGES.reviewsReplyTooLong(REVIEW_REPLY_MAX, "en"),
    );
  });

  it("Post session summary and Open on GitHub call their channels", async () => {
    const api = fakeApi({
      thread: { pr: PR, link: LINKED, waitReason: null, comments: [], pending: [] },
    });
    const { view } = await start(api);
    await view.open(KEY);
    await flush();
    const buttons = [...document.querySelectorAll<HTMLButtonElement>("#reviews-thread button")];

    buttons.find((b) => b.textContent === MESSAGES.reviewsPostSummary("en"))?.click();
    buttons.find((b) => b.textContent === MESSAGES.reviewsOpenGithub("en"))?.click();
    await flush();

    expect(api.reviewsPostSummary).toHaveBeenCalledWith(KEY);
    expect(api.reviewsOpenOnGithub).toHaveBeenCalledWith(KEY);
    expect(text("reviews-notice")).toBe(MESSAGES.reviewsSent("en"));
  });
  it("says a session summary that cannot go out now is queued, not lost", async () => {
    const api = fakeApi({
      thread: { pr: PR, link: LINKED, waitReason: null, comments: [], pending: [] },
    });
    api.reviewsPostSummary.mockResolvedValue({
      sent: false,
      wait: "busy",
      pendingId: "summary:mm/jarvis#18",
      duplicate: false,
    });
    const { view } = await start(api);
    await view.open(KEY);
    await flush();
    [...document.querySelectorAll<HTMLButtonElement>("#reviews-thread button")]
      .find((b) => b.textContent === MESSAGES.reviewsPostSummary("en"))
      ?.click();
    await flush();

    expect(text("reviews-notice")).toBe("Queued — will send when the agent is idle");
    expect(MESSAGES.reviewsInstructionQueued("en")).toBe(
      "Queued — will send when the agent is idle",
    );
    expect(MESSAGES.reviewsInstructionQueued("ar")).not.toBe(
      MESSAGES.reviewsInstructionQueued("en"),
    );
  });
});

describe("Reviews page — pending instructions", () => {
  const hhmmLocal = (ms: number): string => {
    const d = new Date(ms);
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  };

  it("a pending instruction is listed with Cancel", async () => {
    const at = Date.UTC(2026, 11, 23, 14, 5);
    const api = fakeApi({
      thread: {
        pr: PR,
        link: LINKED,
        waitReason: null,
        comments: [],
        pending: [
          { id: "summary:mm/jarvis#18", kind: "summary", at },
          { id: "review:mm/jarvis#18", kind: "review", at, paneKey: "tab-1" },
        ],
      },
    });
    const { view } = await start(api);
    await view.open(KEY);
    expect(text("reviews-thread")).toContain(MESSAGES.reviewsPendingSummary(hhmmLocal(at), "en"));
    expect(text("reviews-thread")).toContain(MESSAGES.reviewsPendingReview(hhmmLocal(at), "en"));
    const cancels = [
      ...document.querySelectorAll<HTMLButtonElement>("#reviews-thread button"),
    ].filter((b) => b.textContent === MESSAGES.reviewsCancelPending("en"));
    expect(cancels).toHaveLength(2);
    cancels[0]?.click();
    await flush();
    expect(api.reviewsCancelInstruction).toHaveBeenCalledWith(KEY, "summary:mm/jarvis#18");
  });

  it("says a repeated request is already waiting, and has Arabic for every new string", async () => {
    const api = fakeApi({
      thread: { pr: PR, link: LINKED, waitReason: null, comments: [], pending: [] },
    });
    api.reviewsPostSummary.mockResolvedValue({
      sent: false,
      wait: "busy",
      pendingId: "summary:mm/jarvis#18",
      duplicate: true,
    });
    const { view } = await start(api);
    await view.open(KEY);
    [...document.querySelectorAll<HTMLButtonElement>("#reviews-thread button")]
      .find((b) => b.textContent === MESSAGES.reviewsPostSummary("en"))
      ?.click();
    await flush();
    expect(text("reviews-notice")).toBe(MESSAGES.reviewsAlreadyWaiting("en"));
    for (const m of [
      (l: "en" | "ar") => MESSAGES.reviewsPendingReview("14:05", l),
      (l: "en" | "ar") => MESSAGES.reviewsPendingSummary("14:05", l),
      (l: "en" | "ar") => MESSAGES.reviewsCancelPending(l),
      (l: "en" | "ar") => MESSAGES.reviewsAlreadyWaiting(l),
    ]) {
      expect(m("ar")).not.toBe(m("en"));
      expect(m("ar")).toMatch(/[\u0600-\u06FF]/);
    }
  });

  it("a failed cancel says so", async () => {
    const api = fakeApi({
      thread: {
        pr: PR,
        link: LINKED,
        waitReason: null,
        comments: [],
        pending: [{ id: "summary:mm/jarvis#18", kind: "summary", at: 1 }],
      },
    });
    api.reviewsCancelInstruction.mockRejectedValue(new Error("x"));
    const { view } = await start(api);
    await view.open(KEY);
    [...document.querySelectorAll<HTMLButtonElement>("#reviews-thread button")]
      .find((b) => b.textContent === MESSAGES.reviewsCancelPending("en"))
      ?.click();
    await flush();
    expect(text("reviews-notice")).toBe(MESSAGES.reviewsActionFailed("en"));
  });
});

describe("listTerminalPanes", () => {
  it("asks the laptop for the labelled panes (the rule lives in review-panes.ts)", async () => {
    const options = [
      { paneKey: "t1", label: "jarvis — zsh · 1" },
      { paneKey: "t1:p2", label: "jarvis — zsh · 2" },
    ];
    const reviewsPanes = vi.fn(async () => options);
    expect(await listTerminalPanes({ reviewsPanes })).toEqual(options);
    expect(reviewsPanes).toHaveBeenCalledTimes(1);
  });
});

describe("Reviews page — pushes and a thread that keeps its state", () => {
  it("a push keeps the reply box node, focus, caret and scroll", async () => {
    vi.useFakeTimers();
    try {
      const api = fakeApi({
        thread: {
          pr: PR,
          link: LINKED,
          waitReason: null,
          pending: [],
          comments: Array.from({ length: 30 }, (_, i) => queued("history", { id: String(i) })),
        },
      });
      const { view } = await start(api);
      await view.open(KEY);
      const field = composerField();
      type(field, "draft text");
      field.focus();
      field.setSelectionRange(3, 3);
      const list = document.querySelector(".reviews-comments") as HTMLElement;
      list.scrollTop = 120;
      api.changed(null);
      api.changed(KEY);
      await vi.advanceTimersByTimeAsync(REVIEWS_VIEW_DEBOUNCE_MS);
      await flush();
      expect(composerField()).toBe(field);
      expect(document.activeElement).toBe(field);
      expect(field.selectionStart).toBe(3);
      expect(field.value).toBe("draft text");
      expect((document.querySelector(".reviews-comments") as HTMLElement).scrollTop).toBe(120);
      expect(api.reviewsList).toHaveBeenCalledTimes(2); // initial + one coalesced refresh
    } finally {
      vi.useRealTimers();
    }
  });

  it("an older refresh answering last never overwrites a newer one", async () => {
    let release!: (v: ReviewListItem[]) => void;
    const api = fakeApi({});
    api.reviewsList.mockImplementationOnce(
      () =>
        new Promise((r) => {
          release = r;
        }),
    );
    const view = initReviews({ api, panes: async () => panes, openPane: vi.fn() });
    const first = view.refresh(); // pending
    api.reviewsList.mockResolvedValueOnce([item({ queued: 4, attention: "stuck" })]);
    await view.refresh();
    release([
      item({ queued: 9, attention: "stuck" }),
      item({ pr: { ...PR, number: 3 }, queued: 9, attention: "stuck" }),
    ]);
    await first;
    await flush();
    expect(document.getElementById("nav-reviews-count")?.textContent).toBe("1");
  });

  it("re-reads the panes only for a null push, not for one PR's push", async () => {
    vi.useFakeTimers();
    try {
      const api = fakeApi({});
      const paneCalls = vi.fn(async () => panes);
      const view = initReviews({ api, panes: paneCalls, openPane: vi.fn() });
      await view.refresh();
      await flush();
      expect(paneCalls).toHaveBeenCalledTimes(1);
      api.changed(KEY);
      await vi.advanceTimersByTimeAsync(REVIEWS_VIEW_DEBOUNCE_MS);
      await flush();
      expect(paneCalls).toHaveBeenCalledTimes(1);
      api.changed(null);
      await vi.advanceTimersByTimeAsync(REVIEWS_VIEW_DEBOUNCE_MS);
      await flush();
      expect(paneCalls).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps an open link picker's choice across a push", async () => {
    vi.useFakeTimers();
    try {
      const api = fakeApi({
        thread: { pr: PR, link: { kind: "none" }, waitReason: null, comments: [], pending: [] },
      });
      const { view } = await start(api);
      await view.open(KEY);
      const change = [...document.querySelectorAll("button")].find(
        (b) => b.textContent === MESSAGES.reviewsLinkTab("en"),
      ) as HTMLButtonElement;
      change.click();
      await flush();
      const pick = document.querySelector("select.reviews-picker") as HTMLSelectElement;
      pick.value = "tab-2";
      api.changed(KEY);
      await vi.advanceTimersByTimeAsync(REVIEWS_VIEW_DEBOUNCE_MS);
      await flush();
      expect((document.querySelector("select.reviews-picker") as HTMLSelectElement).value).toBe(
        "tab-2",
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("an unrelated push resolving first does not strand the opened thread", async () => {
    vi.useFakeTimers();
    try {
      const api = fakeApi({});
      const { view } = await start(api);
      let releaseThread!: (t: ReviewThread) => void;
      api.reviewsThread.mockImplementationOnce(
        () =>
          new Promise((r) => {
            releaseThread = r;
          }),
      );
      const opening = view.open(KEY);
      await flush();
      api.changed("mm/jarvis#19"); // another PR: reloads the list, not this thread
      await vi.advanceTimersByTimeAsync(REVIEWS_VIEW_DEBOUNCE_MS);
      await flush();
      releaseThread({ pr: PR, link: LINKED, waitReason: null, comments: [], pending: [] });
      await opening;
      await flush();
      expect(document.getElementById("reviews-thread")?.textContent).toContain(PR.title);
    } finally {
      vi.useRealTimers();
    }
  });

  it("opening a PR during an in-flight refresh does not drop the list, status or badge", async () => {
    const api = fakeApi({
      thread: { pr: PR, link: LINKED, waitReason: null, comments: [], pending: [] },
    });
    const { view } = await start(api);
    let release!: (v: ReviewListItem[]) => void;
    api.reviewsList.mockImplementationOnce(
      () =>
        new Promise((r) => {
          release = r;
        }),
    );
    const refreshing = view.refresh();
    await flush();
    await view.open(KEY);
    release([item({ queued: 7, attention: "stuck" })]);
    await refreshing;
    await flush();
    expect(document.getElementById("nav-reviews-count")?.textContent).toBe("1");
  });
});

describe("Reviews page — failures and stale data (Task 6)", () => {
  const THREAD: ReviewThread = {
    pr: PR,
    link: LINKED,
    waitReason: null,
    comments: [],
    pending: [],
  };

  it("a dead poller reads stale, not fresh", async () => {
    const now = Date.UTC(2026, 11, 23, 10, 0);
    const view = initReviews({
      api: fakeApi({ status: { ...OK_STATUS, lastOkAt: now - 4 * 60_000, intervalSeconds: 60 } }),
      panes: async () => [],
      openPane: vi.fn(),
      now: () => now,
    });
    await view.refresh();
    await flush();
    const line = document.getElementById("reviews-listening");
    expect(line?.classList.contains("reviews-listening--stale")).toBe(true);
    expect(line?.textContent).toContain("no new check since");
  });

  it("a live poller reads listening with the poller's own time, and null reads not checked", async () => {
    const now = Date.UTC(2026, 11, 23, 10, 0);
    const lastOkAt = now - 30_000;
    const view = initReviews({
      api: fakeApi({ status: { ...OK_STATUS, lastOkAt } }),
      panes: async () => [],
      openPane: vi.fn(),
      now: () => now,
    });
    await view.refresh();
    await flush();
    const d = new Date(lastOkAt);
    const hh = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    expect(text("reviews-listening")).toBe(MESSAGES.reviewsListeningAt("mmAbdelhay", hh, "en"));
    expect(
      document.getElementById("reviews-listening")?.classList.contains("reviews-listening--stale"),
    ).toBe(false);
  });

  it("never checked reads not-checked-yet", async () => {
    await start(fakeApi({}));
    expect(text("reviews-listening")).toBe(MESSAGES.reviewsNotChecked("en"));
  });

  it("a failed refresh keeps the rows and shows the banner; the next good one hides it", async () => {
    const api = fakeApi({});
    const { view } = await start(api);
    api.reviewsList.mockRejectedValueOnce(new Error("x"));
    await view.refresh();
    await flush();
    expect(document.querySelectorAll(".reviews-row")).toHaveLength(1);
    expect(document.getElementById("reviews-banner")?.hidden).toBe(false);
    expect(text("reviews-banner")).toContain(MESSAGES.reviewsRetry("en"));
    await view.refresh();
    await flush();
    expect(document.getElementById("reviews-banner")?.hidden).toBe(true);
  });

  it("a merged PR says so instead of Pick a PR", async () => {
    const api = fakeApi({ thread: undefined });
    const { view } = await start(api);
    await view.open(KEY);
    expect(text("reviews-thread")).toContain(MESSAGES.reviewsThreadGone("en"));
    expect(text("reviews-thread")).not.toContain(MESSAGES.reviewsPickPr("en"));
  });

  it("the selection clears on the next list without the gone PR", async () => {
    const api = fakeApi({ thread: undefined });
    const { view } = await start(api);
    await view.open(KEY);
    api.reviewsList.mockResolvedValue([]);
    await view.refresh();
    await flush();
    expect(text("reviews-thread")).toContain(MESSAGES.reviewsPickPr("en"));
  });

  it("a thrown thread read says failed, and Retry reads it again", async () => {
    const api = fakeApi({ thread: THREAD });
    api.reviewsThread.mockRejectedValueOnce(new Error("x"));
    const { view } = await start(api);
    await view.open(KEY);
    expect(text("reviews-thread")).toContain(MESSAGES.reviewsThreadFailed("en"));
    const retry = [...document.querySelectorAll<HTMLButtonElement>("#reviews-thread button")].find(
      (b) => b.textContent === MESSAGES.reviewsRetry("en"),
    );
    retry?.click();
    await flush();
    expect(api.reviewsThread).toHaveBeenCalledTimes(2);
    expect(text("reviews-thread")).not.toContain(MESSAGES.reviewsThreadFailed("en"));
  });

  it("a failed Open on GitHub is reported", async () => {
    const api = fakeApi({ thread: THREAD });
    api.reviewsOpenOnGithub.mockRejectedValueOnce(new Error("x"));
    const { view } = await start(api);
    await view.open(KEY);
    [...document.querySelectorAll("button")]
      .find((b) => b.textContent === MESSAGES.reviewsOpenGithub("en"))
      ?.click();
    await flush();
    expect(text("reviews-notice")).toBe(MESSAGES.reviewsOpenGithubFailed("en"));
  });

  it("a failed status-only read redraws, so the line turns stale", async () => {
    vi.useFakeTimers();
    try {
      let clock = Date.UTC(2026, 11, 23, 10, 0);
      const api = fakeApi({ status: { ...OK_STATUS, lastOkAt: clock } });
      const view = initReviews({
        api,
        panes: async () => [],
        openPane: vi.fn(),
        now: () => clock,
      });
      await view.refresh();
      await flush();
      expect(
        document
          .getElementById("reviews-listening")
          ?.classList.contains("reviews-listening--stale"),
      ).toBe(false);
      document.getElementById("view-reviews")!.hidden = false;
      clock += 10 * 60_000;
      api.reviewsStatus.mockRejectedValue(new Error("x"));
      await vi.advanceTimersByTimeAsync(REVIEWS_STATUS_POLL_MS);
      expect(
        document
          .getElementById("reviews-listening")
          ?.classList.contains("reviews-listening--stale"),
      ).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a late status-only answer does not overwrite a newer full refresh", async () => {
    vi.useFakeTimers();
    try {
      const now = Date.UTC(2026, 11, 23, 10, 0);
      const api = fakeApi({ status: { ...OK_STATUS, lastOkAt: now - 1000 } });
      const view = initReviews({ api, panes: async () => [], openPane: vi.fn(), now: () => now });
      await view.refresh();
      await flush();
      document.getElementById("view-reviews")!.hidden = false;
      let late!: (s: ReviewStatus) => void;
      api.reviewsStatus.mockImplementationOnce(() => new Promise<ReviewStatus>((r) => (late = r)));
      await vi.advanceTimersByTimeAsync(REVIEWS_STATUS_POLL_MS);
      api.reviewsStatus.mockResolvedValue({ ...OK_STATUS, lastOkAt: now - 500 });
      await view.refresh();
      await flush();
      const before = text("reviews-listening");
      late({ ...OK_STATUS, lastOkAt: now - 100_000 });
      await flush();
      expect(text("reviews-listening")).toBe(before);
    } finally {
      vi.useRealTimers();
    }
  });

  it("re-reads only the status every 30 s while visible, without touching list or thread", async () => {
    vi.useFakeTimers();
    try {
      const api = fakeApi({ thread: THREAD });
      const { view } = await start(api);
      await view.open(KEY);
      document.getElementById("view-reviews")!.hidden = false;
      const lists = api.reviewsList.mock.calls.length;
      const threads = api.reviewsThread.mock.calls.length;
      const statuses = api.reviewsStatus.mock.calls.length;
      await vi.advanceTimersByTimeAsync(REVIEWS_STATUS_POLL_MS);
      expect(api.reviewsStatus.mock.calls.length).toBe(statuses + 1);
      expect(api.reviewsList.mock.calls.length).toBe(lists);
      expect(api.reviewsThread.mock.calls.length).toBe(threads);
      document.getElementById("view-reviews")!.hidden = true;
      await vi.advanceTimersByTimeAsync(REVIEWS_STATUS_POLL_MS);
      expect(api.reviewsStatus.mock.calls.length).toBe(statuses + 1);
    } finally {
      vi.useRealTimers();
    }
  });

  describe("Check now", () => {
    it("spins while running and waits out the cooldown", async () => {
      vi.useFakeTimers();
      try {
        const api = fakeApi({});
        let done!: (v: PollOutcome) => void;
        api.reviewsPollNow.mockImplementationOnce(
          () =>
            new Promise<PollOutcome>((r) => {
              done = r;
            }),
        );
        await start(api);
        const poll = document.getElementById("reviews-poll") as HTMLButtonElement;
        poll.click();
        expect(poll.getAttribute("aria-busy")).toBe("true");
        expect(poll.classList.contains("reviews-poll--busy")).toBe(true);
        expect(poll.disabled).toBe(true);
        poll.click();
        expect(api.reviewsPollNow).toHaveBeenCalledTimes(1);
        done({ ran: false, retryAt: Date.now() + 10_000 });
        await flush();
        expect(poll.hasAttribute("aria-busy")).toBe(false);
        expect(poll.disabled).toBe(true);
        expect(poll.title).toBe(MESSAGES.reviewsCheckCooldown(10, "en"));
        await vi.advanceTimersByTimeAsync(10_000);
        expect(poll.disabled).toBe(false);
        expect(poll.title).toBe(MESSAGES.reviewsCheckNow("en"));
      } finally {
        vi.useRealTimers();
      }
    });

    it("is enabled again right after a check that ran", async () => {
      const api = fakeApi({});
      await start(api);
      const poll = document.getElementById("reviews-poll") as HTMLButtonElement;
      poll.click();
      await flush();
      expect(api.reviewsPollNow).toHaveBeenCalledTimes(1);
      expect(poll.disabled).toBe(false);
    });

    it("the setup card's Check again follows the same rules", async () => {
      vi.useFakeTimers();
      try {
        const api = fakeApi({
          status: { ...OK_STATUS, gh: { kind: "logged-out" } },
        });
        api.reviewsPollNow.mockResolvedValueOnce({ ran: false, retryAt: Date.now() + 5_000 });
        await start(api);
        const again = () =>
          document.querySelector("#reviews-setup button.reviews-btn") as HTMLButtonElement;
        again().click();
        await flush();
        expect(again().disabled).toBe(true);
        expect(again().title).toBe(MESSAGES.reviewsCheckCooldown(5, "en"));
        await vi.advanceTimersByTimeAsync(5_000);
        expect(again().disabled).toBe(false);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it("notes the repos whose listing was cut at 100, muted", async () => {
    const api = fakeApi({ status: { ...OK_STATUS, truncated: ["mm/jarvis"] } });
    await start(api);
    const errors = document.getElementById("reviews-errors") as HTMLElement;
    expect(errors.hidden).toBe(false);
    expect(errors.textContent).toContain(MESSAGES.reviewsTruncated("mm/jarvis", "en"));
    expect(errors.querySelector(".reviews-muted")).not.toBeNull();
  });
});

function key(
  k: string,
  init: KeyboardEventInit = {},
  target: EventTarget = document,
): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

describe("Reviews page — keyboard, listbox and right-to-left (Task 17)", () => {
  const show = (): void => {
    (document.getElementById("view-reviews") as HTMLElement).hidden = false; // the harness ships it hidden
  };
  const QUEUED_THREAD = {
    pr: PR,
    link: LINKED,
    waitReason: null,
    pending: [],
    comments: [queued("queued", { id: "q1" })],
  } satisfies ReviewThread;

  it("j/k move, Enter opens, / searches, keys are ignored while typing", async () => {
    const api = fakeApi({ list: [item(), item({ pr: { ...PR, number: 19 } })] });
    show();
    await start(api);
    key("j");
    expect(document.activeElement?.getAttribute("aria-selected")).toBe("true");
    key("Enter");
    await flush();
    expect(api.reviewsThread).toHaveBeenCalled();
    key("/");
    expect(document.activeElement?.id).toBe("reviews-search");
    key("j", {}, document.getElementById("reviews-search") as HTMLElement);
    expect(document.activeElement?.id).toBe("reviews-search");
  });

  it("next and prev move the selection without opening anything", async () => {
    const api = fakeApi({ list: [item(), item({ pr: { ...PR, number: 19 } })] });
    show();
    await start(api);
    key("j");
    key("ArrowDown");
    const rows = [...document.querySelectorAll<HTMLElement>(".reviews-row")];
    expect(document.activeElement).toBe(rows[1]);
    expect(rows.map((r) => r.tabIndex)).toEqual([-1, 0]);
    key("k");
    expect(document.activeElement).toBe(rows[0]);
    expect(api.reviewsThread).not.toHaveBeenCalled();
  });

  it("Enter on a row opens it once; Enter on another button is left alone", async () => {
    const api = fakeApi({ list: [item()] });
    show();
    await start(api);
    key("j");
    const row = document.querySelector<HTMLElement>(".reviews-row") as HTMLElement;
    const event = key("Enter", {}, row);
    expect(event.defaultPrevented).toBe(true);
    await flush();
    expect(api.reviewsThread).toHaveBeenCalledTimes(1);
    const other = document.getElementById("reviews-poll") as HTMLElement;
    expect(key("Enter", {}, other).defaultPrevented).toBe(false);
  });

  it("keys do nothing while the page is hidden or a modifier is held", async () => {
    const api = fakeApi({ list: [item()] });
    await start(api); // hidden
    key("j");
    expect(document.activeElement?.classList.contains("reviews-row")).toBe(false);
    show();
    key("j", { metaKey: true });
    expect(document.activeElement?.classList.contains("reviews-row")).toBe(false);
  });

  it("d delivers only with queued comments; o opens GitHub; r focuses the composer", async () => {
    const api = fakeApi({ thread: QUEUED_THREAD });
    show();
    const { view } = await start(api);
    key("d");
    expect(api.reviewsDeliverNow).not.toHaveBeenCalled(); // nothing open yet
    await view.open(KEY);
    key("d");
    expect(api.reviewsDeliverNow).toHaveBeenCalledWith(KEY);
    key("o");
    expect(api.reviewsOpenOnGithub).toHaveBeenCalledWith(KEY);
    key("r");
    expect(document.activeElement?.id).toBe("reviews-reply-input");
    const idle = fakeApi({ thread: { ...QUEUED_THREAD, comments: [queued("history")] } });
    document.body.innerHTML = `<div class="nav">${navButton()}</div>${region("<!-- Reviews view -->", "<!-- /Reviews view -->")}`;
    show();
    const second = await start(idle);
    await second.view.open(KEY);
    key("d");
    expect(idle.reviewsDeliverNow).not.toHaveBeenCalled();
  });

  it("Escape cancels the reply target, then closes the picker, then blurs the composer", async () => {
    const api = fakeApi({
      thread: {
        ...QUEUED_THREAD,
        comments: [queued("history", { id: "100", kind: "review-inline", path: "a.ts" })],
      },
    });
    show();
    const { view } = await start(api);
    await view.open(KEY);
    const reply = [...document.querySelectorAll<HTMLButtonElement>(".reviews-comment button")].find(
      (b) => b.textContent === MESSAGES.reviewsReply("en"),
    );
    reply?.click();
    expect(text("reviews-thread")).toContain(MESSAGES.reviewsReplyingTo("colleague", "en"));
    key("Escape", {}, composerField());
    expect(text("reviews-thread")).not.toContain(MESSAGES.reviewsReplyingTo("colleague", "en"));
    expect(document.activeElement).toBe(composerField());
    key("Escape", {}, composerField());
    expect(document.activeElement).not.toBe(composerField());
  });

  it("rows are a listbox with one selected option", async () => {
    const { view } = await start(fakeApi({}));
    await view.open(KEY);
    const box = document.querySelector("#reviews-list [role=listbox]");
    expect(box?.getAttribute("aria-label")).toBe(MESSAGES.reviewsListLabel("en"));
    expect(document.querySelectorAll("[role=option][aria-selected=true]")).toHaveLength(1);
    expect(document.querySelector(".reviews-row")?.tagName).toBe("BUTTON");
  });

  it("repo and branch are isolated with bdi", async () => {
    await start(fakeApi({}));
    expect(document.querySelector(".reviews-row bdi")?.textContent).toBe("jarvis");
  });

  it("the selected row marks its edge with a logical border, not a physical shadow", () => {
    const css = readFileSync("packages/desktop/renderer/styles.css", "utf8");
    expect(css).toMatch(
      /\.reviews-row--on\s*{[^}]*border-inline-start:\s*2px solid var\(--accent\)/,
    );
    expect(css).not.toMatch(/\.reviews-row--on\s*{[^}]*inset 2px 0 0/);
    expect(css).toMatch(/\.reviews-row:focus-visible\s*{[^}]*2px/);
  });

  it("focus stays on the row after Enter and after a refresh", async () => {
    const api = fakeApi({ list: [item(), item({ pr: { ...PR, number: 19 } })] });
    show();
    const { view } = await start(api);
    key("j");
    key("Enter", {}, document.activeElement as HTMLElement);
    await flush();
    expect(document.activeElement?.classList.contains("reviews-row")).toBe(true);
    key("Enter", {}, document.activeElement as HTMLElement);
    await flush();
    expect(api.reviewsThread).toHaveBeenCalledTimes(2);
    await view.refresh();
    await flush();
    expect(document.activeElement?.classList.contains("reviews-row")).toBe(true);
    expect(document.activeElement?.getAttribute("aria-selected")).toBe("true");
  });

  it("the opened PR keeps its highlight while the cursor moves; handled keys are skipped", async () => {
    const api = fakeApi({ list: [item(), item({ pr: { ...PR, number: 19 } })] });
    show();
    const { view } = await start(api);
    await view.open(KEY);
    key("j");
    key("j");
    const rows = [...document.querySelectorAll<HTMLElement>(".reviews-row")];
    expect(rows[0]?.classList.contains("reviews-row--on")).toBe(true);
    expect(rows[1]?.classList.contains("reviews-row--on")).toBe(false);
    expect(rows[1]?.getAttribute("aria-selected")).toBe("true");
    const before = document.activeElement;
    const event = new KeyboardEvent("keydown", { key: "k", bubbles: true, cancelable: true });
    event.preventDefault();
    document.dispatchEvent(event);
    expect(document.activeElement).toBe(before);
  });

  it("a chip isolates only the name, not the whole message", async () => {
    await start(fakeApi({}));
    const chip = document.querySelector(".reviews-chip--linked");
    expect(chip?.querySelector("bdi")?.textContent).toBe("jarvis-reviews — Terminal");
    expect((chip?.textContent ?? "").length).toBeGreaterThan("jarvis-reviews — Terminal".length);
  });
});

describe("Reviews page — quick actions", () => {
  const find = (label: string) =>
    [...document.querySelectorAll("button")].find((b) => b.textContent === label);
  const requested = { ...PR, number: 21, role: "review-requested" as const };
  const theirs = (over: Partial<ReviewThread> = {}) =>
    fakeApi({
      list: [item({ pr: requested })],
      thread: { pr: requested, link: LINKED, waitReason: null, pending: [], comments: [], ...over },
    });

  it("Approve asks first and never shows on my own PR", async () => {
    const mine = fakeApi({
      thread: { pr: PR, link: LINKED, waitReason: null, pending: [], comments: [] },
    });
    const a = await start(mine);
    await a.view.open(KEY);
    expect(find(MESSAGES.reviewsApprove("en"))).toBeUndefined();
    expect(find(MESSAGES.reviewsRequestChanges("en"))).toBeUndefined();
    const api = theirs();
    document.body.innerHTML = `<div class="nav">${navButton()}</div>${region("<!-- Reviews view -->", "<!-- /Reviews view -->")}`;
    const b = await start(api);
    await b.view.open("mm/jarvis#21");
    find(MESSAGES.reviewsApprove("en"))?.click();
    expect(api.reviewsSubmitReview).not.toHaveBeenCalled();
    expect(text("reviews-thread")).toContain(
      MESSAGES.reviewsConfirmApprove(21, "mmAbdelhay", "en"),
    );
    find(MESSAGES.reviewsSubmitOnGithub("approve", "en"))?.click();
    await flush();
    expect(api.reviewsSubmitReview).toHaveBeenCalledWith("mm/jarvis#21", "approve", "");
  });

  it('the confirm text drops "as @" when gh is signed out, and isolates the branch name', async () => {
    const api = theirs();
    api.reviewsStatus.mockResolvedValue({ ...OK_STATUS, gh: { kind: "logged-out" } });
    const { view } = await start(api);
    await view.open("mm/jarvis#21");
    find(MESSAGES.reviewsApprove("en"))?.click();
    expect(text("reviews-thread")).toContain(MESSAGES.reviewsConfirmApprove(21, "", "en"));
    expect(MESSAGES.reviewsConfirmApprove(21, "", "en")).not.toContain("@");
    expect(MESSAGES.reviewsConfirmApprove(21, "", "ar")).not.toContain("@");
    document.body.innerHTML = `<div class="nav">${navButton()}</div>${region("<!-- Reviews view -->", "<!-- /Reviews view -->")}`;
    const unlinked = fakeApi({
      thread: {
        pr: PR,
        link: { kind: "none" },
        waitReason: null,
        pending: [],
        comments: [],
        checkoutProject: "jarvis",
      },
    });
    const second = await start(unlinked);
    await second.view.open(KEY);
    find(MESSAGES.reviewsCheckout("feat/reviews", "en"))?.click();
    expect(document.querySelector(".reviews-confirm-text bdi")?.textContent).toBe("feat/reviews");
  });

  it("Request changes needs a body and Cancel sends nothing", async () => {
    const api = theirs();
    const { view } = await start(api);
    await view.open("mm/jarvis#21");
    find(MESSAGES.reviewsRequestChanges("en"))?.click();
    const submit = find(
      MESSAGES.reviewsSubmitOnGithub("request-changes", "en"),
    ) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    const field = document.getElementById("reviews-confirm-body") as HTMLTextAreaElement;
    field.value = "  ";
    field.dispatchEvent(new Event("input"));
    expect(
      (find(MESSAGES.reviewsSubmitOnGithub("request-changes", "en")) as HTMLButtonElement).disabled,
    ).toBe(true);
    field.value = "please fix";
    field.dispatchEvent(new Event("input"));
    find(MESSAGES.reviewsCancel("en"))?.click();
    expect(api.reviewsSubmitReview).not.toHaveBeenCalled();
    expect(document.getElementById("reviews-confirm-body")).toBeNull();
    find(MESSAGES.reviewsRequestChanges("en"))?.click();
    (document.getElementById("reviews-confirm-body") as HTMLTextAreaElement).value = "ok";
    (document.getElementById("reviews-confirm-body") as HTMLTextAreaElement).dispatchEvent(
      new Event("input"),
    );
    find(MESSAGES.reviewsSubmitOnGithub("request-changes", "en"))?.click();
    await flush();
    expect(api.reviewsSubmitReview).toHaveBeenCalledWith("mm/jarvis#21", "request-changes", "ok");
  });

  it("Resolve is one click on a top-level inline comment, and flips to Unresolve", async () => {
    const inline = comment({ id: "100", kind: "review-inline", path: "a.ts", line: 3 });
    const reply = comment({ id: "101", kind: "review-inline", path: "a.ts", inReplyTo: "100" });
    const base = {
      comments: [
        { prKey: KEY, comment: inline, state: "history" as const },
        { prKey: KEY, comment: reply, state: "history" as const },
      ],
    };
    const api = fakeApi({
      thread: {
        pr: PR,
        link: LINKED,
        waitReason: null,
        pending: [],
        ...base,
        threads: [{ id: "PRRT_1", resolved: false, outdated: false, rootCommentId: "100" }],
      } as ReviewThread,
    });
    const { view } = await start(api);
    await view.open(KEY);
    expect(
      [...document.querySelectorAll("button")].filter(
        (b) => b.textContent === MESSAGES.reviewsResolve("en"),
      ),
    ).toHaveLength(1);
    api.reviewsThread.mockResolvedValue({
      pr: PR,
      link: LINKED,
      waitReason: null,
      pending: [],
      ...base,
      threads: [{ id: "PRRT_1", resolved: true, outdated: false, rootCommentId: "100" }],
    } as ReviewThread);
    find(MESSAGES.reviewsResolve("en"))?.click();
    await flush();
    expect(api.reviewsResolveThread).toHaveBeenCalledWith(KEY, "PRRT_1", true);
    // A resolved thread sits behind "Show resolved", dimmed once it is shown.
    expect(find(MESSAGES.reviewsUnresolve("en"))).toBeUndefined();
    find(MESSAGES.reviewsShowResolved(1, "en"))?.click();
    expect(find(MESSAGES.reviewsUnresolve("en"))).toBeDefined();
    expect(document.querySelector(".reviews-node--resolved")).not.toBeNull();
  });

  it("Check out confirms with the project and branch, then opens the pane; no project says so", async () => {
    const unlinked = { kind: "none" } as LinkResult;
    const api = fakeApi({
      thread: {
        pr: PR,
        link: unlinked,
        waitReason: null,
        pending: [],
        comments: [],
        checkoutProject: "jarvis",
      },
    });
    const { view, openPane } = await start(api);
    await view.open(KEY);
    find(MESSAGES.reviewsCheckout("feat/reviews", "en"))?.click();
    expect(api.reviewsCheckout).not.toHaveBeenCalled();
    expect(text("reviews-thread")).toContain(
      MESSAGES.reviewsConfirmCheckout("jarvis", "feat/reviews", "en"),
    );
    const go = [...document.querySelectorAll(".reviews-confirm button")].find(
      (b) => b.textContent === MESSAGES.reviewsCheckout("feat/reviews", "en"),
    ) as HTMLButtonElement;
    go.click();
    await flush();
    expect(api.reviewsCheckout).toHaveBeenCalledWith(KEY);
    expect(openPane).toHaveBeenCalledWith("tab-9");

    const none = fakeApi({
      thread: { pr: PR, link: unlinked, waitReason: null, pending: [], comments: [] },
    });
    document.body.innerHTML = `<div class="nav">${navButton()}</div>${region("<!-- Reviews view -->", "<!-- /Reviews view -->")}`;
    const second = await start(none);
    await second.view.open(KEY);
    find(MESSAGES.reviewsCheckout("feat/reviews", "en"))?.click();
    await flush();
    expect(none.reviewsCheckout).not.toHaveBeenCalled();
    expect(text("reviews-notice")).toBe(MESSAGES.reviewsNoProject("en"));
  });

  it("Copy link copies only a github.com https URL", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const api = fakeApi({
      thread: { pr: PR, link: LINKED, waitReason: null, pending: [], comments: [] },
    });
    const { view } = await start(api);
    await view.open(KEY);
    find(MESSAGES.reviewsCopyLink("en"))?.click();
    await flush();
    expect(writeText).toHaveBeenCalledWith(PR.url);
    expect(text("reviews-notice")).toBe(MESSAGES.reviewsCopied("en"));

    writeText.mockClear();
    const evil = { ...PR, url: "https://github.com.evil.io/a/b/pull/1" };
    api.reviewsThread.mockResolvedValue({
      pr: evil,
      link: LINKED,
      waitReason: null,
      pending: [],
      comments: [],
    });
    await view.open(KEY);
    find(MESSAGES.reviewsCopyLink("en"))?.click();
    await flush();
    expect(writeText).not.toHaveBeenCalled();
  });
});

describe("Reviews page — PR thread link", () => {
  it("Open PR thread opens the people thread", async () => {
    const openPrThread = vi.fn();
    const api = fakeApi({
      thread: {
        pr: PR,
        link: LINKED,
        waitReason: null,
        comments: [],
        pending: [],
        prThread: { conv: "c1", root: "r1", status: "waiting-review", turn: "them" },
      },
    });
    const view = initReviews({ api, panes: async () => [], openPane: vi.fn(), openPrThread });
    await view.open(KEY);
    [...document.querySelectorAll("button")]
      .find((b) => b.textContent === MESSAGES.reviewsOpenPrThread("en"))
      ?.click();
    expect(openPrThread).toHaveBeenCalledWith("c1", "r1");
  });

  it("a row shows the PR thread turn chip", async () => {
    const api = fakeApi({
      list: [item({ prThread: { conv: "c1", root: "r1", status: "x", turn: "me" } })],
    });
    const view = initReviews({ api, panes: async () => [], openPane: vi.fn() });
    await view.refresh();
    expect(document.querySelector("#reviews-list")?.textContent).toContain(
      MESSAGES.reviewsPrThread("me", "en"),
    );
  });

  it("an open thread whose turn is none is not called done; a merged one is", async () => {
    const api = fakeApi({
      list: [
        item({ prThread: { conv: "c1", root: "r1", status: "waiting-review", turn: "none" } }),
      ],
    });
    const view = initReviews({ api, panes: async () => [], openPane: vi.fn() });
    await view.refresh();
    const text = document.querySelector("#reviews-list")?.textContent ?? "";
    expect(text).toContain(MESSAGES.reviewsPrThread("none", "en", "waiting-review"));
    expect(text).not.toContain("done");
    expect(MESSAGES.reviewsPrThread("none", "en", "merged")).toBe("PR thread · done");
    expect(MESSAGES.reviewsPrThread("none", "en", "closed")).toBe("PR thread · done");
    expect(MESSAGES.reviewsPrThread("none", "ar", "waiting-review")).toBe("سلسلة PR");
  });
});

describe("Reviews page — fix rooms", () => {
  const TEAM = "j-0123456789ab";
  const PRT = { conv: "c1", root: "r1", status: "waiting-review", turn: "me" as const };
  const ROOM = { team: TEAM, state: "open" };
  const buttonNamed = (name: string) =>
    [...document.querySelectorAll("button")].find((b) => b.textContent === name);

  it("a row with a fix room shows its chip", async () => {
    const api = fakeApi({ list: [item({ prThread: PRT, fixRoom: ROOM })] });
    await start(api);
    expect(document.body.textContent).toContain(MESSAGES.reviewsFixRoom("open", "en"));
  });

  it("Send findings sends the selected ids, or all sendable ones, to the room", async () => {
    const api = fakeApi({
      thread: {
        pr: PR,
        link: LINKED,
        waitReason: null,
        pending: [],
        comments: [
          queued("history", { id: "101", body: "fix the null check" }),
          queued("queued", { id: "102" }),
          { ...queued("history", { id: "103" }), held: true },
          queued("delivered", { id: "104" }),
        ],
        prThread: PRT,
        fixRoom: ROOM,
        // The service decides the default set under the trust rule; the button shows its count.
        defaultFindings: ["101"],
      },
    });
    const view = initReviews({ api, panes: async () => [], openPane: vi.fn() });
    await view.open(KEY);
    buttonNamed(MESSAGES.reviewsSendFindings(1, "en"))?.click();
    await flush();
    expect(api.reviewsSendFindings).toHaveBeenCalledWith(KEY, TEAM, []);
    api.reviewsSendFindings.mockClear();
    const boxes = document.querySelectorAll<HTMLInputElement>("input.reviews-pick");
    expect(boxes).toHaveLength(2);
    boxes[0]?.click();
    buttonNamed(MESSAGES.reviewsSendFindings(1, "en"))?.click();
    await flush();
    expect(api.reviewsSendFindings).toHaveBeenCalledWith(KEY, TEAM, ["101"]);
  });

  it("with nothing trusted to send by default there is no Send button until a box is ticked", async () => {
    const api = fakeApi({
      thread: {
        pr: PR,
        link: LINKED,
        waitReason: null,
        pending: [],
        comments: [queued("queued", { id: "102" })],
        prThread: PRT,
        fixRoom: ROOM,
        defaultFindings: [],
      },
    });
    const view = initReviews({ api, panes: async () => [], openPane: vi.fn() });
    await view.open(KEY);
    expect(buttonNamed(MESSAGES.reviewsSendFindings(0, "en"))).toBeUndefined();
    document.querySelector<HTMLInputElement>("input.reviews-pick")?.click();
    buttonNamed(MESSAGES.reviewsSendFindings(1, "en"))?.click();
    await flush();
    expect(api.reviewsSendFindings).toHaveBeenCalledWith(KEY, TEAM, ["102"]);
  });

  it("a failed send says so, in the notice", async () => {
    const api = fakeApi({
      thread: {
        pr: PR,
        link: LINKED,
        waitReason: null,
        pending: [],
        comments: [queued("history", { id: "101" })],
        prThread: PRT,
        fixRoom: ROOM,
        defaultFindings: ["101"],
      },
    });
    api.reviewsSendFindings.mockResolvedValueOnce({ ok: false, error: "The host is offline" });
    const view = initReviews({ api, panes: async () => [], openPane: vi.fn() });
    await view.open(KEY);
    buttonNamed(MESSAGES.reviewsSendFindings(1, "en"))?.click();
    await flush();
    const notice = document.getElementById("reviews-notice");
    // The top line is ours; the raw text is only the muted detail line underneath.
    expect(notice?.firstChild?.textContent).toBe(MESSAGES.reviewsActionFailed("en"));
    expect(notice?.querySelector(".reviews-notice-detail")?.textContent).toBe(
      "The host is offline",
    );
  });

  it("a known refusal is worded in the page language, with no raw line", async () => {
    const api = fakeApi({
      thread: {
        pr: PR,
        link: LINKED,
        waitReason: null,
        pending: [],
        comments: [queued("history", { id: "101" })],
        prThread: PRT,
        fixRoom: ROOM,
        defaultFindings: ["101"],
      },
    });
    api.reviewsSendFindings.mockResolvedValueOnce({ ok: false, error: "the fix room is not open" });
    const view = initReviews({ api, panes: async () => [], openPane: vi.fn() });
    await view.open(KEY);
    buttonNamed(MESSAGES.reviewsSendFindings(1, "en"))?.click();
    await flush();
    const notice = document.getElementById("reviews-notice");
    expect(notice?.textContent).toBe(MESSAGES.reviewsKnownError("the fix room is not open", "en"));
    expect(notice?.querySelector(".reviews-notice-detail")).toBeNull();
  });

  it("caps and cleans the raw gh detail at 300 characters", async () => {
    const api = fakeApi({
      thread: {
        pr: PR,
        link: LINKED,
        waitReason: null,
        pending: [],
        comments: [queued("history", { id: "101" })],
        prThread: PRT,
        fixRoom: ROOM,
        defaultFindings: ["101"],
      },
    });
    api.reviewsSendFindings.mockResolvedValueOnce({
      ok: false,
      error: `x\u202e${"e".repeat(400)}`,
    });
    const view = initReviews({ api, panes: async () => [], openPane: vi.fn() });
    await view.open(KEY);
    buttonNamed(MESSAGES.reviewsSendFindings(1, "en"))?.click();
    await flush();
    const detail = document.querySelector(".reviews-notice-detail")?.textContent ?? "";
    expect(detail.length).toBeLessThanOrEqual(300);
    expect(detail).not.toContain("\u202e");
  });

  it.each(["offered", "denied"])("a %s room shows no chip", async (state) => {
    const api = fakeApi({ list: [item({ prThread: PRT, fixRoom: { team: TEAM, state } })] });
    await start(api);
    expect(document.body.textContent).not.toContain(MESSAGES.reviewsFixRoom(state, "en"));
  });

  it("a closed room has no Send and no checkboxes", async () => {
    const api = fakeApi({
      thread: {
        pr: PR,
        link: LINKED,
        waitReason: null,
        pending: [],
        comments: [queued("history", { id: "101" })],
        prThread: PRT,
        fixRoom: { team: TEAM, state: "closed" },
      },
    });
    const view = initReviews({ api, panes: async () => [], openPane: vi.fn() });
    await view.open(KEY);
    expect(document.querySelectorAll("input.reviews-pick")).toHaveLength(0);
    expect(buttonNamed(MESSAGES.reviewsSendFindings(1, "en"))).toBeUndefined();
  });

  it("a pick checkbox is labelled for what it does", async () => {
    const api = fakeApi({
      thread: {
        pr: PR,
        link: LINKED,
        waitReason: null,
        pending: [],
        comments: [queued("history", { id: "101" })],
        prThread: PRT,
        fixRoom: ROOM,
      },
    });
    const view = initReviews({ api, panes: async () => [], openPane: vi.fn() });
    await view.open(KEY);
    expect(document.querySelector("input.reviews-pick")?.getAttribute("aria-label")).toBe(
      MESSAGES.reviewsIncludeFinding("en"),
    );
  });

  it("Open fix room opens the room of the PR thread", async () => {
    const openFixRoom = vi.fn();
    const api = fakeApi({
      thread: {
        pr: PR,
        link: LINKED,
        waitReason: null,
        pending: [],
        comments: [],
        prThread: PRT,
        fixRoom: ROOM,
      },
    });
    const view = initReviews({ api, panes: async () => [], openPane: vi.fn(), openFixRoom });
    await view.open(KEY);
    buttonNamed(MESSAGES.reviewsOpenFixRoom("en"))?.click();
    expect(openFixRoom).toHaveBeenCalledWith("c1", "r1");
  });

  const startCase = async (over: Partial<ReviewThread>) => {
    const startFixRoom = vi.fn();
    const api = fakeApi({
      thread: { pr: PR, link: LINKED, waitReason: null, pending: [], comments: [], ...over },
    });
    const view = initReviews({ api, panes: async () => [], openPane: vi.fn(), startFixRoom });
    await view.open(KEY);
    return { startFixRoom, start: buttonNamed(MESSAGES.reviewsStartFixRoom("en")) };
  };

  it("Start fix room opens the dialog for the PR thread", async () => {
    const { startFixRoom, start } = await startCase({ prThread: PRT });
    start?.click();
    expect(startFixRoom).toHaveBeenCalledWith(
      expect.objectContaining({ conv: "c1", root: "r1", repo: PR.repo, number: PR.number }),
    );
  });

  it.each([
    ["no PR thread", {}],
    ["a room exists", { prThread: PRT, fixRoom: ROOM }],
    ["this laptop cannot host", { prThread: { ...PRT, canOpenFixRoom: false as const } }],
    ["the PR is done", { prThread: { ...PRT, status: "merged", turn: "none" as const } }],
  ])("Start fix room is hidden when %s", async (_name, over) => {
    expect((await startCase(over)).start).toBeUndefined();
  });
});

describe("Reviews page — the thread header and the file grouping", () => {
  const withThread = (
    pr: PullRequest,
    comments: QueuedComment[],
    threads?: ReviewThread["threads"],
  ) =>
    fakeApi({
      list: [item({ pr })],
      thread: {
        pr,
        link: LINKED,
        waitReason: null,
        pending: [],
        comments,
        ...(threads ? { threads } : {}),
      },
    });

  const find = (label: string): HTMLButtonElement | undefined =>
    [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent === label,
    );

  it("the header shows author, base ← head and last pushed", async () => {
    const pr = {
      ...PR,
      author: "alice",
      baseRef: "master",
      headRef: "feat/x",
      lastCommitAt: Date.now() - 2 * 3_600_000,
      labels: ["bug"],
    };
    const { view } = await start(withThread(pr, []));
    await view.open(KEY);
    const head = document.querySelector(".reviews-thread-head")?.textContent ?? "";
    expect(head).toContain(MESSAGES.reviewsAuthorLine("alice", "en"));
    expect(head).toContain(MESSAGES.reviewsBaseHead("master", "feat/x", "en"));
    expect(head).toContain(MESSAGES.reviewsLastPushed("2h ago", "en"));
    expect(head).toContain("bug");
  });

  it("the description is collapsed until asked for, then rendered as text", async () => {
    const pr = { ...PR, body: "Why: **because**\n<img src=x>", assignees: ["gaber"] };
    const { view } = await start(withThread(pr, []));
    await view.open(KEY);
    expect(document.querySelector(".reviews-desc")).toBeNull();
    expect(document.querySelector(".reviews-thread-head")?.textContent).toContain("@gaber");
    find(MESSAGES.reviewsDescription("en"))?.click();
    expect(document.querySelector(".reviews-desc strong")?.textContent).toBe("because");
    expect(document.querySelector(".reviews-desc img")).toBeNull();
  });

  it("groups inline threads by file, nests replies, and chips an outdated thread", async () => {
    const at = Date.UTC(2026, 9, 18, 14, 5);
    const inline = (id: string, path: string, over: Partial<ReviewComment> = {}) =>
      queued("history", {
        id,
        kind: "review-inline",
        path,
        line: 3,
        createdAt: at + Number(id),
        ...over,
      });
    const { view } = await start(
      withThread(
        PR,
        [
          queued("history", { id: "1", createdAt: at }),
          inline("20", "b.ts"),
          inline("21", "b.ts", { inReplyTo: "20" }),
          inline("10", "a.ts"),
        ],
        [{ id: "T20", resolved: false, outdated: true, path: "b.ts", rootCommentId: "20" }],
      ),
    );
    await view.open(KEY);
    const titles = [...document.querySelectorAll(".reviews-section-title")].map(
      (n) => n.textContent,
    );
    expect(titles).toEqual([MESSAGES.reviewsConversation("en"), "a.ts", "b.ts"]);
    expect(
      document.querySelectorAll(".reviews-node")[2]?.querySelectorAll(".reviews-comment"),
    ).toHaveLength(2);
    expect(document.body.textContent).toContain(MESSAGES.reviewsOutdated("en"));
  });
});

function memoryStorage(): Pick<Storage, "getItem" | "setItem"> {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
  };
}

function resetDom(): void {
  document.body.innerHTML = `<div class="nav">${navButton()}</div>${region(
    "<!-- Reviews view -->",
    "<!-- /Reviews view -->",
  )}`;
}

describe("Reviews page — remembered state, ticking times, capped lists", () => {
  it("restores search, tab and selection after a reload", async () => {
    (document.getElementById("view-reviews") as HTMLElement).hidden = false;
    const storage = memoryStorage();
    const first = initReviews({
      api: fakeApi({}),
      panes: async () => [],
      openPane: vi.fn(),
      storage,
    });
    await first.refresh();
    await first.open(KEY);
    type(document.getElementById("reviews-search") as HTMLTextAreaElement, "listener");
    await new Promise((r) => setTimeout(r, REVIEWS_SEARCH_DEBOUNCE_MS));
    resetDom();
    const again = initReviews({
      api: fakeApi({}),
      panes: async () => [],
      openPane: vi.fn(),
      storage,
    });
    await again.refresh();
    await flush();
    expect((document.getElementById("reviews-search") as HTMLInputElement).value).toBe("listener");
    expect(document.querySelector("[aria-selected=true]")).not.toBeNull();
  });

  it("drops a stored selection that is no longer listed, silently", async () => {
    (document.getElementById("view-reviews") as HTMLElement).hidden = false;
    const storage = memoryStorage();
    storage.setItem(
      REVIEWS_VIEW_STATE_KEY,
      JSON.stringify({
        search: "",
        repo: "",
        tab: "",
        selected: "x/y#9",
        collapsed: ["drafts"],
        hideBots: false,
      }),
    );
    const api = fakeApi({});
    const view = initReviews({ api, panes: async () => [], openPane: vi.fn(), storage });
    await view.refresh();
    await flush();
    expect(api.reviewsThread).not.toHaveBeenCalledWith("x/y#9");
    expect(document.querySelector(".reviews-row--on")).toBeNull();
  });

  it("ignores a corrupt stored state", async () => {
    const storage = memoryStorage();
    storage.setItem(REVIEWS_VIEW_STATE_KEY, "{nope");
    const view = initReviews({
      api: fakeApi({}),
      panes: async () => [],
      openPane: vi.fn(),
      storage,
    });
    await view.refresh();
    expect(document.querySelectorAll(".reviews-row")).toHaveLength(1);
  });

  it("debounces the search box", async () => {
    vi.useFakeTimers();
    await start(
      fakeApi({
        list: [item(), item({ pr: { ...PR, number: 2, title: "other thing" } })],
      }),
    );
    type(document.getElementById("reviews-search") as HTMLTextAreaElement, "other");
    expect(document.querySelectorAll(".reviews-row")).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(REVIEWS_SEARCH_DEBOUNCE_MS);
    expect(document.querySelectorAll(".reviews-row")).toHaveLength(1);
    vi.useRealTimers();
  });

  it("rebuilds the repo select only when the repo set changes", async () => {
    const { view } = await start(fakeApi({}));
    const select = document.getElementById("reviews-repo") as HTMLSelectElement;
    const first = select.querySelector("option");
    await view.refresh();
    expect(select.querySelector("option")).toBe(first);
  });

  it("relative times tick without a push", async () => {
    (document.getElementById("view-reviews") as HTMLElement).hidden = false;
    vi.useFakeTimers();
    const t0 = Date.now();
    await start(fakeApi({ list: [item({ lastActivity: t0 - 5 * 60_000 })] }));
    const cell = document.querySelector("[data-at]") as HTMLElement;
    const before = cell.textContent;
    await vi.advanceTimersByTimeAsync(REVIEWS_TICK_MS * 2 + 60_000);
    expect(cell.textContent).not.toBe(before);
    vi.useRealTimers();
  });

  it("renders at most 200 rows, then Show more adds the rest", async () => {
    await start(
      fakeApi({
        list: Array.from({ length: 250 }, (_, i) => item({ pr: { ...PR, number: i + 1 } })),
      }),
    );
    expect(document.querySelectorAll(".reviews-row")).toHaveLength(REVIEWS_RENDER_CAP);
    const more = document.querySelector<HTMLButtonElement>(".reviews-more");
    expect(more?.textContent).toBe(MESSAGES.reviewsShowMoreRows(50, "en"));
    more?.click();
    expect(document.querySelectorAll(".reviews-row")).toHaveLength(250);
    expect(document.querySelector(".reviews-more")).toBeNull();
  });

  it("draws a selected row that is past the cap", async () => {
    const list = Array.from({ length: 250 }, (_, i) => item({ pr: { ...PR, number: i + 1 } }));
    const storage = memoryStorage();
    storage.setItem(
      REVIEWS_VIEW_STATE_KEY,
      JSON.stringify({
        search: "",
        repo: "",
        tab: "",
        selected: "mm/jarvis#240",
        collapsed: [],
        hideBots: false,
      }),
    );
    const view = initReviews({
      api: fakeApi({ list }),
      panes: async () => [],
      openPane: vi.fn(),
      storage,
    });
    await view.refresh();
    await flush();
    expect(document.querySelector('[data-key="mm/jarvis#240"]')).not.toBeNull();
    expect(document.querySelectorAll(".reviews-row")).toHaveLength(REVIEWS_RENDER_CAP + 1);
  });

  it("an early save keeps the restored repo", async () => {
    const storage = memoryStorage();
    storage.setItem(
      REVIEWS_VIEW_STATE_KEY,
      JSON.stringify({
        search: "",
        repo: "mm/jarvis",
        tab: "",
        selected: "x/y#9",
        collapsed: [],
        hideBots: false,
      }),
    );
    const view = initReviews({
      api: fakeApi({}),
      panes: async () => [],
      openPane: vi.fn(),
      storage,
    });
    await view.refresh();
    await flush();
    expect(JSON.parse(storage.getItem(REVIEWS_VIEW_STATE_KEY) ?? "{}").repo).toBe("mm/jarvis");
  });
});

describe("Reviews page — reply in flight across a PR switch", () => {
  it("clears the visible composer when the post lands after away-and-back", async () => {
    const KEY2 = "mm/jarvis#19";
    const PR2 = { ...PR, number: 19 };
    const api = fakeApi({ list: [item(), item({ pr: PR2 })] });
    api.reviewsThread.mockImplementation(async (k) =>
      k === KEY2
        ? { pr: PR2, link: LINKED, waitReason: null, comments: [], pending: [] }
        : { pr: PR, link: LINKED, waitReason: null, comments: [], pending: [] },
    );
    let finish!: () => void;
    api.reviewsReply.mockImplementation(
      () =>
        new Promise((r) => {
          finish = () => r(comment({ id: "r1" }));
        }),
    );
    const { view } = await start(api);
    await view.open(KEY);
    await flush();
    type(composerField(), "hello");
    (document.querySelector("#reviews-reply button[type=submit]") as HTMLButtonElement).click();
    await view.open(KEY2);
    await flush();
    await view.open(KEY);
    await flush();
    // Mid-post the rebuilt composer must not take a second send.
    const submit = document.querySelector(
      "#reviews-reply button[type=submit]",
    ) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    finish();
    await flush();
    await flush();
    expect(composerField().value).toBe("");
    expect(composerField().readOnly).toBe(false);
    expect(api.reviewsReply).toHaveBeenCalledTimes(1);
  });

  it("keeps text typed into the visible composer after the post lands", async () => {
    const KEY2 = "mm/jarvis#19";
    const PR2 = { ...PR, number: 19 };
    const api = fakeApi({ list: [item(), item({ pr: PR2 })] });
    api.reviewsThread.mockImplementation(async (k) =>
      k === KEY2
        ? { pr: PR2, link: LINKED, waitReason: null, comments: [], pending: [] }
        : { pr: PR, link: LINKED, waitReason: null, comments: [], pending: [] },
    );
    let finish!: () => void;
    api.reviewsReply.mockImplementation(
      () =>
        new Promise((r) => {
          finish = () => r(comment({ id: "r1" }));
        }),
    );
    const { view } = await start(api);
    await view.open(KEY);
    await flush();
    type(composerField(), "hello");
    (document.querySelector("#reviews-reply button[type=submit]") as HTMLButtonElement).click();
    await view.open(KEY2);
    await flush();
    await view.open(KEY);
    await flush();
    composerField().readOnly = false;
    type(composerField(), "other");
    finish();
    await flush();
    await flush();
    expect(composerField().value).toBe("other");
  });
});

describe("the global project selection", () => {
  it("changes the PR list, clears the previous thread and avoids fallback to another repo", async () => {
    const api = fakeApi({
      list: [item(), item({ pr: { ...PR, repo: "other/shop", title: "Second project" } })],
    });
    const { view } = await start(api);
    view.scope("MM/Jarvis");
    expect(text("reviews-list")).toContain(PR.title);
    expect(text("reviews-list")).not.toContain("Second project");
    await view.open(KEY);
    view.scope("other/shop");
    expect(text("reviews-list")).toContain("Second project");
    expect(text("reviews-thread")).not.toContain(PR.title);
    view.scope(null);
    expect(text("reviews-list")).not.toContain("Second project");
    expect(text("reviews-list")).toContain("Set a GitHub origin");
  });
});
