import { describe, expect, it } from "vitest";
import { MESSAGES } from "../src/messages.js";
import { buildItems, type CallRow, callKey, headerLine } from "./inbox-items.js";

const NOW = 1_800_000_000_000;
const call = (id: string, over: Partial<CallRow> = {}): CallRow => ({
  call: id,
  caller: "gaber",
  direction: "in",
  peer: "gaber",
  kind: "audio",
  outcome: "missed",
  startedAt: NOW - 60_000,
  ...over,
});
const data = (history: CallRow[], dismissed: string[] = []) => ({
  requests: [],
  cards: [],
  invitations: [],
  history,
  dismissed,
});

describe("inbox items: missed calls", () => {
  it("leaves out dismissed calls", () => {
    const rows = [call("a"), call("b")];
    expect(buildItems(data(rows, [callKey(rows[0] as CallRow)]), NOW).map((i) => i.key)).toEqual([
      "call:gaber:b",
    ]);
  });

  it("heads the list with the missed calls when nothing waits, else the waiting count", () => {
    const en = MESSAGES.inboxUi("en");
    const items = buildItems(data([call("a")]), NOW);
    expect(headerLine(0, items, en)).toBe("1 missed call");
    expect(headerLine(0, buildItems(data([call("a"), call("b")]), NOW), en)).toBe("2 missed calls");
    expect(headerLine(2, items, en)).toBe("2 waiting for you");
    expect(headerLine(0, [], en)).toBe("0 waiting for you");
  });

  it("uses the Arabic plural forms", () => {
    const ar = MESSAGES.inboxUi("ar");
    expect(ar.missedCalls(1)).toBe("مكالمة فائتة واحدة");
    expect(ar.missedCalls(2)).toBe("مكالمتان فائتتان");
    expect(ar.missedCalls(5)).toBe("5 مكالمات فائتة");
    expect(ar.missedCalls(11)).toBe("11 مكالمة فائتة");
    expect(MESSAGES.inboxUi("en").ago(5 * 60_000)).toBe("5 min ago");
  });
});
