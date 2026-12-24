import { describe, expect, it, vi } from "vitest";
import {
  createReviewPoller,
  REVIEW_POLL_MIN_MS,
  REVIEW_STATUS_TTL_MS,
  type ReviewEvent,
} from "./poller.js";
import {
  DEFAULT_REVIEWS_CONFIG,
  GhAuthError,
  GhRateLimitError,
  type PullRequest,
  type QueuedComment,
  type ReviewComment,
  type ReviewsGh,
  type ReviewsStore,
} from "./types.js";

const pr: PullRequest = {
  repo: "Acme/Repo",
  number: 1,
  title: "Fix",
  headRef: "fix",
  author: "me",
  url: "https://example.com/1",
  isDraft: false,
  role: "mine",
};
const comment = (id = "1", createdAt = 90, author = "other"): ReviewComment => ({
  id,
  createdAt,
  author,
  kind: "issue",
  isBot: false,
  body: "Please fix",
  association: "MEMBER",
});
function setup(repos = ["acme/repo", "ACME/REPO"], over: { now?: () => number } = {}) {
  let time = 100;
  let seeded = false;
  const cursors = new Map<string, { since: number; etag?: string }>();
  const entries = new Map<string, QueuedComment>();
  const notified = new Set<string>();
  const store: ReviewsStore = {
    cursor: vi.fn(async (key) => cursors.get(key)),
    setCursor: vi.fn(async (key, value) => {
      cursors.set(key, value);
    }),
    isFirstRun: vi.fn(async () => !seeded),
    markSeeded: vi.fn(async () => {
      seeded = true;
    }),
    upsertComments: vi.fn(async (key, comments, state) => {
      for (const c of comments) {
        const id = `${key}|${c.kind}|${c.id}`;
        const old = entries.get(id);
        entries.set(id, { prKey: key, comment: c, state: old?.state ?? state });
      }
    }),
    markOwn: vi.fn(async (key, c) => {
      const id = `${key}|${c.kind}|${c.id}`;
      if (!entries.has(id)) entries.set(id, { prKey: key, comment: c, state: "own" });
    }),
    applyComments: vi.fn(async (key, writes) => {
      for (const { comment: c, state } of writes) {
        const id = `${key}|${c.kind}|${c.id}`;
        const old = entries.get(id);
        entries.set(id, {
          prKey: key,
          comment: c,
          state: state === "own" ? "own" : (old?.state ?? state),
        });
      }
    }),
    threads: async (keys) =>
      new Map(keys.map((k) => [k, [...entries.values()].filter((e) => e.prKey === k)])),
    markSeen: async () => {},
    prune: async () => 0,
    listQueued: async (key) =>
      [...entries.values()].filter((e) => e.state === "queued" && (!key || key === e.prKey)),
    thread: async (key) => [...entries.values()].filter((e) => e.prKey === key),
    wasNotified: async (key) => notified.has(key),
    markNotified: async (key) => {
      notified.add(key);
    },
    markDelivered: async () => {},
    manualLinks: async () => new Map(),
    setManualLink: async () => {},
    paused: async () => new Set(),
    setPaused: async () => {},
    forgetPanes: async () => {},
    requeue: async () => false,
    instructions: async () => [],
    putInstruction: async () => {},
    dropInstruction: async () => false,
  };
  const gh: ReviewsGh = {
    status: vi.fn(async () => ({ kind: "ok" as const, login: "me" })),
    repoOf: async () => undefined,
    listPrs: vi.fn(async () => ({ prs: [pr], truncated: false })),
    listComments: vi.fn(async () => ({ kind: "ok" as const, comments: [comment()], etag: "v1" })),
    postComment: async () => comment(),
    replyToReviewComment: async () => comment(),
    submitReview: async () => {},
    reviewThreads: async () => [],
    resolveThread: async () => {},
  };
  const events: ReviewEvent[] = [];
  const jobs: { fn: () => void; ms: number; cancel: ReturnType<typeof vi.fn> }[] = [];
  const cfg = { ...DEFAULT_REVIEWS_CONFIG, repos: { "ACME/REPO": true } };
  const poller = createReviewPoller({
    gh,
    store,
    config: () => cfg,
    repos: () => repos,
    now: over.now ?? (() => time),
    onEvent: (e) => events.push(e),
    schedule: (fn, ms) => {
      const cancel = vi.fn();
      jobs.push({ fn, ms, cancel });
      return cancel;
    },
  });
  return {
    poller,
    gh,
    store,
    events,
    jobs,
    cfg,
    cursors,
    entries,
    setTime: (value: number) => {
      time = value;
    },
  };
}

describe("review poller", () => {
  it("seeds from GitHub and stores old comments as history without queuing", async () => {
    const t = setup();
    await t.poller.pollNow();
    expect(t.cursors.get("Acme/Repo#1")).toEqual({ since: 90, etag: "v1" });
    expect([...t.entries.values()].map((e) => e.state)).toEqual(["history"]);
    expect(await t.store.listQueued()).toEqual([]);
    expect(t.gh.listPrs).toHaveBeenCalledTimes(1);
  });
  it("an outside-association comment is held, not queued", async () => {
    const t = setup();
    await t.poller.pollNow();
    vi.mocked(t.gh.listComments).mockResolvedValue({
      kind: "ok",
      comments: [{ ...comment("9", 120), association: "NONE" }],
    });
    t.setTime(130);
    await t.poller.pollNow();
    expect(await t.store.listQueued()).toEqual([]);
    expect(t.store.applyComments).toHaveBeenCalledWith("Acme/Repo#1", [
      { comment: expect.objectContaining({ id: "9" }), state: "history", held: true },
    ]);
    expect(t.events.filter((e) => e.kind === "comments")).toEqual([
      { kind: "comments", prKey: "Acme/Repo#1", added: 0, held: 1 },
    ]);
  });
  it("reports repos it did not freshly list (rate-limited listPrs, retryAt skip) as unlisted", async () => {
    const t = setup();
    vi.mocked(t.gh.listPrs).mockRejectedValueOnce(new GhRateLimitError(1_000_000));
    await t.poller.pollNow();
    const first = t.events.filter((e) => e.kind === "prs");
    expect(first[0]).toMatchObject({ unlisted: ["acme/repo"] });
    // The retryAt skip on the next tick is reported the same way.
    await t.poller.pollNow();
    const second = t.events.filter((e) => e.kind === "prs");
    expect(second[1]).toMatchObject({ unlisted: ["acme/repo"] });
  });

  it("queues a new comment once, emits its count, and never requeues edits", async () => {
    const t = setup();
    await t.poller.pollNow();
    vi.mocked(t.gh.listComments).mockResolvedValue({
      kind: "ok",
      comments: [comment(), comment("2", 110)],
    });
    t.setTime(120);
    await t.poller.pollNow();
    expect((await t.store.listQueued()).map((e) => e.comment.id)).toEqual(["2"]);
    expect(t.events.filter((e) => e.kind === "comments")).toEqual([
      { kind: "comments", prKey: "Acme/Repo#1", added: 1, held: 0 },
    ]);
    const queued = t.entries.get("Acme/Repo#1|issue|2");
    if (queued) queued.state = "delivered";
    vi.mocked(t.gh.listComments).mockResolvedValue({
      kind: "ok",
      comments: [{ ...comment("2", 110), body: "Edited", updated_at: 130 } as ReviewComment],
    });
    await t.poller.pollNow();
    expect(await t.store.listQueued()).toEqual([]);
    expect(t.events.filter((e) => e.kind === "comments")).toHaveLength(1);
  });
  it("does not queue own or filtered comments, including late historical comments", async () => {
    const t = setup();
    await t.poller.pollNow();
    vi.mocked(t.gh.listComments).mockResolvedValue({
      kind: "ok",
      comments: [comment("2", 110, "ME"), { ...comment("3", 111), isBot: true }, comment("4", 80)],
    });
    await t.poller.pollNow();
    expect(await t.store.listQueued()).toEqual([]);
    expect(t.entries.get("Acme/Repo#1|issue|2")?.state).toBe("own");
  });
  it("logout emits status without list calls or store changes", async () => {
    const t = setup();
    await t.poller.pollNow();
    const before = [...t.entries];
    vi.mocked(t.gh.status).mockResolvedValue({ kind: "logged-out" });
    t.setTime(100 + REVIEW_STATUS_TTL_MS); // the cached ok login is re-read after the TTL
    vi.mocked(t.gh.listPrs).mockClear();
    vi.mocked(t.gh.listComments).mockClear();
    vi.mocked(t.store.setCursor).mockClear();
    await t.poller.pollNow();
    expect(t.events.at(-1)).toEqual({ kind: "status", status: { kind: "logged-out" } });
    expect(t.gh.listPrs).not.toHaveBeenCalled();
    expect(t.gh.listComments).not.toHaveBeenCalled();
    expect(t.store.setCursor).not.toHaveBeenCalled();
    expect([...t.entries]).toEqual(before);
  });
  it("honours retryAt for the whole repo", async () => {
    const t = setup();
    vi.mocked(t.gh.listComments).mockResolvedValue({ kind: "rate-limited", retryAt: 200 });
    await t.poller.pollNow();
    t.setTime(199);
    await t.poller.pollNow();
    expect(t.gh.listPrs).toHaveBeenCalledTimes(1);
    t.setTime(200);
    await t.poller.pollNow();
    expect(t.gh.listPrs).toHaveBeenCalledTimes(2);
  });
  it("shares its rate limit through the gate, and waits while the gate is blocked", async () => {
    let blocked = 0;
    const gate = { blockedUntil: () => blocked, block: vi.fn((u: number) => (blocked = u)) };
    const t = setup();
    const p = createReviewPoller({
      gh: t.gh,
      store: t.store,
      config: () => t.cfg,
      repos: () => [pr.repo],
      now: () => 100,
      onEvent: () => {},
      schedule: () => () => {},
      gate,
    });
    vi.mocked(t.gh.listComments).mockResolvedValue({ kind: "rate-limited", retryAt: 500 });
    await p.pollNow();
    expect(gate.block).toHaveBeenCalledWith(500);
    const calls = vi.mocked(t.gh.listPrs).mock.calls.length;
    const seen: ReviewEvent[] = [];
    const q = createReviewPoller({
      gh: t.gh,
      store: t.store,
      config: () => t.cfg,
      repos: () => [pr.repo],
      now: () => 100,
      onEvent: (e) => seen.push(e),
      schedule: () => () => {},
      gate,
    });
    await q.pollNow();
    expect(seen).toEqual([{ kind: "rate-limited", until: 500 }]);
    await p.pollNow();
    expect(vi.mocked(t.gh.listPrs).mock.calls.length).toBe(calls);
  });
  it("a status that throws still emits one unreachable status event", async () => {
    const t = setup();
    vi.mocked(t.gh.status).mockRejectedValue(new Error("boom"));
    await t.poller.pollNow();
    expect(t.events).toEqual([{ kind: "status", status: { kind: "unreachable", reason: "api" } }]);
  });
  it("a gated tick emits rate-limited, never an English repo-error", async () => {
    const t = setup();
    const events: ReviewEvent[] = [];
    const p = createReviewPoller({
      gh: t.gh,
      store: t.store,
      config: () => t.cfg,
      repos: () => [pr.repo],
      now: () => 1_000,
      onEvent: (e) => events.push(e),
      schedule: () => () => {},
      gate: { blockedUntil: () => 5_000_000, block: () => {} },
    });
    await p.pollNow();
    expect(events).toEqual([{ kind: "rate-limited", until: 5_000_000 }]);
    expect(t.gh.status).not.toHaveBeenCalled();
  });
  it("a rate-limited listPrs blocks the gate and reports rate-limited, not a repo error", async () => {
    const t = setup();
    const gate = { blockedUntil: () => 0, block: vi.fn() };
    const events: ReviewEvent[] = [];
    const p = createReviewPoller({
      gh: t.gh,
      store: t.store,
      config: () => t.cfg,
      repos: () => [pr.repo],
      now: () => 100,
      onEvent: (e) => events.push(e),
      schedule: () => () => {},
      gate,
    });
    await p.pollNow();
    events.length = 0;
    vi.mocked(t.gh.listPrs).mockRejectedValue(new GhRateLimitError(700));
    await p.pollNow();
    expect(events).toContainEqual({
      kind: "prs",
      prs: [pr],
      truncated: [],
      unlisted: ["Acme/Repo"],
    });
    expect(gate.block).toHaveBeenCalledWith(700);
    expect(events.some((e) => e.kind === "repo-error")).toBe(false);
    expect(events.at(-1)).toEqual({ kind: "rate-limited", until: 700 });
    vi.mocked(t.gh.listPrs).mockClear();
    await p.pollNow();
    expect(t.gh.listPrs).not.toHaveBeenCalled();
  });
  it("a rate-limited listComments reports rate-limited after the prs event", async () => {
    const t = setup();
    vi.mocked(t.gh.listComments).mockResolvedValue({ kind: "rate-limited", retryAt: 200 });
    await t.poller.pollNow();
    expect(t.events.slice(-2)).toEqual([
      { kind: "prs", prs: [pr], truncated: [] },
      { kind: "rate-limited", until: 200 },
    ]);
  });
  it("coalesces overlapping ticks", async () => {
    const t = setup();
    let release!: () => void;
    vi.mocked(t.gh.status).mockImplementation(async () => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return { kind: "ok", login: "me" };
    });
    const first = t.poller.pollNow();
    const second = t.poller.pollNow();
    release();
    await Promise.all([first, second]);
    expect(t.gh.listPrs).toHaveBeenCalledTimes(1);
  });
  it("notifies a review request only once across ticks", async () => {
    const t = setup();
    vi.mocked(t.gh.listPrs).mockResolvedValue({
      prs: [{ ...pr, role: "review-requested" }],
      truncated: false,
    });
    await t.poller.pollNow();
    await t.poller.pollNow();
    expect(t.events.filter((e) => e.kind === "review-requested")).toHaveLength(1);
    expect(t.events).toContainEqual({
      kind: "prs",
      prs: [{ ...pr, role: "review-requested" }],
      truncated: [],
    });
  });
  it("reviewed PR comments are stored as history or own, never queued, no comments event", async () => {
    const t = setup();
    const rv = { ...pr, number: 9, role: "reviewed" as const };
    t.cursors.set("Acme/Repo#9", { since: 1_000 });
    vi.mocked(t.gh.listPrs).mockResolvedValue({ prs: [rv], truncated: false });
    vi.mocked(t.gh.listComments).mockResolvedValue({
      kind: "ok",
      comments: [comment("1", 5_000, "alice"), comment("2", 6_000, "me")],
      etag: "v1",
    });
    await t.poller.pollNow();
    expect(t.gh.listComments).toHaveBeenCalledTimes(1);
    expect(await t.store.listQueued()).toEqual([]);
    expect((await t.store.thread("Acme/Repo#9")).map((q) => [q.comment.id, q.state])).toEqual([
      ["1", "history"],
      ["2", "own"],
    ]);
    expect(t.events.some((e) => e.kind === "comments")).toBe(false);
    expect(t.events.some((e) => e.kind === "review-requested")).toBe(false);
  });
  it("review-requested PR comments are stored as history, never queued, no comments event", async () => {
    const t = setup();
    const rr = { ...pr, number: 7, role: "review-requested" as const };
    t.cursors.set("Acme/Repo#7", { since: 1_000 });
    vi.mocked(t.gh.listPrs).mockResolvedValue({ prs: [rr], truncated: false });
    vi.mocked(t.gh.listComments).mockResolvedValue({
      kind: "ok",
      comments: [comment("1", 5_000, "alice"), comment("2", 6_000, "me")],
      etag: "v1",
    });
    await t.poller.pollNow();
    expect(t.gh.listComments).toHaveBeenCalledTimes(1);
    expect(await t.store.listQueued()).toEqual([]);
    expect((await t.store.thread("Acme/Repo#7")).map((q) => [q.comment.id, q.state])).toEqual([
      ["1", "history"],
      ["2", "own"],
    ]);
    expect(t.events.some((e) => e.kind === "comments")).toBe(false);
    expect(t.store.applyComments).toHaveBeenCalledTimes(1);
    expect(t.store.applyComments).toHaveBeenCalledWith("Acme/Repo#7", [
      { comment: comment("1", 5_000, "alice"), state: "history" },
      { comment: comment("2", 6_000, "me"), state: "own" },
    ]);
    expect(t.cursors.get("Acme/Repo#7")).toEqual({ since: 6_000, etag: "v1" });
  });
  it("one PR with 40 new comments makes one applyComments call", async () => {
    const t = setup();
    t.cursors.set("Acme/Repo#1", { since: 50 });
    vi.mocked(t.gh.listComments).mockResolvedValueOnce({
      kind: "ok",
      comments: Array.from({ length: 40 }, (_, i) => comment(String(i), 100 + i)),
      etag: "v2",
    });
    await t.poller.pollNow();
    expect(t.store.applyComments).toHaveBeenCalledTimes(1);
    const writes = vi.mocked(t.store.applyComments).mock.calls[0]?.[1];
    expect(writes).toHaveLength(40);
    expect(writes?.every((w) => w.state === "queued")).toBe(true);
    expect(t.store.upsertComments).not.toHaveBeenCalled();
    expect(t.store.markOwn).not.toHaveBeenCalled();
    expect(t.events.filter((e) => e.kind === "comments")).toEqual([
      { kind: "comments", prKey: "Acme/Repo#1", added: 40, held: 0 },
    ]);
  });
  it("doubles the scheduled interval below 0.1 and cancels on stop", async () => {
    const t = setup();
    vi.mocked(t.gh.listComments).mockResolvedValue({
      kind: "ok",
      comments: [],
      remainingRatio: 0.09,
    });
    t.poller.start();
    await t.poller.pollNow();
    expect(t.jobs.at(-1)?.ms).toBe(120000);
    t.poller.stop();
    expect(t.jobs.at(-1)?.cancel).toHaveBeenCalledOnce();
  });
  it("a low GraphQL quota from listPrs doubles the next scheduled tick", async () => {
    const t = setup();
    vi.mocked(t.gh.listPrs).mockResolvedValue({
      prs: [pr],
      truncated: false,
      remainingRatio: 0.05,
    });
    t.poller.start();
    await t.poller.pollNow();
    expect(t.jobs.at(-1)?.ms).toBe(120000);
  });
  it("caps a repo-error message at 300 characters", async () => {
    const t = setup();
    vi.mocked(t.gh.listPrs).mockRejectedValue(new Error("x".repeat(900)));
    await t.poller.pollNow();
    const error = t.events.find((e) => e.kind === "repo-error");
    expect(error?.kind === "repo-error" && error.message.length).toBe(300);
  });
  it("skips disabled repositories case insensitively and disabled polling", async () => {
    const t = setup();
    t.cfg.repos["ACME/REPO"] = false;
    await t.poller.pollNow();
    expect(t.gh.listPrs).not.toHaveBeenCalled();
    t.cfg.enabled = false;
    vi.mocked(t.gh.status).mockClear();
    await t.poller.pollNow();
    expect(t.gh.status).not.toHaveBeenCalled();
  });
  it.each(["gh", "store"])("isolates a %s failure to its repo", async (source) => {
    const t = setup(["broken/repo", "Acme/Repo"]);
    t.cursors.set("Acme/Repo#1", { since: 80 });
    if (source === "gh") vi.mocked(t.gh.listPrs).mockRejectedValueOnce(new Error("broken"));
    else vi.mocked(t.store.isFirstRun).mockRejectedValueOnce(new Error("broken"));
    await t.poller.pollNow();
    expect((await t.store.listQueued()).map((e) => e.comment.id)).toEqual(["1"]);
    expect(t.events).toContainEqual({ kind: "repo-error", repo: "broken/repo", message: "broken" });
    expect(t.events.at(-1)).toEqual({ kind: "prs", prs: [pr], truncated: [] });
  });
  it("queues on an already-cursored PR after a partial first tick", async () => {
    const t = setup();
    vi.mocked(t.gh.listPrs).mockResolvedValue({
      prs: [pr, { ...pr, number: 2 }],
      truncated: false,
    });
    vi.mocked(t.gh.listComments)
      .mockResolvedValueOnce({ kind: "ok", comments: [comment()] })
      .mockResolvedValueOnce({ kind: "rate-limited", retryAt: 200 });
    await t.poller.pollNow();
    t.setTime(200);
    vi.mocked(t.gh.listComments).mockResolvedValue({ kind: "ok", comments: [comment("new", 110)] });
    await t.poller.pollNow();
    expect((await t.store.listQueued("Acme/Repo#1")).map((e) => e.comment.id)).toEqual(["new"]);
  });
  it("uses persisted repo time for new and reopened PRs after restart", async () => {
    const t = setup();
    await t.poller.pollNow();
    const restarted = createReviewPoller({
      gh: t.gh,
      store: t.store,
      config: () => t.cfg,
      repos: () => [pr.repo],
      now: () => 999999,
      onEvent: () => {},
      schedule: () => () => {},
    });
    vi.mocked(t.gh.listPrs).mockResolvedValue({
      prs: [
        { ...pr, number: 2 },
        { ...pr, number: 3 },
      ],
      truncated: false,
    });
    vi.mocked(t.gh.listComments)
      .mockResolvedValueOnce({ kind: "ok", comments: [comment("new", 110)] })
      .mockResolvedValueOnce({ kind: "ok", comments: [comment("old", 80)] });
    await restarted.pollNow();
    expect((await t.store.listQueued()).map((e) => e.comment.id)).toEqual(["new"]);
    expect(t.entries.get("Acme/Repo#3|issue|old")?.state).toBe("history");
  });
  it("uses GitHub time and a five minute overlap despite local clock skew", async () => {
    const t = setup();
    t.setTime(1060000);
    vi.mocked(t.gh.listComments).mockResolvedValue({
      kind: "ok",
      comments: [comment("old", 1000000)],
    });
    await t.poller.pollNow();
    vi.mocked(t.gh.listComments).mockResolvedValue({
      kind: "ok",
      comments: [comment("new", 1001000)],
    });
    await t.poller.pollNow();
    expect(t.gh.listComments).toHaveBeenLastCalledWith(pr, { since: 700000 });
    expect((await t.store.listQueued()).map((e) => e.comment.id)).toEqual(["new"]);
    expect(t.cursors.get("Acme/Repo#1")?.since).toBe(1001000);
  });
  it("retains the last PR list while a repo is rate limited", async () => {
    const t = setup();
    vi.mocked(t.gh.listComments).mockResolvedValue({ kind: "rate-limited", retryAt: 200 });
    await t.poller.pollNow();
    await t.poller.pollNow();
    expect(t.events.at(-1)).toEqual({
      kind: "prs",
      prs: [pr],
      truncated: [],
      unlisted: ["acme/repo"],
    });
  });
  it("never lets a cursor's since become non-finite", async () => {
    const t = setup();
    await t.poller.pollNow();
    vi.mocked(t.gh.listComments).mockResolvedValue({
      kind: "ok",
      comments: [comment("nan", Number.NaN), comment("2", 110)],
    });
    await t.poller.pollNow();
    for (const cursor of t.cursors.values()) expect(Number.isFinite(cursor.since)).toBe(true);
    expect(t.cursors.get("Acme/Repo#1")?.since).toBe(110);
    vi.mocked(t.gh.listComments).mockResolvedValue({
      kind: "ok",
      comments: [comment("nan2", Number.NaN)],
    });
    await t.poller.pollNow();
    for (const cursor of t.cursors.values()) expect(Number.isFinite(cursor.since)).toBe(true);
    expect(t.cursors.get("Acme/Repo#1")?.since).toBe(110);
  });
  it("recovers from a persisted non-finite since", async () => {
    const t = setup();
    await t.poller.pollNow();
    t.cursors.set("Acme/Repo#1", { since: Number.NaN });
    t.cursors.set("repo:acme/repo", { since: Number.NaN });
    vi.mocked(t.gh.listComments).mockResolvedValue({ kind: "ok", comments: [comment("2", 110)] });
    await t.poller.pollNow();
    expect(vi.mocked(t.gh.listComments).mock.calls.at(-1)?.[1].since).not.toBeNaN();
    for (const cursor of t.cursors.values()) expect(Number.isFinite(cursor.since)).toBe(true);
  });

  it("a steady ok status is re-checked only after the TTL, and quietly in between", async () => {
    const clock = { t: 0 };
    const t = setup(undefined, { now: () => clock.t });
    await t.poller.pollNow();
    clock.t = 60_000;
    await t.poller.pollNow();
    expect(t.gh.status).toHaveBeenCalledTimes(1);
    expect(t.events.filter((e) => e.kind === "status")).toHaveLength(1);
    clock.t = REVIEW_STATUS_TTL_MS;
    await t.poller.pollNow();
    expect(t.gh.status).toHaveBeenCalledTimes(2);
  });
  it("a status that was not ok is asked again on the next tick", async () => {
    const t = setup();
    vi.mocked(t.gh.status).mockResolvedValueOnce({ kind: "logged-out" });
    await t.poller.pollNow();
    await t.poller.pollNow();
    expect(t.gh.status).toHaveBeenCalledTimes(2);
    expect(t.gh.listPrs).toHaveBeenCalledTimes(1);
  });
  it("a sign-in failure while listing makes the next tick re-read the status", async () => {
    const t = setup(["acme/repo"]);
    await t.poller.pollNow();
    vi.mocked(t.gh.listPrs).mockRejectedValueOnce(new GhAuthError());
    await t.poller.pollNow();
    expect(t.gh.status).toHaveBeenCalledTimes(1);
    await t.poller.pollNow();
    expect(t.gh.status).toHaveBeenCalledTimes(2);
  });
  it("a manual poll inside the cooldown does not tick; a scheduled one ignores it", async () => {
    const clock = { t: 1_000 };
    const t = setup(undefined, { now: () => clock.t });
    expect(await t.poller.pollNow({ manual: true })).toEqual({ ran: true });
    clock.t = 5_000;
    expect(await t.poller.pollNow({ manual: true })).toEqual({
      ran: false,
      retryAt: 1_000 + REVIEW_POLL_MIN_MS,
    });
    expect(t.gh.listPrs).toHaveBeenCalledTimes(1);
    await t.poller.pollNow();
    expect(t.gh.listPrs).toHaveBeenCalledTimes(2);
  });
  it("a manual poll during a running tick joins it", async () => {
    const t = setup();
    const first = t.poller.pollNow();
    expect(await t.poller.pollNow({ manual: true })).toEqual({ ran: true });
    await first;
    expect(t.gh.listPrs).toHaveBeenCalledTimes(1);
  });
  it("reports the repos whose listing was cut off", async () => {
    const t = setup(["acme/repo"]);
    vi.mocked(t.gh.listPrs).mockResolvedValue({ prs: [pr], truncated: true });
    await t.poller.pollNow();
    expect(t.events.find((e) => e.kind === "prs")).toMatchObject({ truncated: ["acme/repo"] });
  });
});
