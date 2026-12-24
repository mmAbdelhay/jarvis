import { createVerify, generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { type PushEnvelope, createRs256Signer, openPush, sealPush } from "./push-seal.js";

const KEY = Buffer.from([...Array(32).keys()].map((i) => i + 1)).toString("base64");
const IV = Buffer.alloc(12, 9);
const ENV: PushEnvelope = {
  t: "Sara",
  b: "hello",
  id: "conv-1",
  d: { kind: "call", callId: "c1" },
  c: { id: "c1", video: false, accept: "acc", decline: "dec" },
};

describe("sealPush", () => {
  it("known-answer vector (generated with WebCrypto, not sealPush)", () => {
    const kat = JSON.parse(
      readFileSync(new URL("./fixtures/push-seal-kat.json", import.meta.url), "utf8"),
    );
    expect(sealPush(KEY, "message", kat.envelope, () => IV)).toEqual(kat.sealed);
    expect(openPush(KEY, kat.sealed)).toEqual(kat.envelope);
  });

  it("round-trips and binds the kind", () => {
    const s = sealPush(KEY, "call", ENV);
    expect(openPush(KEY, s)).toEqual(ENV);
    expect(openPush(KEY, { ...s, kind: "message" })).toBeUndefined();
    expect(openPush(Buffer.alloc(32, 1).toString("base64"), s)).toBeUndefined();
  });

  it("uses a fresh random iv per message", () => {
    const a = sealPush(KEY, "call", ENV);
    const b = sealPush(KEY, "call", ENV);
    expect(a.iv).not.toBe(b.iv);
    expect(Buffer.from(a.iv, "base64")).toHaveLength(12);
  });

  it("a 3000-char Arabic body seals under 4096 data bytes and still opens", () => {
    const s = sealPush(KEY, "message", { ...ENV, b: "م".repeat(3000) });
    expect(Buffer.byteLength(JSON.stringify(s))).toBeLessThanOrEqual(4096);
    const o = openPush(KEY, s)!;
    expect(o.b.endsWith("…")).toBe(true);
    expect(o.d).toEqual(ENV.d);
  });

  it("cuts by whole code points (no lone surrogate)", () => {
    const s = sealPush(KEY, "message", { ...ENV, b: "😀".repeat(3000) });
    const o = openPush(KEY, s)!;
    expect(o.b.endsWith("…")).toBe(true);
    expect([...o.b.slice(0, -1)].every((c) => c === "😀")).toBe(true);
  });

  it("cuts the title when the body alone cannot make it fit", () => {
    const s = sealPush(KEY, "message", { ...ENV, t: "ت".repeat(3000), b: "" });
    const o = openPush(KEY, s)!;
    expect(o.t.endsWith("…")).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(o))).toBeLessThanOrEqual(2_800);
  });

  it("rejects a malformed key and malformed sealed input without throwing from openPush", () => {
    expect(() => sealPush("short", "call", ENV)).toThrow();
    const s = sealPush(KEY, "call", ENV);
    expect(openPush(KEY, { ...s, ct: "AAAA" })).toBeUndefined();
    expect(openPush(KEY, { ...s, iv: "AAAA" })).toBeUndefined();
    expect(openPush("nope", s)).toBeUndefined();
  });

  it("the error from a bad key never carries the key", () => {
    try {
      sealPush("secret-not-a-key", "call", ENV);
    } catch (e) {
      expect(String(e)).not.toContain("secret-not-a-key");
    }
  });
});

describe("createRs256Signer", () => {
  it("verifies with the public key", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const sign = createRs256Signer(privateKey.export({ type: "pkcs8", format: "pem" }) as string);
    const sig = await sign("a.b");
    expect(sig).toMatch(/^[A-Za-z0-9_-]+$/);
    const v = createVerify("RSA-SHA256").update("a.b");
    expect(v.verify(publicKey, Buffer.from(sig, "base64url"))).toBe(true);
  });
});
