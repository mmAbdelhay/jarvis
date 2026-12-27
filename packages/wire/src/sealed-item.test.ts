import { describe, expect, it } from "vitest";
import { b64urlToBytes, bytesToB64url } from "./b64url.js";
import {
  MAX_SEALED_PLAINTEXT_BYTES,
  openItem,
  type SealContext,
  type SealDeps,
  sealItem,
} from "./index.js";

// Not a cipher anyone should use. It only has to be as unforgiving as the real
// one: a different key, nonce, additional data or ciphertext must fail.
function mix(parts: Uint8Array[]): Uint8Array {
  const tag = new Uint8Array(16);
  for (let lane = 0; lane < 4; lane++) {
    let h = 0x811c9dc5 ^ lane;
    for (const part of parts) {
      h = Math.imul(h ^ part.length, 0x01000193);
      for (const byte of part) h = Math.imul(h ^ byte, 0x01000193);
    }
    new DataView(tag.buffer).setUint32(lane * 4, h >>> 0);
  }
  return tag;
}
function xor(key: Uint8Array, nonce: Uint8Array, data: Uint8Array): Uint8Array {
  return data.map((b, i) => b ^ (key[i % key.length] ?? 0) ^ (nonce[i % nonce.length] ?? 0));
}
function fakeDeps(): SealDeps {
  let calls = 0;
  return {
    randomBytes: (n) => new Uint8Array(n).fill(++calls),
    encrypt: (key, nonce, aad, plain) => {
      const body = xor(key, nonce, plain);
      const out = new Uint8Array(body.length + 16);
      out.set(body);
      out.set(mix([key, nonce, aad, plain]), body.length);
      return out;
    },
    decrypt: (key, nonce, aad, sealed) => {
      const plain = xor(key, nonce, sealed.slice(0, -16));
      const tag = mix([key, nonce, aad, plain]);
      if (!sealed.slice(-16).every((b, i) => b === tag[i])) throw new Error("bad tag");
      return plain;
    },
  };
}

const key = new Uint8Array(32).fill(7);
const context: SealContext = { purpose: "event", device: "phone-1", project: "demo", seq: 4 };
const plain = new TextEncoder().encode("buy milk");

const flip = (text: string): string => {
  const bytes = b64urlToBytes(text) as Uint8Array;
  bytes[0] = (bytes[0] ?? 0) ^ 1;
  return bytesToB64url(bytes);
};

describe("sealed items", () => {
  it("opens what it sealed, after a trip through JSON", () => {
    const deps = fakeDeps();
    const sealed = sealItem(deps, key, context, plain);
    expect(sealed.v).toBe(1);
    expect(b64urlToBytes(sealed.n)).toHaveLength(24);
    expect(JSON.stringify(sealed)).not.toContain("milk");
    expect(openItem(deps, key, context, JSON.parse(JSON.stringify(sealed)))).toEqual({
      ok: true,
      plaintext: plain,
    });
  });

  it("seals without a project and with empty content", () => {
    const deps = fakeDeps();
    const bare: SealContext = { purpose: "cache", device: "phone-1", seq: 0 };
    const sealed = sealItem(deps, key, bare, new Uint8Array());
    expect(openItem(deps, key, bare, sealed)).toEqual({ ok: true, plaintext: new Uint8Array() });
  });

  it("uses a fresh nonce for each item", () => {
    const deps = fakeDeps();
    expect(sealItem(deps, key, context, plain).n).not.toBe(sealItem(deps, key, context, plain).n);
  });

  it.each<[string, SealContext]>([
    ["purpose", { ...context, purpose: "cache" }],
    ["device", { ...context, device: "phone-2" }],
    ["project", { ...context, project: "other" }],
    ["missing project", { purpose: "event", device: "phone-1", seq: 4 }],
    ["sequence", { ...context, seq: 5 }],
  ])("does not open with a different %s", (_name, other) => {
    const deps = fakeDeps();
    const sealed = sealItem(deps, key, context, plain);
    expect(openItem(deps, key, other, sealed)).toEqual({ ok: false, reason: "cannot-open" });
  });

  it("binds fields so that no two contexts share additional data", () => {
    const seen: string[] = [];
    const base = fakeDeps();
    const deps: SealDeps = {
      ...base,
      encrypt: (k, n, aad, p) => {
        seen.push(new TextDecoder().decode(aad));
        return base.encrypt(k, n, aad, p);
      },
    };
    const contexts: SealContext[] = [
      { purpose: "a|b", device: "c", seq: 1 },
      { purpose: "a", device: "b|c", seq: 1 },
      { purpose: 'a","b', device: "c", seq: 1 },
      { purpose: "a", device: 'b","c', seq: 1 },
      { purpose: "a", device: "b", project: "null", seq: 1 },
      { purpose: "a", device: "b", seq: 1 },
      { purpose: "a", device: "b", project: "\ud800", seq: 1 },
      { purpose: "a", device: "b", project: "\ud801", seq: 1 },
    ];
    for (const c of contexts) sealItem(deps, key, c, plain);
    expect(new Set(seen).size).toBe(contexts.length);
    expect(seen[0]).toContain("jarvis-sealed");
  });

  it("does not open with another key or a tampered envelope", () => {
    const deps = fakeDeps();
    const sealed = sealItem(deps, key, context, plain);
    const fail = { ok: false, reason: "cannot-open" };
    expect(openItem(deps, new Uint8Array(32).fill(8), context, sealed)).toEqual(fail);
    expect(openItem(deps, new Uint8Array(31), context, sealed)).toEqual(fail);
    expect(openItem(deps, key, context, { ...sealed, c: flip(sealed.c) })).toEqual(fail);
    expect(openItem(deps, key, context, { ...sealed, n: flip(sealed.n) })).toEqual(fail);
    expect(openItem(deps, key, { ...context, seq: -1 }, sealed)).toEqual(fail);
  });

  it("tells a newer format apart from rubbish", () => {
    const deps = fakeDeps();
    const sealed = sealItem(deps, key, context, plain);
    expect(openItem(deps, key, context, { ...sealed, v: 2 })).toEqual({
      ok: false,
      reason: "unsupported-version",
    });
  });

  it("answers malformed for hostile input without throwing", () => {
    const deps = fakeDeps();
    const sealed = sealItem(deps, key, context, plain);
    const tooLong = "A".repeat(Math.ceil(((MAX_SEALED_PLAINTEXT_BYTES + 16) * 4) / 3) + 1);
    const thrower = Object.defineProperty({}, "v", {
      get: () => {
        throw new Error("boom");
      },
    });
    for (const bad of [
      undefined,
      null,
      "text",
      3,
      [],
      {},
      thrower,
      { ...sealed, v: "1" },
      { ...sealed, v: 0 },
      { ...sealed, v: 1.5 },
      { ...sealed, n: 5 },
      { ...sealed, n: "AAAA" },
      { ...sealed, c: "AAAA" },
      { ...sealed, c: "!!!!" },
      { ...sealed, c: tooLong },
    ]) {
      expect(openItem(deps, key, context, bad)).toEqual({ ok: false, reason: "malformed" });
    }
  });

  it("refuses to seal with a bad key, context, size or random source", () => {
    const deps = fakeDeps();
    expect(() => sealItem(deps, new Uint8Array(16), context, plain)).toThrow("sealing key");
    for (const bad of [
      { ...context, purpose: "" },
      { ...context, device: "" },
      { ...context, project: "" },
      { ...context, seq: -1 },
      { ...context, seq: 1.5 },
    ]) {
      expect(() => sealItem(deps, key, bad, plain)).toThrow("sealing context");
    }
    const big = new Uint8Array(MAX_SEALED_PLAINTEXT_BYTES + 1);
    expect(() => sealItem(deps, key, context, big)).toThrow("too large");
    const short = { ...deps, randomBytes: () => new Uint8Array(12) };
    expect(() => sealItem(short, key, context, plain)).toThrow("nonce");
  });

  it("does not repeat a cipher's own error text", () => {
    const deps: SealDeps = {
      ...fakeDeps(),
      encrypt: () => {
        throw new Error("secret-material");
      },
    };
    expect(() => sealItem(deps, key, context, plain)).toThrow(/^sealing failed$/);
  });
});
