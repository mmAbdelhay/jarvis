import type { AlertEvent } from "@jarvis/wire";
import { alertsProofText } from "@jarvis/wire";
import { describe, expect, it, vi } from "vitest";
import type { NotifySink } from "./connected-notifier";
import {
  type AlertsSocket,
  alertsProof,
  createAlertsClient,
  createAlertsPresenter,
} from "./this-phone-alerts";

const KEY = "ab".repeat(32);
const grant = { id: "g1", key: KEY, port: 4100 };

function harness() {
  const sockets: Array<AlertsSocket & { sent: Array<Record<string, unknown>>; closed: boolean }> =
    [];
  const events: AlertEvent[] = [];
  const timers: Array<() => void> = [];
  const client = createAlertsClient({
    grant,
    socket: () => {
      const ws = {
        sent: [] as Array<Record<string, unknown>>,
        closed: false,
        send(data: string) {
          ws.sent.push(JSON.parse(data));
        },
        close() {
          ws.closed = true;
          ws.onclose?.();
        },
        onopen: null,
        onmessage: null,
        onclose: null,
        onerror: null,
      } as (typeof sockets)[number];
      sockets.push(ws);
      return ws;
    },
    nonce: () => "1".repeat(32),
    onEvent: (event) => events.push(event),
    setTimeout: (fn) => timers.push(fn),
    clearTimeout: () => {},
  });
  const say = (frame: unknown) => sockets.at(-1)?.onmessage?.({ data: JSON.stringify(frame) });
  const proof = (port: number) =>
    alertsProof(KEY, alertsProofText("core", port, "1".repeat(32), "2".repeat(32)));
  return { client, sockets, events, timers, say, proof };
}

const ring: AlertEvent = { type: "call", call: "c1", from: "Alice", login: "alice", kind: "audio" };

describe("This phone's alerts in the app", () => {
  it("proves the key the same way Node does", () => {
    // HMAC-SHA256 of "jarvis-alerts|app|1|a|b" with node:crypto.
    expect(alertsProof(KEY, alertsProofText("app", 1, "a", "b"))).toBe(
      "5b268511f7af62a1a8daaf7b4f8f46b196e233b7983ca6600ba3e25c2a42b72b",
    );
  });

  it("hears events only from a listener that knows the key on that port", () => {
    const h = harness();
    h.sockets[0]?.onopen?.();
    expect(h.sockets[0]?.sent).toEqual([{ t: "hello", id: "g1", nonce: "1".repeat(32) }]);
    // Relayed from the real listener on another port.
    h.say({ t: "challenge", nonce: "2".repeat(32), proof: h.proof(4101) });
    expect(h.sockets[0]?.closed).toBe(true);
    h.timers[0]?.();
    h.say({ t: "ready" });
    h.say({ t: "event", event: ring });
    expect(h.events).toEqual([]);
    expect(h.client.decline("c1")).toBe(false);
    h.say({ t: "challenge", nonce: "2".repeat(32), proof: h.proof(4100) });
    h.say({ t: "ready" });
    h.say({ t: "event", event: ring });
    expect(h.events).toEqual([ring]);
    expect(h.client.decline("c1")).toBe(true);
    expect(h.sockets[1]?.sent.at(-1)).toEqual({ t: "decline", call: "c1" });
    h.client.close();
    expect(h.timers).toHaveLength(1);
  });

  it("rings, ends, and stays quiet while the screen's own connection says it", () => {
    const sink = {
      show: vi.fn(async () => {}),
      cancel: vi.fn(async () => {}),
      showCall: vi.fn(async () => {}),
      cancelCall: vi.fn(async () => {}),
    } satisfies NotifySink;
    let covered = false;
    const presenter = createAlertsPresenter({
      sink,
      language: () => "en",
      previews: () => false,
      covered: () => covered,
      log: () => {},
    });
    presenter.event(ring);
    expect(presenter.rang("c1")).toBe(true);
    presenter.event({ type: "call-end", call: "c1", missed: true });
    expect(sink.cancelCall).toHaveBeenCalledWith("c1");
    presenter.event({ type: "message", login: "alice", from: "Alice", text: "secret", conv: "v" });
    presenter.event({ type: "asking", id: "a", project: "shop", account: "claude-work" });
    expect(sink.show.mock.calls.map((c) => (c as unknown[])[0])).toEqual([
      expect.objectContaining({ id: "missed:c1", body: expect.stringContaining("Alice") }),
      expect.objectContaining({ id: "chat:v", body: expect.not.stringContaining("secret") }),
      expect.objectContaining({ title: "Claude is asking", body: "shop · claude-work" }),
    ]);
    sink.show.mockClear();
    covered = true;
    presenter.event({ ...ring, call: "c2" });
    presenter.event({ type: "message", login: "alice", from: "Alice" });
    expect(sink.showCall).toHaveBeenCalledTimes(1);
    expect(sink.show).not.toHaveBeenCalled();
    presenter.event({ type: "installed", failed: 1 });
    expect(sink.show).toHaveBeenCalledWith(
      expect.objectContaining({ body: "Some programs could not be installed on this phone." }),
    );
  });
});
