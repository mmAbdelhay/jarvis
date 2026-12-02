import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CARD_MAX_AGE_MS,
  cardSigningInput,
  formatCardFile,
  inviteSigningInput,
  parseCardFile,
} from "@jarvis/wire";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { signCard, verifyCard } from "./card.js";
import { type DeviceKey, loadOrCreateDeviceKey } from "./device-key.js";

const NOW = 1_800_000_000_000;
const RELAY = "wss://relay.example.com/v1/mailbox";

describe("discovery card", () => {
  const dirs: string[] = [];
  let alice: DeviceKey;
  let other: DeviceKey;
  beforeAll(async () => {
    for (let i = 0; i < 2; i++) dirs.push(await mkdtemp(join(tmpdir(), "jarvis-card-")));
    alice = await loadOrCreateDeviceKey(dirs[0] as string);
    other = await loadOrCreateDeviceKey(dirs[1] as string);
  });
  afterAll(async () => {
    for (const d of dirs) await rm(d, { recursive: true, force: true });
  });

  const make = (over: { login?: string; now?: number; relay?: string } = {}) =>
    signCard({
      key: alice,
      login: over.login ?? "Alice",
      relay: over.relay ?? RELAY,
      now: over.now ?? NOW,
    }).text;

  it("a good card verifies against the login's keys, in any case", () => {
    const text = make();
    const r = verifyCard(text, "alice", [other.publicSsh, alice.publicSsh], NOW + 1000);
    expect(r).toMatchObject({
      ok: true,
      card: { v: 1, login: "Alice", fp: alice.fp, mbox: alice.mbox, relay: RELAY, updatedAt: NOW },
      publicSsh: alice.publicSsh,
    });
    // The card stays readable on GitHub.
    expect(JSON.parse(text).card).toContain('"login":"Alice"');
  });

  it("a tampered card fails", () => {
    const text = make();
    const file = JSON.parse(text) as { card: string; sig: string };
    const forged = formatCardFile(
      file.card.replace(RELAY, "wss://evil.example.com/v1/mailbox"),
      file.sig,
    );
    expect(verifyCard(forged, "alice", [alice.publicSsh], NOW)).toEqual({
      ok: false,
      reason: "bad-signature",
    });
  });

  it("a card signed by a key the login does not list fails", () => {
    expect(verifyCard(make(), "alice", [other.publicSsh], NOW)).toEqual({
      ok: false,
      reason: "unknown-key",
    });
    expect(verifyCard(make(), "alice", [], NOW)).toMatchObject({ ok: false });
  });

  it("a card naming another login fails (a copied gist)", () => {
    expect(verifyCard(make({ login: "mallory" }), "alice", [alice.publicSsh], NOW)).toEqual({
      ok: false,
      reason: "wrong-login",
    });
  });

  it("a card older than 30 days, or far in the future, is stale", () => {
    const text = make();
    expect(verifyCard(text, "alice", [alice.publicSsh], NOW + CARD_MAX_AGE_MS)).toMatchObject({
      ok: true,
    });
    expect(verifyCard(text, "alice", [alice.publicSsh], NOW + CARD_MAX_AGE_MS + 1)).toEqual({
      ok: false,
      reason: "stale",
    });
    expect(verifyCard(text, "alice", [alice.publicSsh], NOW - 60 * 60_000)).toEqual({
      ok: false,
      reason: "stale",
    });
  });

  it("a card with a bad relay is malformed, even when signed", () => {
    expect(() => make({ relay: "https://relay.example.com/v1/mailbox" })).toThrow();
    for (const relay of [
      "https://relay.example.com/v1/mailbox",
      "wss://relay.example.com/other",
      "wss://u:p@relay.example.com/v1/mailbox",
    ]) {
      const card = JSON.stringify({
        v: 1,
        login: "Alice",
        fp: alice.fp,
        mbox: alice.mbox,
        relay,
        updatedAt: NOW,
      });
      const text = formatCardFile(card, alice.sign(cardSigningInput(card)));
      expect(verifyCard(text, "alice", [alice.publicSsh], NOW)).toEqual({
        ok: false,
        reason: "malformed",
      });
    }
  });

  it("an invite signature never passes as a card signature", () => {
    const card = JSON.parse(make()).card as string;
    const text = formatCardFile(card, alice.sign(inviteSigningInput(card)));
    expect(verifyCard(text, "alice", [alice.publicSsh], NOW)).toEqual({
      ok: false,
      reason: "bad-signature",
    });
  });

  it("rejects extra keys, oversized files and junk", () => {
    const file = JSON.parse(make()) as { card: string; sig: string };
    expect(parseCardFile(JSON.stringify({ ...file, extra: 1 }))).toBeUndefined();
    const card = JSON.parse(file.card) as Record<string, unknown>;
    expect(
      parseCardFile(
        JSON.stringify({ card: JSON.stringify({ ...card, name: "x" }), sig: file.sig }),
      ),
    ).toBeUndefined();
    expect(parseCardFile("x".repeat(5000))).toBeUndefined();
    expect(parseCardFile("not json")).toBeUndefined();
    expect(parseCardFile(42)).toBeUndefined();
  });
});
