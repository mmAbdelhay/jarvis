import { describe, expect, it } from "vitest";
import {
  COEDIT_MAX_FILE_BYTES,
  COEDIT_MAX_FRAME_BYTES,
  COEDIT_MAX_GENERATION,
  COEDIT_MAX_PEOPLE,
  createCoeditRateLimiter,
  createCoeditSession,
  parseCoeditFrame,
  parseEditorFrame,
  textFileRejection,
  validateSharedPath,
} from "./coedit.js";

const SID = "abcdefghijklmnopqrstuv";
const enc = (s: string) => new TextEncoder().encode(s);

describe("validateSharedPath", () => {
  it("accepts plain relative posix paths", () => {
    expect(validateSharedPath("src/index.ts")).toEqual({ ok: true, path: "src/index.ts" });
    expect(validateSharedPath("README.md")).toEqual({ ok: true, path: "README.md" });
    expect(validateSharedPath(".github/workflows/ci.yml")).toMatchObject({ ok: true });
  });

  it.each([
    ["../../etc/passwd", "traversal"],
    ["src/../../x", "traversal"],
    ["./src/a.ts", "traversal"],
    ["/etc/passwd", "absolute"],
    ["C:/Windows/x", "absolute"],
    ["src\\a.ts", "invalid"],
    ["src//a.ts", "invalid"],
    ["src/", "invalid"],
    ["a\u0000b", "invalid"],
    ["a\nb", "invalid"],
    [".git/config", "git"],
    ["sub/.GIT/HEAD", "git"],
    ["", "empty"],
  ])("refuses %j (%s)", (path, reason) => {
    expect(validateSharedPath(path)).toEqual({ ok: false, reason });
  });

  it("refuses non-strings and over-long paths", () => {
    expect(validateSharedPath(42)).toEqual({ ok: false, reason: "invalid" });
    expect(validateSharedPath(`${"a/".repeat(300)}b`)).toEqual({ ok: false, reason: "too-long" });
  });
});

describe("textFileRejection", () => {
  it("accepts UTF-8 text with LF endings", () => {
    expect(textFileRejection(enc("hello\nworld ✓\n"))).toBeUndefined();
  });
  it("refuses binaries, invalid UTF-8, CRLF and oversized files", () => {
    expect(textFileRejection(new Uint8Array([104, 0, 105]))).toBe("binary");
    expect(textFileRejection(new Uint8Array([0xff, 0xfe, 0x41]))).toBe("binary");
    expect(textFileRejection(enc("a\r\nb"))).toBe("crlf");
    expect(textFileRejection(new Uint8Array(COEDIT_MAX_FILE_BYTES + 1).fill(97))).toBe("too-large");
  });
});

describe("createCoeditSession", () => {
  const make = () =>
    createCoeditSession({ sid: SID, owner: "alice", projectKey: "github.com/a/b", files: ["a"] });

  it("invites, joins with live-edit and assigns distinct colours", () => {
    const s = make();
    expect(s.invite("bob")).toEqual({ ok: true });
    expect(s.invite("carol")).toEqual({ ok: true });
    const b = s.join("bob", "live-edit");
    const c = s.join("carol", "live-edit");
    expect(b.ok && c.ok).toBe(true);
    if (!b.ok || !c.ok) return;
    expect(b.color).not.toBe(c.color);
    expect(b.color).not.toBe(0);
    expect(s.participants()).toEqual([
      { login: "bob", state: "joined", color: b.color },
      { login: "carol", state: "joined", color: c.color },
    ]);
  });

  it("refuses a join without an invite or without live-edit", () => {
    const s = make();
    expect(s.join("bob", "live-edit")).toEqual({ ok: false, reason: "not-invited" });
    s.invite("bob");
    expect(s.join("bob", "propose-edits")).toEqual({ ok: false, reason: "no-role" });
    expect(s.join("bob", undefined)).toEqual({ ok: false, reason: "no-role" });
  });

  it("caps the session at four people, owner included", () => {
    const s = make();
    for (const l of ["b1", "b2", "b3"]) expect(s.invite(l)).toEqual({ ok: true });
    expect(s.invite("b4")).toEqual({ ok: false, reason: "full" });
    expect(COEDIT_MAX_PEOPLE).toBe(4);
  });

  it("refuses inviting the owner or someone twice", () => {
    const s = make();
    expect(s.invite("alice")).toEqual({ ok: false, reason: "self" });
    s.invite("bob");
    expect(s.invite("bob")).toEqual({ ok: false, reason: "already" });
  });

  it("re-checks the role on every frame", () => {
    const s = make();
    s.invite("bob");
    s.join("bob", "live-edit");
    expect(s.mayEdit("bob", "live-edit")).toBe(true);
    expect(s.mayEdit("bob", "propose-edits")).toBe(false);
    expect(s.mayEdit("carol", "live-edit")).toBe(false);
  });

  it("kick and leave free the seat and the colour", () => {
    const s = make();
    s.invite("bob");
    const first = s.join("bob", "live-edit");
    expect(s.kick("bob")).toBe(true);
    expect(s.kick("bob")).toBe(false);
    expect(s.mayEdit("bob", "live-edit")).toBe(false);
    expect(s.join("bob", "live-edit")).toEqual({ ok: false, reason: "not-invited" });
    s.invite("bob");
    const again = s.join("bob", "live-edit");
    expect(again.ok && first.ok && again.color === first.color).toBe(true);
    expect(s.leave("bob")).toBe(true);
    expect(s.participants()).toEqual([]);
  });

  it("ends for good", () => {
    const s = make();
    s.invite("bob");
    s.join("bob", "live-edit");
    s.end();
    expect(s.state()).toBe("ended");
    expect(s.mayEdit("bob", "live-edit")).toBe(false);
    expect(s.invite("carol")).toEqual({ ok: false, reason: "ended" });
    expect(s.join("bob", "live-edit")).toEqual({ ok: false, reason: "ended" });
    expect(s.participants()).toEqual([]);
  });
});

describe("parseCoeditFrame", () => {
  const p = (o: unknown) => parseCoeditFrame(JSON.stringify(o));

  it("parses every frame kind", () => {
    expect(p({ t: "invite", sid: SID, project: "github.com/a/b", files: ["a.ts"] })).toEqual({
      t: "invite",
      sid: SID,
      project: "github.com/a/b",
      files: ["a.ts"],
    });
    expect(p({ t: "join", sid: SID })).toEqual({ t: "join", sid: SID });
    expect(p({ t: "leave", sid: SID })).toEqual({ t: "leave", sid: SID });
    expect(p({ t: "end", sid: SID })).toEqual({ t: "end", sid: SID });
    expect(p({ t: "kicked", sid: SID, reason: "no-role" })).toMatchObject({ t: "kicked" });
    expect(p({ t: "denied", sid: SID, reason: "full" })).toMatchObject({ t: "denied" });
    expect(
      p({ t: "joined", sid: SID, files: ["a"], color: 1, peers: [{ login: "bob", color: 1 }] }),
    ).toMatchObject({ t: "joined", color: 1 });
    expect(p({ t: "peers", sid: SID, peers: [] })).toMatchObject({ t: "peers" });
    expect(p({ t: "sv", sid: SID, doc: "a", d: "AA==" })).toMatchObject({ t: "sv" });
    expect(p({ t: "reset", sid: SID, doc: "a" })).toEqual({ t: "reset", sid: SID, doc: "a" });
    const h = "a".repeat(64);
    expect(p({ t: "reset", sid: SID, doc: "a", h })).toEqual({ t: "reset", sid: SID, doc: "a", h });
    expect(p({ t: "up", sid: SID, doc: "a", d: "AAAA" })).toMatchObject({ t: "up" });
    expect(p({ t: "up", sid: SID, doc: "a", d: "AAAA", part: 0, of: 2 })).toMatchObject({
      part: 0,
      of: 2,
    });
    expect(p({ t: "up", sid: SID, doc: "a", d: "AAAA", q: 7, e: 0 })).toEqual({
      t: "up",
      sid: SID,
      doc: "a",
      d: "AAAA",
      q: 7,
      e: 0,
    });
    expect(p({ t: "up", sid: SID, doc: "a", d: "AA==", part: 1, of: 2, q: 0, e: 3 })).toEqual({
      t: "up",
      sid: SID,
      doc: "a",
      d: "AA==",
      part: 1,
      of: 2,
      q: 0,
      e: 3,
    });
    expect(p({ t: "ack", sid: SID, doc: "a", q: 4, ok: false })).toEqual({
      t: "ack",
      sid: SID,
      doc: "a",
      q: 4,
      ok: false,
    });
    expect(p({ t: "cur", sid: SID, doc: "a", sel: [{ a: "AA==", h: "AA==" }] })).toMatchObject({
      t: "cur",
    });
    expect(p({ t: "cur", sid: SID, doc: "a", sel: [], who: "bob", color: 2 })).toMatchObject({
      who: "bob",
      color: 2,
    });
  });

  it.each([
    ["not json", "{"],
    ["unknown type", JSON.stringify({ t: "evil", sid: SID })],
    ["bad sid", JSON.stringify({ t: "join", sid: "x" })],
    ["extra key", JSON.stringify({ t: "join", sid: SID, x: 1 })],
    ["traversal doc", JSON.stringify({ t: "sv", sid: SID, doc: "../../etc/passwd", d: "AA==" })],
    ["reset with extra", JSON.stringify({ t: "reset", sid: SID, doc: "a", d: "AA==" })],
    ["reset short hash", JSON.stringify({ t: "reset", sid: SID, doc: "a", h: "ab" })],
    ["reset upper hash", JSON.stringify({ t: "reset", sid: SID, doc: "a", h: "A".repeat(64) })],
    ["reset traversal", JSON.stringify({ t: "reset", sid: SID, doc: "../a" })],
    ["git doc", JSON.stringify({ t: "up", sid: SID, doc: ".git/config", d: "AA==" })],
    ["bad base64", JSON.stringify({ t: "up", sid: SID, doc: "a", d: "!!!" })],
    ["half chunk", JSON.stringify({ t: "up", sid: SID, doc: "a", d: "AA==", part: 0 })],
    [
      "chunk out of range",
      JSON.stringify({ t: "up", sid: SID, doc: "a", d: "AA==", part: 2, of: 2 }),
    ],
    [
      "too many chunks",
      JSON.stringify({ t: "up", sid: SID, doc: "a", d: "AA==", part: 0, of: 999 }),
    ],
    ["up with q only", JSON.stringify({ t: "up", sid: SID, doc: "a", d: "AA==", q: 1 })],
    ["up negative q", JSON.stringify({ t: "up", sid: SID, doc: "a", d: "AA==", q: -1, e: 0 })],
    ["up fractional e", JSON.stringify({ t: "up", sid: SID, doc: "a", d: "AA==", q: 1, e: 0.5 })],
    ["up huge q", JSON.stringify({ t: "up", sid: SID, doc: "a", d: "AA==", q: 2 ** 60, e: 0 })],
    ["ack string ok", JSON.stringify({ t: "ack", sid: SID, doc: "a", q: 1, ok: "yes" })],
    ["ack no q", JSON.stringify({ t: "ack", sid: SID, doc: "a", ok: true })],
    ["ack extra", JSON.stringify({ t: "ack", sid: SID, doc: "a", q: 1, ok: true, rev: 1 })],
    ["ack traversal", JSON.stringify({ t: "ack", sid: SID, doc: "../a", q: 1, ok: true })],
    ["bad colour", JSON.stringify({ t: "joined", sid: SID, files: [], color: 9, peers: [] })],
    ["bad reason", JSON.stringify({ t: "kicked", sid: SID, reason: "x" })],
    [
      "too many selections",
      JSON.stringify({
        t: "cur",
        sid: SID,
        doc: "a",
        sel: Array(9).fill({ a: "AA==", h: "AA==" }),
      }),
    ],
    ["bad login", JSON.stringify({ t: "cur", sid: SID, doc: "a", sel: [], who: "-x-", color: 1 })],
    ["array", "[]"],
    [
      "bad file",
      JSON.stringify({ t: "invite", sid: SID, project: "github.com/a/b", files: ["/etc/x"] }),
    ],
    ["bad project", JSON.stringify({ t: "invite", sid: SID, project: "../x", files: [] })],
  ])("refuses %s", (_name, text) => {
    expect(parseCoeditFrame(text)).toBeUndefined();
  });

  it("refuses an oversized frame before parsing it", () => {
    const d = "A".repeat(COEDIT_MAX_FRAME_BYTES);
    expect(parseCoeditFrame(JSON.stringify({ t: "up", sid: SID, doc: "a", d }))).toBeUndefined();
  });
});

describe("createCoeditRateLimiter", () => {
  it("allows a burst up to the cap, then refills over time", () => {
    const rl = createCoeditRateLimiter({ perSec: 200 });
    let ok = 0;
    for (let i = 0; i < 300; i++) if (rl.take(1000)) ok++;
    expect(ok).toBe(200);
    expect(rl.take(1000)).toBe(false);
    expect(rl.take(1500)).toBe(true);
    let more = 0;
    for (let i = 0; i < 300; i++) if (rl.take(1500)) more++;
    expect(more).toBe(99);
  });
});

describe("parseEditorFrame", () => {
  const sid = "s".repeat(22);
  const p = (o: object) => parseEditorFrame(JSON.stringify(o));
  it("takes a binding generation on sv and up only", () => {
    expect(p({ t: "sv", sid, doc: "a.ts", d: "AA==", g: 3 })).toEqual({
      f: { t: "sv", sid, doc: "a.ts", d: "AA==" },
      g: 3,
    });
    expect(p({ t: "up", sid, doc: "a.ts", d: "AA==" })).toEqual({
      f: { t: "up", sid, doc: "a.ts", d: "AA==" },
      g: 0,
    });
    expect(p({ t: "cur", sid, doc: "a.ts", sel: [], g: 1 })).toBeUndefined();
    for (const g of [0, -1, 1.5, "1", COEDIT_MAX_GENERATION + 1])
      expect(p({ t: "sv", sid, doc: "a.ts", d: "AA==", g })).toBeUndefined();
    expect(p({ t: "sv", sid, doc: "a.ts", d: "AA==", g: COEDIT_MAX_GENERATION })).toBeDefined();
  });

  it("parses unbind strictly", () => {
    expect(p({ t: "unbind", sid, doc: "a.ts", g: 2 })).toEqual({
      t: "unbind",
      sid,
      doc: "a.ts",
      g: 2,
    });
    expect(p({ t: "unbind", sid, doc: "a.ts" })).toBeUndefined();
    expect(p({ t: "unbind", sid, doc: "../a.ts", g: 2 })).toBeUndefined();
    expect(p({ t: "unbind", sid, doc: "a.ts", g: 2, x: 1 })).toBeUndefined();
    expect(p({ t: "unbind", sid: "bad", doc: "a.ts", g: 2 })).toBeUndefined();
  });
});
