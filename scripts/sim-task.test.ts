import { describe, expect, it } from "vitest";
import { makeTask, parseTask } from "../packages/desktop/scripts/sim/sim-task.mjs";

type Call = [string, ...unknown[]];

/** A fake Gaber daemon: records calls and answers the few reads the commands make. */
function world(points: Record<string, unknown>[] = [], shares: Record<string, unknown> = {}) {
  const calls: Call[] = [];
  const sleeps: number[] = [];
  let n = 0;
  const g = async (channel: string, ...args: unknown[]) => {
    calls.push([channel, ...args]);
    if (channel === "todos:snapshot") return { lists: [], points, shares };
    if (channel === "todos:createList") return { id: "L1" };
    if (channel === "todos:addPoint") return { id: `P${++n}` };
    if (channel === "todos:share") return { taskId: "T1", root: "R1" };
    return { ok: true };
  };
  const run = makeTask({
    g,
    needConv: async () => "C1",
    you: "you",
    gaber: "sim-gaber",
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  });
  return { calls, sleeps, run };
}
const shared = [
  { id: "A", title: "Old", createdAt: 1 },
  { id: "B", title: "New", createdAt: 5 },
  { id: "B1", title: "s1", parentId: "B", createdAt: 6 },
  { id: "B2", title: "s2", parentId: "B", createdAt: 7 },
];
const active = { A: { state: "active" }, B: { state: "active" } };

describe("sim task commands", () => {
  it("parses words and flags", () => {
    expect(parseTask(["share", "Fix", "login", "--assign", "you"])).toEqual({
      sub: "share",
      words: ["Fix", "login"],
      flags: { assign: "you" },
    });
  });

  it("share makes the point, its sub-tasks and shares it assigned to you, owned by Gaber", async () => {
    const w = world();
    const out = await w.run(["share", "Fix", "login", "--assign", "you", "--subs", "2"]);
    expect(out).toMatchObject({
      title: "Fix login",
      taskId: "T1",
      assignee: "you",
      owner: "gaber",
    });
    expect(w.calls.filter((c) => c[0] === "todos:addPoint")).toHaveLength(3);
    expect(w.calls.at(-1)).toEqual([
      "todos:share",
      { pointId: "P1", conv: "C1", assignee: "you", owner: "me" },
    ]);
  });

  it("share --owner you hands ownership to the assignee, and refuses a mismatch", async () => {
    const w = world();
    await w.run(["share", "X", "--owner", "you"]);
    expect(w.calls.at(-1)).toEqual([
      "todos:share",
      { pointId: "P1", conv: "C1", assignee: "you", owner: "assignee" },
    ]);
    await expect(w.run(["share", "X", "--owner", "you", "--assign", "gaber"])).rejects.toThrow(
      /--owner you/,
    );
    await expect(w.run(["share"])).rejects.toThrow(/usage/);
    await expect(w.run(["share", "X", "--subs", "99"])).rejects.toThrow(/--subs/);
  });

  it("status, sub, assign, owner and unshare act on the newest active shared task", async () => {
    const w = world(shared, active);
    await w.run(["status", "doing"]);
    await w.run(["sub", "2", "done"]);
    await w.run(["assign", "none"]);
    await w.run(["assign", "you"]);
    await w.run(["owner", "you"]);
    await w.run(["unshare"]);
    const acts = w.calls.filter((c) => c[0] !== "todos:snapshot");
    expect(acts).toEqual([
      ["todos:updatePoint", "B", { status: "doing" }],
      ["todos:updatePoint", "B2", { status: "done" }],
      ["todos:assign", { pointId: "B", assignee: null }],
      ["todos:assign", { pointId: "B", assignee: "you" }],
      ["todos:makeOwner", { pointId: "B", login: "you" }],
      ["todos:unshare", { pointId: "B" }],
    ]);
  });

  it("ignores unshared points and says so when there is none", async () => {
    const w = world(shared, { A: { state: "active" }, B: { state: "unshared" } });
    await w.run(["status", "done"]);
    expect(w.calls.at(-1)).toEqual(["todos:updatePoint", "A", { status: "done" }]);
    await expect(world().run(["status", "done"])).rejects.toThrow(/no shared task/);
  });

  it("rejects bad arguments", async () => {
    const w = world(shared, active);
    await expect(w.run(["status", "finished"])).rejects.toThrow(/task status/);
    await expect(w.run(["sub", "3", "done"])).rejects.toThrow(/2 sub-tasks/);
    await expect(w.run(["sub", "1", "todo"])).rejects.toThrow(/usage/);
    await expect(w.run(["owner", "none"])).rejects.toThrow(/you or gaber/);
    await expect(w.run(["nope"])).rejects.toThrow(/usage/);
  });

  it("flood makes n quiet edits, spaced out", async () => {
    const w = world(shared, active);
    expect(await w.run(["flood", "3"])).toMatchObject({ edits: 3 });
    const edits = w.calls.filter((c) => c[0] === "todos:updatePoint");
    expect(edits.map((c) => (c[2] as { notes: string }).notes)).toEqual([
      "flood 1/3",
      "flood 2/3",
      "flood 3/3",
    ]);
    expect(w.sleeps).toHaveLength(2);
    await expect(w.run(["flood", "0"])).rejects.toThrow(/usage/);
  });
});
