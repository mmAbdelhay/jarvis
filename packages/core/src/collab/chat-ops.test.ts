import { describe, expect, it } from "vitest";
import type { Conversation } from "./chat.js";
import {
  attachmentLine,
  type ChatOp,
  chatPreview,
  fileLabel,
  parseAttachmentLine,
  chatOpSigData,
  gifLine,
  isGifMediaUrl,
  isReactionEmoji,
  mentionsOf,
  parseGifLine,
  validateIncomingOp,
  validThreadParent,
} from "./chat-ops.js";

const ID = "AAAAAAAAAAAAAAAAAAAAAA";
const TARGET = "TTTTTTTTTTTTTTTTTTTTTT";
const conv: Conversation = { id: "dBBBBBBBBBBBBBBBBBBBBB", members: ["bob", "me"], creator: "" };
const now = 1_000_000;
const op = (o: Partial<ChatOp> = {}): ChatOp => ({
  id: ID,
  conv: conv.id,
  from: "bob",
  at: now,
  op: "react",
  target: TARGET,
  value: "👍",
  ...o,
});
const ctx = (sender = "me", deleted = false) => ({
  conv,
  now,
  target: { sender, deleted },
});

describe("validateIncomingOp", () => {
  it("accepts a reaction to anyone's message", () => {
    expect(validateIncomingOp(op(), ctx("me"))).toEqual({ ok: true, op: op() });
    expect(validateIncomingOp(op(), ctx("bob")).ok).toBe(true);
  });
  it("rejects malformed ops", () => {
    for (const bad of [
      null,
      [],
      "x",
      {},
      op({ id: "short" }),
      op({ target: "../../x" }),
      { ...op(), op: "nuke" },
      { ...op(), at: -1 },
      { ...op(), at: 1.5 },
      { ...op(), value: 5 },
      op({ op: "pin", value: "x" }),
      op({ op: "delete", value: "gone" }),
      op({ op: "edit", value: "   " }),
    ]) {
      expect(validateIncomingOp(bad, ctx()).ok).toBe(false);
    }
  });
  it("checks the conversation and membership", () => {
    expect(validateIncomingOp(op(), { now, target: ctx().target })).toEqual({
      ok: false,
      reason: "unknown-conv",
    });
    expect(validateIncomingOp(op({ from: "eve" }), ctx())).toEqual({
      ok: false,
      reason: "not-member",
    });
    expect(validateIncomingOp(op({ at: now + 120_001 }), ctx())).toEqual({
      ok: false,
      reason: "future",
    });
  });
  it("only takes one emoji as a reaction", () => {
    for (const value of ["", "hi", "<b>", "👍 x", "👍".repeat(9), "javascript:"]) {
      expect(validateIncomingOp(op({ value }), ctx())).toEqual({ ok: false, reason: "bad-emoji" });
    }
    for (const value of ["❤️", "👍🏽", "🇪🇬", "👨‍👩‍👧", "1️⃣"]) {
      expect(validateIncomingOp(op({ value }), ctx()).ok).toBe(true);
    }
  });
  it("lets only the author edit or delete", () => {
    expect(validateIncomingOp(op({ op: "edit", value: "new" }), ctx("bob")).ok).toBe(true);
    expect(validateIncomingOp(op({ op: "edit", value: "new" }), ctx("me"))).toEqual({
      ok: false,
      reason: "not-author",
    });
    expect(validateIncomingOp(op({ op: "delete", value: "" }), ctx("bob")).ok).toBe(true);
    expect(validateIncomingOp(op({ op: "delete", value: "" }), ctx("me"))).toEqual({
      ok: false,
      reason: "not-author",
    });
  });
  it("caps an edit at 16 KiB", () => {
    expect(validateIncomingOp(op({ op: "edit", value: "x".repeat(16385) }), ctx("bob"))).toEqual({
      ok: false,
      reason: "too-long",
    });
  });
  it("lets any member pin", () => {
    expect(validateIncomingOp(op({ op: "pin", value: "" }), ctx("me")).ok).toBe(true);
    expect(validateIncomingOp(op({ op: "unpin", value: "" }), ctx("me")).ok).toBe(true);
  });
  it("needs the target, and a deleted one takes nothing but a delete", () => {
    expect(validateIncomingOp(op(), { conv, now })).toEqual({
      ok: false,
      reason: "unknown-target",
    });
    expect(validateIncomingOp(op(), ctx("me", true))).toEqual({
      ok: false,
      reason: "unknown-target",
    });
    expect(validateIncomingOp(op({ op: "delete", value: "" }), ctx("bob", true)).ok).toBe(true);
  });
  it("signs every field", () => {
    const a = chatOpSigData(op());
    expect(chatOpSigData(op({ value: "🚀" }))).not.toBe(a);
    expect(chatOpSigData(op({ target: ID }))).not.toBe(a);
    expect(chatOpSigData(op({ op: "unreact" }))).not.toBe(a);
  });
});

describe("thread parents", () => {
  it("is a valid id other than the message's own", () => {
    expect(validThreadParent(TARGET, ID)).toBe(true);
    expect(validThreadParent(ID, ID)).toBe(false);
    expect(validThreadParent("x", ID)).toBe(false);
    expect(validThreadParent(5, ID)).toBe(false);
  });
});

describe("isReactionEmoji", () => {
  it("refuses text and markup", () => {
    expect(isReactionEmoji("🎉")).toBe(true);
    expect(isReactionEmoji("<script>")).toBe(false);
    expect(isReactionEmoji(undefined)).toBe(false);
    expect(isReactionEmoji("123")).toBe(false);
    // Digits, # and * only as keycaps.
    for (const bad of ["1", "#", "*", "👍1", "1👍", "#👍", "\u20e3"]) {
      expect(isReactionEmoji(bad)).toBe(false);
    }
    for (const ok of ["#\ufe0f\u20e3", "*\u20e3", "9\ufe0f\u20e3"])
      expect(isReactionEmoji(ok)).toBe(true);
  });
});

describe("GIF lines", () => {
  const url = "https://media2.giphy.com/media/abc123/giphy.gif";
  it("round-trips", () => {
    expect(parseGifLine(gifLine({ url, width: 480, height: 270 }))).toEqual({
      url,
      width: 480,
      height: 270,
    });
  });
  it("only allows GIPHY's media hosts over https", () => {
    expect(isGifMediaUrl(url)).toBe(true);
    expect(isGifMediaUrl("https://media.giphy.com/media/x/giphy.gif")).toBe(true);
    for (const bad of [
      "http://media2.giphy.com/x.gif",
      "https://evil.com/x.gif",
      "https://media2.giphy.com.evil.com/x.gif",
      "https://user:pw@media2.giphy.com/x.gif",
      "https://media2.giphy.com:8443/x.gif",
      "javascript:alert(1)",
      "https://api.giphy.com/v1/gifs",
    ]) {
      expect(isGifMediaUrl(bad)).toBe(false);
      expect(parseGifLine(`[GIF 10x10] ${bad}`)).toBeUndefined();
    }
  });
  it("is the whole text or nothing", () => {
    expect(parseGifLine(`hi [GIF 10x10] ${url}`)).toBeUndefined();
    expect(parseGifLine(`[GIF 0x10] ${url}`)).toBeUndefined();
    expect(parseGifLine(`[GIF 10x10] ${url} extra`)).toBeUndefined();
  });
});

describe("mentionsOf", () => {
  it("finds @logins, lowercase, once each", () => {
    expect(mentionsOf("hi @Bob and @carol-x, also @bob")).toEqual(["bob", "carol-x"]);
  });
  it("ignores emails, code and partial matches", () => {
    expect(mentionsOf("mail me@bob.com")).toEqual([]);
    expect(mentionsOf("`@bob` and ```\n@carol\n```")).toEqual([]);
    expect(mentionsOf("@-bad @ok_")).toEqual([]);
  });
});

describe("attachments and previews", () => {
  const sha = "a".repeat(64);
  it("round-trips an attachment line and labels clips", () => {
    expect(parseAttachmentLine(attachmentLine({ name: "report.pdf", sha256: sha }))).toEqual({
      name: "report.pdf",
      sha256: sha,
    });
    expect(attachmentLine({ name: "a]b\nc", sha256: sha })).toBe(`📎 a b c [att:${sha}]`);
    expect(parseAttachmentLine(`📎 x [att:${"z".repeat(64)}]`)).toBeUndefined();
    expect(fileLabel("voice-message-20261203-140000.webm")).toBe("🎤 Voice message");
    // A phone's voice note is M4A.
    expect(fileLabel("voice-message-20261203-140000.m4a")).toBe("🎤 Voice message");
    expect(fileLabel("video-clip-20261203-140000.m4a")).toBe("📎 video-clip-20261203-140000.m4a");
    expect(fileLabel("video-clip-20261203-140000.webm")).toBe("🎥 Video clip");
    expect(fileLabel("x.pdf")).toBe("📎 x.pdf");
  });
  it("previews text without markup, GIFs and attachments by kind, capped", () => {
    expect(chatPreview("**hi** _there_ [docs](https://x.dev) `code`")).toBe("hi there docs code");
    expect(chatPreview("> quoted\n- item")).toBe("quoted item");
    expect(chatPreview("[GIF 10x10] https://media2.giphy.com/media/a/giphy.gif")).toBe("GIF");
    expect(
      chatPreview(attachmentLine({ name: "voice-message-20261203-140000.webm", sha256: sha })),
    ).toBe("🎤 Voice message");
    const long = chatPreview("x".repeat(200));
    expect([...long]).toHaveLength(80);
    expect(long.endsWith("…")).toBe(true);
  });
});
