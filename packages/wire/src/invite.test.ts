import { describe, expect, it } from "vitest";
import {
  encodeInvitePayload,
  formatInviteUri,
  type InvitePayload,
  inviteSigningInput,
  parseInviteUri,
} from "./invite.js";

const FP = `SHA256:${"A".repeat(43)}`;
const base: InvitePayload = {
  v: 1,
  login: "octo-cat",
  fp: FP,
  mbox: "0123456789abcdef0123456789abcdef",
  nonce: "abcdefghijklmnopqrstuv",
  exp: 1_800_000_000,
};
const SIG = "c2lnbmF0dXJl".repeat(8).slice(0, 86);

function uriFor(p: unknown): string {
  return formatInviteUri(encodeInvitePayload(p as InvitePayload), SIG);
}

describe("invite codec", () => {
  it("round-trips a payload", () => {
    const parsed = parseInviteUri(uriFor({ ...base, name: "Mü 🙂" }));
    expect(parsed?.payload).toEqual({ ...base, name: "Mü 🙂" });
    expect(parsed?.sig).toBe(SIG);
  });

  it("tolerates whitespace and angle brackets", () => {
    expect(parseInviteUri(`  <${uriFor(base)}>\n`)).toBeDefined();
  });

  it("passes direct through", () => {
    const p = { ...base, direct: { host: "100.64.0.1", port: 7443 } };
    expect(parseInviteUri(uriFor(p))?.payload).toEqual(p);
  });

  it("signing input is domain-separated", () => {
    expect(inviteSigningInput("abc")).toBe("jarvis-invite-v1\nabc");
  });

  it("rejects bad input", () => {
    const good = uriFor(base);
    const rejects: unknown[] = [
      good.replace("jarvis://invite#", "jarvis://pair#"),
      good.replace(".", ""),
      uriFor({ ...base, v: 2 }),
      uriFor({ ...base, login: "-bad" }),
      uriFor({ ...base, fp: "SHA256:short" }),
      uriFor({ ...base, mbox: "0".repeat(31) }),
      uriFor({ ...base, exp: 1.5 }),
      uriFor({ ...base, nonce: "short" }),
      uriFor({ ...base, name: "x".repeat(65) }),
      uriFor({ ...base, extra: 1 }),
      uriFor({ ...base, direct: { host: "h", port: 0 } }),
      uriFor({ ...base, direct: { host: "h", port: 1, x: 1 } }),
      `${good.slice(0, good.indexOf(".") - 5)}.${SIG}`,
      "",
    ];
    // A link cut short anywhere (here: the last 5 chars of the whole URI) is malformed.
    rejects.push(good.slice(0, -5));
    for (const r of rejects) expect(parseInviteUri(r as string)).toBeUndefined();
  });
});
