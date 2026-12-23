import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { makeFixroom } from "../packages/desktop/scripts/sim/sim-fixroom.mjs";

type Row = Record<string, unknown> | undefined;

/** Fakes: a collab.db with one joined room and no session yet, a proxy, and a room that numbers tasks. */
function world(state = "joined", rooms = true, projectKey = "h/o/r") {
  const gCalls: unknown[][] = [];
  const toolCalls: [string, string, Record<string, unknown>][] = [];
  const inserts: unknown[][] = [];
  let sessionBearer: string | undefined;
  const db = (fn: (d: unknown) => unknown) =>
    fn({
      prepare: (sql: string) => ({
        get: (..._a: unknown[]): Row => {
          if (sql.includes("FROM fix_rooms"))
            return rooms
              ? { team: "j-t", roomId: "r1", projectKey, repo: "You/Fixroom-Sim", state }
              : undefined;
          return sessionBearer === undefined ? undefined : { bearer: sessionBearer };
        },
        run: (...a: unknown[]) => {
          if (sql.startsWith("DELETE")) return;
          inserts.push(a);
          sessionBearer = a[3] as string;
        },
      }),
    });
  return { gCalls, toolCalls, inserts, db };
}

const teamOf = (key: string) => `j-${createHash("sha256").update(key).digest("hex").slice(0, 12)}`;
const projectTeam = teamOf("h/o/r");

function setup(state = "joined", rooms = true, projectKey = "h/o/r") {
  const w = world(state, rooms, projectKey);
  const toolCalls = w.toolCalls;
  let n = 0;
  const run = makeFixroom({
    g: async (...a: unknown[]) => {
      w.gCalls.push(a);
      return { ok: true };
    },
    db: w.db,
    servers: async () => ({
      [`rooms-${projectTeam}-you`]: { url: "http://p/mcp" },
      [`rooms-${teamOf("github.com/you/fixroom-sim")}-you`]: { url: "http://p/mcp" },
    }),
    call: async (_url: string, token: string, tool: string, args: Record<string, unknown>) => {
      toolCalls.push([tool, token, args]);
      return tool === "add_task" ? `Added task #${++n}` : "ok";
    },
    you: "you",
    dir: "/d",
    sleep: async () => undefined,
  });
  return { ...w, run, toolCalls };
}

describe("sim fixroom commands", () => {
  it("files n findings as the reviewer and reuses his stored session", async () => {
    const w = setup();
    expect(await w.run(["file", "3"])).toEqual({ filed: [1, 2, 3] });
    expect(w.toolCalls.map((c) => c[0])).toEqual(["add_task", "add_task", "add_task"]);
    expect(w.toolCalls[0]?.[2]).toMatchObject({ room: "r1" });
    expect(w.gCalls[0]).toEqual(["rooms:join", { projectKey: "h/o/r", host: "you" }]);
    await w.run(["file", "1"]);
    expect(w.inserts).toHaveLength(1);
    expect(new Set(w.toolCalls.map((c) => c[1])).size).toBe(1);
  });

  it("a member with no checkout (no stored project key) falls back to the repo's key", async () => {
    const w = setup("joined", true, "");
    expect(await w.run(["file", "1"])).toEqual({ filed: [1] });
    expect(w.toolCalls[0]?.[2]).toMatchObject({ room: "r1" });
    expect(w.gCalls[0]).toEqual([
      "rooms:join",
      { projectKey: "github.com/you/fixroom-sim", host: "you" },
    ]);
  });

  it("maps statuses to the room's steps", async () => {
    const w = setup();
    for (const [to, action] of [
      ["claimed", "claim"],
      ["done", "done"],
      ["confirmed", "confirm"],
      ["open", "release"],
    ] as const) {
      await w.run(["status", "2", to]);
      expect(w.toolCalls.at(-1)?.[2]).toMatchObject({ task: 2, action });
    }
    await expect(w.run(["status", "2", "nope"])).rejects.toThrow(/usage/);
  });

  it("blocks a task by filing the reason and making it wait", async () => {
    const w = setup();
    const out = await w.run(["block", "4", "needs", "a", "human", "call"]);
    expect(out).toMatchObject({ task: 4, blockedBy: 1 });
    expect(w.toolCalls[0]?.[2]).toMatchObject({ title: "needs a human call" });
    expect(w.toolCalls[1]?.[2]).toMatchObject({ task: 4, action: "edit", waits_for: [1] });
    await expect(w.run(["block", "4"])).rejects.toThrow(/usage/);
  });

  it("joins a room that was only offered, and refuses work before that", async () => {
    const w = setup("offered");
    await expect(w.run(["file", "1"])).rejects.toThrow(/not joined/);
    expect(await w.run(["join"])).toEqual({ team: "j-t", joined: true });
    expect(w.gCalls.at(-1)).toEqual(["fixroom:join", { team: "j-t" }]);
  });

  it("says so when there is no room, and checks the count", async () => {
    await expect(setup("joined", false).run(["file", "1"])).rejects.toThrow(/no fix room/);
    await expect(setup().run(["file", "0"])).rejects.toThrow(/usage/);
    await expect(setup().run([])).rejects.toThrow(/usage/);
  });
});
