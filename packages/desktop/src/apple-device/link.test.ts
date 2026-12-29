import { readFileSync, writeFileSync } from "node:fs";
import { type AddressInfo, connect, createServer, type Server, type Socket } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CableUsb } from "../phone-cable/usb.js";
import { bothWays, createAppleLink, parseTunnel } from "./link.js";
import type { ReachedDevice, Run } from "./tools.js";

const UDID = "00001111-000A11112222333A";
const DEVICE = { udid: UDID, name: "Sam's iPad", productType: "iPad8,9" } as ReachedDevice;
const EXECUTABLE = "file:///private/var/containers/Bundle/Application/1/Jarvis.app/Jarvis";
const TUNNEL = "fd00:1:2::1";

let server: Server;
let met: Socket[] = [];
let heard = "";
beforeEach(async () => {
  met = [];
  heard = "";
  server = createServer((socket) => {
    met.push(socket);
    socket.on("error", () => undefined);
    socket.on("data", (data) => {
      heard += data.toString();
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
});
afterEach(() => {
  for (const socket of met) socket.destroy();
  server.close();
});

function setup(over: { open?: boolean; copied?: number; tunnel?: string } = {}) {
  const calls: string[][] = [];
  let key = "";
  const run: Run = async (_file, args) => {
    calls.push(args.slice(2));
    const answer = (value: unknown) => writeFileSync(args.at(-1) as string, JSON.stringify(value));
    if (args.includes("processes")) {
      const running = { executable: EXECUTABLE, processIdentifier: 42 };
      answer({ result: { runningProcesses: over.open === false ? [] : [running] } });
    } else if (args.includes("details")) {
      const tunnelIPAddress = over.tunnel ?? TUNNEL;
      answer({ result: { connectionProperties: { tunnelIPAddress } } });
    } else if (args.includes("copy")) {
      key = readFileSync(args[args.indexOf("--source") + 1] as string, "utf8");
      return { code: over.copied ?? 0, out: "" };
    }
    return { code: 0, out: "" };
  };
  const dialled: string[] = [];
  const wake = vi.fn(async () => "on" as const);
  const link = createAppleLink({
    run,
    devices: async () => [DEVICE],
    bundle: async () => "dev.jarvis.mobile.abcde12345",
    wake,
    dial: (address) => {
      dialled.push(address);
      return connect((server.address() as AddressInfo).port, "127.0.0.1");
    },
    sleep: async () => {},
  });
  const open = () => link.open(`apple:${UDID}`, new AbortController().signal);
  return { link, open, calls, dialled, wake, key: () => key };
}

describe("the Mac's way to the Jarvis on an iPad", () => {
  it("leaves a new key in the app, says it first, and then carries bytes both ways", async () => {
    const w = setup();
    const port = await w.open();
    await port.write(Buffer.from("hello"));
    await vi.waitFor(() => expect(heard).toBe(`${w.key()}\nhello`));
    expect(w.key()).toMatch(/^[0-9a-f]{64}$/);
    expect(w.dialled).toEqual([TUNNEL]);
    met[0]?.write("back");
    expect(Buffer.from(await port.read()).toString()).toBe("back");
    expect(await port.wake?.()).toBe("on");
    expect(w.wake).toHaveBeenCalledWith(UDID);
    met[0]?.destroy();
    await expect(port.read()).rejects.toMatchObject({ code: "gone" });
    await expect(port.write(Buffer.from("x"))).rejects.toMatchObject({ code: "gone" });
    await port.close();
  });

  it("opens Jarvis on the device only when it is not open", async () => {
    const launches = (calls: string[][]) => calls.filter((c) => c.includes("launch")).length;
    const running = setup();
    await (await running.open()).close();
    expect(launches(running.calls)).toBe(0);
    const closed = setup({ open: false });
    await (await closed.open()).close();
    expect(launches(closed.calls)).toBe(1);
  });

  it("dials nothing without a place for the key or an address of Apple's own", async () => {
    for (const w of [setup({ copied: 1 }), setup({ tunnel: "192.168.1.5" })]) {
      await expect(w.open()).rejects.toMatchObject({ code: "gone" });
      expect(w.dialled).toEqual([]);
    }
    expect(parseTunnel("no")).toBeUndefined();
  });

  it("is listed beside the phones on the cable, which it never holds up", async () => {
    const { link } = setup();
    const opened: string[] = [];
    const usb = {
      phones: async () => [{ id: "R1", maker: "Maker", model: "Pixel" }],
      open: async (id: string) => {
        opened.push(id);
        return {};
      },
    } as unknown as CableUsb;
    const both = await bothWays(async () => usb, link)();
    expect((await both.phones()).map(({ model }) => model)).toEqual(["Pixel", "Sam's iPad"]);
    await both.open("R1", new AbortController().signal);
    expect(opened).toEqual(["R1"]);
    const broken = await bothWays(() => Promise.reject(new Error("no library")), link)();
    expect(await broken.phones()).toHaveLength(1);
  });
});
