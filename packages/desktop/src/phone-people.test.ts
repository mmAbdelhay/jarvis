import { createHash, createHmac } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSqliteCollabStore, createTodoStore } from "@jarvis/platform";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPhonePeople } from "./phone-people.js";
import type { ProbeAnswer } from "./phone-people-probe.js";

let dir: string;
let answer: ProbeAnswer;
let slowAnswer: Promise<ProbeAnswer> | undefined;
let inCall: boolean;
let asked: number[];
const collab = {
  status: vi.fn(async () => ({ state: "signed-in" as const })),
  networkStatus: vi.fn(() => ({ url: "wss://relay.example/v1/mailbox" })),
  setNetwork: vi.fn(async () => ({})),
  pause: vi.fn(),
  resume: vi.fn(async () => undefined),
  reload: vi.fn(async () => undefined),
  replaceIdentity: vi.fn(async () => undefined),
  deviceKey: vi.fn(async () => ({ mbox: "m" })),
  selfLogin: vi.fn(() => "me"),
  releaseChat: vi.fn(),
};

const make = (isPhone: boolean) =>
  createPhonePeople({
    isPhone,
    dir,
    dbPath: join(dir, "collab.db"),
    todosDbPath: join(dir, "todos.db"),
    collab: () => collab as never,
    waiting: () => 0,
    devices: () => [
      { id: "app", name: "Pixel" },
      { id: "web", name: "Browser", client: "web" as const },
      { id: "tablet", name: "Tablet" },
    ],
    changed: () => undefined,
    now: () => Date.now(),
    log: () => undefined,
    inCall: () => inCall,
    probe: {
      ask: async () => {
        asked.push(Date.now());
        return slowAnswer ?? answer;
      },
      handover: async () => undefined,
      close: () => undefined,
    },
  });

const desktop = { kind: "desktop" as const };

const HANDOVER = "jarvis-handover";
const KEY = "device key";
/** What an end holding the same key sends (phone-people's `signed`). */
const said = (kind: string, key = KEY): string => {
  const secret = createHash("sha256").update(key).digest();
  const mac = createHmac("sha256", secret).update(`${kind}:n1:1`).digest("base64url");
  return `${HANDOVER}:${kind}:n1:1:${mac}`;
};
const remote = (deviceId: string) => ({ kind: "remote" as const, deviceId, deviceName: deviceId });
const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  dir = mkdtempSync(join(tmpdir(), "people-"));
  answer = "online";
  slowAnswer = undefined;
  inCall = false;
  asked = [];
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

describe("the laptop", () => {
  const on = async () => {
    const people = make(false);
    await people.start();
    await people.handlers["people:setEnabled"]([true, "app"], desktop);
    return people;
  };

  it("does nothing about a taken mailbox while the switch is off", async () => {
    const people = make(false);
    await people.start();
    people.rendezvous("replaced");
    await tick(0);
    expect(people.held()).toBeUndefined();
    expect(collab.pause).not.toHaveBeenCalled();
  });

  it("closes its links when the phone takes over, and stays off", async () => {
    const people = await on();
    people.rendezvous("replaced");
    await tick(10 * 60_000);
    expect(people.held()).toBe("replaced");
    expect(collab.pause).toHaveBeenCalledTimes(1);
    expect(collab.resume).not.toHaveBeenCalled();
    await people.handlers["people:reclaim"]([], desktop);
    expect(people.held()).toBeUndefined();
    expect(collab.resume).toHaveBeenCalledTimes(1);
  });

  it("takes it back by itself after sleeping, once", async () => {
    const people = await on();
    people.rendezvous("replaced");
    await tick(0);
    // Asleep: the clock jumps, the beats did not run.
    vi.setSystemTime(Date.now() + 3_600_000);
    await tick(10_000);
    expect(people.held()).toBeUndefined();
    expect(collab.resume).toHaveBeenCalledTimes(1);
    await tick(120_000);
    people.rendezvous("replaced");
    await tick(0);
    expect(people.held()).toBe("replaced");
  });

  it("answers the switch only at this computer, and the data only to the app", async () => {
    const people = await on();
    await expect(people.handlers["people:setEnabled"]([false], remote("app"))).rejects.toThrow();
    expect(() => people.handlers["people:export"]([], remote("web"))).toThrow();
    expect(() => people.handlers["people:export"]([], desktop)).toThrow();
    expect(() => people.handlers["people:take"]([], remote("app"))).toThrow();
  });

  it("gives a second paired app nothing, even when it asks first", async () => {
    const people = await on();
    await expect(people.handlers["people:export"]([], remote("tablet"))).resolves.toEqual({
      ok: false,
      reason: "other-phone",
    });
  });

  it("names a paired app, never a browser or a stranger", async () => {
    const people = make(false);
    for (const id of [undefined, "web", "nobody"]) {
      await expect(people.handlers["people:setEnabled"]([true, id], desktop)).rejects.toThrow();
    }
    await expect(people.handlers["people:view"]([], desktop)).resolves.toMatchObject({
      enabled: false,
      phones: [{ id: "app" }, { id: "tablet" }],
    });
  });

  it("refuses while off", async () => {
    const people = make(false);
    await expect(people.handlers["people:export"]([], remote("app"))).resolves.toEqual({
      ok: false,
      reason: "off",
    });
  });

  it("says it is here, and only to its own phone", async () => {
    const people = await on();
    writeFileSync(join(dir, "device-key.pem"), KEY);
    const replies: string[] = [];
    const reply = (text: string) => void replies.push(text);
    expect(people.control(said("here", "another key"), reply)).toBe(true);
    expect(replies).toEqual([]);
    expect(people.control(said("here"), reply)).toBe(true);
    expect(replies).toHaveLength(1);
    expect(replies[0]).toMatch(new RegExp(`^${HANDOVER}:laptop:n1:`));
  });
});

describe("the phone", () => {
  const held = async () => {
    writeFileSync(
      join(dir, "phone-people.json"),
      JSON.stringify({
        held: { source: "lap", login: "me", fp: "f", relayUrl: "wss://r/v1/mailbox", base: {} },
      }),
    );
    writeFileSync(join(dir, "device-key.pem"), KEY);
    const people = make(true);
    await people.start();
    return people;
  };

  it("stays passive while the laptop answers, or the relay cannot be asked", async () => {
    const people = await held();
    await tick(120_000);
    answer = "unknown";
    await tick(120_000);
    expect(people.held()).toBe("passive");
    expect(collab.resume).not.toHaveBeenCalled();
  });

  it("takes over only after repeated offline answers", async () => {
    const people = await held();
    answer = "offline";
    await tick(5_000);
    await tick(5_000);
    expect(people.held()).toBe("passive");
    await tick(5_000);
    expect(people.held()).toBeUndefined();
    expect(collab.resume).toHaveBeenCalledTimes(1);
  });

  it("asks every 15 s in the first two minutes, then every minute, unless the app is open", async () => {
    const people = await held();
    await tick(5 * 60_000);
    const gaps = asked.slice(1).map((at, i) => at - (asked[i] as number));
    expect(gaps[0]).toBe(15_000);
    // The laptop keeps answering here, so it stays "just seen" and the pace stays quick.
    expect(gaps.at(-1)).toBe(15_000);
    answer = "unknown";
    await tick(5 * 60_000);
    asked = [];
    await tick(3 * 60_000);
    expect(asked).toHaveLength(3);
    await people.handlers["people:state"]([], remote("app"));
    asked = [];
    await tick(30_000);
    expect(asked.length).toBeGreaterThanOrEqual(2);
  });

  it("takes over when a socket is there but nothing behind it answers, only slower", async () => {
    const people = await held();
    answer = "silent";
    await tick(15_000);
    expect(people.held()).toBe("passive");
    await tick(20_000);
    expect(people.held()).toBeUndefined();
  });

  it("comes back quickly to its own mailbox after losing the network", async () => {
    const people = await held();
    await people.handlers["people:take"]([], remote("app"));
    answer = "silent";
    people.rendezvous("offline");
    await tick(0);
    expect(people.held()).toBe("passive");
    await tick(4_000);
    expect(people.held()).toBeUndefined();
  });

  it("asks every few seconds while a short network loss lasts", async () => {
    const people = await held();
    await people.handlers["people:take"]([], remote("app"));
    answer = "unknown";
    people.rendezvous("offline");
    await tick(20_000);
    answer = "silent";
    await tick(5_000);
    expect(people.held()).toBeUndefined();
  });

  it("comes back within a minute of a long time without network", async () => {
    const people = await held();
    await people.handlers["people:take"]([], remote("app"));
    answer = "unknown";
    people.rendezvous("offline");
    await tick(10 * 60_000);
    expect(people.held()).toBe("passive");
    answer = "silent";
    await tick(30_000);
    expect(people.held()).toBeUndefined();
  });

  it("leaves the mailbox to a laptop that took it while the phone had no network", async () => {
    const people = await held();
    await people.handlers["people:take"]([], remote("app"));
    people.rendezvous("offline");
    await tick(60_000);
    expect(people.held()).toBe("passive");
  });

  const XFER = "transfer-0123456789";
  it("keeps asking when a sync replaces what it holds while a question is out", async () => {
    let reply: (value: ProbeAnswer) => void = () => undefined;
    slowAnswer = new Promise((resolve) => {
      reply = resolve;
    });
    const people = await held();
    await tick(5_000);
    expect(asked).toHaveLength(1);
    const payload = JSON.stringify({
      identity: { pem: "p", fp: "f", login: "me", name: "", avatarUrl: "" },
      relay: { url: "wss://r/v1/mailbox", local: false },
      snapshot: { v: 1, rows: {}, tasks: [] },
    });
    await people.handlers["people:write"]([XFER, 0, 1, payload], remote("app"));
    // Only the first step matters here: it writes a new `held`.
    await Promise.resolve(people.handlers["people:merge"](["lap", XFER], remote("app"))).catch(
      () => undefined,
    );
    slowAnswer = undefined;
    answer = "offline";
    reply("online");
    await tick(60_000);
    expect(people.held()).toBeUndefined();
    expect(collab.resume).toHaveBeenCalledTimes(1);
  });

  it("keeps a live call's links when the laptop takes the mailbox, then lets go", async () => {
    const people = await held();
    await people.handlers["people:take"]([], remote("app"));
    collab.pause.mockClear();
    inCall = true;
    people.rendezvous("replaced");
    await tick(60_000);
    expect(people.held()).toBeUndefined();
    expect(collab.pause).not.toHaveBeenCalled();
    inCall = false;
    await tick(2_000);
    expect(people.held()).toBe("passive");
    expect(collab.pause).toHaveBeenCalledTimes(1);
  });

  it("goes passive on losing the mailbox and does not fight back", async () => {
    const people = await held();
    await people.handlers["people:take"]([], remote("app"));
    for (const status of ["replaced", "offline"] as const) {
      people.rendezvous(status);
      await tick(120_000);
      expect(people.held()).toBe("passive");
    }
    expect(collab.resume).toHaveBeenCalledTimes(1);
  });

  describe("once the switch is off and it handed back", () => {
    beforeEach(() => {
      createSqliteCollabStore(join(dir, "collab.db")).close();
      createTodoStore(join(dir, "todos.db")).close();
    });
    const back = (people: ReturnType<typeof make>) =>
      people.handlers["people:handback"](["lap"], remote("app"));

    it("leaves the relay and never takes over, also after a restart", async () => {
      const people = await held();
      await people.handlers["people:take"]([], remote("app"));
      collab.pause.mockClear();
      collab.resume.mockClear();
      await expect(back(people)).resolves.toMatchObject({ ok: true });
      expect(people.held()).toBe("passive");
      expect(collab.pause).toHaveBeenCalled();
      answer = "offline";
      await tick(10 * 60_000);
      await expect(people.handlers["people:take"]([], remote("app"))).resolves.toEqual({
        ok: false,
        reason: "off",
      });
      await expect(people.handlers["people:state"]([], remote("app"))).resolves.toMatchObject({
        held: true,
        handedBack: true,
      });
      people.close();
      const again = make(true);
      await again.start();
      await tick(10 * 60_000);
      expect(again.held()).toBe("passive");
      expect(collab.resume).not.toHaveBeenCalled();
      // Refused at the laptop: everything goes back again.
      await expect(back(again)).resolves.toMatchObject({ ok: true });
    });

    it("keeps what was written after the hand-back, until that went back too", async () => {
      const people = await held();
      const wipe = (...args: unknown[]) =>
        people.handlers["people:wipe"](["lap", ...args], remote("app"));
      const first = (await back(people)) as { id: string };
      const store = createSqliteCollabStore(join(dir, "collab.db"));
      store.enqueueOutbox({ toMbox: "m", kind: "chat:msg", payload: "late", createdAt: 1 });
      await expect(wipe(first.id)).resolves.toEqual({ ok: false, reason: "changed" });
      await expect(wipe("unknown")).resolves.toEqual({ ok: false, reason: "changed" });
      expect(store.outbox()).toHaveLength(1);
      const second = (await back(people)) as { id: string };
      await expect(wipe(second.id)).resolves.toEqual({ ok: true });
      expect(store.outbox()).toHaveLength(0);
      store.close();
    });

    it("still wipes for an older app, which names no hand-back", async () => {
      const people = await held();
      await back(people);
      await expect(people.handlers["people:wipe"](["lap"], remote("app"))).resolves.toEqual({
        ok: true,
      });
      await expect(people.handlers["people:state"]([], remote("app"))).resolves.toMatchObject({
        held: false,
      });
    });

    it("does not go on with a question that was already out", async () => {
      let reply: (value: ProbeAnswer) => void = () => undefined;
      slowAnswer = new Promise((resolve) => {
        reply = resolve;
      });
      const people = await held();
      await tick(5_000);
      await back(people);
      slowAnswer = undefined;
      answer = "offline";
      reply("offline");
      await tick(5 * 60_000);
      expect(people.held()).toBe("passive");
      expect(asked).toHaveLength(1);
    });

    it("takes part again when People is switched on again", async () => {
      const people = await held();
      await back(people);
      const payload = JSON.stringify({
        identity: { pem: "p", fp: "f", login: "me", name: "", avatarUrl: "" },
        relay: { url: "wss://r/v1/mailbox", local: false },
        snapshot: { v: 1, schema: 0, rows: {}, tasks: [], unread: [] },
      });
      await people.handlers["people:write"]([XFER, 0, 1, payload], remote("app"));
      await expect(
        people.handlers["people:merge"](["lap", XFER], remote("app")),
      ).resolves.toMatchObject({ ok: true });
      await expect(people.handlers["people:state"]([], remote("app"))).resolves.not.toHaveProperty(
        "handedBack",
      );
      answer = "offline";
      await tick(60_000);
      expect(people.held()).toBeUndefined();
    });
  });
});
