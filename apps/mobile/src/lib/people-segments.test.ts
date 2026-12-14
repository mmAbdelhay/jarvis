import { describe, expect, it } from "vitest";
import type { CallHistoryRow } from "./call-store";
import { callListRows, PEOPLE_SEGMENTS, segmentBadges } from "./people-segments";

const DAY = 86_400_000;
const row = (over: Partial<CallHistoryRow>): CallHistoryRow => ({
  call: "c1",
  direction: "in",
  peer: "alice",
  kind: "audio",
  outcome: "missed",
  startedAt: 100 * DAY,
  endedAt: 100 * DAY + 5,
  ...over,
});
const NOW = 101 * DAY;

describe("People segments", () => {
  it("are Chats, Calls, Groups, Threads, in that order", () => {
    expect(PEOPLE_SEGMENTS).toEqual(["chats", "calls", "groups", "threads"]);
  });

  it("badges: unread per list, and only missed calls still waiting in the Inbox", () => {
    const badges = segmentBadges({
      sections: {
        direct: [{ unread: 2 }, { unread: 1 }] as never,
        groups: [{ unread: 4 }] as never,
      },
      history: [
        row({ call: "a" }),
        row({ call: "b" }),
        row({ call: "c", outcome: "completed" }),
        row({ call: "d", startedAt: 1 * DAY }),
      ],
      dismissed: ["alice:b"],
      now: NOW,
      threads: [{ unread: 2 }, { unread: 0 }, { unread: 1 }],
    });
    expect(badges).toEqual({ chats: 3, groups: 4, calls: 1, threads: 3 });
  });
});

describe("callListRows", () => {
  it("newest first, with the contact's name and why a missed call is or is not in the Inbox", () => {
    const rows = callListRows({
      history: [
        row({ call: "a", startedAt: 100 * DAY }),
        row({ call: "b", startedAt: 100 * DAY + 10 }),
        row({ call: "c", startedAt: 1 * DAY }),
        row({ call: "d", direction: "out", outcome: "completed", startedAt: 100 * DAY + 20 }),
      ],
      dismissed: ["alice:a"],
      names: { alice: "Alice A." },
      now: NOW,
    });
    expect(rows.map((r) => r.key)).toEqual(["d", "b", "a", "c"]);
    expect(rows.map((r) => r.inbox)).toEqual(["none", "in-inbox", "dismissed", "old"]);
    expect(rows[1]?.name).toBe("Alice A.");
    expect(rows[1]?.missed).toBe(true);
    expect(rows[0]?.missed).toBe(false);
  });

  it("caps the list", () => {
    const history = Array.from({ length: 50 }, (_, i) => row({ call: `c${i}`, startedAt: i }));
    expect(callListRows({ history, dismissed: [], now: NOW })).toHaveLength(30);
    expect(callListRows({ history, dismissed: [], now: NOW, limit: 5 })).toHaveLength(5);
  });
});
