import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cableFrame, type LaptopSays, parseLaptopSays, type PhoneSays } from "@jarvis/wire";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type CableStep, type OfferedPart, setUpOverCable } from "./session.js";
import { CableError, type CablePort, createCableUsb, type UsbDevice } from "./usb.js";

const HELLO = {
  t: "hello" as const,
  protocol: 1,
  model: "Phone 1",
  android: "14",
  app: "0.6.0",
  freeBytes: 50e9,
  linux: { version: null, packs: [] },
};

/** The phone's end of the cable, driven by what it hears. */
class FakePhone {
  heard: LaptopSays[] = [];
  data: Buffer[] = [];
  private out: Uint8Array[] = [];
  private waiting: ((data: Uint8Array) => void) | undefined;
  private broken: (() => void) | undefined;
  private gone = false;

  constructor(
    private readonly react: (message: LaptopSays | "data", phone: FakePhone) => void,
    stale = Buffer.alloc(0),
  ) {
    if (stale.length > 0) this.out.push(stale);
  }

  say(message: PhoneSays): void {
    const body = Buffer.from(JSON.stringify(message));
    const frame = Buffer.concat([cableFrame("J", body.length), body]);
    if (this.waiting) this.waiting(frame);
    else this.out.push(frame);
    this.waiting = undefined;
  }

  pullOut(): void {
    this.gone = true;
    this.broken?.();
  }

  port: CablePort = {
    read: () =>
      new Promise((done, fail) => {
        const ready = this.out.shift();
        if (ready) return done(ready);
        this.waiting = done;
        this.broken = () => fail(new CableError("gone"));
        if (this.gone) this.broken();
      }),
    write: async (frame) => {
      if (this.gone) throw new CableError("gone");
      const data = Buffer.from(frame);
      const body = data.subarray(5);
      if (data[0] === 0x44) {
        this.data.push(body);
        this.react("data", this);
        return;
      }
      const message = parseLaptopSays(JSON.parse(body.toString())) as LaptopSays;
      this.heard.push(message);
      this.react(message, this);
    },
    close: async () => this.pullOut(),
  };
}

let folder: string;
let part: OfferedPart;
const body = Buffer.alloc(600_000, "image");
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "phone-cable-"));
  const path = join(folder, "base.tar.gz");
  await writeFile(path, body);
  const sha256 = createHash("sha256").update(body).digest("hex");
  part = { name: "base", version: "1", sha256, bytes: body.length, unpackedBytes: 1, path };
});
afterEach(() => rm(folder, { recursive: true, force: true }));

function start(phones: FakePhone[], parts = [part]) {
  const steps: CableStep[] = [];
  const stop = new AbortController();
  const outcome = setUpOverCable(
    {
      phones: async () => [],
      open: async () => {
        const phone = phones.shift();
        if (phone === undefined) throw new CableError("gone");
        return phone.port;
      },
    },
    {
      phone: "serial",
      laptop: "Laptop",
      parts,
      signal: stop.signal,
      told: (step) => steps.push(structuredClone(step)),
      sleep: async () => {},
    },
  );
  return { outcome, steps, stop };
}

const agreeable = (message: LaptopSays | "data", phone: FakePhone, at = 0) => {
  if (message === "data") {
    if (at + Buffer.concat(phone.data).length < body.length) return;
    phone.say({ t: "installed", part: "base" });
    phone.say({ t: "ready" });
  } else if (message.t === "hello") phone.say({ ...HELLO, id: message.id });
  else if (message.t === "offer") {
    phone.say({ t: "accepted" });
    phone.say({ t: "want", sha256: part.sha256, at });
  }
};

describe("setting up a phone over the cable", () => {
  it("sends the part once the person accepted, byte for byte", async () => {
    const phone = new FakePhone(agreeable);
    const { outcome, steps } = start([phone]);
    expect(await outcome).toEqual({ ok: true });
    expect(Buffer.concat(phone.data).equals(body)).toBe(true);
    expect(phone.heard.find((m) => m.t === "offer")).not.toHaveProperty("parts.0.path");
    expect(steps.map((s) => s.step)).toEqual(
      expect.arrayContaining(["connecting", "open-app", "asking", "installing"]),
    );
  });

  it("allows Linux when an iPad asks, and says when this way cannot", async () => {
    const ask = (wake?: () => Promise<"on">) => {
      const phone = new FakePhone((message, self) => {
        if (message === "data") return;
        if (message.t === "hello") self.say({ ...HELLO, id: message.id });
        else if (message.t === "offer") self.say({ t: "wake" });
        else if (message.t === "woke") self.say({ t: "ready" });
      });
      Object.assign(phone.port, { wake });
      return { phone, ...start([phone]) };
    };
    const woke = ({ phone }: ReturnType<typeof ask>) => phone.heard.find((m) => m.t === "woke");
    const mac = ask(async () => "on");
    expect(await mac.outcome).toEqual({ ok: true });
    expect(woke(mac)).toEqual({ t: "woke", answer: "on" });
    const other = ask();
    await other.outcome;
    expect(woke(other)).toEqual({ t: "woke", answer: "no-mac" });
  });

  it("does not take an earlier run's answer for this one's", async () => {
    const old = Buffer.from(JSON.stringify({ ...HELLO, id: "old", linux: null }));
    const phone = new FakePhone(agreeable, Buffer.concat([cableFrame("J", old.length), old]));
    expect(await start([phone]).outcome).toEqual({ ok: true });
  });

  it("goes on from where the phone's copy stops after the cable came out", async () => {
    const first = new FakePhone((message, phone) => {
      if (message === "data") phone.pullOut();
      else agreeable(message, phone);
    });
    const second = new FakePhone((message, phone) => agreeable(message, phone, 400_000));
    const { outcome, steps } = start([first, second]);
    expect(await outcome).toEqual({ ok: true });
    expect(Buffer.concat(second.data).equals(body.subarray(400_000))).toBe(true);
    expect(steps.map((s) => s.step)).toContain("unplugged");
  });

  it.each([
    [{ ...HELLO, linux: null }, "no-linux"],
    [{ ...HELLO, protocol: 2 }, "app-too-old"],
    [{ ...HELLO, freeBytes: 1_000 }, "space"],
  ])("stops before offering anything when it cannot work", async (hello, why) => {
    const phone = new FakePhone((message, self) => {
      if (message !== "data" && message.t === "hello") self.say({ ...hello, id: message.id });
    });
    expect(await start([phone]).outcome).toEqual({ ok: false, why });
    expect(phone.heard.some((m) => m.t === "offer")).toBe(false);
  });

  it("tells a no from a failure", async () => {
    const saying = (answer: PhoneSays) =>
      new FakePhone((message, self) => {
        if (message === "data") return;
        if (message.t === "hello") self.say({ ...HELLO, id: message.id });
        if (message.t === "offer") self.say(answer);
      });
    expect(await start([saying({ t: "refused" })]).outcome).toEqual({ ok: false, why: "refused" });
    expect(await start([saying({ t: "failed", reason: "no space" })]).outcome).toEqual({
      ok: false,
      why: "failed",
      detail: "no space",
    });
  });

  it("only sends what was offered", async () => {
    const phone = new FakePhone((message, self) => {
      if (message === "data") return;
      if (message.t === "hello") self.say({ ...HELLO, id: message.id });
      if (message.t === "offer") self.say({ t: "want", sha256: "b".repeat(64), at: 0 });
    });
    expect(await start([phone]).outcome).toMatchObject({ ok: false, why: "failed" });
    expect(phone.data).toEqual([]);
  });

  it("tells the phone when the person cancels on the laptop", async () => {
    const phone = new FakePhone((message, self) => {
      if (message !== "data" && message.t === "hello") self.say({ ...HELLO, id: message.id });
    });
    const { outcome, stop } = start([phone]);
    await vi.waitFor(() => expect(phone.heard.some((m) => m.t === "offer")).toBe(true));
    stop.abort();
    expect(await outcome).toEqual({ ok: false, why: "cancelled" });
    expect(phone.heard.at(-1)).toEqual({ t: "cancel" });
  });
});

describe("finding and switching phones", () => {
  const device = (over: Partial<UsbDevice> = {}): UsbDevice => ({
    vendorId: 0x04e8,
    productId: 0x6860,
    deviceClass: 0,
    serialNumber: "A",
    manufacturerName: "Maker",
    productName: "Phone",
    opened: false,
    configuration: {
      interfaces: [
        {
          interfaceNumber: 0,
          alternate: {
            interfaceClass: 6,
            endpoints: [
              { direction: "in", endpointNumber: 1 },
              { direction: "out", endpointNumber: 2 },
            ],
          },
        },
      ],
    },
    open: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    reset: vi.fn(async () => {}),
    claimInterface: vi.fn(async () => {}),
    releaseInterface: vi.fn(async () => {}),
    nativeControlTransferIn: vi.fn(async () => Uint8Array.of(2, 0)),
    nativeControlTransferOut: vi.fn(async () => 0),
    nativeTransferIn: vi.fn(async () => Uint8Array.of(1)),
    nativeTransferOut: vi.fn(async () => 1),
    ...over,
  });
  const accessory = { vendorId: 0x18d1, productId: 0x2d00 };
  const usb = (bus: () => UsbDevice[]) =>
    createCableUsb({ devices: async () => bus(), sleep: async () => {} });
  const signal = new AbortController().signal;

  it("lists phones, and no disk or keyboard, whoever made it", async () => {
    const disk = device({ serialNumber: "D" });
    (disk.configuration as { interfaces: { alternate: { interfaceClass: number } }[] })
      .interfaces[0]!.alternate.interfaceClass = 8;
    const other = device({ vendorId: 0x05ac, serialNumber: "K" });
    expect(await usb(() => [device(), disk, other]).phones()).toEqual([
      { id: "A", maker: "Maker", model: "Phone" },
    ]);
  });

  it("switches only the wanted phone and opens it when it comes back", async () => {
    const wanted = device();
    const other = device({ serialNumber: "B" });
    const back = device(accessory);
    let bus = [other, wanted];
    vi.mocked(wanted.nativeControlTransferOut).mockImplementation(async ({ request }) => {
      if (request === 53) bus = [other, back];
      return 0;
    });
    await usb(() => bus).open("A", signal);
    expect(other.open).not.toHaveBeenCalled();
    expect(back.claimInterface).toHaveBeenCalledWith(0);
  });

  it("resets a phone that answers nothing and tries again", async () => {
    const wanted = device();
    const back = device(accessory);
    let bus = [wanted];
    vi.mocked(wanted.nativeControlTransferIn).mockRejectedValueOnce(new Error("timeout"));
    vi.mocked(wanted.nativeControlTransferOut).mockImplementation(async ({ request }) => {
      if (request === 53) bus = [back];
      return 0;
    });
    await usb(() => bus).open("A", signal);
    expect(wanted.reset).toHaveBeenCalledTimes(1);
  });

  it("asks again when the phone did not come back the first time", async () => {
    const wanted = device();
    const back = device(accessory);
    let bus = [wanted];
    let starts = 0;
    vi.mocked(wanted.nativeControlTransferOut).mockImplementation(async ({ request }) => {
      if (request === 53 && ++starts === 2) bus = [back];
      return 0;
    });
    await usb(() => bus).open("A", signal);
    expect(starts).toBe(2);
  });

  it("waits for a phone the system is not done with yet", async () => {
    const wanted = device();
    const back = device(accessory);
    let bus = [wanted];
    let refusals = 0;
    vi.mocked(wanted.nativeControlTransferOut).mockImplementation(async ({ request }) => {
      if (request === 53) {
        bus = [back];
        refusals = 2;
      }
      return 0;
    });
    vi.mocked(back.open).mockRejectedValueOnce(new Error("no resources"));
    const cable = createCableUsb({
      devices: async () => {
        if (refusals-- > 0) throw new Error("open error: failed to create PlugInInterface");
        return bus;
      },
      sleep: async () => {},
    });
    await cable.open("A", signal);
    expect(back.claimInterface).toHaveBeenCalledWith(0);
    refusals = 1;
    await expect(cable.open("A", signal)).rejects.toMatchObject({ code: "gone" });
  });

  it("takes a phone that cannot be described yet as not there", async () => {
    const early = device();
    Object.defineProperty(early, "configuration", {
      get: () => {
        throw new Error("open error: failed to create PlugInInterface");
      },
    });
    expect(await usb(() => [early]).phones()).toEqual([]);
    await expect(usb(() => [early]).open("A", signal)).rejects.toMatchObject({ code: "gone" });
  });

  it("opens a phone that is already switched as it is, and resets it only the next time", async () => {
    const left = device(accessory);
    const cable = usb(() => [left]);
    await cable.open("A", signal);
    expect(left.reset).not.toHaveBeenCalled();
    expect(left.claimInterface).toHaveBeenCalledTimes(1);
    await cable.open("A", signal);
    expect(left.reset).toHaveBeenCalledTimes(1);
  });

  it("says why it cannot work", async () => {
    await expect(usb(() => []).open("A", signal)).rejects.toMatchObject({ code: "gone" });
    const old = device({ nativeControlTransferIn: async () => Uint8Array.of(0, 0) });
    await expect(usb(() => [old]).open("A", signal)).rejects.toMatchObject({ code: "unsupported" });
    const held = device({
      open: async () => {
        throw new Error("access");
      },
    });
    await expect(usb(() => [held]).open("A", signal)).rejects.toMatchObject({ code: "busy" });
  });
});
