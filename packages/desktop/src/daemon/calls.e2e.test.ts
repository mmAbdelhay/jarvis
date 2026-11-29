import { afterEach, describe, expect, it } from "vitest";
import { startNodeRendezvous } from "@jarvis/rendezvous/node";
import type { TableChannel } from "../dispatch.js";
import {
  addCleanup,
  type Client,
  client,
  fakeGithub,
  runCleanups,
  scratchHome,
  seedConfig,
  startDaemon,
  until,
  WINDOWS,
} from "./collab-e2e-support.js";

// B2 Task 5: call signaling end to end between three real daemons (scratch
// HOMEs, a fake GitHub, an in-process rendezvous, PeerLink over loopback
// WebRTC): ring, accept, the offer/answer relay with each DTLS fingerprint
// signed by the sending daemon and verified by the receiving one, ICE, one
// member leaving a group call while the others carry on, hangup, and a missed
// call. Media itself is a manual test (the desktop app on two machines, plus
// the phone); the SDPs here are minimal ones that carry a fingerprint.
// Needs `pnpm build` first.

afterEach(runCleanups);

type Status = { state: string; rendezvous?: string };
type Contact = { login: string; state: string };
type CallView = {
  call: string;
  direction: "in" | "out";
  caller: string;
  members: string[];
  status: Record<string, string>;
  phase: string;
};
type HistoryRow = { call: string; direction: string; peer: string; outcome: string };
type CallStatus = { dnd: boolean; calls: CallView[]; history: HistoryRow[] };
type CallEvent = {
  type: string;
  call?: string;
  owner?: string;
  with?: string;
  offerer?: boolean;
  sess?: string;
  from?: string;
  reason?: string;
  signal?: { type: string; sdp?: string; candidate?: { candidate: string } };
};
type Ok = { ok: boolean; call?: string; owner?: string; error?: string };

const NAMES = { alice: "Alice", bob: "Bob", carol: "Carol" };
const LOGINS = Object.keys(NAMES);

/** A minimal SDP whose only use here is the fingerprint the daemons sign. */
function sdp(byte: number): { sdp: string; dtls: string } {
  const hex = byte.toString(16).padStart(2, "0");
  const dtls = `sha-256 ${Array.from({ length: 32 }, () => hex).join(":")}`;
  return {
    sdp: `v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=mid:0\r\na=fingerprint:${dtls}\r\n`,
    dtls,
  };
}

describe.skipIf(WINDOWS)("calls B2, signaling between three daemons", () => {
  it("rings, relays signed offers/answers and ICE across a 3-way mesh, survives a leaver, hangs up, records a missed call", async () => {
    const github = await fakeGithub(NAMES);
    addCleanup(() => github.close());
    const rendezvous = await startNodeRendezvous({ host: "127.0.0.1", port: 0, iceServers: [] });
    addCleanup(() => rendezvous.close());

    const clients: Record<string, Client> = {};
    const events: Record<string, CallEvent[]> = {};
    for (const login of LOGINS) {
      const home = await scratchHome();
      await seedConfig(home, github.forLogin(login), { url: rendezvous.url });
      startDaemon(home);
      const c = await client(home);
      addCleanup(() => c.stop());
      clients[login] = c;
      const seen: CallEvent[] = [];
      events[login] = seen;
      c.onPush((channel, payload) => {
        if (channel === "call:event") seen.push(payload as CallEvent);
      });
    }
    const at = (login: string): Client => clients[login] as Client;
    const invoke = <T>(login: string, channel: TableChannel, arg?: unknown): Promise<T> =>
      at(login).invoke(channel, arg === undefined ? [] : [arg]) as Promise<T>;
    const callStatus = (login: string) => invoke<CallStatus>(login, "call:status");
    const stateOf = async (login: string, other: string) =>
      (await invoke<Contact[]>(login, "collab:contacts")).find((c) => c.login === other)?.state;
    /** Waits for (and returns) the first event on `login` matching `match`. */
    const event = async (login: string, match: (e: CallEvent) => boolean): Promise<CallEvent> => {
      const found = await until(
        async () => (events[login] as CallEvent[]).find(match),
        (e) => e !== undefined,
      );
      if (found === undefined) {
        throw new Error(`no matching call:event on ${login}: ${JSON.stringify(events[login])}`);
      }
      return found;
    };

    // 1. Everyone signs in; every pair becomes active contacts and online.
    for (const login of LOGINS) await invoke(login, "collab:signIn");
    for (const login of LOGINS) {
      const s = await until(
        () => invoke<Status>(login, "collab:status"),
        (v) => v.state === "signed-in" && v.rendezvous === "ready",
      );
      expect(s).toMatchObject({ state: "signed-in", rendezvous: "ready" });
    }
    for (const [from, to] of [
      ["alice", "bob"],
      ["alice", "carol"],
      ["bob", "carol"],
    ] as const) {
      const { uri } = await invoke<{ uri: string }>(from, "collab:createInvite", {});
      expect(await invoke(to, "collab:acceptInvite", { uri })).toMatchObject({ ok: true });
      await until(
        async () =>
          (await invoke<{ login: string }[]>(from, "collab:requests")).map((r) => r.login),
        (r) => r.includes(to),
      );
      await invoke(from, "collab:approve", { login: to });
      await until(
        async () => [await stateOf(from, to), await stateOf(to, from)],
        (s) => s[0] === "active" && s[1] === "active",
      );
      for (const [a, b] of [
        [from, to],
        [to, from],
      ] as const) {
        expect(
          await until(
            async () => (await invoke<Record<string, string>>(a, "collab:presence"))[b],
            (p) => p === "online",
          ),
        ).toBe("online");
      }
    }

    // 2. A missed call: alice rings carol, nobody answers. Bob never rings.
    const missed = await invoke<Ok>("alice", "call:start", { logins: ["carol"], kind: "audio" });
    expect(missed).toMatchObject({ ok: true });
    const missedId = missed.call as string;
    const ringing = await until(
      async () => (await callStatus("carol")).calls,
      (calls) => calls.some((c) => c.call === missedId),
    );
    expect(ringing.find((c) => c.call === missedId)).toMatchObject({
      direction: "in",
      caller: "alice",
      phase: "ringing",
    });
    expect((await callStatus("bob")).calls).toEqual([]);
    // RING_TIMEOUT_MS is 45 s.
    const carolHistory = await until(
      async () => (await callStatus("carol")).history,
      (h) => h.some((r) => r.call === missedId),
      75_000,
    );
    expect(carolHistory.find((r) => r.call === missedId)).toMatchObject({
      direction: "in",
      peer: "alice",
      outcome: "missed",
    });
    const aliceHistory = await until(
      async () => (await callStatus("alice")).history,
      (h) => h.some((r) => r.call === missedId),
    );
    expect(aliceHistory.find((r) => r.call === missedId)).toMatchObject({
      direction: "out",
      peer: "carol",
      outcome: "no-answer",
    });
    expect((await callStatus("alice")).calls).toEqual([]);
    expect((await callStatus("carol")).calls).toEqual([]);

    // 3. A group call: alice rings bob and carol; both ring, both accept.
    const started = await invoke<Ok>("alice", "call:start", {
      logins: ["bob", "carol"],
      kind: "video",
    });
    expect(started).toMatchObject({ ok: true });
    const id = started.call as string;
    const owner: Record<string, string> = { alice: started.owner as string };
    for (const login of ["bob", "carol"]) {
      const calls = await until(
        async () => (await callStatus(login)).calls,
        (c) => c.some((x) => x.call === id),
      );
      expect(calls.find((x) => x.call === id)).toMatchObject({
        direction: "in",
        caller: "alice",
        members: ["alice", "bob", "carol"],
      });
      const accepted = await invoke<Ok>(login, "call:accept", { call: id });
      expect(accepted).toMatchObject({ ok: true, call: id });
      owner[login] = accepted.owner as string;
    }

    // 4. Every pair is told to connect; the smaller login offers.
    const pairs = [
      ["alice", "bob"],
      ["alice", "carol"],
      ["bob", "carol"],
    ] as const;
    let byte = 1;
    for (const [offerer, answerer] of pairs) {
      const mine = await event(
        offerer,
        (e) => e.type === "pair" && e.call === id && e.with === answerer,
      );
      expect(mine).toMatchObject({ offerer: true, owner: owner[offerer] });
      const theirs = await event(
        answerer,
        (e) => e.type === "pair" && e.call === id && e.with === offerer,
      );
      expect(theirs).toMatchObject({ offerer: false, owner: owner[answerer] });
      const sess = mine.sess as string;
      expect(sess).toMatch(/^[A-Za-z0-9_-]{22}$/);

      // Offer: signed by the offerer's daemon, verified by the answerer's.
      const offer = sdp(byte++);
      expect(
        await invoke(offerer, "call:signal", {
          call: id,
          sess,
          payload: { type: "offer", sdp: offer.sdp },
        }),
      ).toEqual({ ok: true });
      const gotOffer = await event(
        answerer,
        (e) => e.type === "signal" && e.sess === sess && e.signal?.type === "offer",
      );
      expect(gotOffer).toMatchObject({
        call: id,
        owner: owner[answerer],
        from: offerer,
        signal: { type: "offer", sdp: offer.sdp },
      });

      const answer = sdp(byte++);
      expect(
        await invoke(answerer, "call:signal", {
          call: id,
          sess,
          payload: { type: "answer", sdp: answer.sdp },
        }),
      ).toEqual({ ok: true });
      expect(
        await event(
          offerer,
          (e) => e.type === "signal" && e.sess === sess && e.signal?.type === "answer",
        ),
      ).toMatchObject({ from: answerer, signal: { type: "answer", sdp: answer.sdp } });

      const candidate = `candidate:1 1 udp 2122260223 127.0.0.1 ${50000 + byte} typ host`;
      expect(
        await invoke(offerer, "call:signal", {
          call: id,
          sess,
          payload: { type: "ice", candidate: { candidate, sdpMid: "0", sdpMLineIndex: 0 } },
        }),
      ).toEqual({ ok: true });
      expect(
        await event(
          answerer,
          (e) => e.type === "signal" && e.sess === sess && e.signal?.type === "ice",
        ),
      ).toMatchObject({ from: offerer, signal: { type: "ice", candidate: { candidate } } });
    }
    for (const login of LOGINS) {
      const view = await until(
        async () => (await callStatus(login)).calls.find((c) => c.call === id),
        (c) => c?.phase === "connected",
      );
      expect(view?.phase).toBe("connected");
    }
    // A device that does not hold the call cannot speak for it.
    expect(
      await invoke("alice", "call:signal", {
        call: id,
        sess: "x".repeat(22),
        payload: { type: "offer", sdp: sdp(99).sdp },
      }),
    ).toMatchObject({ ok: false });

    // 5. Carol leaves: alice and bob carry on, and each is told to drop carol.
    expect(await invoke("carol", "call:hangup", { call: id })).toEqual({ ok: true });
    for (const login of ["alice", "bob"]) {
      expect(
        await event(login, (e) => e.type === "unpair" && e.call === id && e.with === "carol"),
      ).toMatchObject({ owner: owner[login] });
      const view = await until(
        async () => (await callStatus(login)).calls.find((c) => c.call === id),
        (c) => c?.status.carol === "left",
      );
      expect(view).toMatchObject({ phase: "connected", status: { carol: "left" } });
    }
    expect(await event("carol", (e) => e.type === "ended" && e.call === id)).toMatchObject({
      reason: "completed",
    });

    // 6. Alice hangs up: bob is alone, so the call ends for both; history on all three.
    expect(await invoke("alice", "call:hangup", { call: id })).toEqual({ ok: true });
    for (const login of ["alice", "bob"]) {
      expect(await event(login, (e) => e.type === "ended" && e.call === id)).toMatchObject({
        reason: "completed",
      });
    }
    for (const login of LOGINS) {
      const history = await until(
        async () => (await callStatus(login)).history,
        (h) => h.some((r) => r.call === id),
      );
      expect(history.find((r) => r.call === id)).toMatchObject({
        direction: login === "alice" ? "out" : "in",
        outcome: "completed",
      });
      expect((await callStatus(login)).calls).toEqual([]);
    }
  }, 300_000);
});
