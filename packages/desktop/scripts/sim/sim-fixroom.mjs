// `pnpm sim fixroom ...`: Sim Gaber acts as the reviewer in a PR fix room (see
// docs/develop/sim-peer.md). Kept apart from sim-world.mjs so the argument rules and the call
// sequences can be unit tested with fakes.
//
// Gaber is a member of a room that `you` hosts. A person has no channel to file room tasks, so,
// as the fix-room e2e does, the sim gives him a stored fix session (a row in his collab.db) and
// speaks to the room through his member proxy with that session's bearer. Test tooling only.
import { createHash, randomBytes } from "node:crypto";

const STATUS_ACTION = { claimed: "claim", done: "done", confirmed: "confirm", open: "release" };
const USAGE =
  'usage: fixroom join | fixroom file <n> | fixroom status <task> claimed|done|confirmed|open\n  | fixroom block <task> "<reason>"';
const MEMBER = "fx-51a6ab3e";
const FILE_MAX = 20;

/**
 * deps:
 *  - `g(channel, arg)`: a call to Gaber's daemon.
 *  - `db(fn)`: runs `fn(database)` on Gaber's collab.db.
 *  - `servers()`: the MCP servers in Gaber's agent config dirs, by name, `{ url, bearer }`.
 *  - `call(url, token, tool, args)`: one room tool call; resolves to its text, rejects on an error.
 *  - `you`, `dir`, `sleep`.
 */
export function makeFixroom({ g, db, servers, call, you, dir, sleep }) {
  const room = () => {
    const row = db((d) =>
      d
        .prepare(
          "SELECT team, roomId, projectKey, repo, state FROM fix_rooms WHERE hosted = 0 ORDER BY createdAt DESC LIMIT 1",
        )
        .get(),
    );
    if (!row) {
      throw new Error(
        "Sim Gaber has no fix room: open one from a PR thread with him as a member, then `fixroom join`",
      );
    }
    return row;
  };

  const join = async () => {
    const { team, state } = room();
    if (state !== "offered" && state !== "joined")
      throw new Error(`Sim Gaber's room is ${state}: open a new fix room from the PR thread`);
    if (state === "joined") return { team, joined: true };
    const result = await g("fixroom:join", { team });
    if (result?.error) throw new Error(`join refused: ${result.error}`);
    return { team, joined: true };
  };

  // Gaber's stored session: the bearer the room's proxy accepts.
  const session = (team) => {
    const found = db((d) =>
      d
        .prepare(
          "SELECT bearer FROM fix_sessions WHERE team = ? AND memberName = ? AND state = 'active'",
        )
        .get(team, MEMBER),
    );
    if (found) return found.bearer;
    // A revoked row of the same name is replaced, not reused.
    db((d) =>
      d.prepare("DELETE FROM fix_sessions WHERE team = ? AND memberName = ?").run(team, MEMBER),
    );
    const bearer = randomBytes(32).toString("hex");
    db((d) =>
      d
        .prepare(
          `INSERT INTO fix_sessions (sessionId, team, side, memberName, bearer, guardSecret, dir, state, createdAt)
           VALUES (?, ?, 'member', ?, ?, ?, ?, 'active', ?)`,
        )
        .run(
          randomBytes(8).toString("hex"),
          team,
          MEMBER,
          bearer,
          randomBytes(32).toString("hex"),
          dir,
          Date.now(),
        ),
    );
    return bearer;
  };

  // The proxy to `you`'s partyline exists once Gaber has joined the project room.
  const endpoint = async (projectKey) => {
    const projectTeam = `j-${createHash("sha256").update(projectKey).digest("hex").slice(0, 12)}`;
    const name = `rooms-${projectTeam}-${you}`;
    await g("rooms:join", { projectKey, host: you });
    for (let i = 0; i < 40; i++) {
      const found = (await servers())[name];
      if (found) return found.url;
      await sleep(500);
    }
    throw new Error(
      "no room proxy for Sim Gaber: restart the sim world (`pnpm sim stop`, `pnpm sim start`) so his daemon gets the agent config dir",
    );
  };

  const open = async () => {
    const r = room();
    if (r.state === "offered") throw new Error("Sim Gaber has not joined the room: `fixroom join`");
    if (r.state !== "joined")
      throw new Error(`Sim Gaber's room is ${r.state}: open a new fix room from the PR thread`);
    const bearer = session(r.team);
    // A member with no local checkout stores no project key; the room's team uses the repo's key then.
    const url = await endpoint(r.projectKey || `github.com/${String(r.repo).toLowerCase()}`);
    return (tool, args) => call(url, bearer, tool, { room: r.roomId, ...args });
  };

  const taskNumber = (text) => {
    const m = /#(\d+)/.exec(text);
    if (!m) throw new Error(`the room did not number the task: ${text}`);
    return Number(m[1]);
  };

  const file = async (count) => {
    const n = Number(count);
    if (!Number.isInteger(n) || n < 1 || n > FILE_MAX)
      throw new Error(`usage: fixroom file <1 to ${FILE_MAX}>`);
    const tool = await open();
    const tasks = [];
    const stamp = Date.now().toString(36).slice(-4);
    for (let i = 1; i <= n; i++)
      tasks.push(taskNumber(await tool("add_task", { title: `Sim finding ${stamp}-${i}` })));
    return { filed: tasks };
  };

  const status = async (task, to) => {
    const number = Number(task);
    const action = STATUS_ACTION[to];
    if (!Number.isInteger(number) || number < 1 || !action)
      throw new Error("usage: fixroom status <task> claimed|done|confirmed|open");
    const tool = await open();
    await tool("update_task", { task: number, action });
    return { task: number, status: to };
  };

  // A task is blocked while it waits for a task that is not confirmed: Gaber files the reason as
  // a task and makes the one asked about wait for it.
  const block = async (task, reason) => {
    const number = Number(task);
    if (!Number.isInteger(number) || number < 1 || !reason)
      throw new Error('usage: fixroom block <task> "<reason>"');
    const tool = await open();
    const blocker = taskNumber(await tool("add_task", { title: reason.slice(0, 200) }));
    await tool("update_task", { task: number, action: "edit", waits_for: [blocker] });
    return { task: number, blockedBy: blocker, reason };
  };

  return async (args) => {
    const [sub, first, ...rest] = args;
    switch (sub) {
      case "join":
        return join();
      case "file":
        return file(first);
      case "status":
        return status(first, rest[0]);
      case "block":
        return block(first, rest.join(" "));
      default:
        throw new Error(USAGE);
    }
  };
}
