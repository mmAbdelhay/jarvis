import { beforeAll, describe, expect, it } from "vitest";
import { setTimeFormat } from "./collab-ui";

// These expectations are written for the 24-hour clock, whatever the machine's locale.
beforeAll(() => setTimeFormat("24h"));
import {
  attachmentKind,
  attachmentView,
  headerStatus,
  insertText,
  isEditable,
  isQuietLine,
  linkAttachments,
  messageActions,
  oneLine,
  pinnedMessages,
  QUICK_REACTIONS,
  quoteOf,
  scheduleLabel,
  searchMessages,
  threadOf,
  threadSummary,
  typingLine,
} from "./chat-model";
import { type ChatMessage, parseMessages, type Transfer } from "./chat-store";

const SHA = "a".repeat(64);
const msg = (id: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id,
  from: "bob",
  at: 1_000,
  text: id,
  mine: false,
  delivered: [],
  read: [],
  reactions: [],
  ...extra,
});
const xfer = (id: string, extra: Partial<Transfer> = {}): Transfer => ({
  xfer: id,
  peer: "bob",
  direction: "in",
  name: "pic.gif",
  size: 10,
  state: "done",
  received: 10,
  sha256: SHA,
  createdAt: 1_000,
  ...extra,
});

describe("attachment kinds", () => {
  it("tells a voice note, a video clip, a picture and a file apart by name", () => {
    expect(attachmentKind("voice-message-20261203-140512.webm")).toBe("voice");
    expect(attachmentKind("voice-message-20261203-140512.m4a")).toBe("voice");
    expect(attachmentKind("video-clip-20261203-140512.webm")).toBe("video");
    expect(attachmentKind("funny.GIF")).toBe("image");
    expect(attachmentKind("IMG_2.jpeg")).toBe("image");
    expect(attachmentKind("voice-message-1.webm.exe")).toBe("file");
    expect(attachmentKind("notes.txt")).toBe("file");
  });
});

describe("linking an announcement to its transfer", () => {
  it("matches by hash, mine to outgoing and theirs to the sender's incoming, once each", () => {
    const m1 = msg("m1", { att: { name: "pic.gif", sha256: SHA } });
    const m2 = msg("m2", { att: { name: "pic.gif", sha256: SHA }, at: 9_000 });
    const mine = msg("m3", { mine: true, from: "me", att: { name: "pic.gif", sha256: SHA } });
    const linked = linkAttachments(
      [m1, m2, mine],
      [
        xfer("t-near", { createdAt: 1_100 }),
        xfer("t-far", { createdAt: 9_100 }),
        xfer("t-out", { direction: "out", peer: "bob" }),
      ],
    );
    expect(linked.get("m1")?.xfer).toBe("t-near");
    expect(linked.get("m2")?.xfer).toBe("t-far");
    expect(linked.get("m3")?.xfer).toBe("t-out");
    // Someone else's file with the same hash is not mine to show.
    expect(linkAttachments([m1], [xfer("x", { peer: "carol" })]).size).toBe(0);
    // A deleted announcement links nothing.
    expect(
      linkAttachments([msg("d", { deleted: true, att: { name: "a", sha256: SHA } })], [xfer("t")])
        .size,
    ).toBe(0);
  });

  it("a failed or interrupted GIF / voice note keeps the shape of what it was", () => {
    const gif = msg("g", { att: { name: "pic.gif", sha256: SHA } });
    expect(attachmentView(gif, xfer("t", { state: "failed", error: "interrupted" }))).toMatchObject(
      { kind: "image", ready: false },
    );
    const voice = msg("v", { att: { name: "voice-message-20261203-140512.webm", sha256: SHA } });
    expect(
      attachmentView(
        voice,
        xfer("t", { name: "voice-message-20261203-140512.webm", state: "failed" }),
      ),
    ).toMatchObject({ kind: "voice", ready: false });
    // Done and in: ready; mine going out: ready whatever its state (the laptop has the file).
    expect(attachmentView(gif, xfer("t"))).toMatchObject({ kind: "image", ready: true });
    expect(
      attachmentView(
        msg("m", { mine: true, att: { name: "pic.gif", sha256: SHA } }),
        xfer("t", { direction: "out", state: "streaming" }),
      ),
    ).toMatchObject({ ready: true });
    expect(attachmentView(gif, undefined)).toEqual({ kind: "waiting", name: "pic.gif" });
    expect(
      attachmentView(
        msg("f", { att: { name: "a.txt", sha256: SHA } }),
        xfer("t", { name: "a.txt" }),
      ),
    ).toMatchObject({ kind: "file" });
  });
});

describe("long-press actions", () => {
  const opts = { inThread: false, editable: true, canAskAgent: true };
  it("never lets a PR marker be edited", () => {
    expect(isEditable(msg("a", { mine: true, prMarker: "fixed" }))).toBe(false);
    expect(isEditable(msg("a", { mine: true }))).toBe(true);
  });
  it("offers Track as PR review on an untracked PR link, not in a thread or once tracked", () => {
    const pr = (mode: "none" | "stopped" | "tracking" | "offered") => ({
      pr: { repo: "a/b", number: 1, url: "https://github.com/a/b/pull/1", mode },
    });
    expect(messageActions(msg("a", pr("none")), opts)).toContain("trackPr");
    expect(messageActions(msg("a", pr("stopped")), opts)).toContain("trackPr");
    expect(messageActions(msg("a", pr("tracking")), opts)).not.toContain("trackPr");
    expect(messageActions(msg("a", pr("offered")), opts)).not.toContain("trackPr");
    expect(messageActions(msg("a", pr("none")), { ...opts, inThread: true })).not.toContain(
      "trackPr",
    );
    expect(messageActions(msg("a"), opts)).not.toContain("trackPr");
  });

  it("offers edit and delete on my own messages only", () => {
    expect(messageActions(msg("a"), opts)).toEqual([
      "react",
      "thread",
      "askAgent",
      "pin",
      "copy",
      "addTodo",
    ]);
    expect(messageActions(msg("a", { mine: true }), opts)).toEqual([
      "react",
      "thread",
      "askAgent",
      "pin",
      "copy",
      "addTodo",
      "edit",
      "delete",
    ]);
    expect(messageActions(msg("a", { mine: true }), { ...opts, editable: false })).toContain(
      "delete",
    );
    expect(messageActions(msg("a", { mine: true }), { ...opts, editable: false })).not.toContain(
      "edit",
    );
  });
  it("says Unpin for a pinned one, hides reply-in-thread inside a thread, and nothing for a deleted one", () => {
    expect(messageActions(msg("a", { pinned: true }), { ...opts, inThread: true })).toEqual([
      "react",
      "askAgent",
      "unpin",
      "copy",
      "addTodo",
    ]);
    expect(messageActions(msg("a", { deleted: true }), opts)).toEqual([]);
  });
  it("messageActions includes addTodo, and not for deleted messages", () => {
    expect(messageActions(msg("a"), opts)).toContain("addTodo");
    expect(messageActions(msg("a", { att: { name: "x", sha256: SHA } }), opts)).toContain(
      "addTodo",
    );
    expect(messageActions(msg("a", { deleted: true }), opts)).not.toContain("addTodo");
  });
  it("a task line has no action sheet", () => {
    expect(messageActions(msg("a", { taskLine: { quiet: true } }), opts)).toEqual([]);
    expect(messageActions(msg("a", { mine: true, taskLine: { quiet: false } }), opts)).toEqual([]);
  });
  it("task lines are not editable", () => {
    expect(isEditable(msg("a", { mine: true, taskLine: { quiet: true } }))).toBe(false);
    expect(isEditable(msg("a", { mine: true, taskLine: { quiet: false } }))).toBe(false);
    expect(isEditable(msg("a", { mine: true }))).toBe(true);
  });
  it("a file has no text to copy, and a GIF or agent reply cannot be edited", () => {
    expect(messageActions(msg("a", { att: { name: "x", sha256: SHA } }), opts)).not.toContain(
      "copy",
    );
    expect(
      isEditable(msg("a", { mine: true, text: "[GIF 10x10] https://media.giphy.com/x.gif" })),
    ).toBe(false);
    expect(isEditable(msg("a", { mine: true, text: "[Agent reply abcdefgh]\nx" }))).toBe(false);
    expect(isEditable(msg("a", { mine: true }))).toBe(true);
    expect(isEditable(msg("a"))).toBe(false);
    expect(QUICK_REACTIONS).toEqual(["👍", "❤️", "😂", "😮", "👏", "🎉"]);
  });
});

describe("threads, pins, search, quotes", () => {
  it("summarises a thread as 'N replies · last hh:mm'", () => {
    const at = new Date(2026, 11, 6, 11, 42).getTime();
    expect(threadSummary(msg("r", { replies: 3, lastReplyAt: at }), "en")).toBe(
      "3 replies · last 11:42",
    );
    expect(threadSummary(msg("r", { replies: 1 }), "en")).toBe("1 reply");
    expect(threadSummary(msg("r"), "en")).toBeUndefined();
    expect(threadSummary(msg("r", { replies: 2, lastReplyAt: at }), "ar")).toContain("11:42");
  });
  it("finds a thread's first message and replies", () => {
    const all = [msg("root"), msg("a", { thread: "root" }), msg("b"), msg("c", { thread: "root" })];
    expect(threadOf(all, "root").replies.map((m) => m.id)).toEqual(["a", "c"]);
    expect(threadOf(all, "nope").root).toBeUndefined();
  });
  it("lists pinned messages that are not deleted", () => {
    expect(
      pinnedMessages([
        msg("a", { pinned: true }),
        msg("b"),
        msg("c", { pinned: true, deleted: true }),
      ]).map((m) => m.id),
    ).toEqual(["a"]);
  });
  it("searches plain text (markup removed), every word, newest first, never a deleted one", () => {
    const all = [
      msg("1", { text: "Pushed the **relay** fix" }),
      msg("2", { text: "lunch?" }),
      msg("3", { text: "relay timeout is 45 s" }),
      msg("4", { text: "relay secret", deleted: true }),
    ];
    expect(searchMessages(all, "relay").map((m) => m.id)).toEqual(["3", "1"]);
    expect(searchMessages(all, "RELAY fix").map((m) => m.id)).toEqual(["1"]);
    expect(searchMessages(all, "   ")).toEqual([]);
  });
  it("one-lines and quotes a message", () => {
    expect(oneLine("**bold**\n\n  and   more")).toBe("bold and more");
    expect(oneLine("x".repeat(200), 10)).toBe("xxxxxxxxx…");
    expect(quoteOf(msg("a", { from: "bob", text: "see `peer-link.ts`\nplease" }))).toBe(
      "> @bob: see peer-link.ts please\n",
    );
  });
});

describe("the header's status line", () => {
  const base = {
    language: "en" as const,
    typing: [],
    group: false,
    memberCount: 2,
    online: true,
    status: undefined,
  };
  it("is 'typing…' first, then the custom status text, then presence", () => {
    expect(headerStatus({ ...base, typing: ["bob"] })).toEqual({ kind: "typing", text: "typing…" });
    expect(headerStatus({ ...base, typing: ["bob"], group: true, memberCount: 3 })).toEqual({
      kind: "typing",
      text: "@bob is typing…",
    });
    expect(
      headerStatus({
        ...base,
        status: { status: "ooo", emoji: "🏝", text: "Out of office until Sun" },
      }),
    ).toEqual({
      kind: "custom",
      text: "🏝 Out of office until Sun",
    });
    expect(headerStatus({ ...base, status: { status: "busy" } })).toEqual({
      kind: "presence",
      text: "Busy",
    });
    expect(headerStatus({ ...base, status: { status: "available" } }).text).toBe("Available");
    expect(headerStatus(base).text).toBe("Online");
    expect(headerStatus({ ...base, online: false }).text).toBe("Offline");
    expect(headerStatus({ ...base, group: true, memberCount: 3 }).kind).toBe("presence");
  });
  it("the typing line names one person or says several", () => {
    expect(typingLine([], "en")).toBeUndefined();
    expect(typingLine(["bob"], "en")).toBe("@bob is typing…");
    expect(typingLine(["bob", "sara"], "en")).toBe("Several people are typing…");
  });
});

describe("composer and schedule helpers", () => {
  it("inserts text over the selection and puts the caret after it", () => {
    expect(insertText("hello world", 6, 11, "there")).toEqual({
      value: "hello there",
      start: 11,
      end: 11,
    });
    expect(insertText("hi", 99, 99, "!")).toEqual({ value: "hi!", start: 3, end: 3 });
  });
  it("labels a scheduled time as today, tomorrow or a date", () => {
    const now = new Date(2026, 11, 6, 13, 0).getTime();
    expect(scheduleLabel(new Date(2026, 11, 6, 15, 0).getTime(), now, "en")).toBe("Today 15:00");
    expect(scheduleLabel(new Date(2026, 11, 7, 9, 0).getTime(), now, "en")).toBe("Tomorrow 09:00");
    expect(scheduleLabel(new Date(2026, 11, 9, 9, 0).getTime(), now, "en")).toBe("9/12/2026 09:00");
  });
});

describe("fix-room marker lines", () => {
  const wire = (roomMarker: unknown) => ({
    id: "m".repeat(22),
    from: "bob",
    at: 5,
    text: "✔ Pushed abcdef1 · re-check #3",
    mine: false,
    roomMarker,
  });

  it("carries roomMarker (with the push id) and drops an unknown kind", () => {
    const [a] = parseMessages([wire({ kind: "push", quiet: false, pushId: "P".repeat(22) })]) ?? [];
    expect(a?.roomMarker).toEqual({ kind: "push", quiet: false, pushId: "P".repeat(22) });
    const [b] = parseMessages([wire({ kind: "bogus", quiet: false })]) ?? [];
    expect(b?.roomMarker).toBeUndefined();
    const [c] = parseMessages([wire({ kind: "push", quiet: false, pushId: "../x" })]) ?? [];
    expect(c?.roomMarker).toEqual({ kind: "push", quiet: false });
  });

  it("quiet marker lines are not counted unread", () => {
    const [quiet] = parseMessages([wire({ kind: "task", quiet: true })]) ?? [];
    const [loud] = parseMessages([wire({ kind: "done", quiet: false })]) ?? [];
    expect(isQuietLine(quiet as ChatMessage)).toBe(true);
    expect(isQuietLine(loud as ChatMessage)).toBe(false);
    // The phone takes its unread counts from the laptop, which leaves quiet lines out; a marker
    // line is a status note, never a message to act on or edit.
    expect(
      messageActions(loud as ChatMessage, { inThread: true, editable: true, canAskAgent: false }),
    ).toEqual([]);
    expect(isEditable({ ...(loud as ChatMessage), mine: true })).toBe(false);
  });
});
