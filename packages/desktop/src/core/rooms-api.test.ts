import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPartyline, type Partyline } from "@jarvis/partyline-host";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  checkPostText,
  createRoomsApi,
  MAX_POST_TEXT,
  parseTasks,
  type RoomsApi,
} from "./rooms-api.js";

describe("checkPostText", () => {
  it("accepts 1..8000 characters and refuses the rest", () => {
    expect(checkPostText("hi")).toBe("hi");
    expect(checkPostText("x".repeat(MAX_POST_TEXT))).toHaveLength(8000);
    expect(() => checkPostText("x".repeat(8001))).toThrow("8000");
    expect(() => checkPostText("   \n ")).toThrow();
    expect(() => checkPostText(5)).toThrow();
  });
});

describe("parseTasks", () => {
  const board = (lines: string[]) => `[partyline] note\n\n${lines.join("\n")}`;
  it("maps board lines strictly and drops anything else", () => {
    const out = parseTasks(
      board([
        "#1 [open] (normal) write the migration | created by: host.user",
        "#2 [claimed, blocked] (high) review | holder: bob-agent | created by: host.user | waits for: #1 | due: 2026-12-01 (overdue)",
        "    continuation that must not become a task",
        "#3 [weird] (normal) bad status | created by: a",
        "#x [open] (normal) bad number | created by: a",
        "garbage",
      ]),
    );
    expect(out).toEqual([
      {
        number: 1,
        status: "open",
        blocked: false,
        priority: "normal",
        title: "write the migration",
        createdBy: "host.user",
      },
      {
        number: 2,
        status: "claimed",
        blocked: true,
        priority: "high",
        title: "review",
        holder: "bob-agent",
        createdBy: "host.user",
        waitsFor: [1],
        due: "2026-12-01",
        overdue: true,
      },
    ]);
    expect(parseTasks("[partyline] The board is empty.")).toEqual([]);
    expect(parseTasks("partyline: refused")).toEqual([]);
  });

  it("caps the number of tasks and the title length", () => {
    const many = Array.from(
      { length: 300 },
      (_, i) => `#${i + 1} [open] (low) ${"t".repeat(400)} | created by: a`,
    );
    const out = parseTasks(board(many));
    expect(out).toHaveLength(200);
    expect(out[0]?.title).toHaveLength(200);
  });
});

describe("replies relabelled by a member proxy", () => {
  it("reads a labelled add_task reply, like create_room and post_message", async () => {
    const reply = (text: string) =>
      createRoomsApi({
        fetch: async () =>
          new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              result: { content: [{ type: "text", text }] },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
      });
    const room = "a".repeat(32);
    expect(
      await reply("[partyline] Added task #3. Board: …").addTask("http://x/mcp", "t", room, "x"),
    ).toEqual({ kind: "ok", value: 3 });
    expect(await reply("Added task #4.").addTask("http://x/mcp", "t", room, "x")).toEqual({
      kind: "ok",
      value: 4,
    });
    expect(
      await reply("[partyline]Added task #5.").addTask("http://x/mcp", "t", room, "x"),
    ).toEqual({
      kind: "refused",
    });
  });
});

describe("rooms api against a real partyline", () => {
  let pl: Partyline;
  let api: RoomsApi;
  let url: string;
  let token: string;
  let other: string;

  beforeEach(async () => {
    const dir = mkdtempSync(join(tmpdir(), "rooms-api-"));
    pl = await createPartyline({ dbPath: join(dir, "rooms.db"), host: "127.0.0.1", port: 0 });
    pl.addTeam("j-0123456789ab");
    token = pl.addMember("j-0123456789ab", "host.user");
    other = pl.addMember("j-0123456789ab", "bob-agent");
    url = `http://127.0.0.1:${pl.port}/mcp`;
    api = createRoomsApi({ timeoutMs: 3000 });
  });
  afterEach(async () => {
    await pl.close();
  });

  it("creates a room, posts, reads the post back and lists tasks", async () => {
    const created = await api.createRoom(url, token);
    expect(created.kind).toBe("ok");
    const roomId = created.kind === "ok" ? created.value : "";
    expect(roomId).toMatch(/^[0-9a-f]{32}$/);

    expect(await api.post(url, token, roomId, "hello\nworld")).toEqual({ kind: "ok", value: 1 });
    expect(await api.post(url, other, roomId, "from bob")).toEqual({ kind: "ok", value: 2 });
    const read = await api.read(url, token, roomId, 0);
    expect(read.kind === "ok" && read.value.map((m) => [m.seq, m.from, m.text])).toEqual([
      [1, "host.user", "hello\nworld"],
      [2, "bob-agent", "from bob"],
    ]);

    expect(await api.tasks(url, token, roomId)).toEqual({ kind: "ok", value: [] });
    expect(await api.tasks(url, token, roomId, { includeConfirmed: true })).toEqual({
      kind: "ok",
      value: [],
    });
    expect(await api.addTask(url, other, roomId, "ship it")).toEqual({ kind: "ok", value: 1 });
    const tasks = await api.tasks(url, token, roomId);
    expect(tasks.kind === "ok" && tasks.value).toEqual([
      {
        number: 1,
        status: "open",
        blocked: false,
        priority: "normal",
        title: "ship it",
        createdBy: "bob-agent",
      },
    ]);
  });

  it("refuses text over 8000 characters before sending anything", async () => {
    const created = await api.createRoom(url, token);
    const roomId = created.kind === "ok" ? created.value : "";
    await expect(api.post(url, token, roomId, "x".repeat(8001))).rejects.toThrow("8000");
    const read = await api.read(url, token, roomId, 0);
    expect(read).toEqual({ kind: "ok", value: [] });
  });

  it("reports an unknown token as unauthorized and a dead port as unreachable", async () => {
    expect(await api.createRoom(url, "f".repeat(64))).toEqual({ kind: "unauthorized" });
    const created = await api.createRoom(url, token);
    const roomId = created.kind === "ok" ? created.value : "";
    pl.removeMember("j-0123456789ab", "host.user");
    expect(await api.post(url, token, roomId, "x")).toEqual({ kind: "unauthorized" });
    await pl.close();
    expect(await api.post(url, other, roomId, "x")).toEqual({ kind: "unreachable" });
    pl = await createPartyline({
      dbPath: join(mkdtempSync(join(tmpdir(), "rooms-api-")), "r.db"),
      host: "127.0.0.1",
      port: 0,
    });
  });

  it("reports a tool error (a closed room) as refused", async () => {
    const created = await api.createRoom(url, token);
    const roomId = created.kind === "ok" ? created.value : "";
    const closed = await api.call(url, token, "close_room", { room: roomId });
    expect(closed.kind).toBe("ok");
    expect(await api.post(url, token, roomId, "late")).toEqual({ kind: "refused" });
  });

  it("validates the room id", async () => {
    await expect(api.post(url, token, "nope", "x")).rejects.toThrow("Invalid room id");
    await expect(api.tasks(url, token, "nope")).rejects.toThrow("Invalid room id");
  });
});
