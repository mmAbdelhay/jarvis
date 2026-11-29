// Tests for the Collaboration store against a real RpcClient driven through
// a fake transport — same infrastructure as changes-store.test.ts.

import { PROTOCOL_VERSION, encodeMessage } from "@jarvis/wire";
import { describe, expect, it } from "vitest";
import { createFakeClock } from "./clock";
import { t } from "./i18n";
import { createCollabStore, parseStatus, PRESENCE_REFRESH_MS } from "./collab-store";
import type { FakeSocket } from "./fake-transport";
import { createFakeTransport } from "./fake-transport";
import type { Credential, Endpoint } from "./rpc-client";
import { createRpcClient } from "./rpc-client";

const ENDPOINT: Endpoint = { host: "192.168.1.5", port: 4317, fingerprint: "a".repeat(64) };
const CREDENTIAL: Credential = { deviceId: "d".repeat(32), token: "T".repeat(43) };
const CAPS = ["collab:update"];

function createEnv() {
  const transport = createFakeTransport();
  const clock = createFakeClock();
  const client = createRpcClient({
    transport,
    lockedAtWelcome: false,
    clock,
    random: () => 0.5,
    client: "jarvis-mobile-test",
    log: () => {},
  });
  client.connect(ENDPOINT, CREDENTIAL);
  const socket = transport.sockets[transport.sockets.length - 1] as FakeSocket;
  socket.emit({ kind: "open" });
  socket.emit({
    kind: "message",
    text: encodeMessage({ t: "welcome", v: PROTOCOL_VERSION, capabilities: CAPS }),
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
  if (!req) throw new Error(`no request for ${ch}`);
  socket.emit({
    kind: "message",
    text: encodeMessage({ t: "res", id: req.id as number, v: value }),
  });
  await flush();
}

let seq = 0;
async function push(socket: FakeSocket, payload: unknown): Promise<void> {
  seq += 1;
  socket.emit({
    kind: "message",
    text: encodeMessage({ t: "psh", ch: "collab:update", seq, p: payload }),
  });
  await flush();
}

const SIGNED_IN = {
  state: "signed-in",
  login: "Me",
  avatarUrl: "x",
  fp: "SHA256:abc",
  keyPublished: true,
  rendezvous: "ready",
};
const CONTACT = {
  login: "gaber",
  displayLogin: "Gaber",
  fp: "SHA256:x",
  mbox: "a".repeat(32),
  state: "active",
  roles: {},
  addedAt: 1,
};
const REQUEST = { login: "sara", displayLogin: "Sara", fp: "SHA256:s", receivedAt: 5 };

function timers() {
  const fns: Array<() => void> = [];
  let cleared = 0;
  return {
    setInterval: (fn: () => void) => {
      fns.push(fn);
      return fns.length;
    },
    clearInterval: () => {
      cleared += 1;
    },
    fns,
    cleared: () => cleared,
  };
}

async function openLoaded() {
  const env = createEnv();
  const t = timers();
  const store = createCollabStore({ client: env.client, ...t });
  store.open();
  await flush();
  await answer(env.socket, "collab:status", SIGNED_IN);
  await answer(env.socket, "collab:contacts", [CONTACT]);
  await answer(env.socket, "collab:requests", [REQUEST]);
  await answer(env.socket, "collab:presence", { gaber: "online" });
  return { ...env, store, t };
}

describe("createCollabStore", () => {
  it("loads status, contacts, requests and presence on open", async () => {
    const { store, socket } = await openLoaded();
    expect(reqs(socket, "collab:status")).toHaveLength(1);
    const s = store.get();
    expect(s.phase).toBe("ready");
    expect(s.status?.state).toBe("signed-in");
    expect(s.contacts.map((c) => c.login)).toEqual(["gaber"]);
    expect(s.requests.map((r) => r.login)).toEqual(["sara"]);
    expect(s.presence).toEqual({ gaber: "online" });
  });

  it("calls collab:presence once on open and again on each 60 s tick, stops on close", async () => {
    const { store, socket, t } = await openLoaded();
    expect(reqs(socket, "collab:presence")).toHaveLength(1);
    t.fns[0]?.();
    expect(reqs(socket, "collab:presence")).toHaveLength(2);
    store.close();
    expect(t.cleared()).toBe(1);
    expect(PRESENCE_REFRESH_MS).toBe(60_000);
  });

  it("approve calls the channel, disables while in flight, and clears on answer", async () => {
    const { store, socket } = await openLoaded();
    const p = store.approve("sara");
    await flush();
    expect(reqs(socket, "collab:approve")[0]?.a).toEqual([{ login: "sara" }]);
    expect(store.get().busy).toEqual(["sara"]);
    await answer(socket, "collab:approve", undefined);
    await p;
    expect(store.get().busy).toEqual([]);
    expect(store.get().requestError).toBeUndefined();
  });

  it("after an approval it re-reads requests and contacts so the card moves to contacts", async () => {
    const { store, socket } = await openLoaded();
    const p = store.approve("sara");
    await flush();
    await answer(socket, "collab:approve", undefined);
    await p;
    expect(reqs(socket, "collab:requests")).toHaveLength(2);
    expect(reqs(socket, "collab:contacts")).toHaveLength(2);
    const sara = { ...CONTACT, login: "sara", displayLogin: "Sara" };
    await answer(socket, "collab:requests", [], 1);
    await answer(socket, "collab:contacts", [CONTACT, sara], 1);
    expect(store.get().requests).toEqual([]);
    expect(store.get().contacts.map((c) => c.login)).toEqual(["gaber", "sara"]);
  });

  it("a failed decision does not re-read the lists", async () => {
    const { store, socket } = await openLoaded();
    const p = store.decline("sara");
    await flush();
    socket.emit({
      kind: "message",
      text: encodeMessage({
        t: "err",
        id: reqs(socket, "collab:decline")[0]?.id as number,
        code: "internal",
        text: "boom",
        language: "en",
      } as never),
    });
    await p;
    expect(reqs(socket, "collab:requests")).toHaveLength(1);
  });

  it("Arabic copy isolates the @login so it keeps its direction", () => {
    const text = t("ar", "collab.request", { login: "sara" });
    expect(text).toContain("\u2066@sara\u2069");
  });

  it("parseStatus rejects an unknown rendezvous value and accepts replaced", () => {
    expect(parseStatus({ ...SIGNED_IN, rendezvous: "bogus" })).toBeUndefined();
    expect(parseStatus({ ...SIGNED_IN, rendezvous: undefined })).toBeUndefined();
    expect(parseStatus({ ...SIGNED_IN, rendezvous: "replaced" })).toMatchObject({
      rendezvous: "replaced",
    });
  });

  it("decline failure shows an inline error", async () => {
    const { store, socket } = await openLoaded();
    const p = store.decline("sara");
    await flush();
    expect(reqs(socket, "collab:decline")[0]?.a).toEqual([{ login: "sara" }]);
    socket.emit({
      kind: "message",
      text: encodeMessage({
        t: "err",
        id: reqs(socket, "collab:decline")[0]?.id as number,
        code: "internal",
        text: "boom",
        language: "en",
      } as never),
    });
    await p;
    expect(store.get().requestError).toBe("collab.err.request");
    expect(store.get().busy).toEqual([]);
  });

  it("a push updates status, contacts, requests and presence", async () => {
    const { store, socket } = await openLoaded();
    await push(socket, { requests: [] });
    expect(store.get().requests).toEqual([]);
    await push(socket, { presence: { gaber: "offline" } });
    expect(store.get().presence).toEqual({ gaber: "offline" });
    await push(socket, { contacts: [{ ...CONTACT, displayLogin: "G‮aber" }] });
    expect(store.get().contacts[0]?.displayLogin).toBe("Gaber");
    await push(socket, { ...SIGNED_IN, rendezvous: "offline" });
    expect(store.get().status).toMatchObject({ state: "signed-in", rendezvous: "offline" });
  });

  it("ignores a malformed push", async () => {
    const { store, socket } = await openLoaded();
    await push(socket, { requests: "nope" });
    await push(socket, 42);
    expect(store.get().requests).toHaveLength(1);
  });

  it("sanitizes names from requests", async () => {
    const { store, socket } = await openLoaded();
    await push(socket, {
      requests: [{ ...REQUEST, name: "Ev‪il\nName" }],
    });
    expect(store.get().requests[0]?.name).toBe("Evil Name");
  });

  it("check then add: preview, accept, and the contact lands", async () => {
    const { store, socket } = await openLoaded();
    const c = store.check("  jarvis://invite#abc.def ");
    await flush();
    expect(reqs(socket, "collab:previewInvite")[0]?.a).toEqual([
      { uri: "jarvis://invite#abc.def" },
    ]);
    await answer(socket, "collab:previewInvite", {
      ok: true,
      login: "x",
      displayLogin: "Zed",
      name: "Z",
    });
    await c;
    expect(store.get().preview).toMatchObject({ kind: "ok", login: "Zed", name: "Z" });
    const a = store.add();
    await flush();
    expect(reqs(socket, "collab:acceptInvite")[0]?.a).toEqual([{ uri: "jarvis://invite#abc.def" }]);
    await answer(socket, "collab:acceptInvite", {
      ok: true,
      contact: { ...CONTACT, login: "zed", displayLogin: "Zed", state: "pending-outgoing" },
    });
    await a;
    expect(store.get().contacts.map((x) => x.login)).toEqual(["gaber", "zed"]);
    expect(store.get().preview.kind).toBe("idle");
  });

  it("a failed preview uses the desktop failure copy", async () => {
    const { store, socket } = await openLoaded();
    const c = store.check("jarvis://invite#abc");
    await flush();
    await answer(socket, "collab:previewInvite", { ok: false, reason: "expired" });
    await c;
    expect(store.get().preview).toEqual({ kind: "failed", key: "collab.fail.expired" });
    expect(t("en", "collab.fail.expired")).toBe("This invite has expired; ask for a new one.");
  });

  it("add does nothing without a successful check", async () => {
    const { store, socket } = await openLoaded();
    await store.add();
    expect(reqs(socket, "collab:acceptInvite")).toHaveLength(0);
  });

  it("editing the link after a good check clears the preview, so Add is a no-op", async () => {
    const { store, socket } = await openLoaded();
    const c = store.check("jarvis://invite#abc.def");
    await flush();
    await answer(socket, "collab:previewInvite", { ok: true, login: "x", displayLogin: "Zed" });
    await c;
    expect(store.get().preview.kind).toBe("ok");
    store.clearPreview();
    expect(store.get().preview.kind).toBe("idle");
    await store.add();
    expect(reqs(socket, "collab:acceptInvite")).toHaveLength(0);
  });

  it("a signing-in status never carries a code or URL", async () => {
    const { store, socket } = await openLoaded();
    await push(socket, {
      state: "signing-in",
      userCode: "ABCD-1234",
      verificationUri: "https://x",
    });
    expect(store.get().status).toEqual({ state: "signing-in" });
  });

  it("background stops the timer and presence polling; foreground resumes", async () => {
    const env = createEnv();
    const t2 = timers();
    let handler: ((next: string) => void) | undefined;
    const appState = {
      addEventListener: (_: "change", fn: (next: string) => void) => {
        handler = fn;
        return { remove: () => {} };
      },
    };
    const store = createCollabStore({ client: env.client, appState, ...t2 });
    store.open();
    await flush();
    expect(reqs(env.socket, "collab:presence")).toHaveLength(1);
    expect(t2.fns).toHaveLength(1);

    handler?.("background");
    expect(t2.cleared()).toBe(1);
    await push(env.socket, { requests: [REQUEST] });
    expect(store.get().requests).toEqual([]);
    expect(reqs(env.socket, "collab:presence")).toHaveLength(1);

    handler?.("active");
    await flush();
    expect(t2.fns).toHaveLength(2);
    expect(reqs(env.socket, "collab:presence")).toHaveLength(2);
    expect(reqs(env.socket, "collab:status")).toHaveLength(2);
  });

  it("close() unsubscribes: a later push is ignored", async () => {
    const { store, socket } = await openLoaded();
    store.close();
    await push(socket, { requests: [] });
    expect(store.get().requests).toHaveLength(1);
  });
});
