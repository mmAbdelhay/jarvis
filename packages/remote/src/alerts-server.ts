// The listener for This phone's alerts (@jarvis/wire phone-alerts.ts). It has no dispatch table and
// no channels: after both sides prove the grant's key it sends events, and the one thing it reads is
// `{t:"decline", call}`. Anything else closes the socket. Binds 127.0.0.1 only.

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { type AlertEvent, alertsProofText } from "@jarvis/wire";
import { type WebSocket, WebSocketServer } from "ws";

export type AlertsServerDeps = {
  /** The grant's key (hex), or undefined once it is revoked. */
  keyOf(id: string): string | undefined;
  decline(id: string, call: string): void;
  /** A grant's app just proved itself: what it should hear now (calls still ringing). */
  greet(id: string): AlertEvent[];
  log(line: string): void;
};

export type AlertsServer = {
  readonly port: number;
  send(event: AlertEvent): void;
  /** Closes the grant's sockets (every one with no id). */
  drop(id?: string): void;
  close(): Promise<void>;
};

const HELLO_MS = 5_000;
/** Sockets that have not proved anything yet: past this the oldest is closed. */
const UNPROVEN_MAX = 8;

export const alertsProof = (key: string, text: string): string =>
  createHmac("sha256", Buffer.from(key, "hex")).update(text).digest("hex");

const same = (a: string, b: string): boolean =>
  a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export async function createAlertsServer(
  deps: AlertsServerDeps,
  wanted: number,
): Promise<AlertsServer> {
  const listen = (port: number): Promise<WebSocketServer> =>
    new Promise((resolve, reject) => {
      const server = new WebSocketServer({ host: "127.0.0.1", port, maxPayload: 1024 });
      server.once("listening", () => resolve(server));
      server.once("error", reject);
    });
  // The same port as last time, so an app that cannot ask for a new one still finds it.
  const server = await listen(wanted).catch(() => listen(0));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  server.on("error", () => deps.log("alerts: the listener failed"));

  const proven = new Map<WebSocket, string>();
  const unproven = new Set<WebSocket>();

  server.on("connection", (socket) => {
    unproven.add(socket);
    if (unproven.size > UNPROVEN_MAX) {
      const oldest = unproven.values().next().value;
      if (oldest !== undefined) {
        unproven.delete(oldest);
        oldest.terminate();
      }
    }
    const timer = setTimeout(() => socket.terminate(), HELLO_MS);
    timer.unref();
    let pending: { id: string; key: string; app: string; core: string } | undefined;
    const send = (frame: unknown): void => socket.send(JSON.stringify(frame));
    const refuse = (): void => socket.close(4401, "");

    socket.on("error", () => socket.terminate());
    socket.on("close", () => {
      clearTimeout(timer);
      unproven.delete(socket);
      proven.delete(socket);
    });
    socket.on("message", (data, binary) => {
      let frame: Record<string, unknown>;
      try {
        frame = JSON.parse(binary ? "" : String(data)) as Record<string, unknown>;
      } catch {
        return refuse();
      }
      const id = proven.get(socket);
      if (id !== undefined) {
        const call = frame?.["call"];
        if (frame?.["t"] !== "decline" || typeof call !== "string") return refuse();
        return deps.decline(id, call);
      }
      if (frame?.["t"] === "hello" && pending === undefined) {
        const { id: grant, nonce } = frame;
        const key = typeof grant === "string" ? deps.keyOf(grant) : undefined;
        if (key === undefined || typeof nonce !== "string" || !/^[0-9a-f]{32}$/.test(nonce)) {
          return refuse();
        }
        pending = { id: grant as string, key, app: nonce, core: randomBytes(16).toString("hex") };
        return send({
          t: "challenge",
          nonce: pending.core,
          proof: alertsProof(key, alertsProofText("core", port, pending.app, pending.core)),
        });
      }
      if (frame?.["t"] !== "auth" || pending === undefined) return refuse();
      const expected = alertsProof(
        pending.key,
        alertsProofText("app", port, pending.app, pending.core),
      );
      // Read again: it may have been revoked between the two frames.
      if (
        typeof frame["proof"] !== "string" ||
        !same(frame["proof"], expected) ||
        deps.keyOf(pending.id) !== pending.key
      ) {
        return refuse();
      }
      clearTimeout(timer);
      unproven.delete(socket);
      proven.set(socket, pending.id);
      send({ t: "ready" });
      for (const event of deps.greet(pending.id)) send({ t: "event", event });
    });
  });

  return {
    port,
    send(event) {
      const frame = JSON.stringify({ t: "event", event });
      for (const socket of proven.keys()) socket.send(frame);
    },
    drop(id) {
      for (const [socket, grant] of proven) {
        if (id !== undefined && grant !== id) continue;
        proven.delete(socket);
        socket.close(4401, "");
      }
    },
    close() {
      for (const socket of server.clients) socket.terminate();
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
