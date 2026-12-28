import { describe, expect, it } from "vitest";
import type { ConnectionView } from "./connection-store";
import type { MachineOnline } from "./machine-probe";
import type { SwitchOutcome } from "./machine-sessions";
import type { MachineEntry } from "./machine-store";
import {
  type SwitcherRow,
  addMachineRowVisible,
  distinctMachines,
  machineLabel,
  otherMachinesLinkVisible,
  shouldProbe,
  switcherRows,
  tapSwitcherRow,
  webSwitcherRows,
} from "./machine-switcher";
import { JOINED_FINGERPRINT } from "./pairing";
import type { PairingRecord } from "./pairing-record";
import { THIS_PHONE_ID } from "./this-phone";

const OPEN: ConnectionView = { state: "open", stale: false };

function record(overrides: Partial<PairingRecord> = {}): PairingRecord {
  return {
    deviceId: "a".repeat(32),
    host: "192.168.1.5",
    port: 4317,
    fingerprint: "f".repeat(64),
    pairedAt: 1,
    ...overrides,
  };
}

const ENTRIES: MachineEntry[] = [
  { id: "a_1", record: record({ laptopName: "Studio" }) },
  {
    id: "b_1",
    record: record({ host: "0.0.0.0", name: "mac.tail.ts.net", port: 7717, fingerprint: "b" }),
  },
  { id: "c_1", record: record({ host: "10.0.0.9", port: 4318, fingerprint: "c" }) },
];

function allRows(
  input: Partial<Parameters<typeof switcherRows>[0]> = {},
): ReturnType<typeof switcherRows> {
  return switcherRows({
    entries: ENTRIES,
    activeId: "a_1",
    activeConnection: OPEN,
    online: new Map<string, MachineOnline>(),
    ...input,
  });
}

/** The held machines' rows alone. */
function rows(input: Partial<Parameters<typeof switcherRows>[0]> = {}): SwitcherRow[] {
  return allRows(input).filter((row): row is SwitcherRow => row.kind === "machine");
}

function found(name: string, port = 7717, label = name.split(".")[0] as string) {
  return { name, label, port, webPort: 7718 };
}

describe("one laptop paired at several addresses", () => {
  const home = { id: "home", record: record({ pairedAt: 1 }) };
  const tailnet = { id: "tail", record: record({ host: "100.64.0.2", pairedAt: 3 }) };
  const old = { id: "old", record: record({ host: "10.0.0.3", pairedAt: 2 }) };
  const ids = (entries: MachineEntry[]) => entries.map((entry) => entry.id);

  it("shows once: the newest pairing, or one that answers, or the one on screen", () => {
    const all = [home, tailnet, old];
    expect(ids(distinctMachines(all, undefined))).toEqual(["tail"]);
    expect(ids(distinctMachines(all, undefined, new Map([["old", "online"]])))).toEqual(["old"]);
    expect(ids(distinctMachines(all, "home", new Map([["old", "online"]])))).toEqual(["home"]);
  });

  it("never takes two laptops paired by name for one", () => {
    const named = (id: string, name: string) => ({
      id,
      record: record({ name, fingerprint: JOINED_FINGERPRINT }),
    });
    const list = [named("a", "mac.tail.ts.net"), named("b", "studio.tail.ts.net")];
    expect(ids(distinctMachines(list, "a"))).toEqual(["a", "b"]);
  });

  it("keeps other laptops, their order, and this phone", () => {
    const phone = { id: THIS_PHONE_ID, record: record() };
    const list = [home, { id: "b", record: record({ fingerprint: "b" }) }, tailnet, phone];
    expect(ids(distinctMachines(list, undefined))).toEqual(["tail", "b", THIS_PHONE_ID]);
  });
});

describe("machineLabel", () => {
  it("falls back from laptopName to the first DNS label to host", () => {
    expect(machineLabel(record({ laptopName: "Studio", name: "mac.tail.ts.net" }))).toBe("Studio");
    expect(machineLabel(record({ name: "mac.tail.ts.net" }))).toBe("mac");
    expect(machineLabel(record())).toBe("192.168.1.5");
  });
});

describe("switcherRows", () => {
  it("rows keep index order with the active marked, not moved", () => {
    const result = rows({ activeId: "b_1" });
    expect(result.map((row) => row.id)).toEqual(["a_1", "b_1", "c_1"]);
    expect(result.map((row) => row.active)).toEqual([false, true, false]);
  });

  it("the label and the subtitle: the name wins over the host", () => {
    const result = rows();
    expect(result[0]?.label).toBe("Studio");
    expect(result[0]?.subtitle).toBe("192.168.1.5");
    expect(result[1]?.label).toBe("mac");
    expect(result[1]?.subtitle).toBe("mac.tail.ts.net");
    expect(result[2]?.label).toBe("10.0.0.9");
  });

  it("active open and locked show online", () => {
    expect(rows()[0]?.online).toBe("online");
    expect(rows({ activeConnection: { state: "locked", stale: true } })[0]?.online).toBe("online");
  });

  it("active reconnecting and the rest show offline", () => {
    for (const state of ["reconnecting", "connecting", "closed", "idle", "unpaired"] as const) {
      expect(rows({ activeConnection: { state, stale: true } })[0]?.online).toBe("offline");
    }
  });

  it("the active row ignores whatever the online map says", () => {
    const online = new Map<string, MachineOnline>([["a_1", "offline"]]);
    expect(rows({ online })[0]?.online).toBe("online");
  });

  it("another row reads the online map, and is checking until it has an answer", () => {
    const online = new Map<string, MachineOnline>([
      ["b_1", "online"],
      ["c_1", "offline"],
    ]);
    const result = rows({ online });
    expect(result[1]?.online).toBe("online");
    expect(result[2]?.online).toBe("offline");
    expect(rows()[1]?.online).toBe("checking");
  });

  it("found machines come after the held ones, with their label and full name", () => {
    const result = allRows({ discovered: [found("new.tail.ts.net", 7717, "New")] });
    expect(result.map((row) => row.kind)).toEqual(["machine", "machine", "machine", "found"]);
    expect(result[3]).toEqual({
      kind: "found",
      label: "New",
      subtitle: "new.tail.ts.net",
      joinText: "new.tail.ts.net",
    });
  });

  it("a found machine this phone holds, by name and bridge port, is dropped", () => {
    const result = allRows({
      discovered: [found("mac.tail.ts.net", 7717), found("mac.tail.ts.net", 9000)],
    });
    expect(result.filter((row) => row.kind === "found")).toEqual([
      {
        kind: "found",
        label: "mac",
        subtitle: "mac.tail.ts.net",
        joinText: "mac.tail.ts.net:9000",
      },
    ]);
  });

  it("the machine on screen is never a found row", () => {
    const result = allRows({
      activeId: "b_1",
      discovered: [found("mac.tail.ts.net")],
    });
    expect(result.some((row) => row.kind === "found")).toBe(false);
  });

  it("one machine is one row", () => {
    expect(rows({ entries: ENTRIES.slice(0, 1) })).toHaveLength(1);
  });

  it("no active id marks nothing", () => {
    expect(rows({ activeId: undefined }).some((row) => row.active)).toBe(false);
  });
});

describe("the unlock link's visibility", () => {
  it("hidden with one machine", () => {
    expect(otherMachinesLinkVisible(ENTRIES.slice(0, 1), "a_1")).toBe(false);
  });

  it("shown with two", () => {
    expect(otherMachinesLinkVisible(ENTRIES.slice(0, 2), "a_1")).toBe(true);
  });

  it("hidden before anything is read", () => {
    expect(otherMachinesLinkVisible([], "a_1")).toBe(false);
  });

  it("shown when the machine on screen is the one that could not be read: there is a way out", () => {
    expect(otherMachinesLinkVisible(ENTRIES.slice(1, 2), "a_1")).toBe(true);
  });
});

describe("the add row", () => {
  it("shows on a phone, and not in the browser", () => {
    expect(addMachineRowVisible("native")).toBe(true);
    expect(addMachineRowVisible("web")).toBe(false);
  });
});

describe("webSwitcherRows", () => {
  const NAME = "mac.tail1234.ts.net";

  it("is the browser's own row, then a link per machine, by name", () => {
    expect(
      webSwitcherRows({
        selfLabel: "Studio",
        links: [
          { name: NAME, port: 7718 },
          { name: "mini.tail1234.ts.net", port: 9000 },
        ],
      }),
    ).toEqual([
      { kind: "self", label: "Studio" },
      { kind: "link", label: "mac", url: `https://${NAME}:7718/` },
      { kind: "link", label: "mini", url: "https://mini.tail1234.ts.net:9000/" },
    ]);
  });

  it("carries no online state, as the CSP forbids asking", () => {
    for (const row of webSwitcherRows({ selfLabel: "x", links: [{ name: NAME, port: 7718 }] })) {
      expect(row).not.toHaveProperty("online");
    }
  });

  it("a link failing validation yields no row", () => {
    expect(
      webSwitcherRows({
        selfLabel: "x",
        links: [
          { name: "evil.example.com", port: 7718 },
          { name: `${NAME}/evil`, port: 7718 },
          { name: NAME, port: 70000 },
        ],
      }),
    ).toEqual([{ kind: "self", label: "x" }]);
  });

  it("found machines come after the links, each a link to its web port", () => {
    expect(
      webSwitcherRows({
        selfLabel: "x",
        links: [{ name: NAME, port: 7718 }],
        discovered: [{ name: "mini.tail1234.ts.net", label: "Mini", port: 7717, webPort: 9001 }],
      }),
    ).toEqual([
      { kind: "self", label: "x" },
      { kind: "link", label: "mac", url: `https://${NAME}:7718/` },
      { kind: "found", label: "Mini", url: "https://mini.tail1234.ts.net:9001/" },
    ]);
  });

  it("a found machine with a saved link, or the one this page is on, is dropped", () => {
    expect(
      webSwitcherRows({
        selfLabel: "x",
        selfName: "self.tail1234.ts.net",
        links: [{ name: NAME, port: 7718 }],
        discovered: [
          { name: NAME, label: "mac", port: 7717, webPort: 7718 },
          { name: "self.tail1234.ts.net", label: "self", port: 7717, webPort: 7718 },
        ],
      }),
    ).toEqual([
      { kind: "self", label: "x" },
      { kind: "link", label: "mac", url: `https://${NAME}:7718/` },
    ]);
  });

  it("a found machine failing validation yields no row", () => {
    expect(
      webSwitcherRows({
        selfLabel: "x",
        links: [],
        discovered: [{ name: "evil.example.com", label: "evil", port: 7717, webPort: 7718 }],
      }),
    ).toEqual([{ kind: "self", label: "x" }]);
  });
});

describe("shouldProbe", () => {
  it("only with the sheet visible and the app active", () => {
    expect(shouldProbe({ visible: true, appActive: true })).toBe(true);
    expect(shouldProbe({ visible: true, appActive: false })).toBe(false);
    expect(shouldProbe({ visible: false, appActive: true })).toBe(false);
    expect(shouldProbe({ visible: false, appActive: false })).toBe(false);
  });
});

describe("tapSwitcherRow", () => {
  function harness(switchTo?: (id: string) => Promise<SwitchOutcome>) {
    const events: string[] = [];
    const logs: string[] = [];
    return {
      events,
      logs,
      deps: {
        switchTo:
          switchTo ??
          (async (id: string): Promise<SwitchOutcome> => {
            events.push(`switch ${id}`);
            return "switched";
          }),
        close: () => events.push("close"),
        notice: () => events.push("notice"),
        log: (line: string) => logs.push(line),
      },
    };
  }

  async function settled(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  const row = (active: boolean): SwitcherRow => ({
    kind: "machine",
    id: "b_1",
    label: "mac",
    subtitle: "mac.tail.ts.net",
    online: "online",
    active,
  });

  it("the active row only closes", () => {
    const h = harness();
    tapSwitcherRow(row(true), h.deps);
    expect(h.events).toEqual(["close"]);
  });

  it("another row switches and closes at once, without waiting for the switch", () => {
    let finish: (outcome: SwitchOutcome) => void = () => {};
    const h = harness((id) => {
      h.events.push(`switch ${id}`);
      return new Promise<SwitchOutcome>((resolve) => {
        finish = resolve;
      });
    });
    tapSwitcherRow(row(false), h.deps);
    expect(h.events).toEqual(["close", "switch b_1"]);
    finish("switched");
  });

  it('a switch answering "unknown" gives the notice', async () => {
    const h = harness(async () => "unknown");
    tapSwitcherRow(row(false), h.deps);
    await settled();
    expect(h.events).toEqual(["close", "notice"]);
  });

  it("the other answers give no notice", async () => {
    for (const outcome of ["switched", "same", "superseded"] as const) {
      const h = harness(async () => outcome);
      tapSwitcherRow(row(false), h.deps);
      await settled();
      expect(h.events).toEqual(["close"]);
    }
  });

  it("the active row gives no notice and asks for no switch", async () => {
    const h = harness(async () => "unknown");
    tapSwitcherRow(row(true), h.deps);
    await settled();
    expect(h.events).toEqual(["close"]);
  });

  it("a switch that rejects is a fixed log line and the notice, never an unhandled rejection", async () => {
    const h = harness(() => Promise.reject(new Error("a token: secret")));
    tapSwitcherRow(row(false), h.deps);
    await settled();
    expect(h.logs).toEqual(["machines: switching from the switcher failed"]);
    expect(h.events).toEqual(["close", "notice"]);
  });
});
