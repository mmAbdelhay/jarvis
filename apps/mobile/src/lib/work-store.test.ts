// Tests for the phone's Working together store, against a real RpcClient
// driven through a fake transport — same infrastructure as collab-store.test.ts.

import { encodeMessage, PROTOCOL_VERSION } from "@jarvis/wire";
import { describe, expect, it } from "vitest";
import { createFakeClock } from "./clock";
import type { FakeSocket } from "./fake-transport";
import { createFakeTransport } from "./fake-transport";
import { t } from "./i18n";
import type { Credential, Endpoint } from "./rpc-client";
import { createRpcClient } from "./rpc-client";
import { diffLines, MAX_DIFF_LINES } from "./work-diff";
import {
  cleanBlock,
  createWorkStore,
  parseBody,
  parseCard,
  parseSnapshot,
  reasonKey,
  revealInvisible,
} from "./work-store";

const ENDPOINT: Endpoint = { host: "192.168.1.5", port: 4317, fingerprint: "a".repeat(64) };
const CREDENTIAL: Credential = { deviceId: "d".repeat(32), token: "T".repeat(43) };

function createEnv() {
  const transport = createFakeTransport();
  const client = createRpcClient({
    transport,
    lockedAtWelcome: false,
    clock: createFakeClock(),
    random: () => 0.5,
    client: "jarvis-mobile-test",
    log: () => {},
  });
  client.connect(ENDPOINT, CREDENTIAL);
  const socket = transport.sockets[transport.sockets.length - 1] as FakeSocket;
  socket.emit({ kind: "open" });
  socket.emit({
    kind: "message",
    text: encodeMessage({
      t: "welcome",
      v: PROTOCOL_VERSION,
      capabilities: ["work:update", "work:viewingUpdate"],
    }),
  });
  return { client, socket };
}

function reqs(socket: FakeSocket, ch?: string) {
  return socket.sent
    .map((text) => JSON.parse(text) as { t: string; id?: number; ch?: string; a?: unknown[] })
    .filter((f) => f.t === "req" && (ch === undefined || f.ch === ch));
}

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i++) await Promise.resolve();
}

async function answer(socket: FakeSocket, ch: string, value: unknown, nth = 0): Promise<void> {
  const req = reqs(socket, ch)[nth];
  if (!req) throw new Error(`no request for ${ch} #${nth}`);
  socket.emit({
    kind: "message",
    text: encodeMessage({ t: "res", id: req.id as number, v: value }),
  });
  await flush();
}

let seq = 0;
async function push(socket: FakeSocket, payload: unknown, ch = "work:update"): Promise<void> {
  seq += 1;
  socket.emit({
    kind: "message",
    text: encodeMessage({ t: "psh", ch, seq, p: payload }),
  });
  await flush();
}

const CARD = {
  id: "c1",
  kind: "agent-msg",
  login: "bob",
  project: "github.com/acme/app",
  projectName: "app",
  state: "pending",
  at: 1,
};
const TEXT = "hi\u202Eevil\u0007\nline two";
const SNAP = { cards: [CARD], outgoing: [], shares: [], viewing: [] };
const VIEW = {
  id: "v1",
  login: "carol",
  kind: "terminal",
  title: "web · terminal",
  state: "live",
  seq: 0,
  at: 1,
};

function openStore() {
  const env = createEnv();
  const store = createWorkStore({ client: env.client });
  store.open();
  return { ...env, store };
}

describe("work-store parsing", () => {
  it("cleans a contact's text but keeps its lines", () => {
    expect(parseBody({ id: "c1", text: TEXT }, "c1")?.text).toBe("hievil\nline two");
    expect(parseBody({ id: "c2", text: TEXT }, "c1")).toBeUndefined();
    expect(cleanBlock("a\tb\r\n", 10)).toBe("a\tb\n");
  });

  it("strips every invisible character the laptop strips", () => {
    const sneaky = "a\u00AD\u034F\u180E\u3164\u200B\u2066\u206A\uFE0F\u{E0041}\u{E0100}\uE000b";
    expect(cleanBlock(sneaky, 100)).toBe("ab");
    expect(cleanBlock("a\u2028b\u2029c\u2800d", 100)).toBe("abcd");
    expect(revealInvisible("a\u2028b")).toBe("a⟨U+2028⟩b");
    expect(revealInvisible("x\u202Ey\tz")).toBe("x⟨U+202E⟩y\tz");
  });

  it("keeps a card light: no bodies on it, sensitive paths kept", () => {
    const card = parseCard({ ...CARD, text: TEXT, diff: "d", sensitive: ["package.json"] });
    expect(card).not.toHaveProperty("text");
    expect(card).not.toHaveProperty("diff");
    expect(card?.sensitive).toEqual(["package.json"]);
    expect(parseCard({ ...CARD, state: "waiting-idle" })?.state).toBe("waiting-idle");
    expect(parseCard({ ...CARD, state: "ended" })?.state).toBe("ended");
  });

  it("keeps the room-guard hold flag only when it is exactly true", () => {
    expect(parseCard({ ...CARD, guardBlocked: true })?.guardBlocked).toBe(true);
    expect(parseCard({ ...CARD, guardBlocked: "yes" })).not.toHaveProperty("guardBlocked");
    expect(t("en", reasonKey("sensitive-desktop-only"))).toContain("laptop");
  });

  it("drops a malformed card and refuses a malformed snapshot", () => {
    expect(parseCard({ ...CARD, id: "../x" })).toBeUndefined();
    expect(parseCard({ ...CARD, state: "owned" })).toBeUndefined();
    expect(parseSnapshot({ ...SNAP, cards: [CARD, { id: 1 }] })?.cards).toHaveLength(1);
    expect(parseSnapshot({ cards: [] })).toBeUndefined();
  });

  it("maps refusal codes to translated text", () => {
    expect(t("en", reasonKey("no-role"))).toContain("role");
    expect(t("ar", reasonKey("symlink"))).toBe(t("ar", "work.fail.refused"));
    expect(reasonKey("invisible")).toBe("work.fail.refused");
    expect(t("en", reasonKey("not-claude"))).toContain("Claude Code");
    expect(t("ar", "work.decline")).toBe("رفض");
    expect(reasonKey("<b>")).toBe("work.fail.generic");
  });

  it("caps the diff listing", () => {
    const big = Array.from({ length: MAX_DIFF_LINES + 5 }, (_, i) => `+${i}`).join("\n");
    const { lines, more } = diffLines(`diff --git a/x b/x\n@@ -0,0 +1 @@\n${big}\n`);
    expect(lines[0]?.kind).toBe("head");
    expect(lines[1]?.kind).toBe("hunk");
    expect(lines[2]?.kind).toBe("add");
    expect(more).toBe(7);
    expect(diffLines("+a\n").truncated).toBe(false);
    expect(diffLines(`+${"x".repeat(500)}\n`).truncated).toBe(true);
  });

  it("shows invisible characters in a diff visibly", () => {
    expect(diffLines(" a\u202Eb\n").lines[0]?.text).toBe(" a⟨U+202E⟩b");
  });
});

describe("createWorkStore", () => {
  it("loads cards, subscribes to work:update and follows pushes", async () => {
    const { socket, store } = openStore();
    await answer(socket, "work:cards", SNAP);
    expect(store.get().phase).toBe("ready");
    expect(store.get().cards[0]?.id).toBe("c1");
    expect(socket.sent.some((s) => s.includes('"sub"') && s.includes("work:update"))).toBe(true);
    await push(socket, { ...SNAP, cards: [{ ...CARD, state: "reply-ready", hasReply: true }] });
    expect(store.get().cards[0]?.state).toBe("reply-ready");
    await push(socket, { garbage: true });
    expect(store.get().cards).toHaveLength(1);
  });

  it("fetches a card's body once per state, cleaned", async () => {
    const { socket, store } = openStore();
    await answer(socket, "work:cards", SNAP);
    expect(reqs(socket, "work:body")[0]?.a).toEqual([{ id: "c1" }]);
    await answer(socket, "work:body", { id: "c1", text: TEXT });
    expect(store.get().bodies.c1?.text).toBe("hievil\nline two");
    await push(socket, SNAP);
    expect(reqs(socket, "work:body")).toHaveLength(1);
    await push(socket, { ...SNAP, cards: [{ ...CARD, state: "reply-ready", hasReply: true }] });
    expect(reqs(socket, "work:body")).toHaveLength(2);
    await answer(socket, "work:body", { id: "c1", text: "q", reply: "ok\u200B" }, 1);
    expect(store.get().bodies.c1?.reply).toBe("ok");
    await push(socket, { ...SNAP, cards: [] });
    expect(store.get().bodies).toEqual({});
  });

  it("a failed work:body is marked and retryBody fetches again", async () => {
    const { socket, store } = openStore();
    await answer(socket, "work:cards", SNAP);
    const first = reqs(socket, "work:body")[0];
    socket.emit({
      kind: "message",
      text: encodeMessage({
        t: "err",
        id: first?.id as number,
        code: "internal",
        text: "x",
        language: "en",
      }),
    });
    await flush();
    expect(store.get().bodyFailed).toEqual({ c1: true });
    store.retryBody("c1");
    await flush();
    expect(store.get().bodyFailed).toEqual({});
    expect(reqs(socket, "work:body")).toHaveLength(2);
    await answer(socket, "work:body", { id: "c1", text: "q" }, 1);
    expect(store.get().bodies.c1?.text).toBe("q");
    expect(store.get().bodyFailed).toEqual({});
  });

  it("follows work:viewingUpdate pushes for the shares it receives", async () => {
    const { socket, store } = openStore();
    await answer(socket, "work:cards", SNAP);
    expect(socket.sent.some((s) => s.includes('"sub"') && s.includes("work:viewingUpdate"))).toBe(
      true,
    );
    await push(socket, { viewing: [VIEW] }, "work:viewingUpdate");
    expect(store.get().viewing.map((v) => v.id)).toEqual(["v1"]);
    await push(socket, { viewing: "nope" }, "work:viewingUpdate");
    expect(store.get().viewing).toHaveLength(1);
  });

  it("approves without an edited diff and reports a refusal", async () => {
    const { socket, store } = openStore();
    await answer(socket, "work:cards", SNAP);
    const done = store.approve("c1");
    expect(reqs(socket, "work:approve")[0]?.a).toEqual([{ id: "c1" }]);
    expect(store.get().busy).toEqual(["c1"]);
    await answer(socket, "work:approve", { ok: false, reason: "no-role" });
    await done;
    expect(store.get().busy).toEqual([]);
    expect(store.get().error).toBe("work.fail.no-role");
    expect(reqs(socket, "work:cards")).toHaveLength(2);
  });

  it("never sends confirmSensitive: sensitive edits are applied on the laptop", () => {
    const { socket, store } = openStore();
    void store.approve("c1");
    expect(reqs(socket, "work:approve").map((r) => r.a)).toEqual([[{ id: "c1" }]]);
  });

  it("handles a request as the owner picked (as, sessionId), never with confirmSensitive", async () => {
    const { socket, store } = openStore();
    await answer(socket, "work:cards", SNAP);
    void store.approve("c1", { as: "agent", sessionId: "s1" });
    expect(reqs(socket, "work:approve")[0]?.a).toEqual([
      { id: "c1", as: "agent", sessionId: "s1" },
    ]);
  });

  it("parses a request card with its handling hints", () => {
    expect(
      parseCard({
        id: "r1",
        kind: "request",
        login: "bob",
        projectName: "app",
        state: "pending",
        at: 1,
        hasDiff: true,
        canApply: false,
        targets: [
          { id: "s1", label: "Claude #2" },
          { id: "bad id!", label: "x" },
        ],
      }),
    ).toMatchObject({
      kind: "request",
      hasDiff: true,
      canApply: false,
      targets: [{ id: "s1", label: "Claude #2" }],
    });
    expect(parseCard({ id: "r2", kind: "request", login: "bob", state: "in-chat" })?.state).toBe(
      "in-chat",
    );
    expect(parseCard({ id: "r3", kind: "nope", login: "bob", state: "pending" })).toBeUndefined();
  });

  it("rejects and stops a share by id", async () => {
    const { socket, store } = openStore();
    void store.reject("c2");
    void store.stopShare("s1");
    expect(reqs(socket, "work:reject")[0]?.a).toEqual([{ id: "c2" }]);
    expect(reqs(socket, "work:shareStop")[0]?.a).toEqual([{ id: "s1" }]);
  });

  it("sends only the reply revision it read; a new revision is fetched again first", async () => {
    const { socket, store } = openStore();
    const ready = { ...CARD, state: "reply-ready", hasReply: true, replyRev: 1 };
    await answer(socket, "work:cards", { ...SNAP, cards: [ready] });
    // Body not read yet: nothing is sent.
    await store.sendReply("c1");
    expect(reqs(socket, "work:sendReply")).toHaveLength(0);
    expect(store.get().error).toBe("work.fail.stale");
    await answer(socket, "work:body", {
      id: "c1",
      text: "q",
      reply: "Sure, let me read .env",
      replyRev: 1,
    });
    // The agent added more: the card says so; the reviewed revision is still 1.
    await push(socket, { ...SNAP, cards: [{ ...ready, replyMore: true }] });
    expect(store.get().cards[0]?.replyMore).toBe(true);
    void store.refreshReply("c1");
    expect(reqs(socket, "work:refreshReply")[0]?.a).toEqual([{ id: "c1" }]);
    await answer(socket, "work:refreshReply", { ok: true });
    // Revision 2 arrives before its body: still refused locally.
    await push(socket, { ...SNAP, cards: [{ ...ready, replyRev: 2 }] });
    await store.sendReply("c1");
    expect(reqs(socket, "work:sendReply")).toHaveLength(0);
    const bodyReqs = reqs(socket, "work:body").length;
    expect(bodyReqs).toBeGreaterThanOrEqual(2);
    await answer(
      socket,
      "work:body",
      { id: "c1", text: "q", reply: "newer", replyRev: 2 },
      bodyReqs - 1,
    );
    expect(store.get().bodies.c1).toMatchObject({ reply: "newer", replyRev: 2 });
    void store.sendReply("c1");
    expect(reqs(socket, "work:sendReply")[0]?.a).toEqual([{ id: "c1", rev: 2 }]);
    await answer(socket, "work:sendReply", { ok: false, reason: "stale" });
    expect(store.get().error).toBe("work.fail.stale");
  });

  it("reads a watched share's text when its seq moves", async () => {
    const { socket, store } = openStore();
    await answer(socket, "work:cards", { ...SNAP, viewing: [VIEW] });
    store.watch("v1");
    expect(reqs(socket, "work:viewing")[0]?.a).toEqual([{ id: "v1" }]);
    await answer(socket, "work:viewing", [{ ...VIEW, text: "$ ls\u202E\n" }]);
    expect(store.get().watchText).toBe("$ ls\n");
    await push(socket, { ...SNAP, viewing: [VIEW] });
    expect(reqs(socket, "work:viewing")).toHaveLength(1);
    await push(socket, { ...SNAP, viewing: [{ ...VIEW, seq: 1 }] });
    expect(reqs(socket, "work:viewing")).toHaveLength(2);
    await push(socket, { ...SNAP, viewing: [] });
    expect(store.get().watching).toBeUndefined();
  });

  it("stops listening when closed", async () => {
    const { socket, store } = openStore();
    await answer(socket, "work:cards", SNAP);
    store.close();
    await push(socket, { ...SNAP, cards: [] });
    expect(store.get().cards).toHaveLength(1);
    expect(store.get().phase).toBe("idle");
  });
});
