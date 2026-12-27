// Which endings of a pairing reach the wipe, over the real session, client and
// connection stores (rules 14 and 15).
import { CLOSE } from "@jarvis/wire";
import { describe, expect, it } from "vitest";
import {
  A_ID,
  type MachinesHarness,
  machinesHarness,
  recordOf,
  settle,
  welcome,
} from "./fake-machines";
import { retryClear } from "./machine-sessions";

async function connected() {
  const wiped: string[] = [];
  const steps: string[] = [];
  const h = machinesHarness({
    onKeeping: (id, record) => steps.push(`keep ${id} ${record.fingerprint}`),
    onPaired: (id, record) => steps.push(`paired ${id} ${record.fingerprint}`),
    onForgetting: (id) => steps.push(`mark ${id}`),
    onForgetKept: (id) => steps.push(`cancel ${id}`),
    onForgotten: (id, how) => {
      if (how?.keepData) {
        steps.push(`gone, data kept ${id}`);
        return;
      }
      steps.push(`wipe ${id}`);
      wiped.push(id);
    },
  });
  await h.sessions.start();
  await settle();
  const socket = h.transport.sockets.at(-1) as MachinesHarness["transport"]["sockets"][number];
  welcome(socket);
  await settle();
  return { h, socket, wiped, steps };
}

describe("what reaches the wipe", () => {
  it.each([
    ["a network drop", 1006, undefined],
    ["the laptop going away", CLOSE.goingAway, undefined],
    ["a certificate that does not match", 1006, "fingerprint"],
    ["a version mismatch", CLOSE.versionMismatch, undefined],
    ["a normal close", CLOSE.normal, undefined],
  ])("not %s", async (_name, code, reason) => {
    const { socket, wiped, steps } = await connected();
    socket.emit({ kind: "close", code, reason: reason ?? "" });
    await settle();
    expect(wiped).toEqual([]);
    expect(steps).toEqual([]);
  });

  it("not signing out, idle locking or leaving the app", async () => {
    const { h, wiped, steps } = await connected();
    // Its call to the laptop is never answered: it ends on the fake clock.
    void h.sessions.current().authSession.logout();
    await settle();
    h.clock.advance(24 * 60 * 60 * 1000);
    h.sessions.setAppActive(false);
    h.sessions.setAppActive(true);
    await settle();
    expect(wiped).toEqual([]);
    expect(steps).toEqual([]);
  });

  it("a laptop that says revoked", async () => {
    const { socket, steps } = await connected();
    socket.emit({ kind: "close", code: CLOSE.revoked, reason: "" });
    await settle();
    expect(steps).toEqual([`mark ${A_ID}`, `wipe ${A_ID}`]);
  });

  it.each(["unpair", "pair-again"] as const)("the owner choosing to %s", async (cause) => {
    const { h, steps } = await connected();
    await h.sessions.forget(A_ID, cause);
    expect(steps).toEqual([`mark ${A_ID}`, `wipe ${A_ID}`]);
  });

  it("not a forget the store could not carry out", async () => {
    const { h, steps } = await connected();
    h.secure.delete = async () => {
      throw new Error("locked");
    };
    expect(await h.sessions.forget(A_ID, "unpair")).toEqual({ kind: "clearFailed" });
    expect(steps).toEqual([`mark ${A_ID}`, `cancel ${A_ID}`]);
  });

  it("retries a failed unpair as a wipe", async () => {
    const { h, steps } = await connected();
    const remove = h.secure.delete.bind(h.secure);
    h.secure.delete = async () => {
      throw new Error("locked");
    };
    await h.sessions.forget(A_ID, "unpair");
    h.secure.delete = remove;
    await retryClear(h.sessions, A_ID);
    expect(steps.at(-1)).toBe(`wipe ${A_ID}`);
  });
});

describe("refused credentials", () => {
  async function refused() {
    const context = await connected();
    context.socket.emit({ kind: "close", code: CLOSE.unauthorized, reason: "" });
    await settle();
    return context;
  }

  it("stops reconnecting and keeps the pairing and everything cached", async () => {
    const { h, steps } = await refused();
    const sockets = h.transport.sockets.length;
    h.clock.advance(10 * 60 * 1000);
    await settle();
    expect(h.transport.sockets).toHaveLength(sockets);
    expect(h.sessions.current().id).toBe(A_ID);
    expect(h.sessions.current().client.state()).toBe("unpaired");
    expect(steps).toEqual([]);
    expect(h.routes).toEqual([]);
  });

  it("then pair again removes the pairing and keeps the data, noting whose it is", async () => {
    const { h, steps } = await refused();
    await h.sessions.forget(A_ID, "refused");
    expect(steps).toEqual([
      `keep ${A_ID} ${recordOf(A_ID).fingerprint}`,
      `gone, data kept ${A_ID}`,
    ]);
    await h.sessions.add(recordOf(A_ID), { deviceId: "again", token: "f".repeat(64) });
    expect(steps.at(-1)).toBe(`paired ${A_ID} ${recordOf(A_ID).fingerprint}`);
  });

  it("then unpair by the owner wipes", async () => {
    const { h, steps } = await refused();
    await h.sessions.forget(A_ID, "unpair");
    expect(steps).toEqual([`mark ${A_ID}`, `wipe ${A_ID}`]);
  });

  it("retries a failed pair again without wiping", async () => {
    const { h, steps } = await refused();
    const remove = h.secure.delete.bind(h.secure);
    h.secure.delete = async () => {
      throw new Error("locked");
    };
    expect(await h.sessions.forget(A_ID, "refused")).toEqual({ kind: "clearFailed" });
    h.secure.delete = remove;
    await retryClear(h.sessions, A_ID);
    expect(steps.filter((s) => s.startsWith("wipe"))).toEqual([]);
    expect(steps.at(-1)).toBe(`gone, data kept ${A_ID}`);
  });
});
