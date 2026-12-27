import { describe, expect, it } from "vitest";
import { FakeKeychain, FakePrefsFile } from "./fake-machines";
import { MAX_MACHINES } from "./machine-index";
import { MachineLimitError, createMachineStore } from "./machine-store";
import { switcherRows } from "./machine-switcher";
import { heldAfterHost, hostStep, intakeLink } from "./pair-flow";
import type { PairingRecord } from "./pairing-record";
import { THIS_PHONE_ID, isThisPhone } from "./this-phone";

const credential = { deviceId: "a".repeat(32), token: "t".repeat(43) };

function laptop(n: number): PairingRecord {
  return {
    deviceId: "a".repeat(32),
    host: `10.0.0.${n}`,
    port: 7717,
    fingerprint: "f".repeat(64),
    pairedAt: 1,
  };
}

const phone: PairingRecord = { ...laptop(1), host: "127.0.0.1", port: 7727 };

async function openStore() {
  const store = createMachineStore({
    secure: new FakeKeychain(),
    refresh: new FakeKeychain(),
    prefs: new FakePrefsFile(),
    localeTag: "en-US",
    singleSlot: false,
    log: () => {},
  });
  await store.open();
  return store;
}

describe("This phone among the machines", () => {
  it("is told from a laptop by its id", () => {
    expect(THIS_PHONE_ID).toBe("127.0.0.1_7727");
    expect(isThisPhone(THIS_PHONE_ID)).toBe(true);
    expect(isThisPhone("127.0.0.1_7717")).toBe(false);
    expect(isThisPhone(null)).toBe(false);
  });

  it("takes no laptop's place: added to a full phone, and not counted", async () => {
    const store = await openStore();
    for (let n = 1; n <= MAX_MACHINES; n++) await store.add(laptop(n), credential);
    await store.add(phone, credential);
    expect(store.count()).toBe(MAX_MACHINES);
    expect((await store.list()).length).toBe(MAX_MACHINES + 1);
    await expect(store.add(laptop(99), credential)).rejects.toBeInstanceOf(MachineLimitError);
  });

  it("does not stop the sixteenth laptop", async () => {
    const store = await openStore();
    await store.add(phone, credential);
    for (let n = 1; n <= MAX_MACHINES; n++) await store.add(laptop(n), credential);
    expect(store.count()).toBe(MAX_MACHINES);
  });

  it("is moved to after a removal only when no laptop is left", async () => {
    const store = await openStore();
    const first = await store.add(phone, credential);
    const a = await store.add(laptop(1), credential);
    const b = await store.add(laptop(2), credential);
    expect(store.nextAfter(a)).toBe(b);
    await store.remove(b);
    expect(store.nextAfter(a)).toBe(first);
  });

  it("is never made by a link from outside", () => {
    const uri = `jarvis://pair?v=1&host=127.0.0.1&port=7727&fp=${"f".repeat(64)}&s=${"s".repeat(43)}`;
    const result = intakeLink({
      phaseKind: "scan",
      uri,
      isHeld: () => false,
      atLimit: () => false,
    });
    expect(result.kind).toBe("invalid");
  });

  it("is not reachable by typing its address for a link without one", () => {
    const link = { host: "0.0.0.0", port: 7727, fingerprint: "f".repeat(64), secret: "s" };
    expect(hostStep(link, "127.0.0.1")).toEqual({ kind: "invalid" });
    expect(heldAfterHost(link, () => false)).toBeUndefined();
  });
});

describe("This phone in the switcher", () => {
  const base = {
    activeId: "10.0.0.1_7717",
    activeConnection: { state: "open" as const, stale: false },
    online: new Map(),
  };

  it("is always first on a supported phone, set up or not", () => {
    const rows = switcherRows({
      ...base,
      entries: [{ id: "10.0.0.1_7717", record: laptop(1) }],
      thisPhone: { label: "This phone", subtitle: "Not set up" },
    });
    expect(rows[0]).toMatchObject({ kind: "this-phone", held: false, label: "This phone" });
    expect(rows.map((row) => row.kind)).toEqual(["this-phone", "machine"]);
  });

  it("is one row once held, never a laptop's", () => {
    const rows = switcherRows({
      ...base,
      activeId: THIS_PHONE_ID,
      entries: [{ id: THIS_PHONE_ID, record: phone }],
      thisPhone: { label: "This phone", subtitle: "Running" },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "this-phone", held: true, active: true });
  });

  it("is absent where Linux cannot run", () => {
    const rows = switcherRows({ ...base, entries: [] });
    expect(rows).toEqual([]);
  });
});
