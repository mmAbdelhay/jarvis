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
});
