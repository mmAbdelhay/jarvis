// The phone's queue against the laptop's own todo service. Loaded at run time
// only: the desktop's sources are not part of this app's type check.
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { RpcResult } from "./rpc-client";
import { createTodosOffline, tempIdFor } from "./todos-offline";
import { parseTodoSnapshot } from "./todos-store";

const source = (path: string) =>
  fileURLToPath(new URL(`../../../../packages/${path}`, import.meta.url));

describe("sync with the real todo service", () => {
  it("applies an offline session once, also when an answer is lost", async () => {
    const { createTodoService } = await import(source("desktop/src/todo-service.ts"));
    // From source, so the service and the store share one @jarvis/core.
    const { createTodoStore } = await import(source("platform/src/todos-store.ts"));
    const store = createTodoStore(":memory:");
    const service = createTodoService({
      store,
      sessions: () => [],
    });
    try {
      service.ensureProjectLists(["alpha", "beta"]);
      let loseOne = true;
      const call = async (channel: string, args: unknown[]): Promise<RpcResult> => {
        if (channel === "todos:snapshot") return { ok: true, value: service.snapshot() };
        const batch = JSON.parse(JSON.stringify(args[0]));
        const value = await service.sync({ id: "dev1", name: "Phone" }, batch);
        if (loseOne && batch.events.length > 0) {
          loseOne = false;
          return { ok: false, error: { kind: "timeout" } };
        }
        return { ok: true, value };
      };
      let text: string | undefined;
      const offline = createTodosOffline(
        {
          read: async () => text,
          write: async (next) => {
            text = next;
          },
        },
        { deviceId: async () => "dev1" },
      );
      const parent = await offline.enqueue({ kind: "quickAdd", text: "parent #beta" });
      // No snapshot on the phone: the list is found by asking.
      const child = await offline.enqueue({
        kind: "addSubtask",
        parentId: tempIdFor(parent.opId),
        listId: "",
        title: "child",
      });
      await offline.enqueue({ kind: "setStatus", id: tempIdFor(child.opId), status: "done" });
      await offline.enqueue({ kind: "comment", pointId: tempIdFor(parent.opId), text: "note" });
      await offline.enqueue({ kind: "comment", pointId: "missing", text: "orphan" });
      while (offline.queue().length > 0) await offline.replay(call);

      const snapshot = parseTodoSnapshot(service.snapshot())!;
      const top = snapshot.points.find((p) => p.title === "parent")!;
      const subs = snapshot.points.filter((p) => p.parentId === top.id);
      expect(snapshot.points.filter((p) => p.title === "parent")).toHaveLength(1);
      expect(subs.map((p) => [p.title, p.status, p.listId])).toEqual([
        ["child", "done", top.listId],
      ]);
      expect(service.detail(top.id).comments.map((c: { text: string }) => c.text)).toEqual([
        "note",
      ]);
      expect(offline.status().refused).toMatchObject([{ text: "orphan", reason: "not-found" }]);
    } finally {
      store.close();
    }
    // Loading the desktop's sources is most of it, and slow on a busy machine.
  }, 30_000);
});
