import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createInviteService,
  createSqliteCollabStore,
  GithubError,
  loadOrCreateDeviceKey,
  type CollabStore,
  type GithubClient,
} from "@jarvis/platform";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type CollabServiceDeps,
  type CollabUpdate,
  createCollabService,
} from "./collab-service.js";

type Deferred<T> = { promise: Promise<T>; resolve(v: T): void; reject(e: unknown): void };
function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const DEVICE = {
  userCode: "ABCD-1234",
  verificationUri: "https://github.com/login/device",
  deviceCode: "dc",
  interval: 5,
  expiresIn: 900,
};

type FakeGithub = GithubClient & {
  token: Deferred<string>;
  published: { token: string; title: string; key: string }[];
  keys: Record<string, string[]>;
  pollSignal?: AbortSignal;
  failMe?: boolean;
  meGate?: Deferred<void>;
  meCalls: number;
  keyCalls: { login: string; fresh: boolean }[];
  keyTokens: (string | undefined)[];
  publishResult: "published" | "already-published";
  onPublish?: () => void;
};

function fakeGithub(): FakeGithub {
  const fake: FakeGithub = {
    token: deferred<string>(),
    published: [],
    keys: {},
    meCalls: 0,
    keyCalls: [],
    keyTokens: [],
    publishResult: "published",
    async startDeviceFlow() {
      return DEVICE;
    },
    async pollForToken(_code: unknown, signal?: AbortSignal) {
      fake.pollSignal = signal;
      return fake.token.promise;
    },
    async pollForGrant(_code: unknown, signal?: AbortSignal) {
      fake.pollSignal = signal;
      return { token: await fake.token.promise, scopes: [] };
    },
    people: async () => [],
    follows: async () => false,
    findGist: async () => undefined,
    gistFile: async () => undefined,
    createGist: async () => ({ id: "g", url: "" }),
    updateGist: async () => "missing" as const,
    deleteGist: async () => "deleted" as const,
    async me() {
      fake.meCalls++;
      await fake.meGate?.promise;
      if (fake.failMe) throw new GithubError("http", "boom");
      return { login: "Alice", name: "Alice A", avatarUrl: "https://a/x.png" };
    },
    async publishSigningKey(token: string, title: string, key: string) {
      fake.published.push({ token, title, key });
      fake.onPublish?.();
      return fake.publishResult;
    },
    async signingKeysOf(login: string, opts?: { fresh?: boolean; token?: string }) {
      fake.keyTokens.push(opts?.token);
      fake.keyCalls.push({ login, fresh: opts?.fresh === true });
      return (
        fake.keys[login.toLowerCase()] ??
        (login.toLowerCase() === "alice" && fake.publishResult === "published"
          ? fake.published.map((x) => x.key)
          : [])
      );
    },
  };
  return fake;
}

let dir: string;
let store: CollabStore;
let pushes: CollabUpdate[];
const tokenPath = () => join(dir, "collab", "github-token.json");

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "collab-service-"));
  store = createSqliteCollabStore(join(dir, "collab.db"));
  pushes = [];
});
afterEach(async () => {
  store.close();
  await rm(dir, { recursive: true, force: true });
});

function build(
  github: GithubClient | undefined,
  rooms?: CollabServiceDeps["rooms"],
  onRoleChanged?: CollabServiceDeps["onRoleChanged"],
) {
  return createCollabService({
    ...(rooms ? { rooms } : {}),
    ...(onRoleChanged ? { onRoleChanged } : {}),
    dir: join(dir, "collab"),
    store,
    github,
    hostname: () => "box",
    now: () => 1_000_000,
    randomNonce: () => "n".repeat(22),
    push: (u) => pushes.push(u),
  });
}

const states = () => pushes.map((p) => ("state" in p ? p.state : "contacts"));

async function signedIn(github: FakeGithub) {
  const svc = build(github);
  await svc.signIn();
  github.token.resolve("tok");
  await svc.settled();
  return svc;
}

describe("collab service", () => {
  it("is unconfigured without a client id", async () => {
    const svc = build(undefined);
    expect(await svc.status()).toEqual({ state: "unconfigured" });
    expect(await svc.signIn()).toEqual({ state: "unconfigured" });
  });

  it("still verifies invites (Check) when sign-in is unconfigured", async () => {
    const bobDir = join(dir, "bob");
    const key = await loadOrCreateDeviceKey(bobDir);
    const bobStore = createSqliteCollabStore(join(bobDir, "c.db"));
    const uri = createInviteService({
      key,
      store: bobStore,
      github: { signingKeysOf: async () => [] },
      self: () => ({ login: "Bob" }),
      now: () => 1_000_000,
      randomNonce: () => "n".repeat(22),
    }).issue();
    bobStore.close();
    const svc = createCollabService({
      dir: join(dir, "collab"),
      store,
      github: undefined,
      lookup: { signingKeysOf: async () => [key.publicSsh] },
      hostname: () => "box",
      now: () => 1_000_000,
      randomNonce: () => "n".repeat(22),
      push: (u) => pushes.push(u),
    });
    expect(await svc.status()).toEqual({ state: "unconfigured" });
    expect(await svc.previewInvite({ uri })).toMatchObject({ ok: true, login: "bob" });
  });

  it("reports a startup error as unconfigured and refuses to add contacts", async () => {
    const svc = createCollabService({
      dir: join(dir, "collab"),
      store,
      github: undefined,
      startupError: "db broke",
      hostname: () => "box",
      now: () => 1,
      randomNonce: () => "n".repeat(22),
      push: () => undefined,
    });
    expect(await svc.status()).toEqual({ state: "unconfigured", error: "db broke" });
    await expect(svc.acceptInvite({ uri: "x" })).rejects.toThrow("db broke");
  });

  it("keyPublished reflects a read-back, not the publish reply", async () => {
    const mine = fakeGithub();
    mine.publishResult = "already-published";
    const svc = build(mine);
    await svc.signIn();
    mine.token.resolve("tok");
    await svc.settled();
    expect(await svc.status()).toMatchObject({ state: "signed-in", keyPublished: false });
    expect(mine.keyCalls).toContainEqual({ login: "Alice", fresh: true });

    await svc.signOut();
    const ok = fakeGithub();
    const k = await loadOrCreateDeviceKey(join(dir, "collab"));
    ok.keys["alice"] = [k.publicSsh];
    const svc2 = await signedIn(ok);
    expect(await svc2.status()).toMatchObject({ keyPublished: true });
  });

  it("a confirmed publish stays published even when the read-back list is stale", async () => {
    const mine = fakeGithub();
    mine.publishResult = "published";
    mine.keys["alice"] = [];
    const svc = build(mine);
    await svc.signIn();
    mine.token.resolve("tok");
    await svc.settled();
    expect(await svc.status()).toMatchObject({ state: "signed-in", keyPublished: true });
    expect(mine.keyCalls).toEqual([]);
  });

  it("starts signed-out", async () => {
    expect(await build(fakeGithub()).status()).toEqual({ state: "signed-out" });
  });

  it("signs in: pushes in order, writes a 0600 token, publishes the key", async () => {
    const github = fakeGithub();
    const svc = build(github);
    const first = await svc.signIn();
    expect(first).toEqual({
      state: "signing-in",
      userCode: "ABCD-1234",
      verificationUri: "https://github.com/login/device",
    });
    expect(await svc.status()).toEqual(first);
    github.token.resolve("tok");
    await svc.settled();

    expect(states()).toEqual(["signing-in", "signed-in"]);
    const last = pushes.at(-1);
    expect(last).toMatchObject({
      state: "signed-in",
      login: "Alice",
      name: "Alice A",
      keyPublished: true,
    });
    const file = JSON.parse(await readFile(tokenPath(), "utf8"));
    expect(file).toEqual({
      token: "tok",
      login: "Alice",
      name: "Alice A",
      avatarUrl: "https://a/x.png",
      keyPublished: true,
    });
    // Windows has no POSIX permission bits.
    if (process.platform !== "win32") {
      expect((await stat(tokenPath())).mode & 0o777).toBe(0o600);
    }
    expect(github.published).toHaveLength(1);
    expect(github.published[0]?.title).toMatch(/^Jarvis box [0-9a-f]{8}$/);
    // Survives a restart.
    expect(await build(github).status()).toMatchObject({ state: "signed-in", login: "Alice" });
  });

  it("denied mid-flow gives signed-out with an error and no token file", async () => {
    const github = fakeGithub();
    const svc = build(github);
    await svc.signIn();
    github.token.reject(new GithubError("denied"));
    await svc.settled();
    expect(pushes.at(-1)).toMatchObject({ state: "signed-out", error: expect.any(String) });
    await expect(stat(tokenPath())).rejects.toThrow();
  });

  it("a failure after the token is written removes the token file", async () => {
    const github = fakeGithub();
    github.failMe = true;
    const svc = build(github);
    await svc.signIn();
    github.token.resolve("tok");
    await svc.settled();
    expect(pushes.at(-1)).toMatchObject({ state: "signed-out", error: expect.any(String) });
    await expect(stat(tokenPath())).rejects.toThrow();
  });

  it("cancel aborts the poll and writes nothing even if the token still arrives", async () => {
    const github = fakeGithub();
    const svc = build(github);
    await svc.signIn();
    await svc.cancelSignIn();
    expect(github.pollSignal?.aborted).toBe(true);
    expect(await svc.status()).toEqual({ state: "signed-out" });
    github.token.resolve("late");
    await svc.settled();
    await expect(stat(tokenPath())).rejects.toThrow();
    expect(github.published).toHaveLength(0);
    expect(pushes.at(-1)).toEqual({ state: "signed-out" });
  });

  it("stop() aborts an in-flight sign-in; nothing signs in or connects afterwards (Slice-1 I2)", async () => {
    const github = fakeGithub();
    let rendezvous = 0;
    const svc = createCollabService({
      dir: join(dir, "collab"),
      store,
      github,
      hostname: () => "box",
      now: () => 1_000_000,
      randomNonce: () => "n".repeat(22),
      push: (u) => pushes.push(u),
      network: { rendezvousUrl: "ws://fake/v1/mailbox" },
      peer: {
        createRendezvous: () => {
          rendezvous++;
          throw new Error("must not connect");
        },
      },
    });
    await svc.signIn();
    await svc.stop();
    expect(github.pollSignal?.aborted).toBe(true);
    github.token.resolve("late");
    await svc.settled();
    await new Promise((r) => setImmediate(r));
    await expect(stat(tokenPath())).rejects.toThrow();
    expect(github.published).toHaveLength(0);
    expect(await svc.signIn()).toEqual({ state: "signed-out" });
    await svc.start();
    expect(rendezvous).toBe(0);
  });

  it("signIn while signed in changes nothing", async () => {
    const github = fakeGithub();
    const svc = await signedIn(github);
    pushes.length = 0;
    expect(await svc.signIn()).toMatchObject({ state: "signed-in", login: "Alice" });
    expect(pushes).toEqual([]);
    expect(JSON.parse(await readFile(tokenPath(), "utf8")).token).toBe("tok");
  });

  it("sign-out during an in-flight attempt leaves nothing behind", async () => {
    const github = fakeGithub();
    const svc = build(github);
    await svc.signIn();
    await svc.signOut();
    github.token.resolve("late");
    await svc.settled();
    await expect(stat(tokenPath())).rejects.toThrow();
    expect(pushes.at(-1)).toEqual({ state: "signed-out" });
    expect(await svc.status()).toEqual({ state: "signed-out" });
  });

  it("a cancelled attempt resuming late cannot delete a newer attempt's token", async () => {
    const github = fakeGithub();
    github.meGate = deferred<void>();
    const gateA = github.meGate;
    const svc = build(github);
    await svc.signIn();
    github.token.resolve("A");
    await vi.waitFor(() => expect(github.meCalls).toBe(1));
    await svc.cancelSignIn();

    github.token = deferred<string>();
    github.meGate = undefined;
    await svc.signIn();
    github.token.resolve("B");
    await svc.settled();
    expect(JSON.parse(await readFile(tokenPath(), "utf8")).token).toBe("B");

    gateA.resolve();
    await new Promise((r) => setTimeout(r, 50));
    expect(JSON.parse(await readFile(tokenPath(), "utf8")).token).toBe("B");
    expect(await svc.status()).toMatchObject({ state: "signed-in" });
  });

  it("a cancel landing during the final profile write leaves no token and stays signed-out", async () => {
    const github = fakeGithub();
    const svc = build(github);
    github.onPublish = () => {
      setImmediate(() => void svc.cancelSignIn());
    };
    await svc.signIn();
    github.token.resolve("tok");
    await vi.waitFor(() => expect(pushes.at(-1)).toEqual({ state: "signed-out" }), 10_000);
    await vi.waitFor(() => expect(stat(tokenPath())).rejects.toThrow(), 10_000);
    // And it stays that way: nothing of the sign-in lands after the cancel.
    await new Promise((r) => setTimeout(r, 100));
    await expect(stat(tokenPath())).rejects.toThrow();
    expect(pushes.at(-1)).toEqual({ state: "signed-out" });
    expect(await svc.status()).toEqual({ state: "signed-out" });
  });

  it("cancel releases a second signIn waiting on a hung startDeviceFlow", async () => {
    const github = fakeGithub();
    github.startDeviceFlow = () => new Promise(() => undefined);
    const svc = build(github);
    void svc.signIn();
    await new Promise((r) => setTimeout(r, 10));
    const second = svc.signIn();
    await new Promise((r) => setTimeout(r, 10));
    await svc.cancelSignIn();
    expect(await second).toEqual({ state: "signed-out" });
  });

  it("concurrent signIn calls start one device flow", async () => {
    const github = fakeGithub();
    let starts = 0;
    const orig = github.startDeviceFlow;
    github.startDeviceFlow = async () => {
      starts++;
      return orig();
    };
    const svc = build(github);
    const [a, b] = await Promise.all([svc.signIn(), svc.signIn()]);
    expect(starts).toBe(1);
    expect(a).toEqual(b);
  });

  it("sign-out deletes the token but keeps the device key and contacts", async () => {
    const github = fakeGithub();
    const svc = await signedIn(github);
    store.upsertContact({
      login: "bob",
      displayLogin: "Bob",
      fp: "SHA256:x",
      mbox: "m",
      state: "active",
      roles: {},
      addedAt: 1,
    });
    await svc.signOut();
    await expect(stat(tokenPath())).rejects.toThrow();
    await expect(stat(join(dir, "collab", "device-key.pem"))).resolves.toBeTruthy();
    expect(store.contacts()).toHaveLength(1);
    expect(await svc.status()).toEqual({ state: "signed-out" });
  });

  it("creates an invite only when signed in", async () => {
    const github = fakeGithub();
    const out = build(github);
    await expect(out.createInvite({})).rejects.toThrow();
    const svc = await signedIn(github);
    const { uri, exp } = await svc.createInvite({ ttlDays: 1 });
    expect(uri.startsWith("jarvis://invite#")).toBe(true);
    expect(exp).toBe(1_000_000 + 86_400_000);
  });

  describe("accepting invites", () => {
    async function bobInvite(): Promise<{ uri: string; github: FakeGithub }> {
      const bobDir = join(dir, "bob");
      const key = await loadOrCreateDeviceKey(bobDir);
      const bobStore = createSqliteCollabStore(join(bobDir, "c.db"));
      const bob = createInviteService({
        key,
        store: bobStore,
        github: { signingKeysOf: async () => [] },
        self: () => ({ login: "Bob", name: "Bob B" }),
        now: () => 1_000_000,
        randomNonce: () => "n".repeat(22),
      });
      const uri = bob.issue();
      bobStore.close();
      const github = fakeGithub();
      github.keys["bob"] = [key.publicSsh];
      return { uri, github };
    }

    it("stores the contact as pending-outgoing, and a second accept is already-contact", async () => {
      const { uri, github } = await bobInvite();
      const svc = await signedIn(github);
      pushes.length = 0;
      const first = await svc.acceptInvite({ uri });
      expect(first).toMatchObject({
        ok: true,
        contact: { login: "bob", displayLogin: "Bob", state: "pending-outgoing" },
      });
      expect(store.contact("bob")?.state).toBe("pending-outgoing");
      expect(pushes.at(-1)).toMatchObject({ contacts: [{ login: "bob" }] });
      expect(await svc.acceptInvite({ uri })).toEqual({ ok: false, reason: "already-contact" });
      expect(store.contacts()).toHaveLength(1);
    });

    it("keeps the roles of a contact whose request we already hold", async () => {
      const { uri, github } = await bobInvite();
      const svc = await signedIn(github);
      store.upsertContact({
        login: "bob",
        displayLogin: "Bob",
        fp: "SHA256:old",
        mbox: "b".repeat(32),
        state: "pending-incoming",
        roles: { "github.com/acme/app": "agent-chat" },
        addedAt: 1,
      });
      const r = await svc.acceptInvite({ uri });
      expect(r.ok).toBe(true);
      expect(store.contact("bob")?.roles).toEqual({ "github.com/acme/app": "agent-chat" });
    });

    it("Check and accept re-read GitHub's keys fresh", async () => {
      const { uri, github } = await bobInvite();
      const svc = await signedIn(github);
      github.keyCalls.length = 0;
      await svc.previewInvite({ uri });
      await svc.acceptInvite({ uri });
      const bob = github.keyCalls.filter((c) => c.login === "Bob");
      expect(bob).toHaveLength(2);
      expect(bob.every((c) => c.fresh)).toBe(true);
    });

    it("previews without storing", async () => {
      const { uri, github } = await bobInvite();
      const svc = await signedIn(github);
      expect(await svc.previewInvite({ uri })).toMatchObject({ ok: true, login: "bob" });
      expect(store.contacts()).toHaveLength(0);
    });

    it("key lookups carry the OAuth token only once signed in", async () => {
      const { uri, github } = await bobInvite();
      const out = build(github);
      await out.previewInvite({ uri });
      expect(github.keyTokens).toEqual([undefined]);
      const svc = await signedIn(github);
      github.keyTokens.length = 0;
      await svc.previewInvite({ uri });
      expect(github.keyTokens).toEqual(["tok"]);
    });

    it("a 401 on a key lookup retries without the token and stops using it", async () => {
      const { uri, github } = await bobInvite();
      const svc = await signedIn(github);
      const inner = github.signingKeysOf.bind(github);
      github.signingKeysOf = async (login, opts) => {
        if (opts?.token) {
          github.keyTokens.push(opts.token);
          throw new GithubError("http", "GitHub keys lookup failed: HTTP 401");
        }
        return inner(login, opts);
      };
      github.keyTokens.length = 0;
      expect(await svc.previewInvite({ uri })).toMatchObject({ ok: true, login: "bob" });
      // One authenticated attempt, then the retry (and every later call) without.
      expect(github.keyTokens).toEqual(["tok", undefined]);
      github.keyTokens.length = 0;
      await svc.previewInvite({ uri });
      expect(github.keyTokens).toEqual([undefined]);
    });

    it("signed out: a valid invite is an error and leaves no pending contact", async () => {
      const { uri, github } = await bobInvite();
      const svc = build(github);
      await expect(svc.acceptInvite({ uri })).rejects.toThrow(/Sign in/);
      expect(store.contacts()).toEqual([]);
      expect(store.outbox()).toEqual([]);
    });

    it("an invite whose key GitHub does not list is refused and stores nothing", async () => {
      const { uri, github } = await bobInvite();
      github.keys["bob"] = [];
      const svc = await signedIn(github);
      expect(await svc.acceptInvite({ uri })).toEqual({ ok: false, reason: "unknown-key" });
      expect(store.contacts()).toEqual([]);
    });

    it("a blocked contact's invite is refused", async () => {
      const { uri, github } = await bobInvite();
      const svc = await signedIn(github);
      store.upsertContact({
        login: "bob",
        displayLogin: "Bob",
        fp: "SHA256:x",
        mbox: "m",
        state: "blocked",
        roles: {},
        addedAt: 1,
      });
      expect(await svc.acceptInvite({ uri })).toEqual({ ok: false, reason: "blocked" });
    });

    it("rejects malformed invites", async () => {
      const svc = build(fakeGithub());
      expect(await svc.acceptInvite({ uri: "nope" })).toEqual({ ok: false, reason: "malformed" });
    });
  });

  describe("contacts", () => {
    const bob = {
      login: "bob",
      displayLogin: "Bob",
      fp: "SHA256:x",
      mbox: "m",
      state: "active" as const,
      roles: {},
      addedAt: 1,
    };
    it("sets and clears roles, removes, blocks, pushing contacts each time", async () => {
      const svc = build(fakeGithub());
      store.upsertContact(bob);
      await svc.setRole({ login: "Bob", projectId: "p", role: "chat" });
      expect(store.contact("bob")?.roles).toEqual({ p: "chat" });
      await svc.setRole({ login: "bob", projectId: "p", role: null });
      expect(store.contact("bob")?.roles).toEqual({});
      await svc.block({ login: "bob" });
      expect(store.contact("bob")?.state).toBe("blocked");
      await svc.block({ login: "nobody" });
      expect(store.contact("nobody")).toBeUndefined();
      await svc.removeContact({ login: "bob" });
      expect(await svc.contacts()).toEqual([]);
      expect(states().every((s) => s === "contacts")).toBe(true);
      expect(pushes.length).toBeGreaterThanOrEqual(4);
    });
  });

  describe("rooms revocation", () => {
    const bob = {
      login: "bob",
      displayLogin: "Bob",
      fp: "SHA256:x",
      mbox: "m",
      state: "active" as const,
      roles: { p: "agent-chat" as const },
      addedAt: 1,
    };
    it("revokes on a drop below agent-chat, not on a keep or raise", async () => {
      const calls: [string, string | undefined][] = [];
      const svc = build(fakeGithub(), {
        revoke: async (login, key) => void calls.push([login, key]),
      });
      store.upsertContact(bob);
      await svc.setRole({ login: "bob", projectId: "p", role: "live-edit" });
      await svc.setRole({ login: "bob", projectId: "p", role: "agent-chat" });
      expect(calls).toEqual([]);
      await svc.setRole({ login: "bob", projectId: "p", role: "chat" });
      await svc.setRole({ login: "bob", projectId: "p", role: null });
      expect(calls).toEqual([
        ["bob", "p"],
        ["bob", "p"],
      ]);
    });

    it("unblock restores an active contact to active, with roles", async () => {
      const svc = build(fakeGithub());
      store.upsertContact({ ...bob, roles: { p: "chat" } });
      await svc.block({ login: "Bob" });
      expect(store.contact("bob")?.state).toBe("blocked");
      // A second block must not overwrite the recorded state.
      await svc.block({ login: "bob" });
      const before = pushes.length;
      await svc.unblock({ login: "BOB" });
      expect(store.contact("bob")?.state).toBe("active");
      expect(store.contact("bob")?.blockedFrom).toBeUndefined();
      expect(store.contact("bob")?.roles).toEqual({ p: "chat" });
      expect(pushes.length).toBeGreaterThan(before);
    });

    it("unblock removes a contact that was blocked while pending", async () => {
      const svc = build(fakeGithub());
      for (const state of ["pending-incoming", "pending-outgoing"] as const) {
        store.upsertContact({ ...bob, state });
        await svc.block({ login: "bob" });
        await svc.unblock({ login: "bob" });
        expect(store.contact("bob")).toBeUndefined();
        expect(await svc.requests()).toEqual([]);
        expect(await svc.contacts()).toEqual([]);
      }
    });

    it("unblock of a contact blocked before the state was recorded removes it", async () => {
      const svc = build(fakeGithub());
      store.upsertContact({ ...bob, state: "blocked" });
      await svc.unblock({ login: "bob" });
      expect(store.contact("bob")).toBeUndefined();
    });

    it("unblocking a non-blocked or unknown contact is a no-op", async () => {
      const svc = build(fakeGithub());
      store.upsertContact(bob);
      await svc.unblock({ login: "bob" });
      expect(store.contact("bob")?.state).toBe("active");
      await svc.unblock({ login: "nobody" });
      expect(store.contact("nobody")).toBeUndefined();
    });

    it("revokes everything on block and on remove", async () => {
      const calls: [string, string | undefined][] = [];
      const svc = build(fakeGithub(), {
        revoke: async (login, key) => void calls.push([login, key]),
      });
      store.upsertContact(bob);
      await svc.block({ login: "bob" });
      await svc.removeContact({ login: "bob" });
      expect(calls).toEqual([
        ["bob", undefined],
        ["bob", undefined],
      ]);
    });

    it("a revoke that throws or hangs does not hold back the block (Slice-1 I3)", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        const changed: string[] = [];
        let hang = true;
        const svc = build(
          fakeGithub(),
          {
            revoke: () =>
              hang ? new Promise<void>(() => undefined) : Promise.reject(new Error("boom")),
          },
          (login) => changed.push(login),
        );
        store.upsertContact(bob);
        pushes.length = 0;
        let done = false;
        const blocking = svc.block({ login: "bob" }).then(() => {
          done = true;
        });
        await vi.advanceTimersByTimeAsync(0);
        // Everything local already happened while the revoke hangs.
        expect(changed).toEqual(["bob"]);
        expect(pushes.some((p) => "contacts" in p)).toBe(true);
        expect(done).toBe(false);
        await vi.advanceTimersByTimeAsync(5_000);
        await blocking;
        expect(store.contact("bob")?.state).toBe("blocked");

        hang = false;
        store.upsertContact({ ...bob, login: "carol", displayLogin: "Carol", mbox: "c" });
        await expect(svc.removeContact({ login: "carol" })).resolves.toBeUndefined();
        expect(changed).toEqual(["bob", "carol"]);
        expect(store.contact("carol")).toBeUndefined();
      } finally {
        vi.useRealTimers();
      }
    });

    it("tells live co-editing about every role change, block and removal", async () => {
      const calls: [string, string | undefined][] = [];
      const svc = build(fakeGithub(), { revoke: async () => undefined }, (login, key) =>
        calls.push([login, key]),
      );
      store.upsertContact(bob);
      await svc.setRole({ login: "bob", projectId: "p", role: "live-edit" });
      await svc.setRole({ login: "bob", projectId: "p", role: "propose-edits" });
      await svc.block({ login: "bob" });
      await svc.removeContact({ login: "bob" });
      expect(calls).toEqual([
        ["bob", "p"],
        ["bob", "p"],
        ["bob", undefined],
        ["bob", undefined],
      ]);
    });

    it("a raise back to agent-chat cancels a queued room-denied for that contact and project only", async () => {
      const svc = build(fakeGithub(), { revoke: async () => undefined });
      store.upsertContact({ ...bob, roles: { p: "chat", q: "chat" } });
      store.upsertContact({ ...bob, login: "carol", displayLogin: "Carol", mbox: "c" });
      // Not signed in: nothing is sent, so the notices stay queued.
      svc.notifyRoomDenied("m", "p", "no-role");
      svc.notifyRoomDenied("m", "q", "no-role");
      svc.notifyRoomDenied("c", "p", "no-role");
      expect(store.outbox()).toHaveLength(3);
      await svc.setRole({ login: "bob", projectId: "p", role: "chat" });
      expect(store.outbox()).toHaveLength(3);
      await svc.setRole({ login: "bob", projectId: "p", role: "agent-chat" });
      const left = store.outbox().map((e) => [e.toMbox, JSON.parse(e.payload).project]);
      expect(left).toEqual([
        ["m", "q"],
        ["c", "p"],
      ]);
    });
  });

  it("ignores a corrupt token file", async () => {
    const svc = build(fakeGithub());
    const { writePrivateFileAtomic } = await import("@jarvis/platform");
    await writePrivateFileAtomic(tokenPath(), "{not json");
    expect(await svc.status()).toEqual({ state: "signed-out" });
  });
});

describe("collab service: Let people find me on GitHub", () => {
  it("adopts a wider grant for the same account and keeps its scopes on disk", async () => {
    const github = fakeGithub();
    const svc = await signedIn(github);
    expect(await svc.githubSession()).toEqual({ login: "Alice", token: "tok", scopes: [] });
    expect(
      await svc.adoptGrant({
        token: "tok2",
        scopes: ["gist", "read:user", "write:ssh_signing_key"],
      }),
    ).toBe(true);
    expect(await svc.githubSession()).toEqual({
      login: "Alice",
      token: "tok2",
      scopes: ["gist", "read:user", "write:ssh_signing_key"],
    });
    const onDisk = JSON.parse(await readFile(tokenPath(), "utf8")) as Record<string, unknown>;
    expect(onDisk).toMatchObject({
      token: "tok2",
      scopes: ["gist", "read:user", "write:ssh_signing_key"],
    });
  });

  it("refuses a grant from another GitHub account", async () => {
    const github = fakeGithub();
    const svc = await signedIn(github);
    github.me = async () => ({ login: "mallory", avatarUrl: "x" });
    expect(await svc.adoptGrant({ token: "evil", scopes: ["gist"] })).toBe(false);
    expect((await svc.githubSession())?.token).toBe("tok");
  });

  it("sign-out runs the cleanup with the token before deleting it", async () => {
    const github = fakeGithub();
    const seen: unknown[] = [];
    const svc = createCollabService({
      dir: join(dir, "collab"),
      store,
      github,
      hostname: () => "box",
      now: () => 1_000_000,
      randomNonce: () => "n".repeat(22),
      push: (u) => pushes.push(u),
      beforeSignOut: async (session) => {
        seen.push(session, existsSync(tokenPath()));
      },
    });
    await svc.signIn();
    github.token.resolve("tok");
    await svc.settled();
    await svc.signOut();
    expect(seen).toEqual([{ login: "Alice", token: "tok", scopes: [] }, true]);
    expect(existsSync(tokenPath())).toBe(false);
  });
});
