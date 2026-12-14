import { beforeAll, describe, expect, it } from "vitest";
import { setTimeFormat } from "./collab-ui";

// These expectations are written for the 24-hour clock, whatever the machine's locale.
beforeAll(() => setTimeFormat("24h"));
import type { ChatMessage } from "./chat-store";
import { chatRows, directPeer, receiptLine } from "./chat-view";
import { plainText } from "./chat-markup";

const NOW = new Date(2026, 10, 30, 12, 0).getTime();
const at = (h: number, m: number, dayOffset = 0) =>
  new Date(2026, 10, 30 + dayOffset, h, m).getTime();
const msg = (
  id: string,
  mine: boolean,
  t: number,
  extra: Partial<ChatMessage> = {},
): ChatMessage => ({
  id,
  reactions: [],
  from: mine ? "me" : "bob",
  at: t,
  text: id,
  mine,
  delivered: [],
  read: [],
  ...extra,
});

describe("receiptLine", () => {
  it("uses the exact words Sent, Delivered and Read", () => {
    const m = msg("a", true, at(11, 31));
    expect(receiptLine(m, 2, "en")).toBe("Sent · 11:31");
    expect(receiptLine({ ...m, delivered: ["bob"] }, 2, "en")).toBe("Delivered · 11:31");
    expect(receiptLine({ ...m, delivered: ["bob"], read: ["bob"] }, 2, "en")).toBe("Read · 11:31");
    // A group is read only when everyone else read it.
    expect(receiptLine({ ...m, delivered: ["b", "c"], read: ["b"] }, 3, "en")).toBe(
      "Delivered · 11:31",
    );
  });
});

describe("chatRows", () => {
  it("adds day separators and one receipt, under my newest message only", () => {
    const rows = chatRows(
      [
        msg("y1", false, at(18, 0, -1)),
        msg("m1", true, at(11, 30)),
        msg("m2", true, at(11, 31), { read: ["bob"], delivered: ["bob"] }),
        msg("t1", false, at(11, 33)),
        msg("m3", true, at(11, 35)),
      ],
      2,
      NOW,
      "en",
    );
    expect(
      rows.map((r) => (r.kind === "message" ? r.key : r.kind === "day" ? r.label : r.text)),
    ).toEqual(["Yesterday", "y1", "Today", "m1", "m2", "t1", "m3", "Sent · 11:35"]);
  });

  it("groups one sender's messages within 5 minutes (tight), and breaks on a gap, a sender or a day", () => {
    const rows = chatRows(
      [
        msg("a", false, at(11, 0)),
        msg("b", false, at(11, 4)),
        msg("c", false, at(11, 10)),
        msg("d", true, at(11, 11)),
        msg("e", false, at(11, 12)),
      ],
      2,
      NOW,
      "en",
    );
    const flags = rows.flatMap((r) =>
      r.kind === "message" ? [`${r.key}${r.first ? "F" : ""}${r.last ? "L" : ""}`] : [],
    );
    expect(flags).toEqual(["aF", "bL", "cFL", "dFL", "eFL"]);
  });

  it("keeps thread replies out of the main feed, and shows them in their thread", () => {
    const all = [
      msg("root", false, at(11, 0), { replies: 2 }),
      msg("r1", true, at(11, 1), { thread: "root" }),
      msg("r2", false, at(11, 2), { thread: "root" }),
      msg("other", false, at(11, 3)),
    ];
    const keys = (rows: ReturnType<typeof chatRows>) =>
      rows.flatMap((r) => (r.kind === "message" ? [r.key] : []));
    expect(keys(chatRows(all, 2, NOW, "en"))).toEqual(["root", "other"]);
    expect(keys(chatRows(all, 2, NOW, "en", { thread: "root" }))).toEqual(["root", "r1", "r2"]);
  });

  it("a deleted message of mine does not carry the receipt", () => {
    const rows = chatRows(
      [msg("a", true, at(11, 0)), msg("b", true, at(11, 1), { deleted: true })],
      2,
      NOW,
      "en",
    );
    expect(rows.filter((r) => r.kind === "receipt")).toHaveLength(1);
    expect(rows.find((r) => r.kind === "receipt")).toMatchObject({ key: "r:a" });
  });
});

describe("directPeer", () => {
  const summary = {
    id: "c",
    kind: "direct" as const,
    members: ["Me", "bob"],
    unread: 0,
    threadUnread: 0,
    unreachable: [],
    cantReach: [],
  };
  it("names the other member of a 1:1 or draft, not a group", () => {
    expect(directPeer({ conv: "c" }, summary, "me")).toBe("bob");
    expect(directPeer({ to: "sara" }, undefined, "me")).toBe("sara");
    expect(directPeer({ conv: "g" }, { ...summary, kind: "group" }, "me")).toBeUndefined();
    expect(directPeer(undefined, undefined, "me")).toBeUndefined();
  });
});

describe("marker lines", () => {
  it("a message that is only marker lines has no row; one with text keeps its readable lines", () => {
    const rows = chatRows(
      [
        msg("a", false, at(11, 0), { text: "jarvis-todo:x1" }),
        msg("b", false, at(11, 1), { text: "Shared a todo\njarvis-todo:x1" }),
      ],
      2,
      NOW,
      "en",
    );
    const ids = rows.filter((r) => r.kind === "message").map((r) => r.key);
    expect(ids).toEqual(["b"]);
    expect(plainText("Shared a todo\njarvis-todo:x1")).toBe("Shared a todo");
  });
});
