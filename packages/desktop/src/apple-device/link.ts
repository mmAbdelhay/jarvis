// The way to the Jarvis on an iPhone or iPad for "Set up a phone": the same port as Android's cable,
// over Apple's own connection between this Mac and the device, by cable or on the same Wi-Fi. A key
// made for one connection goes into the app's own folder first, which only the Mac that signed the
// app can do, and the app talks to nobody who does not say it (ios/Engine/SetupLink.swift).
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { connect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AppleWake } from "@jarvis/wire";
import { CableError, type CablePhone, type CablePort, type CableUsb } from "../phone-cable/usb.js";
import type { ReachedDevice, Run } from "./tools.js";
import { parseJarvis } from "./wake.js";

export const LINK_PORT = 7729;
const PREFIX = "apple:";
/** The app looks for a key every three seconds while it is on screen. */
const TRIES = 20;
const TRY_EVERY_MS = 1_000;
const DEVICECTL = ["devicectl", "device"];

const object = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};

/** The device's address on Apple's connection: never one of a network others are on. */
export function parseTunnel(json: string): string | undefined {
  try {
    const read = object(object(JSON.parse(json))["result"])["connectionProperties"];
    const address = object(read)["tunnelIPAddress"];
    return typeof address === "string" && /^fd[0-9a-f:]{3,37}$/i.test(address)
      ? address
      : undefined;
  } catch {
    return undefined;
  }
}

/** A socket as a port: what arrives waits until it is asked for. */
export function portOf(socket: Socket): CablePort {
  const gone = new CableError("gone");
  const incoming = socket[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
  socket.on("error", () => undefined);
  return {
    async read() {
      const { value, done } = await incoming.next().catch(() => ({ value: undefined, done: true }));
      if (done || value === undefined) throw gone;
      return value;
    },
    write: (data) =>
      new Promise((resolve, reject) => {
        if (socket.destroyed) reject(gone);
        else socket.write(data, (error) => (error ? reject(gone) : resolve()));
      }),
    async close() {
      socket.destroy();
    },
  };
}

export function createAppleLink(deps: {
  run: Run;
  /** The devices set up here that the Mac reaches. */
  devices(): Promise<ReachedDevice[]>;
  /** The name Jarvis has on them. */
  bundle(): Promise<string | undefined>;
  wake(udid: string): Promise<AppleWake>;
  dial?: (address: string) => Socket;
  sleep?: (ms: number) => Promise<void>;
}): CableUsb & { owns(id: string): boolean } {
  const sleep = deps.sleep ?? ((ms) => new Promise((done) => setTimeout(done, ms)));
  const dial = deps.dial ?? ((host) => connect({ host, port: LINK_PORT }));

  async function asked(
    args: string[],
    signal: AbortSignal,
  ): Promise<{ code: number; json: string }> {
    const folder = await mkdtemp(join(tmpdir(), "jarvis-link-"));
    try {
      const file = join(folder, "answer.json");
      const all = [...DEVICECTL, ...args, "--json-output", file];
      const { code } = await deps.run("/usr/bin/xcrun", all, { signal, ms: 30_000 });
      return { code, json: await readFile(file, "utf8").catch(() => "") };
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  }

  async function giveKey(udid: string, bundle: string, signal: AbortSignal): Promise<string> {
    const key = randomBytes(32).toString("hex");
    const folder = await mkdtemp(join(tmpdir(), "jarvis-link-"));
    try {
      const file = join(folder, "key");
      await writeFile(file, key, { mode: 0o600 });
      const to = ["--domain-type", "appDataContainer", "--domain-identifier", bundle];
      const place = ["--source", file, "--destination", "Library/Caches/setup/key"];
      const { code } = await deps.run(
        "/usr/bin/xcrun",
        [...DEVICECTL, "copy", "to", "--device", udid, ...to, ...place],
        { signal, ms: 30_000 },
      );
      if (code !== 0) throw new CableError("gone");
      return key;
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  }

  const connected = (address: string): Promise<Socket | undefined> =>
    new Promise((resolve) => {
      const socket = dial(address);
      const timer = setTimeout(() => settle(undefined), 3_000);
      const settle = (answer: Socket | undefined) => {
        clearTimeout(timer);
        if (answer === undefined) socket.destroy();
        resolve(answer);
      };
      socket.once("connect", () => settle(socket));
      socket.once("error", () => settle(undefined));
    });

  return {
    owns: (id) => id.startsWith(PREFIX),
    async phones(): Promise<CablePhone[]> {
      return (await deps.devices()).map(({ udid, name }) => ({
        id: `${PREFIX}${udid}`,
        maker: "Apple",
        model: name,
      }));
    },
    async open(id, signal) {
      const udid = id.slice(PREFIX.length);
      const bundle = await deps.bundle();
      const known = (await deps.devices()).some((device) => device.udid === udid);
      if (!known || bundle === undefined) throw new CableError("gone");
      const device = ["--device", udid];
      const running = await asked(["info", "processes", ...device], signal);
      if (parseJarvis(running.json) === undefined) {
        await asked(["process", "launch", ...device, bundle], signal);
      }
      const key = await giveKey(udid, bundle, signal);
      const details = await asked(["info", "details", ...device], signal);
      const address = parseTunnel(details.json);
      if (address === undefined) throw new CableError("gone");
      for (let left = TRIES; left > 0 && !signal.aborted; left--) {
        const socket = await connected(address);
        if (socket !== undefined) {
          socket.setNoDelay(true);
          // A device that left without a word is noticed within half a minute.
          socket.setKeepAlive(true, 10_000);
          socket.write(`${key}\n`);
          return { ...portOf(socket), wake: () => deps.wake(udid) };
        }
        await sleep(TRY_EVERY_MS);
      }
      throw new CableError("gone");
    },
  };
}

/** Android's cable and Apple's connection as one. A phone on one never waits for the other. */
export function bothWays(usb: () => Promise<CableUsb>, apple: ReturnType<typeof createAppleLink>) {
  return async (): Promise<CableUsb> => ({
    async phones() {
      const [phones, devices] = await Promise.all([
        usb().then(
          (one) => one.phones(),
          () => [],
        ),
        apple.phones().catch(() => []),
      ]);
      return [...phones, ...devices];
    },
    open: async (id, signal) =>
      apple.owns(id) ? apple.open(id, signal) : (await usb()).open(id, signal),
  });
}
