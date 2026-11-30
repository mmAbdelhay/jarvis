import { describe, expect, it } from "vitest";
import type { ChatMessage } from "./chat-store";
import { chatRows, directPeer, receiptLine } from "./chat-view";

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
  it("adds day separators and one receipt per run of my messages", () => {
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
    ).toEqual(["Yesterday", "y1", "Today", "m1", "m2", "Read · 11:31", "t1", "m3", "Sent · 11:35"]);
    const firsts = rows.flatMap((r) => (r.kind === "message" ? [r.first] : []));
    expect(firsts).toEqual([true, true, false, true, true]);
  });
});

describe("directPeer", () => {
  const summary = {
    id: "c",
    kind: "direct" as const,
    members: ["Me", "bob"],
    unread: 0,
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
