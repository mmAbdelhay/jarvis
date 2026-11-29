import { describe, expect, it } from "vitest";
import {
  encodeEnvelopeBody,
  envelopeSigningInput,
  formatEnvelope,
  parseEnvelope,
  type SignalEnvelope,
} from "./collab-signal.js";

const SIG = "A".repeat(86);
const env: SignalEnvelope = {
  v: 1,
  kind: "offer",
  from: {
    login: "octo-cat",
    fp: `SHA256:${"a".repeat(43)}`,
    mbox: "0123456789abcdef0123456789abcdef",
  },
  to: "fedcba9876543210fedcba9876543210",
  id: "abcdefghijklmnopqrstuv",
  ts: 1_700_000_000_000,
  body: { sdp: "v=0\r\n", n: [1, 2] },
};

function enc(o: unknown): string {
  const b64 = encodeEnvelopeBody(o as SignalEnvelope);
  return formatEnvelope(b64, SIG);
}

describe("collab-signal", () => {
  it("signing input has the domain prefix", () => {
    expect(envelopeSigningInput("x")).toBe("jarvis-signal-v1\nx");
  });

  it("round-trips", () => {
    const b64 = encodeEnvelopeBody(env);
    const parsed = parseEnvelope(formatEnvelope(b64, SIG));
    expect(parsed).toEqual({ env, b64, sig: SIG });
  });

  it("accepts every kind", () => {
    for (const kind of ["offer", "answer", "ice", "bye"] as const)
      expect(parseEnvelope(enc({ ...env, kind }))?.env.kind).toBe(kind);
  });

  it.each([
    ["unknown kind", { kind: "ctl" }],
    ["bad version", { v: 2 }],
    ["bad login", { from: { ...env.from, login: "-bad" } }],
    ["bad fp", { from: { ...env.from, fp: "SHA256:short" } }],
    ["bad from mbox", { from: { ...env.from, mbox: "XYZ" } }],
    ["extra from key", { from: { ...env.from, extra: 1 } }],
    ["bad to", { to: "nope" }],
    ["bad id", { id: "short" }],
    ["float ts", { ts: 1.5 }],
    ["string ts", { ts: "1" }],
    ["array body", { body: [] }],
    ["null body", { body: null }],
    ["string body", { body: "x" }],
    ["extra top key", { extra: true }],
  ])("rejects %s", (_n, patch) => {
    expect(parseEnvelope(enc({ ...env, ...patch }))).toBeUndefined();
  });

  it("rejects a missing field", () => {
    const { body: _b, ...rest } = env;
    expect(parseEnvelope(enc(rest))).toBeUndefined();
  });

  it("rejects bad sig, missing dot, bad base64, non-JSON, over-long input", () => {
    const b64 = encodeEnvelopeBody(env);
    expect(parseEnvelope(`${b64}.${"A".repeat(85)}`)).toBeUndefined();
    expect(parseEnvelope(`${b64}.${"A".repeat(87)}`)).toBeUndefined();
    expect(parseEnvelope(b64)).toBeUndefined();
    expect(parseEnvelope(`.${SIG}`)).toBeUndefined();
    expect(parseEnvelope(`!!!.${SIG}`)).toBeUndefined();
    expect(parseEnvelope(`${encodeEnvelopeBody("nope" as never)}.${SIG}`)).toBeUndefined();
    const big = { ...env, body: { pad: "a".repeat(70000) } };
    expect(parseEnvelope(enc(big))).toBeUndefined();
  });

  it("never throws on junk", () => {
    for (const x of [undefined, null, 5, {}, "", ".", "a.b"])
      expect(parseEnvelope(x as never)).toBeUndefined();
  });
});
