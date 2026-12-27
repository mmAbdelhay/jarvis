import {
  type PrGhPort,
  type PrGhSnapshot,
  type PrStateResult,
  prStateLine,
  prTrackLine,
} from "@jarvis/core";
import { type CollabStore, createSqliteCollabStore } from "@jarvis/platform";
import { beforeEach, describe, expect, it } from "vitest";
import { createPrsService, type PrsService } from "./collab-prs.js";

const CONV = "conv".padEnd(22, "x");
const ROOT = "root".padEnd(22, "x");
const URL = "https://github.com/acme/api/pull/412";
let seq = 0;
const id = (): string => `m${++seq}`.padEnd(22, "x");

type Sent = { conv: string; text: string; thread?: string };

function snap(over: Partial<PrGhSnapshot> = {}): PrGhSnapshot {
  return {
    state: "OPEN",
    isDraft: false,
    title: "Fix sync retry",
    author: "gaber",
    reviews: [],
    reviewRequests: [],
    commits: [{ at: 100 }],
    ...over,
  };
}

function harness(self = "me") {
  const store: CollabStore = createSqliteCollabStore(":memory:");
  store.putConversation({
    id: CONV,
    kind: "direct",
    members: ["me", "gaber"],
    creator: "me",
    createdAt: 1,
    readSeq: 0,
  });
  let now = 1_000_000;
  let active = true;
  const pushed: string[] = [];
  const sent: Sent[] = [];
  const turns: string[] = [];
  const bys: (string | undefined)[] = [];
  const statuses: string[] = [];
  let blocked = 0;
  const gate = {
    blockedUntil: () => blocked,
    block: (until: number) => {
      blocked = Math.max(blocked, until);
    },
  };
  const gh = {
    result: { kind: "unavailable" } as PrStateResult,
    calls: [] as string[],
    reviews: [] as string[],
    async prState(ref: { repo: string; number: number }) {
      gh.calls.push(`${ref.repo}#${ref.number}`);
      return gh.result;
    },
    async submitReview(_r: unknown, kind: string) {
      gh.reviews.push(kind);
      return { ok: true } as const;
    },
  };
  const put = (sender: string, text: string, thread?: string, idv = id()): string => {
    const at = now++;
    store.putChatMessage({
      conv: CONV,
      id: idv,
      sender,
      at,
      text,
      sig: "s",
      receivedAt: at,
      ...(thread === undefined ? {} : { thread }),
    });
    return idv;
  };
  const svc: PrsService = createPrsService({
    store,
    self: () => self,
    now: () => now,
    gh: gh as unknown as PrGhPort,
    push: (u) => pushed.push(u.conv),
    send: async ({ conv, text, thread }) => {
      sent.push({ conv, text, ...(thread === undefined ? {} : { thread }) });
      // As the chat service does: store, then tell the PR service.
      const mid = put(self, text, thread);
      svc.onMessage({
        conv,
        id: mid,
        sender: self,
        at: now,
        text,
        ...(thread === undefined ? {} : { thread }),
      });
    },
    active: () => active,
    onStatus: (_c, _r, st) => statuses.push(st),
    gate,
    turnToMe: (i) => {
      turns.push(`${i.repo}#${i.number}`);
      bys.push(i.by);
    },
  });
  const deliver = (sender: string, text: string, thread?: string): string => {
    const mid = put(sender, text, thread);
    svc.onMessage({
      conv: CONV,
      id: mid,
      sender,
      at: now,
      text,
      ...(thread === undefined ? {} : { thread }),
    });
    return mid;
  };
  return {
    store,
    svc,
    gh,
    pushed,
    sent,
    turns,
    bys,
    statuses,
    gate,
    put,
    deliver,
    advance: (ms: number) => {
      now += ms;
    },
    setActive: (a: boolean) => {
      active = a;
    },
  };
}

let h: ReturnType<typeof harness>;
beforeEach(() => {
  h = harness();
  h.put("gaber", `please review ${URL}`, undefined, ROOT);
});

describe("views", () => {
  it("offers tracking on a message whose main content is a PR link", () => {
    expect(h.svc.viewOf(CONV, ROOT, `please review ${URL}`)).toMatchObject({
      repo: "acme/api",
      number: 412,
      mode: "none",
    });
    expect(h.svc.viewOf(CONV, ROOT, "just text")).toBeUndefined();
  });
});

describe("tracking", () => {
  it("tracks, announces with a marker reply and derives the first status", async () => {
    await h.svc.track({ conv: CONV, root: ROOT, on: true });
    expect(h.sent).toEqual([
      { conv: CONV, text: prTrackLine({ repo: "acme/api", number: 412 }), thread: ROOT },
    ]);
    expect(h.svc.viewOf(CONV, ROOT, "")).toMatchObject({
      mode: "tracking",
      status: "waiting-review",
      turn: "me",
      round: 1,
    });
    expect(h.pushed).toContain(CONV);
  });

  it("tells the status hook when the derived status changes, once", async () => {
    await h.svc.track({ conv: CONV, root: ROOT, on: true });
    expect(h.statuses).toEqual([]);
    h.deliver("gaber", prStateLine("merged"), ROOT);
    expect(h.statuses).toEqual(["merged"]);
    h.deliver("gaber", prStateLine("merged"), ROOT);
    expect(h.statuses).toEqual(["merged"]);
  });

  it("refuses a message that is not a PR link, and an unknown message", async () => {
    const plain = h.put("gaber", "hello", undefined);
    await expect(h.svc.track({ conv: CONV, root: plain, on: true })).rejects.toThrow();
    await expect(
      h.svc.track({ conv: CONV, root: "nope".padEnd(22, "x"), on: true }),
    ).rejects.toThrow();
    expect(h.sent).toEqual([]);
  });

  it("refuses a reply as the root", async () => {
    const reply = h.put("gaber", URL, ROOT);
    await expect(h.svc.track({ conv: CONV, root: reply, on: true })).rejects.toThrow();
  });

  it("stops tracking without telling anyone, and can track again", async () => {
    await h.svc.track({ conv: CONV, root: ROOT, on: true });
    h.sent.length = 0;
    await h.svc.track({ conv: CONV, root: ROOT, on: false });
    expect(h.svc.viewOf(CONV, ROOT, "")?.mode).toBe("stopped");
    expect(h.sent).toEqual([]);
    await h.svc.track({ conv: CONV, root: ROOT, on: true });
    expect(h.svc.viewOf(CONV, ROOT, "")?.mode).toBe("tracking");
    expect(h.sent).toEqual([]); // announced once already
  });
});

describe("a member's announcement", () => {
  const announce = (): void => {
    h.deliver("gaber", prTrackLine({ repo: "acme/api", number: 412 }), ROOT);
  };

  it("offers tracking, and only looks once whether I am the author or a reviewer", async () => {
    announce();
    expect(h.svc.viewOf(CONV, ROOT, "")).toMatchObject({ mode: "offered", offeredBy: "gaber" });
    await h.svc.settle();
    h.advance(3_600_000);
    await h.svc.tick();
    expect(h.gh.calls).toEqual(["acme/api#412"]);
    expect(h.svc.viewOf(CONV, ROOT, "")?.mode).toBe("offered");
  });

  it("ignores an announcement for another PR than the root's link", () => {
    h.deliver("gaber", prTrackLine({ repo: "evil/other", number: 1 }), ROOT);
    expect(h.svc.viewOf(CONV, ROOT, `please review ${URL}`)?.mode).toBe("none");
  });

  it("ignores an announcement outside a thread or on a root without a link", () => {
    const plain = h.put("gaber", "hello");
    h.deliver("gaber", prTrackLine({ repo: "acme/api", number: 412 }), plain);
    h.deliver("gaber", prTrackLine({ repo: "acme/api", number: 412 }));
    expect(h.store.prThreads()).toEqual([]);
  });

  it("accepts the offer when I choose to track", async () => {
    announce();
    h.sent.length = 0;
    await h.svc.track({ conv: CONV, root: ROOT, on: true });
    expect(h.svc.viewOf(CONV, ROOT, "")?.mode).toBe("tracking");
    expect(h.sent).toEqual([]); // the announcement is already out there
  });

  it("auto-accepts when I am a requested reviewer per gh", async () => {
    h.gh.result = { kind: "ok", snapshot: snap({ reviewRequests: ["me"] }) };
    announce();
    await h.svc.settle();
    expect(h.svc.viewOf(CONV, ROOT, "")?.mode).toBe("tracking");
    expect(h.gh.calls).toEqual(["acme/api#412"]);
  });

  it("auto-accepts when I am the PR author per gh", async () => {
    h.gh.result = { kind: "ok", snapshot: snap({ author: "me" }) };
    announce();
    await h.svc.settle();
    expect(h.svc.viewOf(CONV, ROOT, "")).toMatchObject({ mode: "tracking", turn: "them" });
  });

  it("stays an offer when gh says I have nothing to do with the PR", async () => {
    h.gh.result = { kind: "ok", snapshot: snap({ author: "someone" }) };
    announce();
    await h.svc.settle();
    expect(h.svc.viewOf(CONV, ROOT, "")?.mode).toBe("offered");
  });

  it("limits how many offers may make the laptop ask GitHub", async () => {
    h.gh.result = { kind: "unavailable" };
    for (let n = 1; n <= 20; n++) {
      const root = h.put("gaber", `https://github.com/acme/api/pull/${n}`);
      h.deliver("gaber", prTrackLine({ repo: "acme/api", number: n }), root);
    }
    await h.svc.settle();
    expect(h.gh.calls.length).toBeLessThanOrEqual(10);
  });
});

describe("manual states", () => {
  beforeEach(async () => {
    await h.svc.track({ conv: CONV, root: ROOT, on: true });
  });

  it("posts a marker reply and derives from it", async () => {
    await h.svc.setState({ conv: CONV, root: ROOT, state: "changes-requested" });
    expect(h.sent.at(-1)).toEqual({
      conv: CONV,
      text: prStateLine("changes-requested"),
      thread: ROOT,
    });
    expect(h.svc.viewOf(CONV, ROOT, "")).toMatchObject({
      status: "changes-requested",
      turn: "them",
    });
  });

  it("follows the other side's markers and counts rounds", async () => {
    await h.svc.setState({ conv: CONV, root: ROOT, state: "changes-requested" });
    h.deliver("gaber", prStateLine("fixed"), ROOT);
    expect(h.svc.viewOf(CONV, ROOT, "")).toMatchObject({
      status: "re-review",
      turn: "me",
      round: 2,
    });
  });

  it("tells me when the turn becomes mine, not for my own action", async () => {
    await h.svc.setState({ conv: CONV, root: ROOT, state: "changes-requested" });
    expect(h.turns).toEqual([]);
    h.deliver("gaber", prStateLine("fixed"), ROOT);
    expect(h.turns).toEqual(["acme/api#412"]);
    // A marker reply raised it: the sender is told, so Activity knows the reply counts once.
    expect(h.bys).toEqual(["gaber"]);
    h.deliver("gaber", "just a comment", ROOT);
    expect(h.turns).toHaveLength(1);
  });

  it("ignores a state marker for a thread that is not tracked", () => {
    const other = h.put("gaber", "https://github.com/acme/web/pull/9");
    h.deliver("gaber", prStateLine("approved"), other);
    expect(h.store.prThread(CONV, other)).toBeUndefined();
  });

  it("submits the review on GitHub only when asked", async () => {
    await h.svc.setState({ conv: CONV, root: ROOT, state: "approved" });
    expect(h.gh.reviews).toEqual([]);
    const r = await h.svc.setState({ conv: CONV, root: ROOT, state: "approved", onGithub: true });
    expect(h.gh.reviews).toEqual(["approve"]);
    expect(r.github).toBe("ok");
    await h.svc.setState({ conv: CONV, root: ROOT, state: "fixed", onGithub: true });
    expect(h.gh.reviews).toEqual(["approve"]); // fixed has no GitHub review
  });

  it("refuses an unknown state and an untracked thread", async () => {
    await expect(
      h.svc.setState({ conv: CONV, root: ROOT, state: "bogus" as never }),
    ).rejects.toThrow();
    await expect(
      h.svc.setState({ conv: CONV, root: "nope".padEnd(22, "x"), state: "approved" }),
    ).rejects.toThrow();
  });
});

describe("GitHub polling", () => {
  beforeEach(async () => {
    h.gh.result = { kind: "ok", snapshot: snap() };
    await h.svc.track({ conv: CONV, root: ROOT, on: true });
    await h.svc.settle();
    h.gh.calls.length = 0;
    h.advance(121_000);
  });

  it("polls tracked PRs, derives from GitHub and caches the title", async () => {
    h.gh.result = {
      kind: "ok",
      snapshot: snap({
        reviews: [{ author: "me", state: "CHANGES_REQUESTED", at: 2_000_000 }],
      }),
    };
    await h.svc.tick();
    expect(h.svc.viewOf(CONV, ROOT, "")).toMatchObject({
      title: "Fix sync retry",
      github: "ok",
      status: "changes-requested",
      turn: "them",
    });
  });

  it("polls every 2 minutes while active and every 10 when idle", async () => {
    h.gh.result = { kind: "ok", snapshot: snap() };
    await h.svc.tick();
    expect(h.gh.calls).toHaveLength(1);
    h.advance(60_000);
    await h.svc.tick();
    expect(h.gh.calls).toHaveLength(1);
    h.advance(61_000);
    await h.svc.tick();
    expect(h.gh.calls).toHaveLength(2);
    h.setActive(false);
    h.advance(300_000);
    await h.svc.tick();
    expect(h.gh.calls).toHaveLength(2);
    h.advance(301_000);
    await h.svc.tick();
    expect(h.gh.calls).toHaveLength(3);
  });

  it("stops polling once merged", async () => {
    h.gh.result = { kind: "ok", snapshot: snap({ state: "MERGED", mergedAt: 5 }) };
    await h.svc.tick();
    expect(h.svc.viewOf(CONV, ROOT, "")).toMatchObject({ status: "merged", turn: "none" });
    h.advance(3_600_000);
    await h.svc.tick();
    expect(h.gh.calls).toHaveLength(1);
  });

  it("does not poll a PR I stopped tracking", async () => {
    await h.svc.track({ conv: CONV, root: ROOT, on: false });
    await h.svc.tick();
    expect(h.gh.calls).toEqual([]);
  });

  it("falls back to markers and says GitHub is unavailable, then backs off", async () => {
    h.gh.result = { kind: "unavailable" };
    await h.svc.tick();
    expect(h.svc.viewOf(CONV, ROOT, "")).toMatchObject({
      github: "unavailable",
      status: "waiting-review",
    });
    h.advance(121_000);
    await h.svc.tick();
    expect(h.gh.calls).toHaveLength(1); // backed off to 4 minutes
    h.advance(120_000);
    await h.svc.tick();
    expect(h.gh.calls).toHaveLength(2);
  });

  it("tells me when GitHub moves the turn to me", async () => {
    h.gh.result = { kind: "ok", snapshot: snap({ author: "me" }) };
    await h.svc.tick();
    expect(h.svc.viewOf(CONV, ROOT, "")?.turn).toBe("them");
    expect(h.turns).toEqual([]);
    h.gh.result = {
      kind: "ok",
      snapshot: snap({
        author: "me",
        reviews: [{ author: "x", state: "CHANGES_REQUESTED", at: 3_000_000 }],
      }),
    };
    h.advance(121_000);
    await h.svc.tick();
    expect(h.turns).toEqual(["acme/api#412"]);
    expect(h.bys).toEqual([undefined]);
  });
});

describe("review fixes", () => {
  beforeEach(async () => {
    h.gh.result = { kind: "ok", snapshot: snap() };
    await h.svc.track({ conv: CONV, root: ROOT, on: true });
    await h.svc.settle();
    h.gh.calls.length = 0;
    h.advance(121_000);
  });

  it("a manual Merged marker stands across polls while the PR is open on GitHub", async () => {
    h.gh.result = {
      kind: "ok",
      snapshot: snap({ reviews: [{ author: "x", state: "APPROVED", at: 1000 }] }),
    };
    await h.svc.tick();
    expect(h.svc.viewOf(CONV, ROOT, "")?.status).toBe("approved");
    await h.svc.setState({ conv: CONV, root: ROOT, state: "merged" });
    h.gh.calls.length = 0;
    for (let i = 0; i < 3; i++) {
      h.advance(601_000);
      await h.svc.tick();
      expect(h.svc.viewOf(CONV, ROOT, "")?.status).toBe("merged");
    }
    // It does not end polling: only GitHub's own word does.
    expect(h.gh.calls).toHaveLength(3);
  });

  it("a review on GitHub after a manual Merged marker shows again", async () => {
    await h.svc.setState({ conv: CONV, root: ROOT, state: "merged" });
    h.gh.result = {
      kind: "ok",
      snapshot: snap({ reviews: [{ author: "x", state: "APPROVED", at: 5_000_000 }] }),
    };
    h.advance(601_000);
    await h.svc.tick();
    expect(h.gh.calls).toHaveLength(1);
    expect(h.svc.viewOf(CONV, ROOT, "")?.status).toBe("approved");
  });

  it("offers Reopen for a manual mark only, and it takes the mark back", async () => {
    await h.svc.setState({ conv: CONV, root: ROOT, state: "approved" });
    expect(h.svc.viewOf(CONV, ROOT, "")).not.toHaveProperty("canReopen");
    await h.svc.setState({ conv: CONV, root: ROOT, state: "merged" });
    expect(h.svc.viewOf(CONV, ROOT, "")).toMatchObject({ status: "merged", canReopen: true });
    await h.svc.setState({ conv: CONV, root: ROOT, state: "reopened" });
    expect(h.sent.at(-1)?.text).toBe(prStateLine("reopened"));
    expect(h.svc.viewOf(CONV, ROOT, "")?.status).toBe("approved");
    expect(h.svc.viewOf(CONV, ROOT, "")).not.toHaveProperty("canReopen");
  });

  it("does not offer Reopen once GitHub itself says merged", async () => {
    await h.svc.setState({ conv: CONV, root: ROOT, state: "merged" });
    h.gh.result = { kind: "ok", snapshot: snap({ state: "MERGED", mergedAt: 9 }) };
    h.advance(601_000);
    await h.svc.tick();
    expect(h.svc.viewOf(CONV, ROOT, "")?.status).toBe("merged");
    expect(h.svc.viewOf(CONV, ROOT, "")).not.toHaveProperty("canReopen");
  });

  it("a manual Merged marker stands when GitHub is unavailable", async () => {
    await h.svc.setState({ conv: CONV, root: ROOT, state: "merged" });
    h.gh.result = { kind: "unavailable" };
    h.advance(601_000);
    await h.svc.tick();
    expect(h.svc.viewOf(CONV, ROOT, "")?.status).toBe("merged");
  });

  it("a rate limit pauses the other PR polls and the next tick", async () => {
    for (const n of [1, 2]) {
      const root = h.put("gaber", `https://github.com/acme/api/pull/${n}`);
      h.deliver("me", prTrackLine({ repo: "acme/api", number: n }), root);
    }
    h.gh.calls.length = 0;
    h.advance(121_000);
    h.gh.result = { kind: "rate-limited" };
    await h.svc.tick();
    expect(h.gh.calls).toHaveLength(1);
    await h.svc.tick();
    expect(h.gh.calls).toHaveLength(1);
    expect(h.gate.blockedUntil()).toBeGreaterThan(0);
  });

  it("skips polls while the shared gate is blocked", async () => {
    h.gate.block(Number.MAX_SAFE_INTEGER);
    await h.svc.tick();
    expect(h.gh.calls).toEqual([]);
  });

  it("a member who was not asked to review gets no turn and no alert", async () => {
    const G = "grp".padEnd(22, "x");
    const GR = "grproot".padEnd(22, "x");
    h.store.putConversation({
      id: G,
      kind: "group",
      members: ["me", "gaber", "someone"],
      creator: "gaber",
      createdAt: 1,
      readSeq: 0,
    });
    h.store.putChatMessage({
      conv: G,
      id: GR,
      sender: "gaber",
      at: 5,
      text: URL,
      sig: "s",
      receivedAt: 5,
    });
    const base = h.store.prThread(CONV, ROOT);
    if (base === undefined) throw new Error("no row");
    h.store.putPrThread({ ...base, conv: G, root: GR });
    h.gh.result = { kind: "ok", snapshot: snap({ reviewRequests: ["someone"] }) };
    h.advance(121_000);
    await h.svc.tick();
    expect(h.store.prThread(G, GR)?.turn).toBe("none");
    expect(h.turns).toEqual([]);
  });

  it("Gaber's flow: link in a 1:1 chat, no GitHub reviewer, markers only, turn and alert", async () => {
    h.gh.result = { kind: "ok", snapshot: snap() };
    h.advance(121_000);
    await h.svc.tick();
    expect(h.svc.viewOf(CONV, ROOT, "")?.turn).toBe("me");
    h.deliver("me", prStateLine("changes-requested"), ROOT);
    expect(h.svc.viewOf(CONV, ROOT, "")?.turn).toBe("them");
    h.turns.length = 0;
    h.deliver("gaber", prStateLine("fixed"), ROOT);
    expect(h.svc.viewOf(CONV, ROOT, "")?.turn).toBe("me");
    expect(h.turns).toEqual(["acme/api#412"]);
  });

  it("stops tracking a root that was pruned", async () => {
    const row = h.store.prThread(CONV, ROOT);
    if (row === undefined) throw new Error("no row");
    const gone = "gone".padEnd(22, "x");
    h.store.putPrThread({ ...row, root: gone, checkedAt: 0 });
    await h.svc.tick();
    expect(h.store.prThread(CONV, gone)).toBeUndefined();
    expect(h.store.prThread(CONV, ROOT)).toBeDefined();
  });

  it("a requested reviewer gets the turn", async () => {
    h.gh.result = { kind: "ok", snapshot: snap({ reviewRequests: ["me"] }) };
    await h.svc.tick();
    expect(h.svc.viewOf(CONV, ROOT, "")?.turn).toBe("me");
  });

  it("deleting my own marker does not alert me", async () => {
    h.gh.result = { kind: "ok", snapshot: snap({ author: "me" }) };
    await h.svc.tick();
    h.deliver("gaber", prStateLine("changes-requested"), ROOT);
    h.turns.length = 0;
    const fixed = h.deliver("me", prStateLine("fixed"), ROOT);
    expect(h.svc.viewOf(CONV, ROOT, "")?.turn).toBe("them");
    h.store.deleteChatMessage(CONV, fixed, 9_999_999_999);
    h.svc.changed(CONV, fixed, "me");
    expect(h.turns).toEqual([]);
  });

  it("refuses a state for a thread I stopped tracking", async () => {
    await h.svc.track({ conv: CONV, root: ROOT, on: false });
    await expect(h.svc.setState({ conv: CONV, root: ROOT, state: "approved" })).rejects.toThrow();
  });

  it("one contact cannot use more than 3 offer lookups an hour, and the window slides", async () => {
    h.gh.result = { kind: "unavailable" };
    h.gh.calls.length = 0;
    const offer = async (n: number) => {
      const root = h.put("gaber", `https://github.com/acme/api/pull/${n}`);
      h.deliver("gaber", prTrackLine({ repo: "acme/api", number: n }), root);
      await h.svc.settle();
    };
    for (let n = 100; n < 106; n++) await offer(n);
    expect(h.gh.calls).toHaveLength(3);
    h.advance(3_700_000);
    await offer(200);
    expect(h.gh.calls).toHaveLength(4);
  });
});

describe("lists", () => {
  it("lists tracked threads by whose turn it is", async () => {
    await h.svc.track({ conv: CONV, root: ROOT, on: true });
    expect(h.svc.list("me").map((r) => r.root)).toEqual([ROOT]);
    expect(h.svc.list("them")).toEqual([]);
    await h.svc.setState({ conv: CONV, root: ROOT, state: "merged" });
    expect(h.svc.list("me")).toEqual([]);
    expect(h.svc.list("done").map((r) => r.root)).toEqual([ROOT]);
    expect(h.svc.list("all")).toHaveLength(1);
  });
});
