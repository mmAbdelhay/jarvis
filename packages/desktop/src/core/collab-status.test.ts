import type { Contact } from "@jarvis/core";
import type { ChatMessageRow, ConversationRow } from "@jarvis/platform";
import { describe, expect, it, vi } from "vitest";
import { DND_PREF } from "./collab-calls.js";
import {
  ACTIVITY_STALE_MS,
  applySet,
  AUTO_REPLY_PREFIX,
  createStatusService,
  IDLE_AWAY_MS,
  parseStatusFrame,
  REPLIED_PREF,
  readStored,
  STATUS_PREF,
  type StatusServiceDeps,
  shownStatus,
  wireOf,
} from "./collab-status.js";

const HOUR = 3_600_000;

function fakeStore() {
  const prefs = new Map<string, string>();
  const contacts = new Map<string, Contact>();
  const convs = new Map<string, ConversationRow>();
  const msgs = new Map<string, ChatMessageRow[]>();
  return {
    prefs,
    contacts,
    convs,
    msgs,
    store: {
      callPref: (k: string) => prefs.get(k),
      setCallPref: (k: string, v: string) => {
        prefs.set(k, v);
      },
      contact: (login: string) => contacts.get(login),
      conversation: (id: string) => convs.get(id),
      chatMessages: (conv: string, limit: number) => (msgs.get(conv) ?? []).slice(-limit),
    },
  };
}

function setup(opts: { inCall?: boolean } = {}) {
  let now = 1_000_000;
  let inCall = opts.inCall ?? false;
  const fs = fakeStore();
  const pushes: unknown[] = [];
  const broadcast = vi.fn();
  const sent: { login: string; text: string }[] = [];
  const timeouts: { fn: () => void; at: number; on: boolean }[] = [];
  const deps: StatusServiceDeps = {
    store: fs.store as unknown as StatusServiceDeps["store"],
    now: () => now,
    self: () => "Alice",
    inCall: () => inCall,
    contactStatuses: () => ({}),
    broadcast,
    push: (u) => pushes.push(u),
    sendChat: async (login, text) => {
      sent.push({ login, text });
    },
    timers: {
      setTimeout: (fn, ms) => {
        const t = { fn, at: now + ms, on: true };
        timeouts.push(t);
        return t;
      },
      clearTimeout: (h) => {
        (h as { on: boolean }).on = false;
      },
      setInterval: () => 0,
      clearInterval: () => undefined,
    },
  };
  const svc = createStatusService(deps);
  return {
    svc,
    fs,
    pushes,
    broadcast,
    sent,
    advance(ms: number) {
      now += ms;
      for (const t of timeouts) {
        if (t.on && t.at <= now) {
          t.on = false;
          t.fn();
        }
      }
    },
    now: () => now,
    setInCall(v: boolean) {
      inCall = v;
    },
  };
}

describe("shownStatus", () => {
  it("idle turns only Available into Away", () => {
    expect(shownStatus("available", { idle: true, inCall: false })).toEqual({
      shown: "away",
      auto: "idle",
    });
    for (const s of ["busy", "brb", "dnd", "ooo", "offline", "away"] as const) {
      expect(shownStatus(s, { idle: true, inCall: false }).shown).toBe(s);
    }
  });

  it("a call shows In a call, except over Appear offline, Do not disturb and Out of office", () => {
    for (const s of ["available", "busy", "brb", "away"] as const) {
      expect(shownStatus(s, { idle: true, inCall: true })).toEqual({
        shown: "in-call",
        auto: "call",
      });
    }
    for (const s of ["offline", "dnd", "ooo"] as const) {
      expect(shownStatus(s, { idle: false, inCall: true }).shown).toBe(s);
    }
  });
});

describe("wireOf", () => {
  it("Appear offline sends the bare status, never the message", () => {
    expect(
      wireOf({ chosen: "offline", shown: "offline", message: { text: "secret" }, until: 5 }),
    ).toEqual({ status: "offline" });
  });

  it("never carries the automatic reply", () => {
    const w = wireOf({
      chosen: "ooo",
      shown: "ooo",
      message: { emoji: "🌴", text: "Back on Sunday" },
      until: 9,
      autoReply: "private",
    });
    expect(w).toEqual({
      status: "ooo",
      message: { emoji: "🌴", text: "Back on Sunday" },
      until: 9,
    });
  });
});

describe("parseStatusFrame", () => {
  const ok = { t: "status", status: "busy", message: { text: "In a meeting" }, until: 5 };

  it("accepts a well-formed frame and cleans the text", () => {
    expect(parseStatusFrame(ok)).toEqual({
      status: "busy",
      message: { text: "In a meeting" },
      until: 5,
    });
    expect(
      parseStatusFrame({ t: "status", status: "ooo", message: { emoji: "🌴", text: "a‮b" } }),
    ).toEqual({ status: "ooo", message: { emoji: "🌴", text: "ab" } });
    expect(parseStatusFrame({ t: "status", status: "in-call" })).toEqual({ status: "in-call" });
  });

  it("refuses unknown statuses, extra fields and bad types", () => {
    expect(parseStatusFrame({ t: "status", status: "sleeping" })).toBeUndefined();
    expect(parseStatusFrame({ ...ok, extra: 1 })).toBeUndefined();
    expect(parseStatusFrame({ ...ok, until: "5" })).toBeUndefined();
    expect(parseStatusFrame({ ...ok, until: -1 })).toBeUndefined();
    expect(parseStatusFrame({ ...ok, message: "text" })).toBeUndefined();
    expect(parseStatusFrame({ ...ok, message: { text: "x", color: "red" } })).toBeUndefined();
    expect(parseStatusFrame({ ...ok, message: { text: "x", emoji: "ab" } })).toBeUndefined();
  });

  it("caps sizes", () => {
    expect(parseStatusFrame({ ...ok, message: { text: "x".repeat(100) } })).toBeDefined();
    expect(parseStatusFrame({ ...ok, message: { text: "x".repeat(101) } })).toBeUndefined();
    expect(parseStatusFrame({ ...ok, message: { text: "x", emoji: "🌴".repeat(9) } })).toBe(
      undefined,
    );
  });

  it("an offline frame carries nothing else", () => {
    expect(parseStatusFrame({ t: "status", status: "offline" })).toEqual({ status: "offline" });
    expect(parseStatusFrame({ t: "status", status: "offline", until: 5 })).toBeUndefined();
  });
});

describe("applySet", () => {
  const cur = readStored(undefined);

  it("validates status, message, until and the automatic reply", () => {
    expect(applySet(cur, { status: "nope" }, 0).ok).toBe(false);
    expect(applySet(cur, { status: "busy", message: { text: "x".repeat(101) } }, 0).ok).toBe(false);
    expect(applySet(cur, { status: "busy", until: 0 }, 10).ok).toBe(false);
    expect(applySet(cur, { status: "busy", until: 10 + 367 * 86_400_000 }, 10).ok).toBe(false);
    expect(applySet(cur, { status: "ooo", autoReply: "x".repeat(501) }, 0).ok).toBe(false);
    expect(applySet(cur, { status: "busy", evil: 1 }, 0).ok).toBe(false);
  });

  it("keeps the automatic reply for Out of office only", () => {
    const r = applySet(cur, { status: "busy", autoReply: "away" }, 0);
    expect(r.ok && r.status.autoReply).toBeUndefined();
    const o = applySet(cur, { status: "ooo", autoReply: "away" }, 0);
    expect(o.ok && o.status.autoReply).toBe("away");
  });

  it("the same status again keeps its period", () => {
    const first = applySet(cur, { status: "ooo" }, 100);
    if (!first.ok) throw new Error("x");
    const again = applySet(first.status, { status: "ooo", message: { text: "edit" } }, 500);
    expect(again.ok && again.status.since).toBe(100);
  });
});

describe("the status service", () => {
  it("starts Available and persists a choice across a restart", () => {
    const t = setup();
    expect(t.svc.get().mine).toEqual({ chosen: "available", shown: "available" });
    t.svc.set({ status: "busy", message: { emoji: "📅", text: "In a meeting" } });
    const raw = t.fs.prefs.get(STATUS_PREF);
    expect(readStored(raw).status).toBe("busy");
    expect(t.svc.get().mine.message).toEqual({ emoji: "📅", text: "In a meeting" });
    expect(t.broadcast).toHaveBeenCalled();
  });

  it("expires at until and restores Available", () => {
    const t = setup();
    t.svc.set({ status: "brb", message: { text: "Lunch" }, until: t.now() + HOUR });
    expect(t.svc.get().mine.shown).toBe("brb");
    t.advance(HOUR + 100);
    expect(t.svc.get().mine).toEqual({ chosen: "available", shown: "available" });
    expect(t.pushes.at(-1)).toMatchObject({ mine: { chosen: "available" } });
  });

  it("expiry is checked at load too (a restart after until)", () => {
    const t = setup();
    t.fs.prefs.set(
      STATUS_PREF,
      JSON.stringify({ status: "ooo", since: 1, until: t.now() - 1, autoReply: "x" }),
    );
    expect(t.svc.get().mine.chosen).toBe("available");
  });

  it("idle → Away → back, only from Available", () => {
    const t = setup();
    t.svc.activity({ idleMs: IDLE_AWAY_MS });
    expect(t.svc.get().mine).toMatchObject({ chosen: "available", shown: "away", auto: "idle" });
    t.svc.activity({ idleMs: 1_000 });
    expect(t.svc.get().mine).toEqual({ chosen: "available", shown: "available" });
    t.svc.set({ status: "busy" });
    t.svc.activity({ idleMs: IDLE_AWAY_MS * 3 });
    expect(t.svc.get().mine.shown).toBe("busy");
  });

  it("a stale idle report is ignored (the app went away)", () => {
    const t = setup();
    t.svc.activity({ idleMs: IDLE_AWAY_MS });
    t.advance(ACTIVITY_STALE_MS + 1);
    expect(t.svc.get().mine.shown).toBe("available");
  });

  it("ignores malformed activity reports", () => {
    const t = setup();
    t.svc.activity({ idleMs: "lots" });
    t.svc.activity(null);
    t.svc.activity({ idleMs: Number.NaN });
    expect(t.svc.get().mine.shown).toBe("available");
  });

  it("shows In a call while a call is connected, without storing it", () => {
    const t = setup({ inCall: true });
    expect(t.svc.get().mine).toMatchObject({ chosen: "available", shown: "in-call", auto: "call" });
    expect(t.svc.wire().status).toBe("in-call");
    t.setInCall(false);
    expect(t.svc.get().mine.shown).toBe("available");
    expect(readStored(t.fs.prefs.get(STATUS_PREF)).status).toBe("available");
  });

  it("Do not disturb is the call DND preference, both ways", () => {
    const t = setup();
    t.svc.set({ status: "dnd" });
    expect(t.fs.prefs.get(DND_PREF)).toBe("1");
    t.svc.set({ status: "available" });
    expect(t.fs.prefs.get(DND_PREF)).toBe("0");
    // The Settings switch (call:setDnd) writes the preference alone.
    t.fs.prefs.set(DND_PREF, "1");
    expect(t.svc.get().mine.chosen).toBe("dnd");
    t.fs.prefs.set(DND_PREF, "0");
    expect(t.svc.get().mine.chosen).toBe("available");
  });

  it("Appear offline is told to contacts as a bare offline", () => {
    const t = setup({ inCall: true });
    t.svc.set({ status: "offline", message: { text: "hidden" } });
    expect(t.svc.wire()).toEqual({ status: "offline" });
  });

  it("Busy and Do not disturb quiet notifications; others do not", () => {
    const t = setup();
    expect(t.svc.quiet()).toBe(false);
    t.svc.set({ status: "busy" });
    expect(t.svc.quiet()).toBe(true);
    t.svc.set({ status: "dnd" });
    expect(t.svc.quiet()).toBe(true);
    for (const s of ["brb", "away", "offline", "ooo", "available"] as const) {
      t.svc.set({ status: s });
      expect(t.svc.quiet()).toBe(false);
    }
  });

  it("reset clears status and message", () => {
    const t = setup();
    t.svc.set({ status: "ooo", message: { text: "x" }, autoReply: "y" });
    expect(t.svc.reset().mine).toEqual({ chosen: "available", shown: "available" });
  });

  it("refuses a bad set", () => {
    const t = setup();
    expect(() => t.svc.set({ status: "busy", message: { text: "x".repeat(200) } })).toThrow();
  });
});

describe("the automatic reply", () => {
  const conv = "dXXXXXXXXXXXXXXXXXXXXX";
  function withContact(state: Contact["state"] = "active") {
    const t = setup();
    t.fs.contacts.set("bob", {
      login: "bob",
      displayLogin: "Bob",
      fp: "SHA256:x",
      mbox: "m",
      state,
      addedAt: 0,
    } as Contact);
    t.fs.convs.set(conv, {
      id: conv,
      kind: "direct",
      members: ["alice", "bob"],
      creator: "",
      createdAt: 0,
      readSeq: 0,
    });
    t.fs.msgs.set(conv, []);
    let seq = 0;
    const receive = (text: string, sender = "bob") => {
      t.fs.msgs.get(conv)?.push({
        conv,
        id: `id${++seq}`,
        sender,
        at: t.now(),
        text,
        sig: "",
        receivedAt: t.now(),
        seq,
      });
      t.svc.chatChanged(conv);
    };
    return { ...t, receive };
  }

  it("is sent once per person during one out-of-office period", () => {
    const t = withContact();
    t.svc.set({ status: "ooo", autoReply: "Out until Sunday." });
    t.advance(10);
    t.receive("hi");
    t.receive("are you there?");
    expect(t.sent).toEqual([{ login: "bob", text: `${AUTO_REPLY_PREFIX}Out until Sunday.` }]);
    expect(JSON.parse(t.fs.prefs.get(REPLIED_PREF) ?? "{}").logins).toEqual(["bob"]);
  });

  it("survives a restart (stored) and starts over in a new period", () => {
    const t = withContact();
    t.svc.set({ status: "ooo", autoReply: "away" });
    t.advance(10);
    t.receive("hi");
    const again = createStatusService({
      store: t.fs.store as unknown as StatusServiceDeps["store"],
      now: t.now,
      self: () => "alice",
      inCall: () => false,
      contactStatuses: () => ({}),
      broadcast: () => undefined,
      push: () => undefined,
      sendChat: async (login, text) => {
        t.sent.push({ login, text });
      },
    });
    again.chatChanged(conv);
    expect(t.sent).toHaveLength(1);
    again.stop();
    t.svc.set({ status: "available" });
    t.advance(10);
    t.svc.set({ status: "ooo", autoReply: "away again" });
    t.advance(10);
    t.receive("back?");
    expect(t.sent.map((s) => s.text)).toEqual([
      `${AUTO_REPLY_PREFIX}away`,
      `${AUTO_REPLY_PREFIX}away again`,
    ]);
  });

  it("never answers an automatic reply, a message from before, or my own", () => {
    const t = withContact();
    t.receive("before");
    t.advance(10);
    t.svc.set({ status: "ooo", autoReply: "away" });
    t.svc.chatChanged(conv);
    t.receive(`${AUTO_REPLY_PREFIX}I'm away too`);
    t.receive("mine", "alice");
    expect(t.sent).toEqual([]);
  });

  it("is not sent to someone who is not an active contact", () => {
    const t = withContact("blocked");
    t.svc.set({ status: "ooo", autoReply: "away" });
    t.advance(10);
    t.receive("hi");
    expect(t.sent).toEqual([]);
  });

  it("needs Out of office and a reply text", () => {
    const t = withContact();
    t.svc.set({ status: "ooo" });
    t.advance(10);
    t.receive("hi");
    t.svc.set({ status: "busy", autoReply: "ignored" });
    t.advance(10);
    t.receive("hi again");
    expect(t.sent).toEqual([]);
  });
});
