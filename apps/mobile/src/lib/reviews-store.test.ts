import { describe, expect, it, vi } from "vitest";
import type { RpcResult } from "./rpc-client";
import {
  createReviewsStore,
  isPrKey,
  REVIEWS_PUSH_DEBOUNCE_MS,
  parseReviewList,
  prThreadLabelKey,
  fixRoomRoute,
  prKeyFromParam,
  parseReviewStatus,
  cleanInvisible,
  parseReviewThread,
  safeGithubUrl,
  type ReviewsStatus,
  reviewsHomeModel,
  reviewAge,
  reviewCardModel,
  reviewRoute,
  reviewsFreshness,
  reviewThreadEntries,
  reviewThreadSections,
  groupReviewItems,
  itemAttention,
  itemGroup,
  needsYouCount,
  isolate,
  reviewCardA11yLabel,
  reviewSignals,
  paneLabelOf,
  threadActions,
  type ReviewThread,
  filterReviewItems,
  reviewDraft,
  setReviewDraft,
  REVIEW_REPLY_MAX,
  reviewsDataFrom,
  reviewsRepoFilter,
  clearSentDraft,
  beginReplySend,
  endReplySend,
  replyInFlight,
  subscribeReplySend,
  knownRefusalKey,
  confirmStillValid,
  refusalDetailLine,
} from "./reviews-store";

function ok(value: unknown): RpcResult {
  return { ok: true, value };
}

function fakeClient(results: RpcResult[]) {
  const pushes = new Map<string, (payload: unknown) => void>();
  return {
    call: vi.fn(async (_channel: string, _args: unknown[]) => results.shift() ?? ok(undefined)),
    onPush: vi.fn((channel: string, handler: (payload: unknown) => void) => {
      pushes.set(channel, handler);
      return () => pushes.delete(channel);
    }),
    subscribe: vi.fn(() => ok(undefined)),
    unsubscribe: vi.fn(),
    push(channel: string, payload: unknown) {
      pushes.get(channel)?.(payload);
    },
  };
}

const pr = {
  repo: "owner/jarvis",
  number: 18,
  title: "PR comment listener",
  headRef: "feat/reviews",
  author: "me",
  url: "https://github.com/owner/jarvis/pull/18",
  isDraft: false,
  role: "mine",
};

const item = {
  pr,
  link: { kind: "linked", paneKey: "pane-1", how: "auto" },
  queued: 1,
  delivered: 2,
  waitReason: "busy",
  lastActivity: 1000,
};

const comment = {
  prKey: "owner/jarvis#18",
  comment: {
    id: "c1",
    kind: "review-inline",
    author: "colleague",
    isBot: false,
    body: "Compare logins case-insensitively.",
    path: "trigger.ts",
    line: 42,
    createdAt: 500,
  },
  state: "queued",
};

describe("isPrKey / reviewRoute", () => {
  it("accepts owner/name#N and rejects anything else", () => {
    expect(isPrKey("owner/name#18")).toBe(true);
    expect(isPrKey("my.org/my-repo_2#7")).toBe(true);
    expect(isPrKey("owner/name")).toBe(false);
    expect(isPrKey("owner/name#x")).toBe(false);
    expect(isPrKey("../x#1")).toBe(false);
    expect(isPrKey(`a/${"b".repeat(140)}#1`)).toBe(false);
    expect(isPrKey(18)).toBe(false);
  });

  it("encodes the key into one path segment", () => {
    expect(reviewRoute("owner/name#18")).toBe("/reviews/owner%2Fname%2318");
  });
});

describe("prKeyFromParam", () => {
  it("decoded and still-encoded route params reach the same key", () => {
    expect(prKeyFromParam("owner/name#18")).toBe("owner/name#18");
    expect(prKeyFromParam("owner%2Fname%2318")).toBe("owner/name#18");
    expect(prKeyFromParam(["owner%2Fname%2318", "x"])).toBe("owner/name#18");
  });

  it("answers undefined for a malformed escape or key, without throwing", () => {
    expect(prKeyFromParam("%E0%A4%A")).toBeUndefined();
    expect(prKeyFromParam("owner%2Fname")).toBeUndefined();
    expect(prKeyFromParam(undefined)).toBeUndefined();
    expect(prKeyFromParam([])).toBeUndefined();
  });
});

describe("parseReviewList", () => {
  it("rebuilds each item field by field and drops extra keys", () => {
    const parsed = parseReviewList([{ ...item, secret: "x", pr: { ...pr, extra: 1 } }]);
    expect(parsed).toEqual([{ key: "owner/jarvis#18", ...item }]);
  });

  it("drops a malformed item without throwing and keeps the good ones", () => {
    const parsed = parseReviewList([
      { ...item, pr: { ...pr, number: "18" } },
      { ...item, link: { kind: "bogus" } },
      { ...item, queued: -1 },
      null,
      "x",
      { ...item, pr: { ...pr, repo: "../etc" } },
      item,
    ]);
    expect(parsed.map((row) => row.key)).toEqual(["owner/jarvis#18"]);
  });

  it("answers an empty list for a non-array", () => {
    expect(parseReviewList({ items: [] })).toEqual([]);
    expect(parseReviewList(undefined)).toEqual([]);
  });

  it("treats a missing or unknown wait reason as none", () => {
    const [row] = parseReviewList([{ ...item, waitReason: "later" }]);
    expect(row?.waitReason).toBeUndefined();
    const [none] = parseReviewList([{ ...item, waitReason: null }]);
    expect(none?.waitReason).toBeUndefined();
  });
});

describe("parseReviewThread", () => {
  it("parses the thread and drops malformed comments", () => {
    const thread = parseReviewThread({
      pr,
      link: { kind: "none" },
      waitReason: "no-link",
      comments: [
        comment,
        { ...comment, state: "weird" },
        { ...comment, comment: { ...comment.comment, body: 3 } },
      ],
    });
    expect(thread?.key).toBe("owner/jarvis#18");
    expect(thread?.link).toEqual({ kind: "none" });
    expect(thread?.comments).toHaveLength(1);
    expect(thread?.comments[0]?.comment.path).toBe("trigger.ts");
  });

  it("parses held, and strips bidi and zero-width characters from displayed text", () => {
    const raw = { pr, link: { kind: "none" }, comments: [] };
    expect(
      parseReviewThread({ ...raw, comments: [{ ...comment, state: "history", held: true }] })
        ?.comments[0]?.held,
    ).toBe(true);
    expect(
      parseReviewThread({
        ...raw,
        pr: { ...pr, title: "a\u202Eb", headRef: "x\u200By", author: "z\u2066w" },
        comments: [
          {
            ...comment,
            state: "history",
            comment: { ...comment.comment, body: "a\u202Eb", path: "p\u200Bq", author: "c\u061Cd" },
          },
        ],
      }),
    ).toMatchObject({
      pr: { title: "ab", headRef: "xy", author: "zw" },
      comments: [{ comment: { body: "ab", path: "pq", author: "cd" } }],
    });
  });

  it("parses pending, defaulting to none from an old laptop", () => {
    const raw = { pr, link: { kind: "none" }, comments: [] };
    expect(parseReviewThread({ ...raw })?.pending).toEqual([]);
    expect(
      parseReviewThread({
        ...raw,
        pending: [
          { id: "summary:a/b#1", kind: "summary", at: 5 },
          { id: "review:a/b#1", kind: "review", at: 6, paneKey: "tab-1" },
          { id: 3 },
          { id: "x", kind: "other", at: 1 },
        ],
      })?.pending,
    ).toEqual([
      { id: "summary:a/b#1", kind: "summary", at: 5 },
      { id: "review:a/b#1", kind: "review", at: 6 },
    ]);
  });

  it("answers undefined for a thread whose pr is malformed", () => {
    expect(parseReviewThread({ pr: {}, link: { kind: "none" }, comments: [] })).toBeUndefined();
  });
});

describe("reviewCardModel", () => {
  it("amber with a queued chip while comments wait on a busy agent", () => {
    const [row] = parseReviewList([item]);
    const model = reviewCardModel(row!);
    expect(model.tone).toBe("warning");
    expect(model.linked).toBe(true);
    expect(model.chip).toEqual({ kind: "queued", count: 1 });
    expect(model.repoName).toBe("jarvis");
  });

  it("red with a waiting chip when nothing can receive the comments", () => {
    const [row] = parseReviewList([
      { ...item, link: { kind: "none" }, queued: 2, waitReason: "no-link" },
    ]);
    const model = reviewCardModel(row!);
    expect(model.tone).toBe("danger");
    expect(model.linked).toBe(false);
    expect(model.chip).toEqual({ kind: "waiting", count: 2 });
  });

  it("green with a delivered chip when nothing is queued", () => {
    const [row] = parseReviewList([{ ...item, queued: 0, waitReason: undefined }]);
    const model = reviewCardModel(row!);
    expect(model.tone).toBe("success");
    expect(model.chip).toEqual({ kind: "delivered" });
  });
});

describe("reviewAge", () => {
  it("answers a short Latin-digit age", () => {
    const now = 10 * 86_400_000;
    expect(reviewAge(now, now - 20_000)).toBe("now");
    expect(reviewAge(now, now - 5 * 60_000)).toBe("5m");
    expect(reviewAge(now, now - 2 * 3_600_000)).toBe("2h");
    expect(reviewAge(now, now - 3 * 86_400_000)).toBe("3d");
    expect(reviewAge(now, now + 60_000)).toBe("now");
  });
});

describe("reviewThreadEntries", () => {
  it("nests replies under their parent and marks a parent with your reply as replied", () => {
    const thread = parseReviewThread({
      pr,
      link: { kind: "none" },
      comments: [
        { ...comment, state: "delivered" },
        {
          prKey: "owner/jarvis#18",
          state: "own",
          comment: {
            id: "c2",
            kind: "review-inline",
            author: "me",
            isBot: false,
            body: "Fixed.",
            createdAt: 600,
            inReplyTo: "c1",
          },
        },
      ],
    })!;
    const entries = reviewThreadEntries(thread);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.replied).toBe(true);
    expect(entries[0]?.replies.map((reply) => reply.comment.id)).toEqual(["c2"]);
  });
});

describe("thread details and sections", () => {
  const inline = (id: string, path: string, at: number, extra: object = {}) => ({
    prKey: "owner/jarvis#18",
    state: "history",
    comment: { ...comment.comment, id, path, createdAt: at, ...extra },
  });

  it("keeps diff hunks (cut at 4000) and groups by file", () => {
    const t = parseReviewThread({
      pr,
      link: { kind: "none" },
      comments: [
        {
          ...comment,
          comment: { ...comment.comment, diffHunk: "@@ -1 +1 @@\n-a\n+b" },
          state: "history",
        },
        inline("c9", "x.ts", 900, { diffHunk: "y".repeat(5000) }),
      ],
    })!;
    expect(t.comments[0]?.comment.diffHunk).toBe("@@ -1 +1 @@\n-a\n+b");
    expect(t.comments[1]?.comment.diffHunk).toHaveLength(4000);
    expect(reviewThreadSections(t).files.map((f) => f.path)).toEqual(["trigger.ts", "x.ts"]);
  });

  it("reads base, description, labels, assignees and last push, and drops junk", () => {
    const t = parseReviewThread({
      pr: {
        ...pr,
        baseRef: "master",
        body: "b".repeat(5000),
        labels: ["bug", 7, "ui"],
        assignees: ["gaber"],
        lastCommitAt: 1700000000000,
      },
      link: { kind: "none" },
      comments: [],
    })!;
    expect(t.pr).toMatchObject({
      baseRef: "master",
      labels: ["bug", "ui"],
      assignees: ["gaber"],
      lastCommitAt: 1700000000000,
    });
    expect(t.pr.body).toHaveLength(4000);
    const bare = parseReviewThread({
      pr: { ...pr, labels: "x", lastCommitAt: -1 },
      link: { kind: "none" },
      comments: [],
    })!;
    expect(bare.pr).not.toHaveProperty("labels");
    expect(bare.pr).not.toHaveProperty("lastCommitAt");
  });

  it("puts issue comments in the conversation, nests replies, and carries resolved/outdated", () => {
    const t = parseReviewThread({
      pr,
      link: { kind: "none" },
      comments: [
        {
          prKey: "owner/jarvis#18",
          state: "history",
          comment: { id: "i1", kind: "issue", author: "x", isBot: false, body: "hi", createdAt: 5 },
        },
        inline("c1", "b.ts", 20),
        inline("c2", "b.ts", 30, { inReplyTo: "c1" }),
        inline("c3", "a.ts", 10),
      ],
      threads: [{ id: "T1", resolved: true, outdated: false, rootCommentId: "c1" }],
    })!;
    const sections = reviewThreadSections(t);
    expect(sections.conversation.map((e) => e.comment.id)).toEqual(["i1"]);
    expect(sections.files.map((f) => f.path)).toEqual(["a.ts", "b.ts"]);
    expect(sections.files[1]?.entries[0]).toMatchObject({
      resolved: true,
      threadId: "T1",
      outdated: false,
    });
    expect(sections.files[1]?.entries[0]?.replies.map((r) => r.comment.id)).toEqual(["c2"]);
  });
});

describe("reviewThreadEntries — Jarvis marker", () => {
  // A colleague's comment carrying Jarvis's marker is never queued (core
  // trigger.ts): it is skipped, not "earlier, not sent".
  it("marks a history comment carrying the Jarvis marker as skipped, others not", () => {
    const thread = parseReviewThread({
      pr,
      link: { kind: "none" },
      comments: [
        {
          ...comment,
          state: "history",
          comment: { ...comment.comment, id: "m1", body: "Done. <!-- jarvis:auto -->" },
        },
        {
          ...comment,
          state: "history",
          comment: { ...comment.comment, id: "h2", body: "plain", createdAt: 700 },
        },
      ],
    })!;
    expect(reviewThreadEntries(thread).map((e) => [e.comment.id, e.skipped])).toEqual([
      ["m1", true],
      ["h2", false],
    ]);
  });
});

describe("createReviewsStore", () => {
  it("loads the list", async () => {
    const client = fakeClient([ok(undefined), ok([item])]);
    const store = createReviewsStore({ client: client as never });
    await store.load();
    expect(client.call).toHaveBeenCalledWith("reviews:list", []);
    expect(store.state.items).toHaveLength(1);
    expect(store.state.error).toBeUndefined();
  });

  it("refreshStatus re-reads only the status", async () => {
    const client = fakeClient([
      ok({
        gh: { kind: "ok", login: "mm" },
        enabled: true,
        paused: [],
        repoErrors: {},
        lastOkAt: 5,
      }),
    ]);
    const store = createReviewsStore({ client: client as never });
    await store.refreshStatus();
    expect(client.call).toHaveBeenCalledTimes(1);
    expect(client.call).toHaveBeenCalledWith("reviews:status", []);
    expect(store.state.status?.lastOkAt).toBe(5);
  });

  it("a late status-only answer never overwrites a newer one", async () => {
    const answers: ((r: RpcResult) => void)[] = [];
    const client = {
      call: vi.fn(() => new Promise<RpcResult>((resolve) => answers.push(resolve))),
      onPush: vi.fn(() => () => {}),
      subscribe: vi.fn(),
      unsubscribe: vi.fn(),
    };
    const store = createReviewsStore({ client: client as never });
    const mk = (lastOkAt: number) =>
      ok({ gh: { kind: "ok", login: "mm" }, enabled: true, paused: [], repoErrors: {}, lastOkAt });
    const first = store.refreshStatus();
    const second = store.refreshStatus();
    answers[1]?.(mk(200));
    await second;
    answers[0]?.(mk(100));
    await first;
    expect(store.state.status?.lastOkAt).toBe(200);
  });

  it("a failed status read still redraws", async () => {
    const client = fakeClient([
      { ok: false, error: { kind: "remote", text: "nope" } } as RpcResult,
    ]);
    const store = createReviewsStore({ client: client as never });
    const cb = vi.fn();
    store.subscribe(cb);
    await store.refreshStatus();
    expect(cb).toHaveBeenCalled();
  });

  it("parses intervalSeconds, and reviewsFreshness has the three states", () => {
    const base = { gh: { kind: "ok", login: "mm" }, enabled: true, paused: [], repoErrors: {} };
    const parsed = parseReviewStatus({ ...base, lastOkAt: 1_000, intervalSeconds: 60 });
    expect(parsed?.intervalSeconds).toBe(60);
    expect(reviewsFreshness(parseReviewStatus(base)!, 5)).toEqual({ kind: "notChecked" });
    expect(reviewsFreshness(parsed!, 1_000 + 179_000)?.kind).toBe("listening");
    expect(reviewsFreshness(parsed!, 1_000 + 181_000)).toEqual({ kind: "stale", lastOkAt: 1_000 });
    expect(reviewsFreshness({ ...parsed!, enabled: false }, 5)).toBeUndefined();
  });

  it("parses truncated, defaulting to none, ignoring junk", () => {
    const base = { gh: { kind: "ok", login: "mm" }, enabled: true, paused: [], repoErrors: {} };
    expect(parseReviewStatus(base)?.truncated).toEqual([]);
    expect(parseReviewStatus({ ...base, truncated: ["a/b", 3, "c/d"] })?.truncated).toEqual([
      "a/b",
      "c/d",
    ]);
    expect(parseReviewStatus({ ...base, truncated: "a/b" })?.truncated).toEqual([]);
  });

  it("records a load failure", async () => {
    const client = fakeClient([
      ok(undefined),
      { ok: false, error: { kind: "remote", text: "nope" } } as RpcResult,
    ]);
    const store = createReviewsStore({ client: client as never });
    await store.load();
    expect(store.state.error).toEqual({ code: "loadFailed", detail: "nope" });
  });

  it("opens a thread by key", async () => {
    const client = fakeClient([ok({ pr, link: { kind: "none" }, comments: [comment] })]);
    const store = createReviewsStore({ client: client as never });
    await store.openThread("owner/jarvis#18");
    expect(client.call).toHaveBeenCalledWith("reviews:thread", ["owner/jarvis#18"]);
    expect(store.state.thread?.comments).toHaveLength(1);
  });

  it("treats a thread for a different PR as not found", async () => {
    const client = fakeClient([
      ok({ pr: { ...pr, number: 19 }, link: { kind: "none" }, comments: [] }),
    ]);
    const store = createReviewsStore({ client: client as never });
    await store.openThread("owner/jarvis#18");
    expect(store.state.thread).toBeUndefined();
    expect(store.state.error?.code).toBe("notFound");
  });

  it("tells a failed call (loadFailed) from a missing thread (notFound)", async () => {
    const failed = fakeClient([{ ok: false, error: { kind: "remote", text: "x" } } as RpcResult]);
    const a = createReviewsStore({ client: failed as never });
    await a.openThread("owner/jarvis#18");
    expect(a.state.error?.code).toBe("loadFailed");
    const empty = fakeClient([ok(null)]);
    const b = createReviewsStore({ client: empty as never });
    await b.openThread("owner/jarvis#18");
    expect(b.state.error?.code).toBe("notFound");
  });

  it("clears a stale action error when an action is retried", async () => {
    const thread = { pr, link: { kind: "none" }, comments: [comment] };
    const seen: (string | undefined)[] = [];
    const client = fakeClient([ok(thread), ok({ ok: false, reason: "no-agent" })]);
    const store = createReviewsStore({ client: client as never });
    await store.openThread("owner/jarvis#18");
    await store.deliverNow();
    expect(store.state.error?.code).toBe("deliverFailed");
    store.subscribe(() => seen.push(store.state.error?.code));
    let release: (value: RpcResult) => void = () => {};
    client.call.mockImplementationOnce(
      () => new Promise<RpcResult>((resolve) => (release = resolve)),
    );
    const pending = store.deliverNow();
    expect(store.state.error).toBeUndefined();
    release(ok({ ok: false, reason: "no-agent" }));
    await pending;
    expect(seen[0]).toBeUndefined();
  });

  it("never calls the laptop for a malformed key", async () => {
    const client = fakeClient([]);
    const store = createReviewsStore({ client: client as never });
    await store.openThread("nope");
    expect(client.call).not.toHaveBeenCalled();
    expect(store.state.error?.code).toBe("notFound");
  });

  it("replies and delivers on the open thread", async () => {
    const thread = { pr, link: { kind: "none" }, comments: [comment] };
    const client = fakeClient([ok(thread), ok(undefined), ok(thread), ok(undefined), ok(thread)]);
    const store = createReviewsStore({ client: client as never });
    await store.openThread("owner/jarvis#18");
    expect(await store.reply("Thanks", "c1")).toBe(true);
    expect(client.call).toHaveBeenCalledWith("reviews:reply", ["owner/jarvis#18", "Thanks", "c1"], {
      whenNotOpen: "reject",
    });
    expect(await store.deliverNow()).toBe(true);
    expect(client.call).toHaveBeenCalledWith("reviews:deliverNow", ["owner/jarvis#18"], {
      whenNotOpen: "reject",
    });
  });

  it("sends nothing later when the laptop is not connected", async () => {
    const call = vi.fn(async (_channel: string, _args: unknown[], options?: object) =>
      options === undefined
        ? ok({ pr, link: { kind: "none" }, comments: [comment] })
        : ({ ok: false, error: { kind: "offline" } } as RpcResult),
    );
    const client = { ...fakeClient([]), call };
    const store = createReviewsStore({ client: client as never });
    await store.openThread("owner/jarvis#18");
    expect(await store.reply("Thanks")).toBe(false);
    expect(store.state.error).toEqual({ code: "replyFailed" });
  });

  it("requeue approves a held comment and re-reads the thread", async () => {
    const thread = { pr, link: { kind: "none" }, comments: [comment] };
    const client = fakeClient([ok(thread), ok(true), ok(thread)]);
    const store = createReviewsStore({ client: client as never });
    await store.openThread("owner/jarvis#18");
    expect(await store.requeue("c1")).toBe(true);
    expect(client.call).toHaveBeenCalledWith("reviews:requeue", ["owner/jarvis#18", "c1"], {
      whenNotOpen: "reject",
    });
  });

  it("requeue answers false when nothing was requeued", async () => {
    const thread = { pr, link: { kind: "none" }, comments: [comment] };
    const client = fakeClient([ok(thread), ok(false)]);
    const store = createReviewsStore({ client: client as never });
    await store.openThread("owner/jarvis#18");
    expect(await store.requeue("c1")).toBe(false);
  });

  it("submitReview, resolveThread and checkout call the laptop with the open thread's key", async () => {
    const thread = { pr, link: { kind: "none" }, comments: [] };
    const client = fakeClient([
      ok(thread),
      ok({ ok: true }),
      ok(thread),
      ok({ ok: true }),
      ok(thread),
      ok({ ok: true, paneKey: "tab-9" }),
      ok(thread),
    ]);
    const store = createReviewsStore({ client: client as never });
    await store.openThread("owner/jarvis#18");
    expect(await store.submitReview("request-changes", "fix it")).toBe(true);
    expect(await store.resolveThread("PRRT_1", true)).toBe(true);
    expect(await store.checkout()).toBe(true);
    expect(client.call).toHaveBeenCalledWith(
      "reviews:submitReview",
      ["owner/jarvis#18", "request-changes", "fix it"],
      { whenNotOpen: "reject" },
    );
    expect(client.call).toHaveBeenCalledWith(
      "reviews:resolveThread",
      ["owner/jarvis#18", "PRRT_1", true],
      { whenNotOpen: "reject" },
    );
    expect(client.call).toHaveBeenCalledWith("reviews:checkout", ["owner/jarvis#18"], {
      whenNotOpen: "reject",
    });
  });

  it("a submitted review leaves a success notice", async () => {
    const thread = { pr, link: { kind: "none" }, comments: [] };
    const client = fakeClient([ok(thread), ok({ ok: true }), ok(thread)]);
    const store = createReviewsStore({ client: client as never });
    await store.openThread("owner/jarvis#18");
    await store.submitReview("approve", "");
    expect(store.state.notice).toBe("reviewSubmitted");
  });

  it("a refused review carries GitHub's message; checkout without a project says no-project", async () => {
    const thread = { pr, link: { kind: "none" }, comments: [] };
    const client = fakeClient([
      ok(thread),
      ok({ ok: false, error: "Can not approve your own pull request" }),
      ok({ ok: false, reason: "no-project" }),
    ]);
    const store = createReviewsStore({ client: client as never });
    await store.openThread("owner/jarvis#18");
    expect(await store.submitReview("approve", "")).toBe(false);
    expect(store.state.error).toEqual({
      code: "actionFailed",
      detail: "Can not approve your own pull request",
    });
    expect(await store.checkout()).toBe(false);
    expect(store.state.error?.detail).toBe("no-project");
  });

  it("parses the review threads and the checkout project of a thread", () => {
    const parsed = parseReviewThread({
      pr,
      link: { kind: "none" },
      comments: [],
      threads: [
        { id: "PRRT_1", resolved: true, outdated: false, rootCommentId: "100" },
        { id: "bad id", resolved: true, outdated: false, rootCommentId: "100" },
        7,
      ],
      checkoutProject: "jarvis",
    });
    expect(parsed?.threads).toEqual([
      { id: "PRRT_1", resolved: true, outdated: false, rootCommentId: "100" },
    ]);
    expect(parsed?.checkoutProject).toBe("jarvis");
  });

  it("safeGithubUrl only passes github.com https URLs", () => {
    expect(safeGithubUrl("https://github.com/a/b/pull/1")).toBe("https://github.com/a/b/pull/1");
    for (const u of [
      "http://github.com/a",
      "https://github.com.evil.io/a",
      "https://user:pw@github.com/a",
      "javascript:alert(1)",
    ]) {
      expect(safeGithubUrl(u)).toBeUndefined();
    }
  });

  it("cancels a pending instruction and re-reads the thread", async () => {
    const waiting = {
      ...{ pr, link: { kind: "none" }, comments: [] },
      pending: [{ id: "summary:owner/jarvis#18", kind: "summary", at: 5 }],
    };
    const client = fakeClient([ok(waiting), ok(true), ok({ ...waiting, pending: [] })]);
    const store = createReviewsStore({ client: client as never });
    await store.openThread("owner/jarvis#18");
    expect(store.state.thread?.pending).toHaveLength(1);
    expect(await store.cancelInstruction("summary:owner/jarvis#18")).toBe(true);
    expect(client.call).toHaveBeenCalledWith(
      "reviews:cancelInstruction",
      ["owner/jarvis#18", "summary:owner/jarvis#18"],
      { whenNotOpen: "reject" },
    );
    expect(store.state.thread?.pending).toEqual([]);
  });

  it("reports a cancel that the laptop refused", async () => {
    const thread = { pr, link: { kind: "none" }, comments: [] };
    const client = fakeClient([
      ok(thread),
      { ok: false, error: { kind: "remote", code: "internal", text: "boom" } } as RpcResult,
    ]);
    const store = createReviewsStore({ client: client as never });
    await store.openThread("owner/jarvis#18");
    expect(await store.cancelInstruction("summary:owner/jarvis#18")).toBe(false);
    expect(store.state.error).toEqual({ code: "cancelFailed", detail: "boom" });
  });

  it("reports a refused delivery", async () => {
    const thread = { pr, link: { kind: "none" }, comments: [comment] };
    const client = fakeClient([ok(thread), ok({ ok: false, reason: "no-agent" })]);
    const store = createReviewsStore({ client: client as never });
    await store.openThread("owner/jarvis#18");
    expect(await store.deliverNow()).toBe(false);
    expect(store.state.error).toEqual({ code: "deliverFailed", detail: "no-agent" });
  });

  it("reports a delivery that has to wait, with its reason", async () => {
    const thread = { pr, link: { kind: "none" }, comments: [comment] };
    const client = fakeClient([ok(thread), ok({ sent: false, wait: "busy" })]);
    const store = createReviewsStore({ client: client as never });
    await store.openThread("owner/jarvis#18");
    expect(await store.deliverNow()).toBe(false);
    expect(store.state.error).toEqual({ code: "deliverWaiting", wait: "busy" });
  });

  it("treats a sent delivery as success", async () => {
    const thread = { pr, link: { kind: "none" }, comments: [comment] };
    const client = fakeClient([ok(thread), ok({ sent: true }), ok(thread)]);
    const store = createReviewsStore({ client: client as never });
    await store.openThread("owner/jarvis#18");
    expect(await store.deliverNow()).toBe(true);
    expect(store.state.error).toBeUndefined();
  });

  it("subscribes to reviews:changed and reloads the list and matching thread", async () => {
    const thread = { pr, link: { kind: "none" }, comments: [comment] };
    const client = fakeClient([ok(thread)]);
    const store = createReviewsStore({ client: client as never });
    await store.openThread("owner/jarvis#18");
    const stop = store.subscribe(() => {});
    expect(client.subscribe).toHaveBeenCalledWith("reviews:changed");
    client.call.mockClear();
    vi.useFakeTimers();
    client.push("reviews:changed", "owner/jarvis#18");
    await vi.advanceTimersByTimeAsync(REVIEWS_PUSH_DEBOUNCE_MS);
    const channels = client.call.mock.calls.map((call) => call[0]);
    expect(channels).toContain("reviews:list");
    expect(channels).toContain("reviews:thread");
    client.call.mockClear();
    client.push("reviews:changed", "other/repo#2");
    await vi.advanceTimersByTimeAsync(REVIEWS_PUSH_DEBOUNCE_MS);
    expect(client.call.mock.calls.map((call) => call[0])).toEqual([
      "reviews:status",
      "reviews:list",
    ]);
    vi.useRealTimers();
    stop();
    expect(client.unsubscribe).toHaveBeenCalledWith("reviews:changed");
  });
});

it("preserves unsupported waits in list and thread and marks queued cards blocked", () => {
  const parsed = parseReviewList([{ ...item, waitReason: "unsupported" }])[0];
  expect(parsed?.waitReason).toBe("unsupported");
  expect(
    parseReviewThread({ pr, link: item.link, comments: [], waitReason: "unsupported" })?.waitReason,
  ).toBe("unsupported");
  expect(reviewCardModel(parsed!).tone).toBe("danger");
});

describe("reviews store pushes and loads", () => {
  it("a burst of reviews:changed pushes loads once", async () => {
    vi.useFakeTimers();
    try {
      const client = fakeClient([]);
      const store = createReviewsStore({ client: client as never });
      store.subscribe(() => {});
      client.push("reviews:changed", null);
      client.push("reviews:changed", null);
      client.push("reviews:changed", "a/b#1");
      await vi.advanceTimersByTimeAsync(REVIEWS_PUSH_DEBOUNCE_MS);
      expect(client.call.mock.calls.filter(([c]) => c === "reviews:list")).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("an older load answering last never overwrites a newer one", async () => {
    let release!: (r: RpcResult) => void;
    const client = fakeClient([]);
    client.call.mockImplementationOnce(
      () =>
        new Promise<RpcResult>((resolve) => {
          release = resolve;
        }),
    );
    const store = createReviewsStore({ client: client as never });
    const first = store.load();
    client.call.mockResolvedValueOnce(ok(undefined));
    client.call.mockResolvedValueOnce(ok([{ ...item, queued: 4 }]));
    await store.load();
    release(ok(undefined));
    await first;
    expect(store.state.items?.[0]?.queued).toBe(4);
  });
});

const RAW_ITEM_FOR_HOME = item;

describe("Home truth (B6, PH-1)", () => {
  const OK: ReviewsStatus = {
    gh: { kind: "ok", login: "me" },
    enabled: true,
    paused: [],
    repoErrors: [],
    truncated: [],
  };
  const ITEM = parseReviewList([item])[0] as NonNullable<ReturnType<typeof parseReviewList>[0]>;

  it("an item with lastActivity 0 has no age", () => {
    expect(parseReviewList([{ ...item, lastActivity: 0 }])[0]?.lastActivity).toBeUndefined();
  });
  it("parseReviewStatus accepts unknown gh kinds as unreachable", () => {
    expect(
      parseReviewStatus({ gh: { kind: "future" }, enabled: true, paused: [], repoErrors: {} })?.gh,
    ).toEqual({ kind: "unreachable", reason: "api" });
    expect(
      parseReviewStatus({ gh: null, enabled: true, paused: [], repoErrors: { "a/b": "x" } }),
    ).toEqual({
      gh: { kind: "checking" },
      enabled: true,
      paused: [],
      repoErrors: [{ repo: "a/b", message: "x" }],
      truncated: [],
    });
  });
  it("home model: logged-out with no PRs is a setup card, not hidden (PH-1)", () => {
    expect(
      reviewsHomeModel({
        status: { ...OK, gh: { kind: "logged-out" } },
        statusUnsupported: false,
        items: [],
      }),
    ).toEqual({ kind: "setup", reason: "logged-out" });
    expect(
      reviewsHomeModel({
        status: { ...OK, enabled: false },
        statusUnsupported: false,
        items: [ITEM],
      }),
    ).toEqual({ kind: "setup", reason: "off" });
    expect(reviewsHomeModel({ status: OK, statusUnsupported: false, items: [] })).toEqual({
      kind: "hidden",
    });
  });
  it("home model with no status channel", () => {
    expect(reviewsHomeModel({ statusUnsupported: true, items: [] })).toEqual({ kind: "hidden" });
    expect(reviewsHomeModel({ statusUnsupported: true, items: [ITEM] })).toEqual({
      kind: "list",
      items: [ITEM],
      count: 0,
    });
    const stuck = parseReviewList([{ ...RAW_ITEM_FOR_HOME, queued: 2, waitReason: "paused" }]);
    expect(reviewsHomeModel({ statusUnsupported: true, items: stuck })).toMatchObject({
      kind: "list",
      count: 1,
    });
  });
  it("load() reads status and list, and marks an old laptop", async () => {
    const client = fakeClient([
      { ok: false, error: { kind: "remote", code: "unknown-channel", text: "", language: "en" } },
      ok([]),
    ]);
    const store = createReviewsStore({ client: client as never });
    await store.load();
    expect(client.call).toHaveBeenCalledWith("reviews:status", []);
    expect(client.call).toHaveBeenCalledWith("reviews:list", []);
    expect(store.state.statusUnsupported).toBe(true);
  });
});

describe("card accessibility label and bidi isolation (Task 17)", () => {
  it("the card label speaks the state, not only the title", () => {
    const stuck = parseReviewList([
      {
        ...item,
        link: { kind: "none" },
        queued: 2,
        waitReason: "no-link",
        pr: { ...pr, isDraft: true },
      },
    ])[0];
    expect(stuck && reviewCardA11yLabel("en", stuck)).toBe(
      "#18 PR comment listener, jarvis, draft, 2 waiting",
    );
    const linked = parseReviewList([{ ...item, queued: 0, delivered: 0 }])[0];
    expect(linked && reviewCardA11yLabel("en", linked)).toBe(
      "#18 PR comment listener, jarvis, linked",
    );
    expect(stuck && reviewCardA11yLabel("ar", stuck)).toContain("\u2068jarvis\u2069");
  });

  it("isolate wraps a name in first-strong isolates", () => {
    expect(isolate("feat/x")).toBe("\u2068feat/x\u2069");
  });
});

// ---- Task 11: the phone does what the laptop already allows ----------------

const KEY = "owner/jarvis#18";
const THREAD: ReviewThread = {
  key: KEY,
  pr: pr as ReviewThread["pr"],
  link: { kind: "none" },
  comments: [],
  pending: [],
};
const STATUS: ReviewsStatus = {
  gh: { kind: "ok", login: "mm" },
  enabled: true,
  paused: [],
  repoErrors: [],
  truncated: [],
};

function harness(answers: Record<string, unknown> = {}) {
  const client = {
    call: vi.fn(async (channel: string, _args: unknown[]): Promise<RpcResult> => {
      if (channel in answers) return ok(answers[channel]);
      if (channel === "reviews:thread") return ok({ ...THREAD, link: item.link });
      return ok(true);
    }),
    onPush: vi.fn(() => () => {}),
    subscribe: vi.fn(() => ok(undefined)),
    unsubscribe: vi.fn(),
  };
  return { client, store: createReviewsStore({ client: client as never }) };
}

describe("paneLabelOf", () => {
  it("pane labels replace raw keys", () => {
    expect(
      paneLabelOf("tab-1:p2", [{ paneKey: "tab-1:p2", label: "jarvis — zsh · 2" }], "Terminal"),
    ).toBe("jarvis — zsh · 2");
    expect(paneLabelOf("tab-9", [], "Terminal")).toBe("Terminal");
  });
});

describe("threadActions", () => {
  it("follows role, link and pause", () => {
    const t: ReviewThread = {
      ...THREAD,
      pr: { ...THREAD.pr, role: "review-requested" },
      link: { kind: "linked", paneKey: "tab-1", how: "auto" },
    };
    expect(threadActions(t, { ...STATUS, paused: ["tab-1"] })).toEqual({
      askReview: true,
      postSummary: true,
      pause: "resume",
      changeLink: true,
      unlink: true,
      review: true,
      checkout: false,
    });
    expect(threadActions(t, STATUS).pause).toBe("pause");
    expect(threadActions({ ...THREAD, link: { kind: "none" } }, STATUS)).toEqual({
      askReview: false,
      postSummary: true,
      pause: null,
      changeLink: true,
      unlink: false,
      review: false,
      checkout: true,
    });
    expect(threadActions(t, undefined).pause).toBe("pause");
  });
});

describe("Task 11 store actions", () => {
  it("every new action calls its channel with the open thread's key", async () => {
    const { store, client } = harness();
    await store.openThread(KEY);
    await store.link("tab-2");
    await store.link(null);
    await store.pause("tab-2", true);
    await store.sendReview("tab-2");
    await store.postSummary();
    await store.requeue("77");
    await store.pollNow();
    expect(client.call.mock.calls.map(([c, a]) => [c, a])).toEqual(
      expect.arrayContaining([
        ["reviews:link", [KEY, "tab-2"]],
        ["reviews:link", [KEY, null]],
        ["reviews:pause", ["tab-2", true]],
        ["reviews:sendReview", [KEY, "tab-2"]],
        ["reviews:postSummary", [KEY]],
        ["reviews:requeue", [KEY, "77"]],
        ["reviews:pollNow", []],
      ]),
    );
  });

  it("loadPanes keeps only well-formed options", async () => {
    const { store } = harness({
      "reviews:panes": [{ paneKey: "tab-1", label: "a — b", cwd: "/x" }, { paneKey: 3 }, null],
    });
    await store.loadPanes();
    expect(store.state.panes).toEqual([{ paneKey: "tab-1", label: "a — b" }]);
  });

  it("pollNow answers the outcome, and a ran poll re-reads the list", async () => {
    const ran = harness({ "reviews:pollNow": { ran: true } });
    expect(await ran.store.pollNow()).toEqual({ ran: true });
    expect(ran.client.call).toHaveBeenCalledWith("reviews:list", []);
    const held = harness({ "reviews:pollNow": { ran: false, retryAt: 9000 } });
    expect(await held.store.pollNow()).toEqual({ ran: false, retryAt: 9000 });
    expect(held.client.call).not.toHaveBeenCalledWith("reviews:list", []);
    const junk = harness({ "reviews:pollNow": "x" });
    expect(await junk.store.pollNow()).toBeUndefined();
  });

  it("a held instruction is a notice, not an error", async () => {
    const { store } = harness({
      "reviews:sendReview": {
        sent: false,
        wait: "busy",
        pendingId: "review:owner/jarvis#18",
        duplicate: false,
      },
    });
    await store.openThread(KEY);
    expect(await store.sendReview("tab-1")).toBe(true);
    expect(store.state.notice).toBe("instructionQueued");
    expect(store.state.error).toBeUndefined();
    store.clearError();
    expect(store.state.notice).toBeUndefined();
  });

  it("a refused action is an error and returns false", async () => {
    const { store } = harness({ "reviews:link": { ok: false, reason: "x" } });
    await store.openThread(KEY);
    expect(await store.link("tab-2")).toBe(false);
    expect(store.state.error?.code).toBe("actionFailed");
  });

  it("never calls a thread action without an open thread", async () => {
    const { store, client } = harness();
    expect(await store.link("tab-2")).toBe(false);
    expect(await store.postSummary()).toBe(false);
    expect(client.call).not.toHaveBeenCalled();
  });
});

describe("Task 11 fix round 1", () => {
  it("a bare false from requeue is an action failure", async () => {
    const { store } = harness({ "reviews:requeue": false });
    await store.openThread(KEY);
    expect(await store.requeue("77")).toBe(false);
    expect(store.state.error?.code).toBe("actionFailed");
  });

  it("a duplicate instruction says it is already waiting", async () => {
    const { store } = harness({
      "reviews:postSummary": {
        sent: false,
        wait: "busy",
        pendingId: "summary:a/b#1",
        duplicate: true,
      },
    });
    await store.openThread(KEY);
    expect(await store.postSummary()).toBe(true);
    expect(store.state.notice).toBe("instructionDuplicate");
  });

  it("pollNow carries the laptop-relative wait", async () => {
    const { store } = harness({
      "reviews:pollNow": { ran: false, retryAt: 9000, retryInMs: 4000 },
    });
    expect(await store.pollNow()).toEqual({ ran: false, retryAt: 9000, retryInMs: 4000 });
  });
});

describe("cleanInvisible mirrors core's invisible set", () => {
  const HIDDEN = [
    0x00ad, 0x061c, 0x115f, 0x1160, 0x180e, 0x200b, 0x200d, 0x200f, 0x202e, 0x2060, 0x2062, 0x2069,
    0x3164, 0xfe00, 0xfe0f, 0xfeff, 0xffa0, 0xe0001, 0xe0041, 0xe007f, 0xe0100, 0xe01ef,
  ].map((code) => String.fromCodePoint(code));
  it("drops every code point of the shared list and breaks lines on U+2028/2029/0085", () => {
    for (const char of HIDDEN) expect(cleanInvisible(`a${char}b`)).toBe("ab");
    expect(cleanInvisible("a\u2028b\u2029c\u0085d")).toBe("a\nb\nc\nd");
  });
});

describe("grouped by what needs you (Task 12)", () => {
  it("items without group/attention still sort and count", () => {
    const old = parseReviewList([
      { ...item, queued: 1, waitReason: "paused" },
      { ...item, pr: { ...pr, number: 2, role: "review-requested" }, queued: 0 },
    ]);
    expect(needsYouCount(old)).toBe(2);
    expect(groupReviewItems(old).map((g) => g.group)).toEqual(["needs-review", "waiting"]);
  });

  it("an unknown role is dropped, a known new field is kept", () => {
    expect(parseReviewList([{ ...item, pr: { ...pr, role: "future" } }])).toEqual([]);
    expect(parseReviewList([{ ...item, group: "approved", attention: null }])[0]).toMatchObject({
      group: "approved",
      attention: null,
    });
    expect(parseReviewList([{ ...item, pr: { ...pr, role: "reviewed" } }])[0]?.pr.role).toBe(
      "reviewed",
    );
  });

  it("an unknown group or attention value falls back to the local rules", () => {
    const [row] = parseReviewList([{ ...item, group: "nope", attention: "nope" }]);
    expect(row && itemGroup(row)).toBe("waiting");
    expect(row && itemAttention(row)).toBeNull();
  });

  it("falls back to the review decision for an old laptop", () => {
    const rows = parseReviewList([
      { ...item, pr: { ...pr, number: 3, reviewDecision: "APPROVED" } },
      { ...item, pr: { ...pr, number: 4, reviewDecision: "CHANGES_REQUESTED" } },
      { ...item, pr: { ...pr, number: 5, isDraft: true, reviewDecision: "APPROVED" } },
      { ...item, pr: { ...pr, number: 6, role: "reviewed" } },
    ]);
    expect(rows.map(itemGroup)).toEqual(["approved", "changes-requested", "drafts", "reviewed"]);
    expect(rows.map(itemAttention)).toEqual([null, "changes-requested", null, null]);
  });

  it("orders like the laptop: stuck first, stalest request first, drafts last", () => {
    const rows = parseReviewList([
      { ...item, pr: { ...pr, number: 1, isDraft: true }, queued: 0, lastActivity: 900 },
      { ...item, pr: { ...pr, number: 2, role: "review-requested" }, queued: 0, lastActivity: 500 },
      { ...item, pr: { ...pr, number: 3, role: "review-requested" }, queued: 0, lastActivity: 100 },
      { ...item, pr: { ...pr, number: 4 }, queued: 0, lastActivity: 50 },
      { ...item, pr: { ...pr, number: 5 }, queued: 0, lastActivity: 70 },
    ]);
    expect(groupReviewItems(rows).map((g) => [g.group, g.items.map((i) => i.pr.number)])).toEqual([
      ["needs-review", [3, 2]],
      ["waiting", [5, 4]],
      ["drafts", [1]],
    ]);
  });

  it("a paused wait with queued comments is a stuck card on the phone too", () => {
    const [row] = parseReviewList([{ ...item, waitReason: "paused", queued: 2 }]);
    expect(row && reviewCardModel(row).tone).toBe("danger");
  });
});

describe("row signals (T13)", () => {
  it("signals from a new laptop, nothing from an old one", () => {
    const fresh = parseReviewList([
      { ...item, pr: { ...pr, checks: "success", additions: 1, deletions: 2, changedFiles: 3 } },
    ])[0];
    expect(fresh && reviewSignals(fresh)).toMatchObject({
      ci: "success",
      size: { additions: 1, deletions: 2, files: 3 },
      conflicts: false,
      stale: false,
    });
    const old = parseReviewList([item])[0];
    expect(old && reviewSignals(old)).toEqual({ conflicts: false, stale: false });
  });

  it("conflicts, stale and times come through; junk is dropped", () => {
    const row = parseReviewList([
      {
        ...item,
        stale: true,
        pr: { ...pr, mergeable: "CONFLICTING", checks: "bogus", createdAt: 5, updatedAt: "x" },
      },
    ])[0];
    expect(row && reviewSignals(row)).toEqual({ conflicts: true, stale: true, openedAt: 5 });
  });

  it("the screen-reader label says CI, conflicts and stale in words", () => {
    const row = parseReviewList([
      { ...item, stale: true, pr: { ...pr, checks: "failure", mergeable: "CONFLICTING" } },
    ])[0];
    const label = row ? reviewCardA11yLabel("en", row) : "";
    expect(label).toContain("CI failing");
    expect(label).toContain("Conflicts");
    expect(label).toContain("Review request is stale");
  });
});

describe("parseReviewList prThread", () => {
  it("parses prThread and drops a malformed one", () => {
    expect(
      parseReviewList([{ ...item, prThread: { conv: "c", root: "r", status: "x", turn: "me" } }])[0]
        ?.prThread,
    ).toEqual({ conv: "c", root: "r", status: "x", turn: "me" });
    expect(parseReviewList([{ ...item, prThread: { conv: 1 } }])[0]?.prThread).toBeUndefined();
    expect(
      parseReviewList([
        { ...item, prThread: { conv: "c", root: "r", status: "x", turn: "bogus" } },
      ])[0]?.prThread,
    ).toBeUndefined();
  });
});

describe("prThreadLabelKey", () => {
  it("says done only for merged or closed", () => {
    expect(prThreadLabelKey({ conv: "c", root: "r", status: "merged", turn: "none" })).toBe(
      "reviews.prThread.none",
    );
    expect(prThreadLabelKey({ conv: "c", root: "r", status: "waiting-review", turn: "none" })).toBe(
      "reviews.prThread.open",
    );
    expect(prThreadLabelKey({ conv: "c", root: "r", status: "x", turn: "me" })).toBe(
      "reviews.prThread.me",
    );
  });
  it("the card's screen-reader label includes the PR thread", () => {
    const label = reviewCardA11yLabel("en", {
      ...parseReviewList([
        { ...item, prThread: { conv: "c", root: "r", status: "x", turn: "me" } },
      ])[0]!,
    });
    expect(label).toContain("PR thread · your turn");
  });
});

describe("fixRoom", () => {
  it("phone parses fixRoom and drops a malformed one", () => {
    expect(
      parseReviewList([{ ...item, fixRoom: { team: "t1", state: "open" } }])[0]?.fixRoom,
    ).toEqual({ team: "t1", state: "open" });
    expect(parseReviewList([{ ...item, fixRoom: { team: 1 } }])[0]?.fixRoom).toBeUndefined();
    expect(
      parseReviewList([{ ...item, fixRoom: { team: "", state: "open" } }])[0]?.fixRoom,
    ).toBeUndefined();
    expect(parseReviewList([item])[0]?.fixRoom).toBeUndefined();
  });
  it("the thread carries it too", () => {
    const raw = { pr, link: { kind: "none" }, comments: [] };
    expect(
      parseReviewThread({ ...raw, fixRoom: { team: "t1", state: "closed" } })?.fixRoom,
    ).toEqual({ team: "t1", state: "closed" });
    expect(parseReviewThread({ ...raw, fixRoom: "t1" })?.fixRoom).toBeUndefined();
  });
  it("routes the room screen with the closed flag only for a closed room", () => {
    expect(fixRoomRoute({ team: "t1", state: "open" })).toEqual({
      pathname: "/rooms",
      params: { fix: "t1" },
    });
    expect(fixRoomRoute({ team: "t1", state: "closed" })).toEqual({
      pathname: "/rooms",
      params: { fix: "t1", closed: "1" },
    });
  });
});

describe("fix room a11y", () => {
  it("the card's screen-reader label names the fix room", () => {
    const [it0] = parseReviewList([{ ...item, fixRoom: { team: "t1", state: "open" } }]);
    expect(it0 && reviewCardA11yLabel("en", it0)).toContain("Fix room");
  });
});

describe("fix room chip state", () => {
  it("names the room only once it is joined, open or closed", () => {
    for (const [state, named] of [
      ["offered", false],
      ["denied", false],
      ["declined", false],
      ["joined", true],
      ["open", true],
      ["closed", true],
    ] as const) {
      const [it0] = parseReviewList([{ ...item, fixRoom: { team: "t1", state } }]);
      expect(it0 && reviewCardA11yLabel("en", it0).includes("Fix room")).toBe(named);
    }
  });
});

describe("phone list filter, drafts and stale data", () => {
  const mk = (number: number, repo: string, title: string, headRef: string) =>
    parseReviewList([{ ...item, pr: { ...item.pr, number, repo, title, headRef } }])[0]!;
  const ITEMS = [
    mk(18, "mm/jarvis", "PR comment listener", "feat/reviews"),
    mk(7, "mm/api", "Fix auth", "fix/AUTH-1"),
  ];
  it("filters by number, title, repo and branch", () => {
    expect(filterReviewItems(ITEMS, { query: "#18", repo: "" }).map((i) => i.pr.number)).toEqual([
      18,
    ]);
    expect(filterReviewItems(ITEMS, { query: "", repo: "mm/api" }).map((i) => i.pr.number)).toEqual(
      [7],
    );
    expect(filterReviewItems(ITEMS, { query: "LISTENER", repo: "" })).toHaveLength(1);
    expect(filterReviewItems(ITEMS, { query: "auth-1", repo: "" })).toHaveLength(1);
    expect(filterReviewItems(ITEMS, { query: "", repo: "" })).toHaveLength(2);
  });
  it("a draft survives leaving and reopening the thread", () => {
    setReviewDraft("a/b#1", "half");
    expect(reviewDraft("a/b#1")).toBe("half");
    expect(reviewDraft("a/b#2")).toBe("");
    setReviewDraft("a/b#1", "");
    expect(reviewDraft("a/b#1")).toBe("");
  });
  it("caps a reply at 65536", () => {
    expect(REVIEW_REPLY_MAX).toBe(65_536);
  });
  it("a failed load keeps the time of the last good one", async () => {
    const client = fakeClient([
      ok({}),
      ok([item]),
      ok({}),
      { ok: false, error: { kind: "network" } } as never,
    ]);
    const store = createReviewsStore({ client: client as never, now: () => 1000 });
    await store.load();
    expect(store.state.itemsAt).toBe(1000);
    await store.load();
    expect(store.state.error?.code).toBe("loadFailed");
    expect(store.state.itemsAt).toBe(1000);
    expect(reviewsDataFrom(store.state.itemsAt)).toMatch(/^\d\d:\d\d$/);
    expect(reviewsDataFrom(undefined)).toBe("—");
  });
});

describe("saved repo filter and draft settling", () => {
  it("uses a saved repo only when it is still listed", () => {
    expect(reviewsRepoFilter(["a/b", "c/d"], "c/d")).toBe("c/d");
    expect(reviewsRepoFilter(["a/b"], "gone/x")).toBe("");
    expect(reviewsRepoFilter([], "gone/x")).toBe("");
    expect(reviewsRepoFilter(["a/b"], "")).toBe("");
  });
  it("a sent draft is cleared only while it still holds what was sent", () => {
    setReviewDraft("a/b#1", "sent text");
    clearSentDraft("a/b#1", "sent text");
    expect(reviewDraft("a/b#1")).toBe("");
    setReviewDraft("a/b#1", "sent text plus more");
    clearSentDraft("a/b#1", "sent text");
    expect(reviewDraft("a/b#1")).toBe("sent text plus more");
    setReviewDraft("a/b#1", "");
  });
});

describe("a reply in flight, per PR", () => {
  it("is visible to a screen opened again, and a landed send clears the draft that still holds it", () => {
    const heard: [string, string | undefined][] = [];
    const stop = subscribeReplySend((k, landed) => heard.push([k, landed]));
    setReviewDraft("a/b#2", "hello");
    beginReplySend("a/b#2", "hello");
    expect(replyInFlight("a/b#2")).toBe(true);
    expect(replyInFlight("a/b#3")).toBe(false);
    endReplySend("a/b#2", "hello", true);
    expect(replyInFlight("a/b#2")).toBe(false);
    expect(reviewDraft("a/b#2")).toBe("");
    expect(heard.at(-1)).toEqual(["a/b#2", "hello"]);
    stop();
  });
  it("a failed send keeps the draft and says nothing landed; newer text survives a landed one", () => {
    setReviewDraft("a/b#4", "hello");
    beginReplySend("a/b#4", "hello");
    endReplySend("a/b#4", "hello", false);
    expect(reviewDraft("a/b#4")).toBe("hello");
    beginReplySend("a/b#4", "hello");
    setReviewDraft("a/b#4", "hello and more");
    endReplySend("a/b#4", "hello", true);
    expect(reviewDraft("a/b#4")).toBe("hello and more");
    setReviewDraft("a/b#4", "");
  });
});

describe("refusal words", () => {
  it("maps the laptop's known refusals to a string key, never the raw text", () => {
    expect(knownRefusalKey("Cannot review your own pull request")).toBe("reviews.error.ownPr");
    expect(knownRefusalKey("Unknown thread")).toBe("reviews.error.unknownThread");
    expect(knownRefusalKey("Unknown pull request")).toBe("reviews.error.unknownPr");
    expect(knownRefusalKey("unknown PR")).toBe("reviews.error.unknownPr");
    expect(knownRefusalKey("GraphQL: Resource not accessible")).toBeUndefined();
    expect(knownRefusalKey(undefined)).toBeUndefined();
  });
  it("shows gh's own words only as a cleaned line capped at 300", () => {
    expect(refusalDetailLine("GraphQL: nope")).toBe("GraphQL: nope");
    expect(refusalDetailLine(`a\u202eb${"x".repeat(400)}`)?.length).toBe(300);
    expect(refusalDetailLine(`a\u202eb c`)).toBe("ab c");
    expect(refusalDetailLine("Unknown thread")).toBeUndefined();
    expect(refusalDetailLine("no-project")).toBeUndefined();
    expect(refusalDetailLine("refused")).toBeUndefined();
    expect(refusalDetailLine(undefined)).toBeUndefined();
  });
});

describe("confirmStillValid", () => {
  it("only when the sheet, the screen and the loaded thread are one PR", () => {
    expect(confirmStillValid("a/b#1", "a/b#1", "a/b#1")).toBe(true);
    expect(confirmStillValid("a/b#1", "a/b#2", "a/b#2")).toBe(false);
    expect(confirmStillValid("a/b#1", "a/b#1", undefined)).toBe(false);
    expect(confirmStillValid("a/b#1", "a/b#1", "a/b#2")).toBe(false);
    expect(confirmStillValid(undefined, undefined, undefined)).toBe(false);
  });
});
