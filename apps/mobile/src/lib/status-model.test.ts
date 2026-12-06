import { describe, expect, it } from "vitest";
import {
  buildSetInput,
  CHOSEN_STATUSES,
  clearAfterAt,
  draftFrom,
  liveContactStatus,
  oooBanner,
  parseStatusSnapshot,
  STATUS_CHOICE_LABEL,
  STATUS_LABEL,
  STATUS_LIST,
  statusTone,
} from "./status-model";

// Wednesday 3 Dec 2025, 14:20 local.
const NOW = new Date(2025, 11, 3, 14, 20, 0, 0).getTime();
const MINE = { chosen: "available", shown: "available" };

describe("the status list", () => {
  it("is the laptop's, in its order, each with a label", () => {
    expect(STATUS_LIST).toEqual(["available", "busy", "dnd", "brb", "away", "offline", "ooo"]);
    for (const s of CHOSEN_STATUSES) {
      expect(STATUS_LABEL[s]).toBeDefined();
      expect(STATUS_CHOICE_LABEL[s]).toBeDefined();
    }
    expect(STATUS_CHOICE_LABEL.away).toBe("status.appearAway");
    expect(STATUS_CHOICE_LABEL.offline).toBe("status.appearOffline");
  });
  it("tones follow the design: green available, red busy and do not disturb, amber away, purple out of office", () => {
    expect(statusTone("available")).toBe("good");
    expect(statusTone("busy")).toBe("bad");
    expect(statusTone("dnd")).toBe("bad");
    expect(statusTone("brb")).toBe("warn");
    expect(statusTone("ooo")).toBe("ooo");
    expect(statusTone("offline")).toBe("idle");
    expect(statusTone("in-call")).toBe("call");
  });
});

describe("parseStatusSnapshot", () => {
  it("reads mine and the contacts, keyed by lower-case login", () => {
    const snap = parseStatusSnapshot({
      mine: {
        ...MINE,
        message: { emoji: "🌴", text: "On leave" },
        until: NOW + 1000,
        autoReply: "Back soon",
      },
      contacts: {
        "Alice-Dev": { status: "ooo", message: { text: "Away" }, until: NOW + 5 },
        bob: { status: "in-call" },
      },
    });
    expect(snap?.mine).toEqual({
      chosen: "available",
      shown: "available",
      message: { emoji: "🌴", text: "On leave" },
      until: NOW + 1000,
      autoReply: "Back soon",
    });
    expect(Object.keys(snap?.contacts ?? {}).sort()).toEqual(["alice-dev", "bob"]);
    expect(snap?.contacts["alice-dev"]?.status).toBe("ooo");
  });

  it("rejects what is not a snapshot, and drops a contact's bad status alone", () => {
    expect(parseStatusSnapshot(null)).toBeUndefined();
    expect(
      parseStatusSnapshot({ mine: { chosen: "nope", shown: "x" }, contacts: {} }),
    ).toBeUndefined();
    expect(parseStatusSnapshot({ mine: MINE })).toBeUndefined();
    const snap = parseStatusSnapshot({
      mine: MINE,
      contacts: { good: { status: "busy" }, bad: { status: "hax" }, worse: 5 },
    });
    expect(Object.keys(snap?.contacts ?? {})).toEqual(["good"]);
  });

  it("cleans a contact's text and refuses a letter in the emoji slot", () => {
    const snap = parseStatusSnapshot({
      mine: MINE,
      contacts: {
        a: { status: "busy", message: { emoji: "x", text: "hi‮ there\n" } },
        b: { status: "busy", message: { emoji: "🙂", text: "x".repeat(300) } },
      },
    });
    expect(snap?.contacts.a?.message).toEqual({ text: "hi there" });
    expect(snap?.contacts.b?.message?.text.length).toBe(100);
  });
});

describe("clearAfterAt", () => {
  it("one hour, tonight, end of the week, a picked time, never", () => {
    expect(clearAfterAt("hour", NOW)).toBe(NOW + 3_600_000);
    expect(clearAfterAt("today", NOW)).toBe(new Date(2025, 11, 3, 23, 59, 59, 999).getTime());
    // Wednesday: the coming Saturday, 6 Dec.
    expect(clearAfterAt("week", NOW)).toBe(new Date(2025, 11, 6, 23, 59, 59, 999).getTime());
    // Saturday itself: tonight.
    const sat = new Date(2025, 11, 6, 9, 0).getTime();
    expect(clearAfterAt("week", sat)).toBe(new Date(2025, 11, 6, 23, 59, 59, 999).getTime());
    expect(clearAfterAt("pick", NOW, 123)).toBe(123);
    expect(clearAfterAt("never", NOW)).toBeUndefined();
  });
});

describe("buildSetInput", () => {
  const base = {
    status: "busy" as const,
    emoji: "",
    text: "",
    clearAfter: "never" as const,
    autoReply: "",
    autoReplyOn: false,
  };
  it("an empty message clears it; never clears the end", () => {
    expect(buildSetInput(base, NOW)).toEqual({
      ok: true,
      input: { status: "busy", message: null, until: null, autoReply: null },
    });
  });
  it("a message with emoji and a one-hour end", () => {
    const r = buildSetInput({ ...base, emoji: "🎧", text: " Focus ", clearAfter: "hour" }, NOW);
    expect(r).toEqual({
      ok: true,
      input: {
        status: "busy",
        message: { emoji: "🎧", text: "Focus" },
        until: NOW + 3_600_000,
        autoReply: null,
      },
    });
  });
  it("refuses more than 100 characters (emoji count once) and a time in the past", () => {
    expect(buildSetInput({ ...base, text: "x".repeat(101) }, NOW)).toEqual({
      ok: false,
      error: "tooLong",
    });
    expect(buildSetInput({ ...base, text: "😀".repeat(100) }, NOW).ok).toBe(true);
    expect(buildSetInput({ ...base, clearAfter: "pick", picked: NOW - 1 }, NOW)).toEqual({
      ok: false,
      error: "badDate",
    });
    expect(buildSetInput({ ...base, clearAfter: "pick" }, NOW)).toEqual({
      ok: false,
      error: "badDate",
    });
    expect(
      buildSetInput({ ...base, clearAfter: "pick", picked: NOW + 400 * 86_400_000 }, NOW),
    ).toEqual({ ok: false, error: "badDate" });
  });
  it("out of office needs an end, and sends the one-time reply only when it is on", () => {
    const ooo = {
      ...base,
      status: "ooo" as const,
      text: "Back Sunday",
      clearAfter: "pick" as const,
      picked: NOW + 86_400_000,
      autoReply: "  I'm  out\n until Sunday ",
      autoReplyOn: true,
    };
    const r = buildSetInput(ooo, NOW);
    expect(r).toEqual({
      ok: true,
      input: {
        status: "ooo",
        message: { text: "Back Sunday" },
        until: NOW + 86_400_000,
        autoReply: "I'm out until Sunday",
      },
    });
    // "Never" is not an end for Out of office: it falls back to the picked date.
    expect(buildSetInput({ ...ooo, clearAfter: "never" }, NOW).ok).toBe(true);
    expect(buildSetInput({ ...ooo, clearAfter: "never", picked: undefined }, NOW)).toEqual({
      ok: false,
      error: "badDate",
    });
    // Reply switched off: none is sent.
    expect(
      (buildSetInput({ ...ooo, autoReplyOn: false }, NOW) as { input: { autoReply: unknown } })
        .input.autoReply,
    ).toBeNull();
    // Another status never carries a reply.
    expect(
      (
        buildSetInput({ ...ooo, status: "busy", autoReplyOn: true }, NOW) as {
          input: { autoReply: unknown };
        }
      ).input.autoReply,
    ).toBeNull();
    expect(buildSetInput({ ...ooo, autoReply: "y".repeat(501) }, NOW)).toEqual({
      ok: false,
      error: "replyTooLong",
    });
  });
});

describe("draftFrom", () => {
  it("starts from what is set, and Out of office starts on tomorrow 9:00", () => {
    const d = draftFrom(
      {
        chosen: "busy",
        shown: "busy",
        message: { emoji: "🎧", text: "Focus" },
        until: NOW + 1000,
      },
      "busy",
      NOW,
    );
    expect(d).toMatchObject({ emoji: "🎧", text: "Focus", clearAfter: "pick", picked: NOW + 1000 });
    const ooo = draftFrom(undefined, "ooo", NOW);
    expect(ooo.clearAfter).toBe("pick");
    expect(ooo.picked).toBe(new Date(2025, 11, 4, 9, 0).getTime());
    expect(ooo.autoReplyOn).toBe(false);
  });
});

describe("contact status for the chat banner", () => {
  it("shows Out of office until the end, then nothing", () => {
    expect(oooBanner({ status: "ooo", until: NOW + 10 }, NOW)).toEqual({ until: NOW + 10 });
    expect(oooBanner({ status: "ooo" }, NOW)).toEqual({});
    expect(oooBanner({ status: "ooo", until: NOW - 1 }, NOW)).toBeUndefined();
    expect(oooBanner({ status: "busy" }, NOW)).toBeUndefined();
    expect(oooBanner(undefined, NOW)).toBeUndefined();
  });
  it("drops an expired status", () => {
    expect(liveContactStatus({ status: "busy", until: NOW - 1 }, NOW)).toBeUndefined();
    expect(liveContactStatus({ status: "busy", until: NOW + 1 }, NOW)?.status).toBe("busy");
    expect(liveContactStatus({ status: "busy" }, NOW)?.status).toBe("busy");
  });
});

import { statusGlyph } from "./status-model";
describe("statusGlyph", () => {
  it("every status that shares a colour has its own shape", () => {
    expect(statusGlyph("busy")).toBeUndefined();
    expect(statusGlyph("dnd")).toBe("minus");
    expect(statusGlyph("brb")).toBe("clock");
    expect(statusGlyph("available")).toBe("check");
    expect(statusGlyph("offline")).toBe("close");
    expect(statusGlyph("ooo")).toBe("arrowRight");
    // Busy and Do not disturb are both red: the glyph tells them apart.
    expect(statusGlyph("busy")).not.toBe(statusGlyph("dnd"));
  });
});
