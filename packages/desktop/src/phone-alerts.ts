// What This phone's Jarvis tells the app while the app is locked: a call, a message, "Claude is
// asking". A grant is issued to a signed-in app on This phone only (never a laptop), survives the
// app lock and restarts, and is revoked by sign out, unpair, switching People off and wipe.
// The transport and what it refuses: @jarvis/remote alerts-server.ts.

import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { type AlertsServer, createAlertsServer } from "@jarvis/remote/listen";
import type { AlertEvent, AlertsGrant } from "@jarvis/wire";
import { alertPolicy, type StatusNow } from "./core/collab-alerts.js";
import type { CallEvent } from "./core/collab-calls.js";

export type PhoneAlertsDeps = {
  isPhone: boolean;
  /** 0600: the grants' keys and the port. */
  file: string;
  nameOf(login: string): string | undefined;
  status(): StatusNow | undefined;
  /** "Show message previews in notifications". */
  previews(): boolean;
  /** "Include names in notifications" (the push setting). */
  details(): boolean;
  decline(deviceId: string, call: string): void;
  log(line: string): void;
};

export type PhoneAlerts = ReturnType<typeof createPhoneAlerts>;

type Saved = { port: number; grants: Record<string, { id: string; key: string }> };
type Ring = Extract<AlertEvent, { type: "call" }>;

export function createPhoneAlerts(deps: PhoneAlertsDeps) {
  let saved: Saved = { port: 0, grants: {} };
  let server: AlertsServer | undefined;
  const ringing = new Map<string, Ring>();
  let queue: Promise<unknown> = Promise.resolve();

  function inTurn<T>(work: () => Promise<T>): Promise<T> {
    const next = queue.then(work, work);
    queue = next.catch(() => deps.log("alerts: an update failed"));
    return next;
  }

  const deviceOf = (id: string): string | undefined =>
    Object.keys(saved.grants).find((device) => saved.grants[device]?.id === id);

  async function save(): Promise<void> {
    if (Object.keys(saved.grants).length === 0) return rm(deps.file, { force: true });
    await mkdir(dirname(deps.file), { recursive: true });
    await writeFile(`${deps.file}.tmp`, JSON.stringify(saved), { mode: 0o600 });
    await rename(`${deps.file}.tmp`, deps.file);
  }

  async function listen(): Promise<AlertsServer> {
    server ??= await createAlertsServer(
      {
        keyOf: (id) => saved.grants[deviceOf(id) ?? ""]?.key,
        decline(id, call) {
          const device = deviceOf(id);
          // Only a call this listener is ringing: nothing else can be named.
          if (device !== undefined && ringing.has(call)) deps.decline(device, call);
        },
        greet: () => [...ringing.values()],
        log: deps.log,
      },
      saved.port,
    );
    saved.port = server.port;
    return server;
  }

  const ready = inTurn(async () => {
    if (!deps.isPhone) return;
    const text = await readFile(deps.file, "utf8").catch(() => undefined);
    if (text === undefined) return;
    saved = JSON.parse(text) as Saved;
    await listen();
    await save();
  }).catch(() => deps.log("alerts: could not start"));

  function end(call: string, missed: boolean): void {
    if (!ringing.delete(call)) return;
    server?.send({ type: "call-end", call, missed });
  }

  return {
    ready,

    issue(deviceId: string) {
      return inTurn(async () => {
        if (!deps.isPhone) return { ok: false as const, error: "not-this-phone" as const };
        const grant = { id: randomUUID(), key: randomBytes(32).toString("hex") };
        const old = saved.grants[deviceId]?.id;
        saved.grants[deviceId] = grant;
        if (old !== undefined) server?.drop(old);
        const { port } = await listen();
        await save();
        return { ok: true as const, grant: { ...grant, port } satisfies AlertsGrant };
      });
    },

    /** One device's grant, or every grant with no id. */
    revoke(deviceId?: string) {
      return inTurn(async () => {
        const gone = deviceId === undefined ? Object.keys(saved.grants) : [deviceId];
        for (const device of gone) {
          const grant = saved.grants[device];
          if (grant === undefined) continue;
          delete saved.grants[device];
          server?.drop(grant.id);
        }
        if (deps.isPhone) await save();
      });
    },

    call(event: CallEvent): void {
      if (event.type === "ended") {
        const missed = ["missed", "no-answer", "cancelled"].includes(event.reason);
        end(event.call, missed);
        return;
      }
      if (event.type !== "update") return;
      const v = event.call;
      const rings = v.direction === "in" && v.phase !== "ended" && v.status[v.self] === "ringing";
      if (!rings) {
        // An ended call's own "ended" event follows and says whether it was missed.
        if (v.phase !== "ended") end(v.call, false);
        return;
      }
      if (ringing.has(v.call)) return;
      const ring: Ring = {
        type: "call",
        call: v.call,
        from: deps.nameOf(v.caller) ?? `@${v.caller}`,
        login: v.caller,
        kind: v.kind,
      };
      ringing.set(v.call, ring);
      server?.send(ring);
    },

    message(input: {
      login: string;
      name?: string | undefined;
      preview?: string | undefined;
      conv?: string | undefined;
      thread?: string | undefined;
    }): void {
      if (!alertPolicy("message", deps.status(), false).push) return;
      const text =
        deps.previews() && deps.details() && input.preview?.trim() ? input.preview : undefined;
      server?.send({
        type: "message",
        login: input.login.toLowerCase(),
        from: (text !== undefined && input.name?.trim()) || `@${input.login}`,
        ...(text === undefined ? {} : { text }),
        ...(input.conv === undefined ? {} : { conv: input.conv }),
        ...(input.thread === undefined ? {} : { thread: input.thread }),
      });
    },

    asking(project: string | null | undefined, account: string | undefined): void {
      if (deps.status() === "dnd") return;
      const named = deps.details();
      server?.send({
        type: "asking",
        id: randomUUID(),
        ...(named && project ? { project } : {}),
        ...(named && account ? { account } : {}),
      });
    },

    installed(failed: number): void {
      if (deps.status() === "dnd") return;
      server?.send({ type: "installed", failed });
    },

    async close(): Promise<void> {
      await queue;
      await server?.close();
      server = undefined;
    },
  };
}
