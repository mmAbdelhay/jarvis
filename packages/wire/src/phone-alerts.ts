// Alerts from This phone's own Jarvis to the app, on 127.0.0.1 only. They keep arriving while the
// app is locked, so this is deliberately not the bridge: a grant can receive the events below and
// decline a ringing call, and nothing else.

/** What the app gets while signed in, and keeps in the phone's secure store. */
export type AlertsGrant = { id: string; key: string; port: number };

export type AlertEvent =
  | { type: "call"; call: string; from: string; login: string; kind: "audio" | "video" }
  | { type: "call-end"; call: string; missed: boolean }
  /** No `text` when message previews are off. */
  | { type: "message"; from: string; login: string; text?: string; conv?: string; thread?: string }
  /** No content. Both absent when project names are off in notifications. */
  | { type: "asking"; id: string; project?: string; account?: string }
  /** The phone put in what "Build your phone" chose; `failed` of them did not go in. */
  | { type: "installed"; failed: number };

/**
 * What each side signs with the grant's key. Both sides prove it, so a program that takes the port
 * while Jarvis is down learns nothing and cannot ring; the port is in the text, so it cannot relay
 * the handshake to the real listener on another port either.
 */
export function alertsProofText(
  role: "core" | "app",
  port: number,
  appNonce: string,
  coreNonce: string,
): string {
  return `jarvis-alerts|${role}|${port}|${appNonce}|${coreNonce}`;
}

const isText = (v: unknown): v is string => typeof v === "string";
const optional = (v: unknown): boolean => v === undefined || isText(v);

export function parseAlertsGrant(value: unknown): AlertsGrant | undefined {
  const v = value as Partial<AlertsGrant> | null | undefined;
  return v &&
    isText(v.id) &&
    isText(v.key) &&
    /^[0-9a-f]{64}$/.test(v.key) &&
    Number.isInteger(v.port) &&
    (v.port as number) > 0 &&
    (v.port as number) < 65536
    ? { id: v.id, key: v.key, port: v.port as number }
    : undefined;
}

export function parseAlertEvent(value: unknown): AlertEvent | undefined {
  const v = value as Record<string, unknown> | null | undefined;
  if (!v) return undefined;
  switch (v["type"]) {
    case "call":
      return isText(v["call"]) &&
        isText(v["from"]) &&
        isText(v["login"]) &&
        (v["kind"] === "audio" || v["kind"] === "video")
        ? (v as AlertEvent)
        : undefined;
    case "call-end":
      return isText(v["call"]) && typeof v["missed"] === "boolean" ? (v as AlertEvent) : undefined;
    case "message":
      return isText(v["from"]) &&
        isText(v["login"]) &&
        optional(v["text"]) &&
        optional(v["conv"]) &&
        optional(v["thread"])
        ? (v as AlertEvent)
        : undefined;
    case "asking":
      return isText(v["id"]) && optional(v["project"]) && optional(v["account"])
        ? (v as AlertEvent)
        : undefined;
    case "installed":
      return Number.isInteger(v["failed"]) ? (v as AlertEvent) : undefined;
    default:
      return undefined;
  }
}
