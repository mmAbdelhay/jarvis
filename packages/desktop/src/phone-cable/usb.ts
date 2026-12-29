// The USB side of the phone cable: finds phones, asks one to switch to Android's accessory mode,
// and moves bytes. No developer setting on the phone is involved.
import { createRequire } from "node:module";
import { type AppleWake, CABLE_IDENTITY } from "@jarvis/wire";

type Setup = {
  requestType: "vendor";
  recipient: "device";
  request: number;
  value: number;
  index: number;
};
/** What is used of the `usb` package's device: its own types need the browser's WebUSB ones. */
export type UsbDevice = {
  vendorId: number;
  productId: number;
  deviceClass: number;
  serialNumber: string | null;
  manufacturerName: string | null;
  productName: string | null;
  opened: boolean;
  configuration?: {
    interfaces: {
      interfaceNumber: number;
      alternate: {
        interfaceClass: number;
        endpoints: { direction: "in" | "out"; endpointNumber: number }[];
      };
    }[];
  };
  open(): Promise<void>;
  close(): Promise<void>;
  reset(): Promise<void>;
  claimInterface(number: number): Promise<void>;
  releaseInterface(number: number): Promise<void>;
  nativeControlTransferIn(setup: Setup, ms: number, length: number): Promise<Uint8Array | null>;
  nativeControlTransferOut(setup: Setup, ms: number, data: Uint8Array): Promise<number>;
  nativeTransferIn(endpoint: number, ms: number, length: number): Promise<Uint8Array | null>;
  nativeTransferOut(endpoint: number, ms: number, data: Uint8Array): Promise<number>;
};

const GOOGLE = 0x18d1;
const GET_PROTOCOL = 51;
const SEND_STRING = 52;
const START = 53;
const SHORT_MS = 3_000;
const OPEN_TRIES = 5;

/** Makers of Android phones. Nothing else on the bus is ever spoken to. */
const MAKERS = new Set([
  0x04e8, 0x18d1, 0x2717, 0x22d9, 0x2a70, 0x12d1, 0x339b, 0x22b8, 0x0fce, 0x1004, 0x2d95, 0x2ae5,
  0x0b05, 0x17ef, 0x19d2, 0x1bbb, 0x0e8d, 0x2e04, 0x05c6, 0x0bb4, 0x1ebf, 0x2a45, 0x1782, 0x2b4c,
]);
/** Disks, hubs and input devices some of the same makers sell. */
const NOT_A_PHONE = new Set([0x03, 0x08, 0x09]);

export type CablePhone = { id: string; maker: string; model: string };

/** One open cable. Each call moves some bytes or throws when the cable is gone. */
export type CablePort = {
  read(): Promise<Uint8Array>;
  write(data: Uint8Array): Promise<void>;
  close(): Promise<void>;
  /** An iPhone or iPad only: allows Linux in the app at the other end. */
  wake?(): Promise<AppleWake>;
};

export type CableUsb = {
  phones(): Promise<CablePhone[]>;
  /** Switches that phone, if it is not yet, and opens it. */
  open(id: string, signal: AbortSignal): Promise<CablePort>;
};

export class CableError extends Error {
  constructor(readonly code: "gone" | "busy" | "unsupported" | "switch") {
    super(`cable: ${code}`);
  }
}

const isAccessory = (d: UsbDevice) => d.vendorId === GOOGLE && (d.productId & 0xfffe) === 0x2d00;
function isPhone(d: UsbDevice): boolean {
  if (!MAKERS.has(d.vendorId) || !d.serialNumber || NOT_A_PHONE.has(d.deviceClass)) return false;
  try {
    // Reading this asks the device, which fails while the system is not done with it.
    return !d.configuration?.interfaces.some((i) => NOT_A_PHONE.has(i.alternate.interfaceClass));
  } catch {
    return false;
  }
}

const vendor = (request: number, index = 0): Setup => ({
  requestType: "vendor",
  recipient: "device",
  request,
  value: 0,
  index,
});

export function createCableUsb(
  deps: {
    /** Loaded late: a computer where it cannot load only loses the cable. */
    devices?: () => Promise<UsbDevice[]>;
    model?: string;
    sleep?: (ms: number) => Promise<void>;
  } = {},
): CableUsb {
  const list =
    deps.devices ??
    (() =>
      (
        createRequire(import.meta.url)("usb/index.js") as {
          nativeGetDevices(): Promise<UsbDevice[]>;
        }
      ).nativeGetDevices());
  // The system refuses to describe a phone that is only just plugged in, and then the whole list
  // fails: it is not there yet. Only a library that cannot load is an error.
  const devices = () => list().catch((): UsbDevice[] => []);
  const sleep = deps.sleep ?? ((ms) => new Promise((done) => setTimeout(done, ms)));
  /** Phones whose link this run has used: it may still hold bytes of the time before. */
  const used = new Set<string>();
  const find = async (id: string) =>
    (await devices()).find((d) => d.serialNumber === id && (isAccessory(d) || isPhone(d)));

  async function opened(device: UsbDevice): Promise<void> {
    for (let left = OPEN_TRIES - 1; ; left--) {
      try {
        await device.open();
        return;
      } catch {
        // On Linux a rule may be missing; on a Mac another program may hold it. Right after it was
        // plugged in, the system itself may not be done with it.
        if (left === 0) throw new CableError("busy");
        await sleep(500);
      }
    }
  }

  async function askToSwitch(device: UsbDevice): Promise<void> {
    await opened(device);
    try {
      const answer = await device.nativeControlTransferIn(vendor(GET_PROTOCOL), SHORT_MS, 2);
      if (!answer || (answer[0] ?? 0) + (answer[1] ?? 0) === 0) throw new CableError("unsupported");
      const { manufacturer, description, version, uri } = CABLE_IDENTITY;
      const words = [
        manufacturer,
        deps.model ?? CABLE_IDENTITY.model,
        description,
        version,
        uri,
        "",
      ];
      for (const [index, word] of words.entries()) {
        const text = Buffer.from(`${word}\0`);
        await device.nativeControlTransferOut(vendor(SEND_STRING, index), SHORT_MS, text);
      }
      // The phone leaves the bus at once, which can look like a failed transfer.
      await device
        .nativeControlTransferOut(vendor(START), SHORT_MS, Buffer.alloc(0))
        .catch(() => undefined);
    } finally {
      await device.close().catch(() => undefined);
    }
  }

  /** A link that answers nothing, or one left over from a run that was cut off, works after this. */
  async function reset(device: UsbDevice): Promise<void> {
    try {
      if (!device.opened) await device.open();
      await device.reset();
    } catch {
      // It may have left the bus already.
    }
    await device.close().catch(() => undefined);
    await sleep(3_000);
  }

  async function claim(device: UsbDevice): Promise<CablePort> {
    await opened(device);
    const face = device.configuration?.interfaces.find((i) => i.interfaceNumber === 0);
    const end = (direction: "in" | "out") =>
      face?.alternate.endpoints.find((e) => e.direction === direction)?.endpointNumber;
    const [into, out] = [end("in"), end("out")];
    if (into === undefined || out === undefined) throw new CableError("switch");
    try {
      await device.claimInterface(0);
    } catch {
      await device.close().catch(() => undefined);
      throw new CableError("busy");
    }
    const gone = () => {
      throw new CableError("gone");
    };
    return {
      // 0: waits as long as it takes; closing the device ends it.
      read: async () => (await device.nativeTransferIn(into, 0, 16_384).catch(gone)) ?? gone(),
      write: async (data) => {
        await device.nativeTransferOut(out, 30_000, data).catch(gone);
      },
      close: async () => {
        await device.releaseInterface(0).catch(() => undefined);
        await device.close().catch(() => undefined);
      },
    };
  }

  return {
    async phones() {
      const seen = new Map<string, CablePhone>();
      for (const d of await devices()) {
        if (!isAccessory(d) && !isPhone(d)) continue;
        const id = d.serialNumber as string;
        seen.set(id, { id, maker: d.manufacturerName ?? "", model: d.productName ?? "" });
      }
      return [...seen.values()];
    },

    async open(id, signal) {
      const first = await find(id);
      if (first === undefined) throw new CableError("gone");
      if (isAccessory(first)) {
        // Not reset without need: a phone can stop switching after it until it is restarted.
        if (!used.has(id)) {
          used.add(id);
          const port = await claim(first).catch(() => undefined);
          if (port !== undefined) return port;
        }
        await reset(first);
      }
      let last = new CableError("switch");
      for (let attempt = 0; attempt < 3; attempt++) {
        signal.throwIfAborted();
        const phone = await find(id);
        if (phone !== undefined) {
          if (!isAccessory(phone)) {
            try {
              await askToSwitch(phone);
            } catch (error) {
              last = error instanceof CableError ? error : new CableError("switch");
              if (last.code === "unsupported") throw last;
              await reset(phone);
              continue;
            }
          }
          for (let waited = 0; waited < 15_000; waited += 300) {
            signal.throwIfAborted();
            await sleep(300);
            const switched = await find(id);
            if (switched !== undefined && isAccessory(switched)) {
              used.add(id);
              return claim(switched);
            }
          }
        } else last = new CableError("gone");
        await sleep(1_000);
      }
      throw last;
    },
  };
}
