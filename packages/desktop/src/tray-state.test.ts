import { describe, expect, it, vi } from "vitest";
import { createTrayState, type TrayState } from "./tray-state.js";

const settle = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

const SIGNED_IN = { state: "signed-in", login: "me" };

function world(over: Record<string, () => unknown> = {}) {
  const answers: Record<string, () => unknown> = {
    "collab:status": () => SIGNED_IN,
    "collab:activity": () => ({ entries: [], unread: 5, extra: 2 }),
    "collab:requests": () => [],
    "status:get": () => ({ mine: { chosen: "busy", shown: "busy" }, contacts: {} }),
    "office:activity": () => ({
      panes: { a: { state: "busy" }, b: { state: "question" }, c: { state: "idle" } },
      sessions: { s: { state: "busy" } },
    }),
    ...over,
  };
  const changed = vi.fn<(state: TrayState) => void>();
  const invoke = vi.fn(async (channel: string) => answers[channel]?.());
  const tray = createTrayState({ invoke, changed });
  return { answers, changed, invoke, tray };
}

async function ready(over?: Record<string, () => unknown>) {
  const w = world(over);
  w.tray.refresh();
  await settle();
  return w;
}

describe("tray state", () => {
  it("reads the Activity extra, my status and every agent", async () => {
    const { tray } = await ready();
    expect(tray.current()).toEqual({
      chatUnread: 0,
      extraUnread: 2,
      requests: 0,
      working: 2,
      waiting: 1,
      status: "busy",
    });
  });

  it("takes the extra from an Activity push, not its whole unread count", async () => {
    const { tray, changed } = await ready();
    tray.handle("collab:activityUpdate", { unread: 9, extra: 4 });
    expect(tray.current().extraUnread).toBe(4);
    expect(changed).toHaveBeenLastCalledWith(tray.current());
  });

  it("follows a status push", async () => {
    const { tray } = await ready();
    tray.handle("status:update", { mine: { chosen: "dnd", shown: "dnd" }, contacts: {} });
    expect(tray.current().status).toBe("dnd");
  });

  it("follows the chat count it is given", async () => {
    const { tray } = await ready();
    tray.setChatUnread(3);
    expect(tray.current().chatUnread).toBe(3);
  });

  it("reads the agents again when the Office changed", async () => {
    const { tray, answers } = await ready();
    answers["office:activity"] = () => ({ panes: { a: { state: "question" } }, sessions: {} });
    tray.handle("office:changed", {});
    await settle();
    expect(tray.current()).toMatchObject({ working: 0, waiting: 1 });
  });

  it("reports only a difference", async () => {
    const { tray, changed } = await ready();
    changed.mockClear();
    const push = { mine: { chosen: "dnd", shown: "dnd" }, contacts: {} };
    tray.handle("status:update", push);
    tray.handle("status:update", push);
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it("has nothing unread and no status while signed out, and reads both back on sign-in", async () => {
    const { tray, answers } = await ready();
    tray.setChatUnread(3);
    answers["collab:status"] = () => ({ state: "signed-out" });
    tray.handle("collab:update", { state: "signed-out" });
    expect(tray.current()).toEqual({
      chatUnread: 0,
      extraUnread: 0,
      requests: 0,
      working: 2,
      waiting: 1,
    });
    await settle();
    expect(tray.current()).toEqual({
      chatUnread: 0,
      extraUnread: 0,
      requests: 0,
      working: 2,
      waiting: 1,
    });
    answers["collab:status"] = () => SIGNED_IN;
    tray.handle("collab:update", SIGNED_IN);
    await settle();
    expect(tray.current()).toMatchObject({ chatUnread: 3, extraUnread: 2, status: "busy" });
  });

  it("counts the contact requests waiting, and follows them until they are answered", async () => {
    const { tray } = await ready({ "collab:requests": () => [{ login: "a" }, { login: "b" }] });
    expect(tray.current().requests).toBe(2);
    tray.handle("collab:update", { requests: [{ login: "a" }] });
    expect(tray.current().requests).toBe(1);
    tray.handle("collab:update", { requests: "none" });
    expect(tray.current().requests).toBe(1);
    tray.handle("collab:update", { requests: [] });
    expect(tray.current().requests).toBe(0);
  });

  it("has no contact request while signed out", async () => {
    const { tray } = await ready({ "collab:requests": () => [{ login: "a" }] });
    tray.handle("collab:update", { state: "signed-out" });
    expect(tray.current().requests).toBe(0);
  });

  it("does not read again for a presence push", async () => {
    const { tray, invoke } = await ready();
    invoke.mockClear();
    tray.handle("collab:update", { presence: {} });
    expect(invoke).not.toHaveBeenCalled();
  });

  it("keeps a push that is newer than a read still under way", async () => {
    let answer: (v: unknown) => void = () => undefined;
    const slow = new Promise((resolve) => {
      answer = resolve;
    });
    const { tray } = await ready({ "collab:activity": () => slow });
    tray.handle("collab:activityUpdate", { unread: 7, extra: 7 });
    answer({ entries: [], unread: 1, extra: 1 });
    await settle();
    expect(tray.current().extraUnread).toBe(7);
  });

  it("keeps the earlier value when a read fails", async () => {
    const { tray, answers } = await ready();
    answers["office:activity"] = () => {
      throw new Error("gone");
    };
    tray.handle("office:changed", {});
    await settle();
    expect(tray.current()).toMatchObject({ working: 2, waiting: 1 });
  });

  it.each([null, {}, { extra: "4", mine: { chosen: "asleep" } }, { extra: -1, mine: null }])(
    "ignores a malformed push: %j",
    async (payload) => {
      const { tray, changed } = await ready();
      changed.mockClear();
      tray.handle("collab:activityUpdate", payload);
      tray.handle("status:update", payload);
      tray.handle("collab:update", payload);
      await settle();
      expect(changed).not.toHaveBeenCalled();
    },
  );

  it("reports nothing after it stopped, even from a read that finishes later", async () => {
    const { tray, changed } = world();
    tray.refresh();
    tray.stop();
    await settle();
    tray.setChatUnread(4);
    tray.handle("collab:activityUpdate", { unread: 1, extra: 1 });
    expect(changed).not.toHaveBeenCalled();
  });
});
