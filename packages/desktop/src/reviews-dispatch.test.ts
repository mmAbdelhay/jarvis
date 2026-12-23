// Reviews (Task 10): the reviews:* dispatch handlers — routing to the review
// service, and the argument checks every one of them runs first regardless
// of origin (a paired phone reaches every one but reviews:openOnGithub).
// dispatch.test.ts's own `fakeDeps` seeds a `reviews` fake; this file only
// overrides what each test asserts on, plans-dispatch.test.ts's pattern.
import { describe, expect, it, vi } from "vitest";
import { createDispatchTable, DESKTOP_ORIGIN, type Origin } from "./dispatch.js";
import { fakeDeps } from "./dispatch.test.js";
import { MAX_REVIEW_BODY_CHARS } from "./dispatch.js";
import { CHANNEL_POLICY, REMOTE_EFFECT } from "./remote-policy.js";

const REMOTE_ORIGIN: Origin = { kind: "remote", deviceId: "d1", deviceName: "Phone" };

const callAs = (
  table: ReturnType<typeof createDispatchTable>,
  origin: Origin,
  channel: string,
  ...args: unknown[]
) =>
  (table as Record<string, (a: readonly unknown[], o: Origin) => unknown>)[channel]!(args, origin);

const call = (table: ReturnType<typeof createDispatchTable>, channel: string, ...args: unknown[]) =>
  callAs(table, DESKTOP_ORIGIN, channel, ...args);

const PR = "acme/web#18";

const PULL = {
  repo: "acme/web",
  number: 18,
  title: "Fix",
  headRef: "fix",
  author: "me",
  url: "https://github.com/acme/web/pull/18",
  isDraft: false,
  role: "mine" as const,
};

function livePanes() {
  return vi.fn(() => [
    { paneKey: "pane-1", exited: false },
    { paneKey: "pane-dead", exited: true },
  ]) as never;
}

function withReviews(overrides: Partial<ReturnType<typeof fakeDeps>["reviews"]>) {
  const base = fakeDeps();
  return fakeDeps({
    reviews: { ...base.reviews, ...overrides },
    shells: { ...base.shells, panes: livePanes() },
  });
}

const BAD_KEYS: unknown[] = [
  undefined,
  7,
  "",
  "acme/web",
  "acme/web#",
  "acme/web#18;rm",
  "../x#1",
  "acme/..#1",
  "acme/web/x#18",
  `${"a".repeat(140)}/b#1`,
];

describe("reviews:* dispatch: routing", () => {
  it("reviews:status and reviews:list return the service's own values", async () => {
    const status = {
      gh: null,
      enabled: true,
      paused: [],
      repos: ["acme/web"],
      repoErrors: { "acme/web": "boom" },
      rateLimitedUntil: null,
      lastOkAt: null,
      intervalSeconds: 60,
      truncated: [],
    };
    const items = [{ pr: PULL, link: { kind: "none" }, queued: 1, delivered: 0 }];
    const table = createDispatchTable(
      withReviews({ status: vi.fn(async () => status), list: vi.fn(async () => items as never) }),
    );
    expect(await call(table, "reviews:status")).toBe(status);
    expect(await call(table, "reviews:list")).toBe(items);
  });

  it("reviews:thread passes a valid key through, from a phone too", async () => {
    const thread = vi.fn(async () => ({ pr: PULL }) as never);
    const table = createDispatchTable(withReviews({ thread }));
    expect(await callAs(table, REMOTE_ORIGIN, "reviews:thread", PR)).toEqual({ pr: PULL });
    expect(thread).toHaveBeenCalledWith(PR);
  });

  it("reviews:reply passes body and inReplyTo through", async () => {
    const reply = vi.fn(async () => ({ id: "9" }) as never);
    const table = createDispatchTable(withReviews({ reply }));
    await call(table, "reviews:reply", PR, "thanks", "123");
    await call(table, "reviews:reply", PR, "top level");
    expect(reply).toHaveBeenNthCalledWith(1, PR, "thanks", "123");
    expect(reply).toHaveBeenNthCalledWith(2, PR, "top level", undefined);
  });

  it("reviews:link accepts a live pane or null", async () => {
    const link = vi.fn(async () => undefined);
    const table = createDispatchTable(withReviews({ link }));
    await call(table, "reviews:link", PR, "pane-1");
    await call(table, "reviews:link", PR, null);
    expect(link).toHaveBeenNthCalledWith(1, PR, "pane-1");
    expect(link).toHaveBeenNthCalledWith(2, PR, null);
  });

  it("reviews:pause, sendReview, deliverNow, postSummary, pollNow and requeue route through", async () => {
    const deps = withReviews({});
    const table = createDispatchTable(deps);
    await call(table, "reviews:pause", "pane-1", true);
    expect(await call(table, "reviews:sendReview", PR, "pane-1")).toEqual({ sent: true });
    expect(await call(table, "reviews:deliverNow", PR)).toEqual({ sent: true });
    expect(await call(table, "reviews:postSummary", PR)).toEqual({ sent: true });
    await call(table, "reviews:pollNow");
    await call(table, "reviews:requeue", PR, "55");
    expect(deps.reviews.pause).toHaveBeenCalledWith("pane-1", true);
    expect(deps.reviews.sendReview).toHaveBeenCalledWith(PR, "pane-1");
    expect(deps.reviews.deliverNow).toHaveBeenCalledWith(PR);
    expect(deps.reviews.postSummary).toHaveBeenCalledWith(PR);
    expect(deps.reviews.pollNow).toHaveBeenCalled();
    expect(deps.reviews.requeue).toHaveBeenCalledWith(PR, "55");
  });

  it("reviews:openOnGithub opens the PR's own https URL, from the service", async () => {
    const deps = withReviews({ prUrl: vi.fn(() => PULL.url) });
    const table = createDispatchTable(deps);
    await call(table, "reviews:openOnGithub", PR);
    expect(deps.openExternal).toHaveBeenCalledWith(PULL.url);
  });

  it("openOnGithub reads the URL without reading the thread", async () => {
    const deps = withReviews({ prUrl: vi.fn(() => PULL.url) });
    const table = createDispatchTable(deps);
    await call(table, "reviews:openOnGithub", PR);
    expect(deps.reviews.thread).not.toHaveBeenCalled();
    expect(deps.reviews.prUrl).toHaveBeenCalledWith(PR);
  });

  it("reviews:openOnGithub refuses a non-GitHub URL and an unknown PR", async () => {
    const prUrl = vi
      .fn<(k: string) => string | undefined>()
      .mockReturnValueOnce("file:///etc/passwd")
      .mockReturnValueOnce("https://evil.example/acme/web/pull/18")
      .mockReturnValueOnce("https://github.com.evil.example/x")
      .mockReturnValueOnce("http://github.com/acme/web/pull/18")
      .mockReturnValueOnce(undefined);
    const deps = withReviews({ prUrl });
    const table = createDispatchTable(deps);
    for (let i = 0; i < 5; i++) {
      await expect(call(table, "reviews:openOnGithub", PR)).rejects.toThrow();
    }
    expect(deps.openExternal).not.toHaveBeenCalled();
  });
});

describe("reviews:* dispatch: argument checks", () => {
  it.each(BAD_KEYS)("refuses prKey %j on every PR channel", async (key) => {
    const deps = withReviews({});
    const table = createDispatchTable(deps);
    expect(await callAs(table, REMOTE_ORIGIN, "reviews:thread", key)).toBeUndefined();
    expect(await callAs(table, REMOTE_ORIGIN, "reviews:requeue", key, "1")).toBe(false);
    for (const [channel, args] of [
      ["reviews:reply", ["hi"]],
      ["reviews:link", [null]],
      ["reviews:deliverNow", []],
      ["reviews:sendReview", ["pane-1"]],
      ["reviews:postSummary", []],
      ["reviews:openOnGithub", []],
    ] as const) {
      await expect(callAs(table, REMOTE_ORIGIN, channel, key, ...args)).rejects.toThrow(
        /invalid prKey/,
      );
    }
    expect(deps.reviews.thread).not.toHaveBeenCalled();
    expect(deps.reviews.requeue).not.toHaveBeenCalled();
    expect(deps.reviews.reply).not.toHaveBeenCalled();
    expect(deps.reviews.link).not.toHaveBeenCalled();
    expect(deps.reviews.deliverNow).not.toHaveBeenCalled();
    expect(deps.reviews.sendReview).not.toHaveBeenCalled();
    expect(deps.reviews.postSummary).not.toHaveBeenCalled();
  });

  it("refuses a reply body over the limit, a non-string body and an empty one", async () => {
    const deps = withReviews({});
    const table = createDispatchTable(deps);
    await call(table, "reviews:reply", PR, "x".repeat(MAX_REVIEW_BODY_CHARS));
    expect(deps.reviews.reply).toHaveBeenCalledTimes(1);
    for (const body of ["x".repeat(MAX_REVIEW_BODY_CHARS + 1), 7, undefined, "   "]) {
      await expect(callAs(table, REMOTE_ORIGIN, "reviews:reply", PR, body)).rejects.toThrow(
        /invalid body/,
      );
    }
    expect(deps.reviews.reply).toHaveBeenCalledTimes(1);
  });

  it("refuses a non-numeric inReplyTo or requeue comment id", async () => {
    const deps = withReviews({});
    const table = createDispatchTable(deps);
    await expect(call(table, "reviews:reply", PR, "hi", "../x")).rejects.toThrow(/inReplyTo/);
    expect(await call(table, "reviews:requeue", PR, "../x")).toBe(false);
    expect(deps.reviews.reply).not.toHaveBeenCalled();
    expect(deps.reviews.requeue).not.toHaveBeenCalled();
  });

  it("refuses a paneKey that is unknown, exited or not a string", async () => {
    const deps = withReviews({});
    const table = createDispatchTable(deps);
    for (const pane of ["nope", "pane-dead", 7, undefined]) {
      await expect(callAs(table, REMOTE_ORIGIN, "reviews:link", PR, pane)).rejects.toThrow(
        /invalid paneKey/,
      );
      await expect(callAs(table, REMOTE_ORIGIN, "reviews:sendReview", PR, pane)).rejects.toThrow(
        /invalid paneKey/,
      );
      await expect(callAs(table, REMOTE_ORIGIN, "reviews:pause", pane, true)).rejects.toThrow(
        /invalid paneKey/,
      );
    }
    expect(deps.reviews.link).not.toHaveBeenCalled();
    expect(deps.reviews.sendReview).not.toHaveBeenCalled();
    expect(deps.reviews.pause).not.toHaveBeenCalled();
  });

  it("refuses a non-boolean pause flag", async () => {
    const deps = withReviews({});
    const table = createDispatchTable(deps);
    await expect(call(table, "reviews:pause", "pane-1", "yes")).rejects.toThrow(/invalid paused/);
    expect(deps.reviews.pause).not.toHaveBeenCalled();
  });
});

describe("reviews:cancelInstruction", () => {
  it("validates its prKey and id, then routes to the service", async () => {
    const deps = withReviews({ cancelInstruction: vi.fn(async () => true) });
    const table = createDispatchTable(deps);
    const bad: unknown[] = [
      "../x",
      "",
      7,
      undefined,
      "other:acme/web#18",
      "review:acme/web",
      "review:../x#1",
      "summary:acme/web#18;rm",
      `review:${"a".repeat(160)}/b#1`,
    ];
    for (const id of bad) {
      await expect(
        callAs(table, REMOTE_ORIGIN, "reviews:cancelInstruction", PR, id),
      ).rejects.toThrow("reviews:cancelInstruction: invalid id");
    }
    await expect(
      callAs(table, REMOTE_ORIGIN, "reviews:cancelInstruction", "nope", "review:acme/web#18"),
    ).rejects.toThrow("reviews:cancelInstruction: invalid prKey");
    expect(deps.reviews.cancelInstruction).not.toHaveBeenCalled();
    expect(
      await callAs(table, REMOTE_ORIGIN, "reviews:cancelInstruction", PR, "summary:acme/web#18"),
    ).toBe(true);
    expect(deps.reviews.cancelInstruction).toHaveBeenCalledWith(PR, "summary:acme/web#18");
  });
});

describe("reviews quick actions", () => {
  it("are remote-mutate channels", () => {
    for (const channel of ["reviews:submitReview", "reviews:resolveThread", "reviews:checkout"]) {
      expect(CHANNEL_POLICY[channel as keyof typeof CHANNEL_POLICY]).toBe("remote");
      expect(REMOTE_EFFECT[channel as keyof typeof REMOTE_EFFECT]).toBe("mutate");
    }
  });

  it("request-changes needs a body; approve may be empty", async () => {
    const deps = withReviews({});
    const table = createDispatchTable(deps);
    await expect(
      callAs(table, REMOTE_ORIGIN, "reviews:submitReview", PR, "request-changes", "  "),
    ).rejects.toThrow("reviews:submitReview: invalid body");
    await expect(
      callAs(
        table,
        REMOTE_ORIGIN,
        "reviews:submitReview",
        PR,
        "approve",
        "x".repeat(MAX_REVIEW_BODY_CHARS + 1),
      ),
    ).rejects.toThrow("reviews:submitReview: invalid body");
    await expect(
      callAs(table, REMOTE_ORIGIN, "reviews:submitReview", PR, "merge", ""),
    ).rejects.toThrow("reviews:submitReview: invalid kind");
    await expect(
      callAs(table, REMOTE_ORIGIN, "reviews:submitReview", "nope", "approve", ""),
    ).rejects.toThrow("reviews:submitReview: invalid prKey");
    expect(deps.reviews.submitReview).not.toHaveBeenCalled();
    await callAs(table, REMOTE_ORIGIN, "reviews:submitReview", PR, "approve", "");
    expect(deps.reviews.submitReview).toHaveBeenCalledWith(PR, "approve", "");
  });

  it("resolveThread checks the node id and the flag", async () => {
    const deps = withReviews({});
    const table = createDispatchTable(deps);
    for (const id of ["x y", "", 7, "a".repeat(101), "PRRT;rm"]) {
      await expect(
        callAs(table, REMOTE_ORIGIN, "reviews:resolveThread", PR, id, true),
      ).rejects.toThrow("reviews:resolveThread: invalid threadId");
    }
    await expect(
      callAs(table, REMOTE_ORIGIN, "reviews:resolveThread", PR, "PRRT_1", "yes"),
    ).rejects.toThrow("reviews:resolveThread: invalid resolved");
    expect(deps.reviews.resolveThread).not.toHaveBeenCalled();
    await callAs(table, REMOTE_ORIGIN, "reviews:resolveThread", PR, "PRRT_kw=1-a", false);
    expect(deps.reviews.resolveThread).toHaveBeenCalledWith(PR, "PRRT_kw=1-a", false);
  });

  it("checkout checks the prKey, then routes", async () => {
    const deps = withReviews({});
    const table = createDispatchTable(deps);
    await expect(callAs(table, REMOTE_ORIGIN, "reviews:checkout", "../x#1")).rejects.toThrow(
      "reviews:checkout: invalid prKey",
    );
    expect(await callAs(table, REMOTE_ORIGIN, "reviews:checkout", PR)).toEqual({
      ok: true,
      paneKey: "tab-1",
    });
    expect(deps.reviews.checkout).toHaveBeenCalledWith(PR);
  });
});

describe("reviews:panes", () => {
  it("is remote-readable", () => {
    expect(CHANNEL_POLICY["reviews:panes"]).toBe("remote");
    expect(REMOTE_EFFECT["reviews:panes"]).toBe("read");
  });

  it("labels only live panes of terminal tabs, from a phone too", async () => {
    const base = fakeDeps();
    const deps = fakeDeps({
      language: "en",
      workspace: {
        ...base.workspace,
        state: vi.fn(() => ({
          tabs: [
            { id: "tab-1", kind: "terminal", project: "jarvis", title: "zsh" },
            { id: "tab-10", kind: "terminal", project: "api", title: "", customTitle: "server" },
            { id: "w", kind: "web", project: "x", title: "Docs" },
          ],
          activeTabId: undefined,
        })) as never,
      },
      shells: {
        ...base.shells,
        panes: vi.fn(() => [
          { paneKey: "tab-1", exited: false },
          { paneKey: "tab-1:p2", exited: false },
          { paneKey: "tab-1:p3", exited: true },
          { paneKey: "tab-10", exited: false },
        ]) as never,
      },
    });
    const table = createDispatchTable(deps);
    expect(await callAs(table, REMOTE_ORIGIN, "reviews:panes")).toEqual([
      { paneKey: "tab-1", label: "jarvis — zsh · 1" },
      { paneKey: "tab-1:p2", label: "jarvis — zsh · 2" },
      { paneKey: "tab-10", label: "api — server" },
    ]);
  });
});

describe("reviews:pollNow wait", () => {
  it("adds the wait relative to the laptop's own clock when a check ran moments ago", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    try {
      const table = createDispatchTable(
        withReviews({ pollNow: vi.fn(async () => ({ ran: false as const, retryAt: 1_004_000 })) }),
      );
      expect(await callAs(table, REMOTE_ORIGIN, "reviews:pollNow")).toEqual({
        ran: false,
        retryAt: 1_004_000,
        retryInMs: 4000,
      });
    } finally {
      vi.useRealTimers();
    }
  });
});

const TEAM = "j-0123456789ab";

describe("reviews:sendFindings", () => {
  it("is desktop-only by policy and refused for a phone by the handler itself", async () => {
    expect(CHANNEL_POLICY["reviews:sendFindings"]).toBe("desktop-only");
    const deps = withReviews({});
    const table = createDispatchTable(deps);
    await expect(
      callAs(table, REMOTE_ORIGIN, "reviews:sendFindings", PR, TEAM, ["101"]),
    ).rejects.toThrow();
    expect(deps.reviews.sendFindings).not.toHaveBeenCalled();
  });

  it("checks the key, the team and the ids, then routes for the desktop", async () => {
    const deps = withReviews({});
    const table = createDispatchTable(deps);
    const bad: [unknown, unknown, unknown, string][] = [
      ["nope", TEAM, ["101"], "invalid prKey"],
      [PR, 7, ["101"], "invalid team"],
      [PR, "j-zz;", ["101"], "invalid team"],
      [PR, TEAM, ["c1"], "invalid ids"],
      [PR, TEAM, "101", "invalid ids"],
      [PR, TEAM, Array.from({ length: 201 }, () => "1"), "invalid ids"],
    ];
    for (const [k, t, ids, msg] of bad) {
      await expect(call(table, "reviews:sendFindings", k, t, ids)).rejects.toThrow(msg);
    }
    expect(deps.reviews.sendFindings).not.toHaveBeenCalled();
    await call(table, "reviews:sendFindings", PR, TEAM, []);
    expect(deps.reviews.sendFindings).toHaveBeenCalledWith(PR, TEAM, []);
    await call(table, "reviews:sendFindings", PR, TEAM, ["101"]);
    expect(deps.reviews.sendFindings).toHaveBeenCalledWith(PR, TEAM, ["101"]);
  });
});
