import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type CollabStore,
  createSqliteCollabStore,
  type DeviceCode,
  type DeviceKey,
  GithubError,
  type GithubGrant,
  type GithubPerson,
  loadOrCreateDeviceKey,
  signCard,
} from "@jarvis/platform";
import { CARD_FILE } from "@jarvis/wire";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createDiscovery,
  type Discovery,
  type DiscoveryDeps,
  type DiscoveryEvent,
  type GithubPeople,
  LOOKUP_TTL_MS,
  REPUBLISH_MS,
} from "./collab-discovery.js";
import type { GithubSession, VerifiedCard } from "./collab-service.js";

const T0 = 1_800_000_000_000;
const RELAY = "wss://relay.example.com/v1/mailbox";
const DEVICE: DeviceCode = {
  userCode: "WXYZ-0000",
  verificationUri: "https://github.com/login/device",
  deviceCode: "dc",
  interval: 5,
  expiresIn: 900,
};

/** A small fake GitHub: people lists, public gists, signing keys, follow edges. */
class FakeGithub {
  followers = new Map<string, GithubPerson[]>();
  following = new Map<string, GithubPerson[]>();
  gists = new Map<string, { owner: string; files: Record<string, string> }>();
  keys = new Map<string, string[]>();
  calls: string[] = [];
  scopesAsked: string[] = [];
  grant: Promise<GithubGrant> = new Promise(() => undefined);
  /** Throws rate-limited after this many lookups (findGist). */
  limitAfter = Number.POSITIVE_INFINITY;
  inflight = 0;
  maxInflight = 0;
  nextId = 1;
  api = {
    startDeviceFlow: async (scope?: string) => {
      this.scopesAsked.push(scope ?? "");
      return DEVICE;
    },
    pollForGrant: async () => this.grant,
    people: async (login: string, which: "followers" | "following") => {
      this.calls.push(`${which}:${login}`);
      return (
        (which === "followers" ? this.followers : this.following).get(login.toLowerCase()) ?? []
      );
    },
    follows: async (a: string, b: string) => {
      this.calls.push(`follows:${a}>${b}`);
      return (this.following.get(a.toLowerCase()) ?? []).some(
        (p) => p.login.toLowerCase() === b.toLowerCase(),
      );
    },
    findGist: async (login: string, file: string) => {
      this.calls.push(`findGist:${login}`);
      this.inflight++;
      this.maxInflight = Math.max(this.maxInflight, this.inflight);
      await new Promise((r) => setTimeout(r, 1));
      this.inflight--;
      if (this.limitAfter-- <= 0) throw new GithubError("rate-limited", "limit", T0 + 3_600_000);
      for (const [id, g] of this.gists) {
        if (g.owner.toLowerCase() === login.toLowerCase() && file in g.files) return id;
      }
      return undefined;
    },
    gistFile: async (id: string, file: string) => {
      this.calls.push(`gistFile:${id}`);
      const g = this.gists.get(id);
      const content = g?.files[file];
      return g && content !== undefined ? { owner: g.owner, content } : undefined;
    },
    createGist: async (
      _token: string,
      g: { description: string; files: Record<string, string> },
    ) => {
      this.calls.push(`create:${g.description}`);
      const id = `g${this.nextId++}`;
      this.gists.set(id, { owner: "alice", files: g.files });
      return { id, url: `https://gist.github.com/alice/${id}` };
    },
    updateGist: async (_token: string, id: string, files: Record<string, string>) => {
      this.calls.push(`update:${id}`);
      const g = this.gists.get(id);
      if (!g) return "missing" as const;
      g.files = { ...g.files, ...files };
      return { url: `https://gist.github.com/alice/${id}` };
    },
    deleteGist: async (_token: string, id: string) => {
      this.calls.push(`delete:${id}`);
      return this.gists.delete(id) ? ("deleted" as const) : ("not-found" as const);
    },
    signingKeysOf: async (login: string, o?: { fresh?: boolean }) => {
      this.calls.push(`keys:${login}${o?.fresh ? ":fresh" : ""}`);
      return this.keys.get(login.toLowerCase()) ?? [];
    },
  };
}

describe("collab discovery", () => {
  let dir: string;
  let store: CollabStore;
  let gh: FakeGithub;
  let alice: DeviceKey;
  let bob: DeviceKey;
  let carol: DeviceKey;
  let clock: { t: number };
  let enabled: boolean;
  let session: GithubSession | undefined;
  let relay: string | undefined;
  let events: DiscoveryEvent[];
  let connected: VerifiedCard[];
  let adoptOk: boolean;
  let d: Discovery;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "discovery-"));
    alice = await loadOrCreateDeviceKey(join(dir, "a"));
    bob = await loadOrCreateDeviceKey(join(dir, "b"));
    carol = await loadOrCreateDeviceKey(join(dir, "c"));
    store = createSqliteCollabStore(":memory:");
    gh = new FakeGithub();
    clock = { t: T0 };
    enabled = false;
    session = { login: "Alice", token: "tok", scopes: ["read:user", "write:ssh_signing_key"] };
    relay = RELAY;
    events = [];
    connected = [];
    adoptOk = true;
    const deps: DiscoveryDeps = {
      github: gh.api,
      store,
      session: async () => session,
      adoptGrant: async (g) => {
        if (!adoptOk || !session) return false;
        session = { ...session, token: g.token, scopes: g.scopes };
        return true;
      },
      key: async () => alice,
      homeRelay: () => relay,
      enabled: () => enabled,
      selfLogin: () => session?.login,
      setEnabled: async (on) => {
        enabled = on;
        return true;
      },
      connect: async (card) => {
        connected.push(card);
        return {
          ok: true,
          contact: {
            login: card.login.toLowerCase(),
            displayLogin: card.login,
            fp: card.fp,
            mbox: card.mbox,
            relay: card.relay,
            state: "pending-outgoing",
            roles: {},
            addedAt: clock.t,
          },
        };
      },
      now: () => clock.t,
      push: (e) => events.push(e),
    };
    d = createDiscovery(deps);
  });
  afterEach(async () => {
    store.close();
    await rm(dir, { recursive: true, force: true });
  });

  const publishCard = (login: string, key: DeviceKey, at = clock.t) => {
    gh.keys.set(login.toLowerCase(), [key.publicSsh]);
    gh.gists.set(`card-${login}`, {
      owner: login,
      files: { [CARD_FILE]: signCard({ key, login, relay: RELAY, now: at }).text },
    });
  };
  const settled = async (): Promise<GithubPeople> => {
    for (let i = 0; i < 200; i++) {
      const last = [...events].reverse().find((e) => e.type === "people");
      if (
        last?.type === "people" &&
        (last.people.state === "ready" || last.people.state === "error")
      )
        return last.people;
      await new Promise((r) => setTimeout(r, 2));
    }
    throw new Error("lookup did not settle");
  };

  describe("publishing", () => {
    it("never asks for the gist scope unless the switch is turned on and Allow pressed", async () => {
      await d.reconcile();
      expect(gh.scopesAsked).toEqual([]);
      expect(d.status()).toMatchObject({ on: false, state: "off" });
      const s = await d.setDiscoverable(true);
      expect(s).toMatchObject({ on: true, state: "needs-permission" });
      expect(gh.scopesAsked).toEqual([]);
      expect(gh.calls).toEqual([]);

      const a = await d.allow();
      expect(a).toMatchObject({ state: "authorizing", userCode: "WXYZ-0000" });
      expect(gh.scopesAsked).toEqual(["read:user write:ssh_signing_key gist"]);
    });

    it("Allow → grant → publishes a signed card in a public gist", async () => {
      let give!: (g: GithubGrant) => void;
      gh.grant = new Promise((r) => {
        give = r;
      });
      await d.setDiscoverable(true);
      await d.allow();
      give({ token: "tok2", scopes: ["gist", "read:user", "write:ssh_signing_key"] });
      await new Promise((r) => setTimeout(r, 5));
      await d.reconcile();
      expect(d.status()).toMatchObject({
        state: "published",
        gistUrl: "https://gist.github.com/alice/g1",
        updatedAt: T0,
      });
      expect(gh.calls).toContain("create:Jarvis card");
      const file = gh.gists.get("g1")?.files[CARD_FILE] ?? "";
      expect(JSON.parse(JSON.parse(file).card)).toEqual({
        v: 1,
        login: "Alice",
        fp: alice.fp,
        mbox: alice.mbox,
        relay: RELAY,
        updatedAt: T0,
      });
    });

    it("a grant for another GitHub account changes nothing", async () => {
      gh.grant = Promise.resolve({ token: "x", scopes: ["gist"] });
      adoptOk = false;
      await d.setDiscoverable(true);
      await d.allow();
      await new Promise((r) => setTimeout(r, 5));
      expect(d.status()).toMatchObject({ state: "needs-permission", error: "wrong-account" });
      expect(gh.calls).toEqual([]);
    });

    it("updates on a relay change, re-signs weekly, and Update now forces it", async () => {
      session = { login: "Alice", token: "tok", scopes: ["gist"] };
      await d.setDiscoverable(true);
      expect(gh.calls).toEqual(["findGist:Alice", "create:Jarvis card"]);
      gh.calls = [];
      await d.reconcile();
      expect(gh.calls).toEqual([]);
      relay = "wss://other.example.com/v1/mailbox";
      await d.reconcile();
      expect(gh.calls).toEqual(["update:g1"]);
      gh.calls = [];
      clock.t += REPUBLISH_MS;
      await d.reconcile();
      expect(gh.calls).toEqual(["update:g1"]);
      gh.calls = [];
      await d.reconcile(true);
      expect(gh.calls).toEqual(["update:g1"]);
      expect(d.status()).toMatchObject({ state: "published", updatedAt: clock.t });
    });

    it("a gist deleted on GitHub is found again or recreated", async () => {
      session = { login: "Alice", token: "tok", scopes: ["gist"] };
      await d.setDiscoverable(true);
      gh.gists.clear();
      gh.calls = [];
      await d.reconcile(true);
      expect(gh.calls).toEqual(["update:g1", "findGist:Alice", "create:Jarvis card"]);
      expect(d.status()).toMatchObject({
        state: "published",
        gistUrl: "https://gist.github.com/alice/g2",
      });
    });

    it("already on at startup with no relay: the reconcile says so (not Publishing… forever)", async () => {
      session = { login: "Alice", token: "tok", scopes: ["gist"] };
      enabled = true;
      store.putGithubData({ key: "self:discoverable-for", value: "Alice", at: 0 });
      relay = undefined;
      expect(await d.reconcile()).toMatchObject({ on: true, state: "error", error: "no-relay" });
    });

    it("no home relay: nothing is published", async () => {
      session = { login: "Alice", token: "tok", scopes: ["gist"] };
      relay = undefined;
      expect(await d.setDiscoverable(true)).toMatchObject({ state: "error", error: "no-relay" });
      expect(gh.calls).toEqual([]);
    });

    it("switching off, or signing out, deletes the gist", async () => {
      session = { login: "Alice", token: "tok", scopes: ["gist"] };
      await d.setDiscoverable(true);
      expect(gh.gists.size).toBe(1);
      expect(await d.setDiscoverable(false)).toMatchObject({ on: false, state: "off" });
      expect(gh.gists.size).toBe(0);
      expect(gh.calls).toContain("delete:g1");

      await d.setDiscoverable(true);
      expect(gh.gists.size).toBe(1);
      await d.unpublish(session);
      expect(gh.gists.size).toBe(0);
      expect(store.githubData("self:gist")).toBeUndefined();
    });

    it("off without the gist scope: the card is kept and Allow removes it", async () => {
      session = { login: "Alice", token: "tok", scopes: ["gist"] };
      await d.setDiscoverable(true);
      expect(gh.gists.size).toBe(1);
      // A token without the gist scope (GitHub would answer 404, which proves nothing).
      session = { login: "Alice", token: "tok", scopes: ["read:user"] };
      expect(await d.setDiscoverable(false)).toMatchObject({
        on: false,
        state: "needs-permission",
        error: "remove-permission",
      });
      expect(gh.gists.size).toBe(1);
      expect(store.githubData("self:gist")).toBeDefined();
      expect(gh.calls.some((c) => c.startsWith("delete:"))).toBe(false);
      gh.grant = Promise.resolve({ token: "tok2", scopes: ["gist", "read:user"] });
      expect(await d.allow()).toMatchObject({ state: "authorizing" });
      await new Promise((r) => setTimeout(r, 5));
      await d.reconcile();
      expect(gh.gists.size).toBe(0);
      expect(store.githubData("self:gist")).toBeUndefined();
      expect(d.status()).toMatchObject({ on: false, state: "off" });
    });

    it("a 404 with the gist scope means gone: the record is dropped", async () => {
      session = { login: "Alice", token: "tok", scopes: ["gist"] };
      await d.setDiscoverable(true);
      gh.gists.clear();
      expect(await d.setDiscoverable(false)).toMatchObject({ state: "off" });
      expect(store.githubData("self:gist")).toBeUndefined();
    });

    it("another account signed in: the old card's record is kept and named", async () => {
      session = { login: "Alice", token: "tok", scopes: ["gist"] };
      await d.setDiscoverable(true);
      session = { login: "bob", token: "tb", scopes: ["gist"] };
      expect(await d.reconcile()).toMatchObject({
        on: false,
        state: "error",
        error: "other-account",
        cardLogin: "Alice",
      });
      expect(store.githubData("self:gist")).toBeDefined();
      expect(gh.calls.some((c) => c.startsWith("delete:"))).toBe(false);
    });

    it("the switch belongs to the account that turned it on", async () => {
      session = { login: "Alice", token: "tok", scopes: ["gist"] };
      await d.setDiscoverable(true);
      expect(d.active()).toBe(true);
      session = { login: "bob", token: "tb", scopes: ["gist"] };
      expect(d.active()).toBe(false);
      expect(d.status().on).toBe(false);
    });

    it("sign-out turns the switch off and deletes the card", async () => {
      session = { login: "Alice", token: "tok", scopes: ["gist"] };
      await d.setDiscoverable(true);
      await d.unpublish(session);
      expect(enabled).toBe(false);
      expect(store.githubData("self:discoverable-for")).toBeUndefined();
      expect(gh.gists.size).toBe(0);
      expect(d.active()).toBe(false);
    });

    it("a ws:// home relay is not published (loopback aside)", async () => {
      session = { login: "Alice", token: "tok", scopes: ["gist"] };
      relay = "ws://100.101.102.103:8787/v1/mailbox";
      expect(await d.setDiscoverable(true)).toMatchObject({
        state: "error",
        error: "insecure-relay",
      });
      expect(gh.calls).toEqual([]);
      relay = "ws://127.0.0.1:9/v1/mailbox";
      expect(await d.reconcile()).toMatchObject({ state: "published" });
    });

    it("a rate limit while publishing is an error, not a crash", async () => {
      session = { login: "Alice", token: "tok", scopes: ["gist"] };
      gh.limitAfter = 0;
      expect(await d.setDiscoverable(true)).toMatchObject({
        state: "error",
        error: "rate-limited",
      });
    });
  });

  describe("lookup", () => {
    beforeEach(() => {
      gh.followers.set("alice", [{ login: "bob" }, { login: "carol" }, { login: "dave" }]);
      gh.following.set("alice", [{ login: "bob" }, { login: "erin" }, { login: "Alice" }]);
      publishCard("bob", bob);
      publishCard("carol", carol);
    });

    it("finds who is on Jarvis, with follow direction and contact state", async () => {
      store.upsertContact({
        login: "carol",
        displayLogin: "carol",
        fp: carol.fp,
        mbox: carol.mbox,
        state: "active",
        roles: {},
        addedAt: 1,
      });
      const first = await d.people();
      expect(["loading", "checking", "idle"]).toContain(first.state);
      const done = await settled();
      expect(done).toMatchObject({ state: "ready", followers: 3, following: 3, total: 4 });
      const by = Object.fromEntries(done.people.map((p) => [p.login, p]));
      expect(Object.keys(by).sort()).toEqual(["bob", "carol", "dave", "erin"]);
      expect(by["bob"]).toMatchObject({ follower: true, following: true, jarvis: "yes" });
      expect(by["carol"]).toMatchObject({ jarvis: "yes", contact: "active" });
      expect(by["dave"]).toMatchObject({ follower: true, following: false, jarvis: "no" });
      expect(by["erin"]).toMatchObject({ follower: false, following: true, jarvis: "no" });
    });

    it("rejects a card that does not verify (wrong key, stale, someone else's)", async () => {
      gh.keys.set("bob", [carol.publicSsh]);
      publishCard("carol", carol, T0 - 31 * 86_400_000);
      gh.gists.set("dave-copy", {
        owner: "dave",
        files: { [CARD_FILE]: signCard({ key: bob, login: "bob", relay: RELAY, now: T0 }).text },
      });
      gh.keys.set("dave", [bob.publicSsh]);
      await d.people();
      const done = await settled();
      expect(done.people.filter((p) => p.jarvis === "yes")).toEqual([]);
    });

    it("caches lists and cards for 24 hours", async () => {
      await d.people();
      await settled();
      const n = gh.calls.length;
      events = [];
      const again = await d.people();
      expect(gh.calls.length).toBe(n);
      expect(again.people.filter((p) => p.jarvis === "yes")).toHaveLength(2);
      clock.t += LOOKUP_TTL_MS;
      await d.people();
      await settled();
      expect(gh.calls.length).toBeGreaterThan(n);
    });

    it("runs at most 4 checks at once", async () => {
      gh.followers.set(
        "alice",
        Array.from({ length: 30 }, (_, i) => ({ login: `u${i}` })),
      );
      await d.people();
      await settled();
      expect(gh.maxInflight).toBeLessThanOrEqual(4);
      expect(gh.maxInflight).toBeGreaterThan(1);
    });

    it("stops gracefully at the rate limit and keeps what it found", async () => {
      gh.limitAfter = 2;
      await d.people();
      const done = await settled();
      expect(done).toMatchObject({
        state: "ready",
        error: "rate-limited",
        rateLimitedUntil: T0 + 3_600_000,
      });
      expect(done.people.some((p) => p.jarvis === "unknown")).toBe(true);
      expect(gh.calls.filter((c) => c.startsWith("findGist")).length).toBeLessThanOrEqual(2 + 4);
    });

    it("Connect re-verifies the card, then sends the request", async () => {
      await d.people();
      await settled();
      expect(await d.connect("bob")).toMatchObject({ ok: true });
      expect(connected).toEqual([{ login: "bob", fp: bob.fp, mbox: bob.mbox, relay: RELAY }]);
      // Connect re-reads the keys fresh from GitHub, never from a cache.
      expect(gh.calls).toContain("keys:bob:fresh");
      // Bob took his card down since the list was drawn.
      gh.gists.delete("card-bob");
      expect(await d.connect("bob")).toEqual({ ok: false, reason: "not-on-jarvis" });
      expect(connected).toHaveLength(1);
    });

    it("a run stopped by the rate limit resumes once it has refilled", async () => {
      gh.limitAfter = 1;
      await d.people();
      const first = await settled();
      expect(first.error).toBe("rate-limited");
      gh.limitAfter = Number.POSITIVE_INFINITY;
      events = [];
      await d.people();
      expect(events.some((e) => e.type === "people" && e.people.state === "checking")).toBe(false);
      clock.t = T0 + 3_600_000;
      await d.people();
      const done = await settled();
      expect(done.people.some((p) => p.jarvis === "unknown")).toBe(false);
      expect(done.error).toBeUndefined();
    });

    it("signed out: nothing is looked up", async () => {
      session = undefined;
      expect(await d.people()).toMatchObject({ state: "signed-out", people: [] });
      expect(gh.calls).toEqual([]);
    });
  });

  describe("related (who may send a card request)", () => {
    it("a follower or someone we follow; cached; others are not", async () => {
      gh.following.set("bob", [{ login: "Alice" }]);
      gh.following.set("alice", [{ login: "carol" }]);
      expect(await d.related("bob")).toBe(true);
      expect(await d.related("carol")).toBe(true);
      expect(await d.related("mallory")).toBe(false);
      const n = gh.calls.length;
      expect(await d.related("bob")).toBe(true);
      expect(await d.related("mallory")).toBe(false);
      expect(gh.calls.length).toBe(n);
    });

    it("answers from the cached lists without a call", async () => {
      gh.followers.set("alice", [{ login: "bob" }]);
      await d.people();
      await settled();
      gh.calls = [];
      expect(await d.related("BOB")).toBe(true);
      expect(gh.calls).toEqual([]);
    });

    it("relatedCached answers from cache only, never calling GitHub", async () => {
      gh.followers.set("alice", [{ login: "bob" }]);
      gh.following.set("carol", [{ login: "Alice" }]);
      expect(d.relatedCached("carol")).toBeUndefined();
      expect(await d.related("carol")).toBe(true);
      expect(d.relatedCached("carol")).toBe(true);
      await d.people();
      await settled();
      gh.calls = [];
      expect(d.relatedCached("bob")).toBe(true);
      expect(d.relatedCached("mallory")).toBeUndefined();
      expect(gh.calls).toEqual([]);
    });

    it("signed out, or GitHub failing: no", async () => {
      gh.api.follows = async () => {
        throw new GithubError("unreachable");
      };
      expect(await d.related("bob")).toBe(false);
      session = undefined;
      expect(await d.related("bob")).toBe(false);
    });
  });
});

describe("collab discovery: retries", () => {
  it("a failed publish is not retried on every status push, only after 5 minutes or Update now", async () => {
    const dir = await mkdtemp(join(tmpdir(), "discovery-retry-"));
    const key = await loadOrCreateDeviceKey(dir);
    const store = createSqliteCollabStore(":memory:");
    store.putGithubData({ key: "self:discoverable-for", value: "Alice", at: 0 });
    const clock = { t: T0 };
    let creates = 0;
    const d = createDiscovery({
      github: {
        findGist: async () => undefined,
        createGist: async () => {
          creates++;
          throw new GithubError("unreachable", "down");
        },
      } as unknown as DiscoveryDeps["github"],
      store,
      session: async () => ({ login: "Alice", token: "t", scopes: ["gist"] }),
      adoptGrant: async () => true,
      key: async () => key,
      homeRelay: () => RELAY,
      enabled: () => true,
      selfLogin: () => "Alice",
      setEnabled: async () => true,
      connect: async () => ({ ok: false, reason: "signed-out" }),
      now: () => clock.t,
      push: () => undefined,
    });
    expect(await d.reconcile()).toMatchObject({ state: "error", error: "github" });
    await d.reconcile();
    await d.reconcile();
    expect(creates).toBe(1);
    await d.reconcile(true);
    expect(creates).toBe(2);
    clock.t += 5 * 60_000;
    await d.reconcile();
    expect(creates).toBe(3);
    store.close();
    await rm(dir, { recursive: true, force: true });
  });
});
