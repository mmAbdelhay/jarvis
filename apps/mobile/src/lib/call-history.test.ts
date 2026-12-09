import { describe, expect, it } from "vitest";
import {
  type CallHistoryRow,
  filterCallHistory,
  isMissedCall,
  parseCallStatus,
  talkTime,
} from "./call-store";

const row = (over: Partial<CallHistoryRow>): CallHistoryRow => ({
  call: "c".repeat(22),
  direction: "in",
  peer: "gaber",
  kind: "audio",
  outcome: "completed",
  startedAt: 1_000,
  endedAt: 61_000,
  ...over,
});

describe("phone call history (the laptop's Calls page filters)", () => {
  const rows = [
    row({ outcome: "missed" }),
    row({ direction: "out", kind: "video" }),
    row({ direction: "in", outcome: "declined" }),
  ];
  it("filters missed, incoming, outgoing and video", () => {
    expect(filterCallHistory(rows, "all")).toHaveLength(3);
    expect(filterCallHistory(rows, "missed")).toEqual([rows[0]]);
    expect(filterCallHistory(rows, "incoming")).toHaveLength(2);
    expect(filterCallHistory(rows, "outgoing")).toEqual([rows[1]]);
    expect(filterCallHistory(rows, "video")).toEqual([rows[1]]);
    expect(isMissedCall(rows[2] as CallHistoryRow)).toBe(false);
  });
  it("shows the talk time when the laptop recorded it, and reads the new fields", () => {
    expect(talkTime(row({ answeredAt: 13_000 }))).toBe("0m 48s");
    expect(talkTime(row({ answeredAt: 1_000, endedAt: 1_000 + 3_725_000 }))).toBe("1h 02m");
    expect(talkTime(row({}))).toBe("");
    const parsed = parseCallStatus({
      dnd: false,
      calls: [],
      history: [
        { ...row({}), answeredAt: 5, screen: true },
        { ...row({}), screen: "yes" },
      ],
    });
    expect(parsed?.history[0]).toMatchObject({ answeredAt: 5, screen: true });
    expect(parsed?.history[1]).not.toHaveProperty("screen");
  });
});
