import { describe, expect, it, vi } from "vitest";
import { createFixRoomApi, type FixRoomApiDeps } from "./fix-room-api.js";
import type { PushRequest } from "./fix-push.js";

const TEAM = "j-0123456789ab";
const ROOM_ID = "a".repeat(32);

function harness(over: { room?: boolean; endpoint?: boolean } = {}) {
  const read = vi.fn(async () => ({
    kind: "ok" as const,
    value: [{ seq: 1, from: "sara-user", text: "hi", at: 5 }],
  }));
  const tasks = vi.fn(async () => ({ kind: "ok" as const, value: [] }));
  const post = vi.fn(async () => ({ kind: "ok" as const, value: 7 }));
  const fixEndpoint = vi.fn(async (_team: string, as: "view" | "user") =>
    over.endpoint === false ? undefined : { url: `http://127.0.0.1:9/${as}`, bearer: `tok-${as}` },
  );
  const deps: FixRoomApiDeps = {
    store: {
      fixRoom: (team: string) =>
        over.room === false || team !== TEAM
          ? undefined
          : ({ team, roomId: ROOM_ID, conv: "c1", root: "r1" } as never),
      putFixRoom: vi.fn(),
      contacts: () => [{ login: "sara", displayLogin: "Sara" }] as never,
    },
    rooms: {
      openOptions: vi.fn(),
      open: vi.fn(),
      setMembers: vi.fn(),
      join: vi.fn(),
      decline: vi.fn(),
      fixEndpoint,
      viewFor: vi.fn((conv: string, root: string) =>
        conv === "c1" && root === "r1"
          ? {
              title: "Fix · you/fixroom-sim#9",
              state: "open",
              host: "you",
              hosted: true,
              total: 3,
              members: ["you", "sim-gaber"],
            }
          : undefined,
      ),
    } as never,
    sessions: { options: vi.fn(), connect: vi.fn(), disconnect: vi.fn() } as never,
    push: { pending: () => [], decide: vi.fn() },
    api: { read, tasks, post } as never,
  };
  return { api: createFixRoomApi(deps), deps, read, tasks, post, fixEndpoint };
}

describe("fix room api", () => {
  it("reads messages with the stored room id through the view endpoint", async () => {
    const h = harness();
    const out = await h.api.messages({ team: TEAM, since: 3 });
    expect(h.fixEndpoint).toHaveBeenCalledWith(TEAM, "view");
    expect(h.read).toHaveBeenCalledWith("http://127.0.0.1:9/view", "tok-view", ROOM_ID, 3);
    expect(out).toMatchObject({ stale: false, status: "ready" });
    expect(out.people).toEqual([{ name: "sara-user", login: "Sara", kind: "user" }]);
  });

  it("carries the room's title, state and members (host first, once) for the phone", async () => {
    const h = harness();
    const msgs = await h.api.messages({ team: TEAM });
    expect(msgs.fix).toEqual({
      title: "Fix · you/fixroom-sim#9",
      state: "open",
      host: "you",
      members: ["you", "sim-gaber"],
      hosted: true,
      total: 3,
    });
    // Only the messages read carries it (the phone polls those).
    expect("fix" in (await h.api.tasks({ team: TEAM }))).toBe(false);
    expect(JSON.stringify(msgs.fix)).not.toMatch(/tok-|http/);
  });

  it("a host's room that closes still reads, and says it is closed (live close on the phone)", async () => {
    const h = harness();
    vi.mocked(h.deps.rooms.viewFor).mockReturnValue({
      title: "Fix · you/fixroom-sim#9",
      state: "closed",
      host: "you",
      hosted: true,
      total: 3,
      members: ["you"],
    } as never);
    const out = await h.api.messages({ team: TEAM, since: 1 });
    expect(out).toMatchObject({ status: "ready", fix: { state: "closed" } });
  });

  it("posts as the person through the user endpoint", async () => {
    const h = harness();
    expect(await h.api.post({ team: TEAM, text: "go" })).toEqual({ seq: 7 });
    expect(h.fixEndpoint).toHaveBeenCalledWith(TEAM, "user");
    expect(h.post).toHaveBeenCalledWith("http://127.0.0.1:9/user", "tok-user", ROOM_ID, "go");
    await expect(h.api.post({ team: TEAM, text: "  " })).rejects.toThrow();
  });

  it("an unknown room or an unreachable host reads as stale, never as another room", async () => {
    await expect(harness({ room: false }).api.messages({ team: TEAM })).rejects.toThrow(
      "Unknown fix room",
    );
    const off = await harness({ endpoint: false }).api.tasks({ team: TEAM });
    expect(off).toEqual({ tasks: [], people: [], stale: true, status: "host-offline" });
    await expect(harness({ endpoint: false }).api.post({ team: TEAM, text: "x" })).rejects.toThrow(
      "offline",
    );
  });

  it("a member room that is only offered reads as not-allowed, not host-offline", async () => {
    const h = harness({ endpoint: false });
    (h.deps.store as { fixRoom: unknown }).fixRoom = () => ({
      roomId: ROOM_ID,
      hosted: false,
      state: "offered",
    });
    expect(await h.api.messages({ team: TEAM })).toMatchObject({
      status: "not-allowed",
      stale: true,
    });
    expect(await h.api.tasks({ team: TEAM })).toMatchObject({ status: "not-allowed" });
    await expect(h.api.post({ team: TEAM, text: "x" })).rejects.toThrow("Not allowed");
  });

  it("refuses a post to a closed room, whichever side", async () => {
    for (const hosted of [true, false]) {
      const h = harness();
      (h.deps.store as { fixRoom: unknown }).fixRoom = () => ({
        roomId: ROOM_ID,
        hosted,
        state: "closed",
        tasks: "[]",
      });
      await expect(h.api.post({ team: TEAM, text: "late" })).rejects.toThrow("closed");
      expect(h.post).not.toHaveBeenCalled();
    }
  });

  it("a closed hosted room still reads its history through the view endpoint", async () => {
    const h = harness();
    (h.deps.store as { fixRoom: unknown }).fixRoom = () => ({
      roomId: ROOM_ID,
      hosted: true,
      state: "closed",
      tasks: "[]",
    });
    expect(await h.api.messages({ team: TEAM })).toMatchObject({ stale: false, status: "ready" });
    expect(h.read).toHaveBeenCalled();
  });

  it("a member's closed room serves the copy kept at close, no network", async () => {
    const h = harness({ endpoint: false });
    const history = {
      tasks: [{ number: 1, status: "confirmed", blocked: false, priority: "normal", title: "a" }],
      messages: [
        { seq: 1, from: "sara-user", text: "first", at: 1 },
        { seq: 2, from: "sara-user", text: "second", at: 2 },
      ],
    };
    (h.deps.store as { fixRoom: unknown }).fixRoom = () => ({
      roomId: ROOM_ID,
      hosted: false,
      state: "closed",
      tasks: JSON.stringify({ history: { ...history, savedAt: 4242 } }),
    });
    const msgs = await h.api.messages({ team: TEAM, since: 1 });
    expect(msgs).toMatchObject({ stale: false, status: "ready", asOf: 4242, closed: true });
    expect(msgs.messages.map((m) => m.text)).toEqual(["second"]);
    const tasks = await h.api.tasks({ team: TEAM });
    expect(tasks).toMatchObject({ stale: false, status: "ready" });
    expect(tasks.tasks.map((t) => t.status)).toEqual(["confirmed"]);
    expect(h.fixEndpoint).not.toHaveBeenCalled();
    // A closed room with nothing kept says so: not "no messages", not offline.
    (h.deps.store as { fixRoom: unknown }).fixRoom = () => ({
      roomId: ROOM_ID,
      hosted: false,
      state: "closed",
      tasks: "[]",
    });
    expect(await h.api.tasks({ team: TEAM })).toEqual({
      tasks: [],
      people: [],
      stale: false,
      status: "ready",
      closed: true,
      notKept: true,
    });
    expect(await h.api.messages({ team: TEAM })).toMatchObject({
      notKept: true,
      closed: true,
      messages: [],
    });
  });

  it("while joined, each good read refreshes the member's copy: the newest 200 messages", async () => {
    const h = harness();
    let row = { roomId: ROOM_ID, hosted: false, state: "joined", tasks: "[]" };
    (h.deps.store as { fixRoom: unknown }).fixRoom = () => row;
    (h.deps.store as { putFixRoom: unknown }).putFixRoom = (r: typeof row) => {
      row = r;
    };
    const api = createFixRoomApi({ ...h.deps, now: () => 99 });
    const many = (from: number, to: number) =>
      Array.from({ length: to - from + 1 }, (_, i) => ({
        seq: from + i,
        from: "sara-user",
        text: `m${from + i}`,
        at: 1,
      }));
    h.read.mockResolvedValueOnce({ kind: "ok", value: many(1, 150) } as never);
    await api.messages({ team: TEAM });
    h.read.mockResolvedValueOnce({ kind: "ok", value: many(151, 260) } as never);
    await api.messages({ team: TEAM, since: 150 });
    const kept = JSON.parse(row.tasks).history;
    expect(kept.savedAt).toBe(99);
    expect(kept.messages).toHaveLength(200);
    expect(kept.messages[0].seq).toBe(61);
    expect(kept.messages.at(-1).seq).toBe(260);
    // A failed read changes nothing.
    h.read.mockResolvedValueOnce({ kind: "unreachable" } as never);
    await api.messages({ team: TEAM });
    expect(JSON.parse(row.tasks).history.messages).toHaveLength(200);
  });

  it("marks the tasks others waited for as human decisions", async () => {
    const h = harness();
    (h.deps.rooms as { reasons: unknown }).reasons = async () => [1];
    (h.deps.store as { fixRoom: unknown }).fixRoom = () => ({
      roomId: ROOM_ID,
      hosted: true,
      state: "open",
      tasks: "[]",
    });
    h.tasks.mockResolvedValueOnce({
      kind: "ok",
      value: [
        {
          number: 1,
          status: "open",
          blocked: false,
          priority: "normal",
          title: "ask",
          createdBy: "x",
        },
        {
          number: 2,
          status: "open",
          blocked: true,
          priority: "normal",
          title: "fix",
          createdBy: "x",
        },
      ],
    } as never);
    const out = await h.api.tasks({ team: TEAM });
    expect(out.tasks.map((t) => t.human)).toEqual([true, undefined]);
  });

  it("the task board comes back with its people", async () => {
    const h = harness();
    expect(await h.api.tasks({ team: TEAM })).toMatchObject({ tasks: [], status: "ready" });
    // Confirmed findings stay on the list (they are shown with their final state).
    expect(h.tasks).toHaveBeenCalledWith("http://127.0.0.1:9/view", "tok-view", ROOM_ID, {
      includeConfirmed: true,
    });
  });
});

// Payload rule: nothing a renderer or a phone receives carries a token, secret, path, URL or
// command. Seeded with such values in every place a response is built from, with non-empty state.
describe("payload rule", () => {
  const SENTINELS = [
    "tok-view",
    "tok-user",
    "SECRET-bearer",
    "/Users/me/private/worktree",
    "http://127.0.0.1:9/view",
    "git push --force origin main",
  ];
  it("no sentinel appears in any fixroom response or update", async () => {
    const request: PushRequest = {
      id: "req1",
      team: TEAM,
      sessionId: "sess",
      agent: "me-agent",
      branch: "fix/x",
      head: "b".repeat(40),
      commits: 1,
      tasks: [3],
      at: 1,
      text: "Push 1 commit to fix/x",
    };
    const api = createFixRoomApi({
      ...({
        store: {
          fixRoom: () => ({ roomId: ROOM_ID }) as never,
          putFixRoom: () => undefined,
          contacts: () => [],
        },
        rooms: {
          fixEndpoint: async () => ({ url: SENTINELS[4], bearer: SENTINELS[0] }),
          viewFor: () => ({
            title: "Fix · a/b#1",
            state: "closed",
            host: "me",
            hosted: true,
            total: 1,
            members: ["me", "sara"],
            agents: [{ sessionId: SENTINELS[1], label: SENTINELS[2], state: "active" }],
            pendingPush: { id: SENTINELS[3] },
          }),
        } as never,
        sessions: {
          options: async () => ({
            sessions: [{ id: "s", label: "one", owner: "jarvis", state: "idle", agoMs: 1 }],
            accounts: [{ agentId: "a", label: "a", isDefault: true }],
            defaultWorktree: "fix/x",
            brief: "work on it",
          }),
        } as never,
        push: { pending: () => [request], decide: async () => ({ ok: true as const }) },
        api: {
          read: async () => ({
            kind: "ok" as const,
            value: [{ seq: 1, from: "x", text: "hello", at: 1 }],
          }),
          tasks: async () => ({ kind: "ok" as const, value: [] }),
        } as never,
      } satisfies FixRoomApiDeps),
    });
    const all = JSON.stringify([
      api.pending(),
      { pending: api.pending() },
      await api.connectOptions(TEAM),
      await api.decidePush({ id: "req1", push: true }),
      await api.messages({ team: TEAM }),
      await api.tasks({ team: TEAM }),
    ]);
    for (const s of SENTINELS) expect(all).not.toContain(s);
    expect(all).toContain("req1");
    // The room's own note is on the messages read, and carries only its few fields.
    expect(await api.messages({ team: TEAM })).toMatchObject({
      fix: { state: "closed", title: "Fix · a/b#1", members: ["me", "sara"] },
    });
  });
});
