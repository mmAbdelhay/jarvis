import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  encodeInvitePayload,
  formatInviteUri,
  type InvitePayload,
  inviteSigningInput,
} from "@jarvis/wire";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type DeviceKey, loadOrCreateDeviceKey } from "./device-key.js";
import { GithubError } from "./github.js";
import { createInviteService } from "./invites.js";
import { type CollabStore, createSqliteCollabStore } from "./store.js";

const DAY = 86_400_000;
const NOW = 1_800_000_000_000;

describe("invite service", () => {
  let dirs: string[];
  let store: CollabStore;
  let a: DeviceKey;
  let b: DeviceKey;
  let c: DeviceKey;
  let keys: string[] | Error;
  let selfA: { login: string; name?: string } | undefined;
  let selfB: { login: string; name?: string } | undefined;
  const mk = async () => {
    const d = await mkdtemp(join(tmpdir(), "jarvis-invites-"));
    dirs.push(d);
    return d;
  };
  let relayUrl: string | undefined;
  const svc = (key: DeviceKey, self: () => typeof selfA) =>
    createInviteService({
      key,
      store,
      self,
      homeRelayUrl: () => relayUrl,
      now: () => NOW,
      randomNonce: () => "AAAAAAAAAAAAAAAAAAAAAA",
      github: {
        signingKeysOf: async () => {
          if (keys instanceof Error) throw keys;
          return keys;
        },
      },
    });
  const payload = (over: Partial<InvitePayload> = {}): InvitePayload => ({
    v: 1,
    login: "GaBer",
    fp: b.fp,
    mbox: b.mbox,
    nonce: "BBBBBBBBBBBBBBBBBBBBBB",
    exp: NOW + DAY,
    ...over,
  });
  const signed = (p: InvitePayload, signer: DeviceKey) => {
    const b64 = encodeInvitePayload(p);
    return formatInviteUri(b64, signer.sign(inviteSigningInput(b64)));
  };

  beforeEach(async () => {
    dirs = [];
    store = createSqliteCollabStore(join(await mk(), "c.db"));
    a = await loadOrCreateDeviceKey(await mk());
    b = await loadOrCreateDeviceKey(await mk());
    c = await loadOrCreateDeviceKey(await mk());
    relayUrl = undefined;
    keys = [b.publicSsh];
    selfA = { login: "Alice" };
    selfB = { login: "GaBer", name: "Gaber G" };
  });
  afterEach(async () => {
    store.close();
    for (const d of dirs) await rm(d, { recursive: true, force: true });
  });

  it("issue records the nonce and round-trips through preview", async () => {
    const uri = svc(b, () => selfB).issue();
    const issued = store.issuedInvite("AAAAAAAAAAAAAAAAAAAAAA");
    expect(issued).toEqual({ nonce: "AAAAAAAAAAAAAAAAAAAAAA", exp: NOW + 7 * DAY, createdAt: NOW });
    const r = await svc(a, () => selfA).preview(uri);
    expect(r).toEqual({
      ok: true,
      login: "gaber",
      displayLogin: "GaBer",
      name: "Gaber G",
      fp: b.fp,
      mbox: b.mbox,
      nonce: "AAAAAAAAAAAAAAAAAAAAAA",
      exp: NOW + 7 * DAY,
    });
  });

  it("issue carries our home relay when valid; preview returns it; omitted otherwise", async () => {
    relayUrl = "wss://r.example.com/v1/mailbox";
    const withRelay = await svc(a, () => selfA).preview(svc(b, () => selfB).issue());
    expect(withRelay).toMatchObject({ ok: true, relay: "wss://r.example.com/v1/mailbox" });
    relayUrl = "https://not-a-relay.example.com";
    const bad = await svc(a, () => selfA).preview(svc(b, () => selfB).issue());
    expect(bad.ok && "relay" in bad).toBe(false);
    relayUrl = undefined;
    const none = await svc(a, () => selfA).preview(svc(b, () => selfB).issue());
    expect(none.ok && "relay" in none).toBe(false);
  });

  it("an invite with a malformed relay is malformed", async () => {
    const r = await svc(a, () => selfA).preview(
      signed(payload({ relay: "ws://x.example.com/wrong" }), b),
    );
    expect(r).toEqual({ ok: false, reason: "malformed" });
  });

  it("issue throws when signed out or ttl > 30 days", () => {
    expect(() => svc(b, () => undefined).issue()).toThrow();
    expect(() => svc(b, () => selfB).issue(31 * DAY)).toThrow();
    expect(() => svc(b, () => selfB).issue(30 * DAY)).not.toThrow();
  });

  it("malformed", async () => {
    expect(await svc(a, () => selfA).preview("nope")).toEqual({ ok: false, reason: "malformed" });
  });

  it("expired and too-long", async () => {
    const s = svc(a, () => selfA);
    expect(await s.preview(signed(payload({ exp: NOW }), b))).toEqual({
      ok: false,
      reason: "expired",
    });
    expect(await s.preview(signed(payload({ exp: NOW + 31 * DAY }), b))).toEqual({
      ok: false,
      reason: "too-long",
    });
  });

  it("self, case-insensitive", async () => {
    const r = await svc(a, () => ({ login: "GABER" })).preview(
      signed(payload({ login: "gaber" }), b),
    );
    expect(r).toEqual({ ok: false, reason: "self" });
  });

  it("already-contact and blocked", async () => {
    const base = {
      login: "gaber",
      displayLogin: "GaBer",
      fp: b.fp,
      mbox: b.mbox,
      roles: {},
      addedAt: 1,
    };
    const uri = signed(payload(), b);
    store.upsertContact({ ...base, state: "active" });
    expect(await svc(a, () => selfA).preview(uri)).toEqual({
      ok: false,
      reason: "already-contact",
    });
    store.upsertContact({ ...base, state: "blocked" });
    expect(await svc(a, () => selfA).preview(uri)).toEqual({ ok: false, reason: "blocked" });
  });

  it("unknown-key when GitHub lists no matching key (incl. junk keys)", async () => {
    keys = [c.publicSsh, "ssh-rsa AAAAB3Nza junk", "garbage"];
    expect(await svc(a, () => selfA).preview(signed(payload(), b))).toEqual({
      ok: false,
      reason: "unknown-key",
    });
  });

  it("bad-signature when another key signs a payload carrying B's fp", async () => {
    keys = [b.publicSsh];
    expect(await svc(a, () => selfA).preview(signed(payload(), c))).toEqual({
      ok: false,
      reason: "bad-signature",
    });
  });

  it("bad-signature when mbox does not match the key", async () => {
    const uri = signed(payload({ mbox: c.mbox }), b);
    expect(await svc(a, () => selfA).preview(uri)).toEqual({ ok: false, reason: "bad-signature" });
  });

  it("ok when only a non-first key of several matches", async () => {
    keys = [c.publicSsh, "ssh-rsa AAAAB3Nza junk", b.publicSsh];
    expect((await svc(a, () => selfA).preview(signed(payload(), b))).ok).toBe(true);
  });

  it("issue throws and records nothing when the URI would not parse", () => {
    expect(() => svc(b, () => ({ login: "not a login!" })).issue()).toThrow();
    expect(store.issuedInvite("AAAAAAAAAAAAAAAAAAAAAA")).toBeUndefined();
  });

  it("bad-signature when payload bytes are altered after signing", async () => {
    const good = signed(payload(), b);
    const sig = good.split(".").pop() as string;
    const forged = formatInviteUri(encodeInvitePayload(payload({ login: "evil" })), sig);
    expect(await svc(a, () => selfA).preview(forged)).toEqual({
      ok: false,
      reason: "bad-signature",
    });
  });

  it("github-unreachable for GithubError and any other error", async () => {
    keys = new GithubError("unreachable");
    expect(await svc(a, () => selfA).preview(signed(payload(), b))).toEqual({
      ok: false,
      reason: "github-unreachable",
    });
    keys = new Error("boom");
    expect(await svc(a, () => selfA).preview(signed(payload(), b))).toEqual({
      ok: false,
      reason: "github-unreachable",
    });
  });

  it("malformed (not bad-signature) when the link is cut short", async () => {
    const cut = signed(payload(), b).slice(0, -5);
    expect(await svc(a, () => selfA).preview(cut)).toEqual({ ok: false, reason: "malformed" });
  });

  it("passes fresh through to the key lookup only when asked", async () => {
    const seen: unknown[] = [];
    const s = createInviteService({
      key: a,
      store,
      self: () => selfA,
      now: () => NOW,
      randomNonce: () => "AAAAAAAAAAAAAAAAAAAAAA",
      github: {
        signingKeysOf: async (_l, o) => {
          seen.push(o);
          return keys as string[];
        },
      },
    });
    const uri = signed(payload(), b);
    await s.preview(uri);
    await s.preview(uri, { fresh: true });
    expect(seen).toEqual([undefined, { fresh: true }]);
  });

  it("skips self check when signed out", async () => {
    const r = await svc(a, () => undefined).preview(signed(payload(), b));
    expect(r.ok).toBe(true);
  });
});
