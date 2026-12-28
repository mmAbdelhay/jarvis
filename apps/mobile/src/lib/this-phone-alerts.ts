// This phone's alerts, without React or Android: the socket that keeps calls, messages and "Claude
// is asking" arriving while Jarvis is locked (@jarvis/wire phone-alerts.ts), and what each event
// becomes. this-phone-alerts-host.tsx wires them.
import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { type AlertEvent, type AlertsGrant, alertsProofText, parseAlertEvent } from "@jarvis/wire";
import { messageBody, type NotifySink } from "./connected-notifier";
import { type Language, t } from "./i18n";

export type AlertsSocket = {
  send(data: string): void;
  close(): void;
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
};

export const alertsProof = (key: string, text: string): string =>
  bytesToHex(hmac(sha256, hexToBytes(key), utf8ToBytes(text)));

export type AlertsClient = {
  /** False when the listener is not connected: nothing was sent. */
  decline(call: string): boolean;
  close(): void;
};

const RETRY_MS = [1_000, 2_000, 5_000, 15_000, 30_000];

export function createAlertsClient(deps: {
  grant: AlertsGrant;
  socket(url: string): AlertsSocket;
  /** 16 random bytes as hex. */
  nonce(): string;
  onEvent(event: AlertEvent): void;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}): AlertsClient {
  const { grant } = deps;
  let socket: AlertsSocket | undefined;
  let ready = false;
  let closed = false;
  let failures = 0;
  let retry: unknown;

  function open(): void {
    const ws = deps.socket(`ws://127.0.0.1:${grant.port}`);
    socket = ws;
    ready = false;
    const nonce = deps.nonce();
    let challenged = false;
    ws.onopen = () => ws.send(JSON.stringify({ t: "hello", id: grant.id, nonce }));
    ws.onerror = () => undefined;
    ws.onmessage = ({ data }) => {
      let frame: { t?: unknown; nonce?: unknown; proof?: unknown; event?: unknown };
      try {
        frame = JSON.parse(String(data));
      } catch {
        return ws.close();
      }
      if (frame.t === "challenge" && typeof frame.nonce === "string" && !ready) {
        const sign = (role: "core" | "app") =>
          alertsProof(grant.key, alertsProofText(role, grant.port, nonce, String(frame.nonce)));
        // Whoever holds the port must know the key, or nothing it says is shown.
        if (frame.proof !== sign("core")) return ws.close();
        ws.send(JSON.stringify({ t: "auth", proof: sign("app") }));
        challenged = true;
      } else if (frame.t === "ready" && challenged) {
        ready = true;
        failures = 0;
      } else if (frame.t === "event" && ready) {
        const event = parseAlertEvent(frame.event);
        if (event !== undefined) deps.onEvent(event);
      }
    };
    ws.onclose = () => {
      if (socket !== ws || closed) return;
      ready = false;
      const wait = RETRY_MS[Math.min(failures, RETRY_MS.length - 1)] as number;
      failures += 1;
      retry = deps.setTimeout(open, wait);
    };
  }

  open();
  return {
    decline(call) {
      if (!ready) return false;
      socket?.send(JSON.stringify({ t: "decline", call }));
      return true;
    },
    close() {
      closed = true;
      ready = false;
      deps.clearTimeout(retry);
      socket?.close();
    },
  };
}

export function createAlertsPresenter(deps: {
  sink: NotifySink;
  language(): Language;
  previews(): boolean;
  /** The screen's own connection to This phone is open and says these itself. */
  covered(): boolean;
  log(line: string): void;
}) {
  const ringing = new Map<string, { who: string; video: boolean }>();
  const rang = new Set<string>();
  const done = (work: Promise<void>): void => {
    void work.catch(() => deps.log("alerts: a notification failed"));
  };
  return {
    rang: (call: string): boolean => rang.has(call),
    event(event: AlertEvent): void {
      const lang = deps.language();
      const title = t(lang, "app.title");
      if (event.type === "call") {
        const video = event.kind === "video";
        rang.add(event.call);
        ringing.set(event.call, { who: event.from, video });
        if (deps.covered()) return;
        done(
          deps.sink.showCall({
            id: event.call,
            title: event.from,
            body: t(lang, video ? "notify.incomingVideo" : "notify.incomingVoice"),
            video,
            acceptLabel: t(lang, "notify.accept"),
            declineLabel: t(lang, "notify.decline"),
            caller: event.login,
            rtl: lang === "ar",
          }),
        );
      } else if (event.type === "call-end") {
        const was = ringing.get(event.call);
        ringing.delete(event.call);
        done(deps.sink.cancelCall(event.call));
        if (was === undefined || !event.missed || deps.covered()) return;
        done(
          deps.sink.show({
            id: `missed:${event.call}`,
            channel: "missed",
            title: t(lang, "notify.missedTitle"),
            body: t(lang, was.video ? "notify.missedVideo" : "notify.missedVoice", {
              who: was.who,
            }),
            data: { kind: "inbox" },
          }),
        );
      } else if (event.type === "installed") {
        // No screen but the list itself says this one.
        done(
          deps.sink.show({
            id: "installed",
            channel: "requests",
            title,
            body: t(lang, event.failed > 0 ? "parts.alertFailed" : "parts.alert"),
            data: { kind: "home" },
          }),
        );
      } else if (deps.covered()) {
        return;
      } else if (event.type === "message") {
        const conv = event.conv;
        done(
          deps.sink.show({
            id: `chat:${conv ?? event.login}${event.thread ? `:${event.thread}` : ""}`,
            channel: "messages",
            title,
            body: messageBody(lang, event.login, event.from, event.text ?? "", deps.previews()),
            data:
              conv === undefined
                ? { kind: "inbox" }
                : { kind: "chat", conv, ...(event.thread ? { thread: event.thread } : {}) },
          }),
        );
      } else {
        const where = [event.project, event.account].filter(Boolean).join(" · ");
        done(
          deps.sink.show({
            id: `asking:${where}`,
            channel: "requests",
            title: t(lang, "peoplePhone.asking"),
            body: where || title,
            data: { kind: "home" },
          }),
        );
      }
    },
  };
}
