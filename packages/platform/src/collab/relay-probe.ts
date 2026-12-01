// "Is a relay there?" without signing in. Opens one socket, waits for the relay's challenge
// frame, then closes. It never authenticates, so it can never take over a mailbox: a probe
// that signed in with our own device key would kick our live home socket off its relay
// (close 4001, "replaced"), which the client treats as final.
import WebSocket from "ws";

export type RelayProbeResult =
  | { ok: true; latencyMs: number }
  | { ok: false; reason: "timeout" | "refused" | "not-a-relay" };

export type RelayChallengeProbeOpts = {
  timeoutMs?: number;
  now?: () => number;
  WebSocketImpl?: typeof WebSocket;
};

/** A challenge frame is tiny; anything larger is not our relay. */
const MAX_PROBE_BYTES = 4096;

export function probeRelayChallenge(
  url: string,
  opts: RelayChallengeProbeOpts = {},
): Promise<RelayProbeResult> {
  const Impl = opts.WebSocketImpl ?? WebSocket;
  const now = opts.now ?? Date.now;
  const timeoutMs = opts.timeoutMs ?? 10_000;
  return new Promise((resolve) => {
    const started = now();
    let done = false;
    let sock: WebSocket | undefined;
    const finish = (result: RelayProbeResult): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        sock?.terminate();
      } catch {
        // already gone
      }
      resolve(result);
    };
    const timer = setTimeout(() => finish({ ok: false, reason: "timeout" }), timeoutMs);
    try {
      sock = new Impl(url, { maxPayload: MAX_PROBE_BYTES, handshakeTimeout: timeoutMs });
    } catch {
      finish({ ok: false, reason: "refused" });
      return;
    }
    sock.on("message", (data: WebSocket.RawData, isBinary: boolean) => {
      let frame: unknown;
      try {
        frame = isBinary ? undefined : JSON.parse(String(data));
      } catch {
        frame = undefined;
      }
      const isChallenge =
        typeof frame === "object" &&
        frame !== null &&
        (frame as { t?: unknown }).t === "challenge" &&
        typeof (frame as { nonce?: unknown }).nonce === "string";
      finish(
        isChallenge
          ? { ok: true, latencyMs: Math.max(0, now() - started) }
          : { ok: false, reason: "not-a-relay" },
      );
    });
    sock.on("error", () => finish({ ok: false, reason: "refused" }));
    sock.on("close", () => finish({ ok: false, reason: "refused" }));
    sock.on("unexpected-response", () => finish({ ok: false, reason: "not-a-relay" }));
  });
}
