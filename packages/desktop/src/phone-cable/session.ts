// Sets up one phone over the cable: says hello, offers the parts, sends what the phone asks for and
// passes on how it goes. A cable that comes out ends nothing: the phone keeps what arrived, and the
// same offer goes on where it stopped.
import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  CABLE_MAX_DATA,
  CABLE_MAX_JSON,
  CABLE_PROTOCOL,
  cableFrame,
  type CableInstallPhase,
  type CablePart,
  type LaptopSays,
  parsePhoneSays,
  type PhoneSays,
} from "@jarvis/wire";
import { ByteReader } from "../phone-image/tar.js";
import { CableError, type CablePort, type CableUsb } from "./usb.js";

const HELLO_EVERY_MS = 1_500;
/** Android asks "Open Jarvis?" first, and the person may be looking for the phone. */
const HELLO_LIMIT_MS = 180_000;
/** After a cable came out. */
const RETURN_LIMIT_MS = 30 * 60_000;

type PhoneHello = Extract<PhoneSays, { t: "hello" }>;
export type OfferedPart = CablePart & { path: string };

export type CableStep =
  | { step: "connecting" }
  /** Android's own question, or the app's, is on the phone's screen. */
  | { step: "open-app" }
  | { step: "asking"; phone: PhoneHello }
  | {
      step: "installing";
      part: CablePart["name"];
      phase: CableInstallPhase;
      done: number;
      total: number;
      installed: CablePart["name"][];
    }
  | { step: "unplugged" };

export type CableOutcome =
  | { ok: true }
  | {
      ok: false;
      why: "refused" | "cancelled" | "no-answer" | "app-too-old" | "no-linux" | "space" | "failed";
      detail?: string;
    }
  | { ok: false; why: "usb"; code: CableError["code"] };

/** Reads frames; `next` answers undefined when nothing came in time and keeps the read going. */
function reader(port: CablePort) {
  const bytes = new ByteReader({
    async *[Symbol.asyncIterator]() {
      for (;;) yield await port.read();
    },
  });
  async function one(): Promise<PhoneSays | undefined> {
    const header = await bytes.take(5);
    if (header === undefined) throw new CableError("gone");
    const size = header.readUInt32BE(1);
    if (header[0] !== 0x4a || size > CABLE_MAX_JSON) throw new CableError("switch");
    const body = size === 0 ? undefined : await bytes.take(size);
    try {
      return parsePhoneSays(JSON.parse(body?.toString("utf8") ?? ""));
    } catch {
      return undefined;
    }
  }
  let pending: Promise<PhoneSays | undefined> | undefined;
  return async (waitMs?: number): Promise<PhoneSays | undefined> => {
    pending ??= one();
    // Its failure is told when it is waited for next.
    pending.catch(() => undefined);
    let timer: NodeJS.Timeout | undefined;
    const late = Symbol();
    const answer = await Promise.race([
      pending,
      ...(waitMs === undefined
        ? []
        : [new Promise<typeof late>((done) => (timer = setTimeout(() => done(late), waitMs)))]),
    ]).finally(() => clearTimeout(timer));
    if (answer === late) return undefined;
    pending = undefined;
    return answer as PhoneSays | undefined;
  };
}

async function say(port: CablePort, message: LaptopSays): Promise<void> {
  const body = Buffer.from(JSON.stringify(message));
  await port.write(Buffer.concat([cableFrame("J", body.length), body]));
}

/** Bytes the phone needs: every archive is copied before the first one is unpacked. */
export const spaceFor = (parts: readonly CablePart[]): number =>
  parts.reduce((n, part) => n + part.unpackedBytes + part.bytes, 0) + 512 * 1024 * 1024;

export async function setUpOverCable(
  usb: CableUsb,
  o: {
    phone: string;
    laptop: string;
    parts: OfferedPart[];
    signal: AbortSignal;
    told(step: CableStep): void;
    sleep?: (ms: number) => Promise<void>;
    now?: () => number;
  },
): Promise<CableOutcome> {
  const now = o.now ?? Date.now;
  const sleep = o.sleep ?? ((ms) => new Promise((done) => setTimeout(done, ms)));
  const installed: CablePart["name"][] = [];
  const cancelled: CableOutcome = { ok: false, why: "cancelled" };

  async function hello(port: CablePort, next: ReturnType<typeof reader>) {
    const id = randomUUID();
    const until = now() + HELLO_LIMIT_MS;
    o.told({ step: "open-app" });
    while (now() < until && !o.signal.aborted) {
      await say(port, { t: "hello", protocol: CABLE_PROTOCOL, id, laptop: o.laptop });
      const answer = await next(HELLO_EVERY_MS);
      if (answer?.t === "hello" && answer.id === id) return answer;
    }
    return undefined;
  }

  async function sendFile(port: CablePort, part: OfferedPart, at: number): Promise<void> {
    await say(port, { t: "file", sha256: part.sha256, at });
    if (at >= part.bytes) return;
    let sent = at;
    for await (const chunk of createReadStream(part.path, {
      start: at,
      highWaterMark: CABLE_MAX_DATA,
    }) as AsyncIterable<Buffer>) {
      o.signal.throwIfAborted();
      await port.write(Buffer.concat([cableFrame("D", chunk.length), chunk]));
      sent += chunk.length;
      const { name, bytes } = part;
      o.told({
        step: "installing",
        part: name,
        phase: "copy",
        done: sent,
        total: bytes,
        installed,
      });
    }
  }

  /** One stay of the cable. undefined: it came out. */
  async function run(port: CablePort): Promise<CableOutcome | undefined> {
    const next = reader(port);
    const phone = await hello(port, next);
    if (o.signal.aborted) return cancelled;
    if (phone === undefined) return { ok: false, why: "no-answer" };
    if (phone.protocol !== CABLE_PROTOCOL) return { ok: false, why: "app-too-old" };
    if (phone.linux === null) return { ok: false, why: "no-linux" };
    const left = o.parts.filter((part) => !installed.includes(part.name));
    if (phone.freeBytes < spaceFor(left)) return { ok: false, why: "space" };
    o.told({ step: "asking", phone });
    await say(port, {
      t: "offer",
      parts: o.parts.map(({ path: _path, ...part }) => part),
    });
    for (;;) {
      const message = await next();
      switch (message?.t) {
        case "refused":
          return { ok: false, why: "refused" };
        case "failed":
          return { ok: false, why: "failed", detail: message.reason };
        case "ready":
          return { ok: true };
        case "wake":
          // Not waited for: the phone goes on by itself, and can still say that it failed.
          void (port.wake?.() ?? Promise.resolve("no-mac" as const))
            .catch(() => "failed" as const)
            .then((answer) => say(port, { t: "woke", answer }))
            .catch(() => undefined);
          break;
        case "installed":
          if (!installed.includes(message.part)) installed.push(message.part);
          break;
        case "progress": {
          const { part, phase, done, total } = message;
          o.told({ step: "installing", part, phase, done, total, installed });
          break;
        }
        case "want": {
          const part = o.parts.find((entry) => entry.sha256 === message.sha256);
          if (part === undefined || message.at > part.bytes) {
            return { ok: false, why: "failed", detail: "The phone asked for an unknown part" };
          }
          await sendFile(port, part, message.at);
          break;
        }
        default:
      }
    }
  }

  let until = now() + 10_000;
  o.told({ step: "connecting" });
  for (;;) {
    if (o.signal.aborted) return cancelled;
    let port: CablePort | undefined;
    const stop = () => {
      const open = port;
      // Told first, so the phone's screen does not wait for a laptop that gave up.
      if (open)
        void say(open, { t: "cancel" })
          .catch(() => undefined)
          .then(() => open.close());
    };
    try {
      port = await usb.open(o.phone, o.signal);
      o.signal.addEventListener("abort", stop, { once: true });
      const outcome = await run(port);
      if (outcome !== undefined) return outcome;
    } catch (error) {
      if (o.signal.aborted) return cancelled;
      if (!(error instanceof CableError)) {
        return { ok: false, why: "failed", detail: error instanceof Error ? error.message : "" };
      }
      if (error.code !== "gone") return { ok: false, why: "usb", code: error.code };
      // It worked before, so it only came out.
      if (port !== undefined) until = now() + RETURN_LIMIT_MS;
      if (now() >= until) return { ok: false, why: "usb", code: "gone" };
      o.told({ step: "unplugged" });
    } finally {
      o.signal.removeEventListener("abort", stop);
      await port?.close();
    }
    await sleep(1_000);
  }
}
