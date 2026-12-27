import { describe, expect, it } from "vitest";
import { syncNow, waitingLines } from "./sync-screen";
import type { QueuedOp, ReplayResult, TodosOffline } from "./todos-offline";

describe("sync screen", () => {
  it("lists what waits in the words that were typed", () => {
    const base = { queuedAt: 1 };
    const queue = [
      { ...base, opId: "a", kind: "quickAdd", text: "Call" },
      { ...base, opId: "b", kind: "addSubtask", parentId: "p", listId: "l", title: "Sub" },
      { ...base, opId: "c", kind: "comment", pointId: "p", text: "Note" },
      { ...base, opId: "d", kind: "setStatus", id: "p", status: "done" },
    ] as QueuedOp[];
    expect(waitingLines("en", queue)).toEqual([
      { id: "a", text: "Todo: Call" },
      { id: "b", text: "Sub-task: Sub" },
      { id: "c", text: "Comment: Note" },
      { id: "d", text: "Status change: Done" },
    ]);
  });
});

describe("sync now", () => {
  const offline = (result: ReplayResult, waiting = 0) =>
    ({
      replay: async () => result,
      queue: () => Array.from({ length: waiting }),
    }) as unknown as TodosOffline;
  const call = async () => ({ ok: true as const, value: undefined });

  it("is done when the laptop answered and nothing is left", async () => {
    expect(await syncNow(offline({ sent: 0, dropped: 0 }), call)).toBe("done");
  });

  it("failed when the laptop was not reached or something still waits", async () => {
    expect(await syncNow(offline({ sent: 0, dropped: 0, failed: true }), call)).toBe("failed");
    expect(await syncNow(offline({ sent: 0, dropped: 0 }, 1), call)).toBe("failed");
  });
});
