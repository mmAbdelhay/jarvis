import { describe, expect, it } from "vitest";
import { COLLAB_AUDITED_CHANNELS, withCollabAudit } from "./collab-audit.js";
import type { DispatchTable, Handler, Origin } from "./dispatch.js";

const phone: Origin = { kind: "remote", deviceId: "dev1", deviceName: "Phone" };

function setup(handlers: Record<string, Handler>) {
  const events: unknown[] = [];
  const table = withCollabAudit(handlers as unknown as DispatchTable, (e) => events.push(e));
  const call = (channel: string, input: unknown, origin: Origin = { kind: "desktop" }) =>
    (table as unknown as Record<string, Handler>)[channel]?.([input], origin);
  return { events, call, table };
}

describe("withCollabAudit", () => {
  it("records the channel, origin, login and id of an audited action, never its body", async () => {
    const { events, call } = setup({
      "work:approve": async () => ({ ok: true }),
      "collab:block": async () => undefined,
    });
    await call("work:approve", { id: "card-1", sessionId: "s1", editedDiff: "secret diff" }, phone);
    await call("collab:block", { login: "Mallory" });
    expect(events).toEqual([
      {
        kind: "collab",
        channel: "work:approve",
        origin: "remote:dev1",
        outcome: "ok",
        id: "card-1",
      },
      {
        kind: "collab",
        channel: "collab:block",
        origin: "desktop",
        outcome: "ok",
        login: "mallory",
      },
    ]);
  });

  it("records refusals and errors, and names an accepted invite's contact from its result", async () => {
    const { events, call } = setup({
      "call:start": async () => ({ ok: false, reason: "busy" }),
      "files:accept": async () => {
        throw new Error("gone");
      },
      "collab:acceptInvite": async () => ({ ok: true, contact: { login: "bob" } }),
    });
    await call("call:start", { logins: ["alice", "bad login!", "carol"], kind: "audio" });
    await expect(call("files:accept", { xfer: "x1" })).rejects.toThrow("gone");
    await call("collab:acceptInvite", { uri: "jarvis://invite/secret-token" });
    expect(events).toEqual([
      {
        kind: "collab",
        channel: "call:start",
        origin: "desktop",
        outcome: "refused",
        login: "alice,carol",
      },
      { kind: "collab", channel: "files:accept", origin: "desktop", outcome: "error", id: "x1" },
      {
        kind: "collab",
        channel: "collab:acceptInvite",
        origin: "desktop",
        outcome: "ok",
        login: "bob",
      },
    ]);
  });

  it("leaves other channels untouched", () => {
    const send: Handler = () => "sent";
    const { table, events } = setup({ "chat:send": send });
    expect((table as unknown as Record<string, Handler>)["chat:send"]).toBe(send);
    expect(COLLAB_AUDITED_CHANNELS).not.toContain("chat:send");
    expect(events).toEqual([]);
  });

  it("audits the fix-room decisions, names the team, and calls a returned error a refusal", async () => {
    const { events, call } = setup({
      "fixroom:decidePush": async (a) =>
        (a[0] as { id: string }).id === "gone" ? { error: "unknown" } : { ok: true },
      "fixroom:setMembers": async () => undefined,
      "fixroom:connect": async () => ({ sessionId: "s", phase: "started" }),
    });
    await call("fixroom:decidePush", { id: "req-1", push: true }, phone);
    await call("fixroom:decidePush", { id: "gone", push: true }, phone);
    await call("fixroom:setMembers", { team: "j-0123456789ab", members: ["Sara", "bob"] });
    await call("fixroom:connect", { team: "j-0123456789ab", target: { brief: "never recorded" } });
    expect(events).toEqual([
      {
        kind: "collab",
        channel: "fixroom:decidePush",
        origin: "remote:dev1",
        outcome: "ok",
        id: "req-1",
      },
      {
        kind: "collab",
        channel: "fixroom:decidePush",
        origin: "remote:dev1",
        outcome: "refused",
        id: "gone",
      },
      {
        kind: "collab",
        channel: "fixroom:setMembers",
        origin: "desktop",
        outcome: "ok",
        login: "sara,bob",
        id: "j-0123456789ab",
      },
      {
        kind: "collab",
        channel: "fixroom:connect",
        origin: "desktop",
        outcome: "ok",
        id: "j-0123456789ab",
      },
    ]);
  });

  it("fixroom:disconnect records which session, and connect never records a path or brief", async () => {
    const { events, call } = setup({
      "fixroom:disconnect": async () => undefined,
      "fixroom:connect": async () => ({ sessionId: "s", phase: "started" }),
    });
    const sid = "0f3a1b2c-0000-4000-8000-000000000000";
    await call("fixroom:disconnect", { sessionId: sid });
    await call("fixroom:connect", {
      team: "j-0123456789ab",
      target: { kind: "new", agentId: "a", worktree: "/Users/me/wt", brief: "git push --force" },
    });
    expect(events[0]).toMatchObject({ channel: "fixroom:disconnect", id: sid });
    const json = JSON.stringify(events);
    expect(json).not.toContain("/Users/");
    expect(json).not.toContain("git push");
  });
});
