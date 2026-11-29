import { describe, expect, it } from "vitest";
import {
  type Call,
  type CallEffect,
  type CallInput,
  createIncomingCall,
  createOutgoingCall,
  fingerprintSigningInput,
  glareKeepsIncoming,
  isOfferer,
  MAX_ICE_BYTES,
  MAX_SDP_BYTES,
  parseCallFrame,
  parseDeviceSignal,
  parseIceCandidate,
  parseMediaState,
  parseStartRequest,
  type RingFrame,
  sdpDtls,
  stepCall,
} from "./call.js";

const CALL = "A".repeat(22);
const SESS = "s".repeat(22);
const FP = `sha-256 ${Array.from({ length: 32 }, () => "ab").join(":")}`;
const SIG = "x".repeat(86);
const SDP = `v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\na=fingerprint:${FP.toUpperCase().replace("SHA", "sha")}\r\n`;
const CAND = {
  candidate: "candidate:1 1 udp 1 127.0.0.1 5000 typ host",
  sdpMid: "0",
  sdpMLineIndex: 0,
};

const frame = (o: unknown): string => JSON.stringify(o);

describe("parseCallFrame", () => {
  const valid: Record<string, unknown> = {
    ring: { t: "ring", call: CALL, from: "Alice", kind: "video", members: ["alice", "Bob"] },
    accept: { t: "accept", call: CALL },
    decline: { t: "decline", call: CALL, reason: "busy" },
    offer: { t: "offer", call: CALL, sess: SESS, sdp: SDP, dtls: FP, sig: SIG },
    answer: { t: "answer", call: CALL, sess: SESS, sdp: SDP, dtls: FP, sig: SIG },
    ice: { t: "ice", call: CALL, sess: SESS, candidate: CAND },
    hangup: { t: "hangup", call: CALL },
    state: { t: "state", call: CALL, mic: true, cam: false, screen: false },
    share: { t: "share", call: CALL, on: true },
    sharer: { t: "sharer", call: CALL, login: "bob" },
    left: { t: "left", call: CALL, login: "carol" },
  };

  it.each(Object.entries(valid))("accepts a well-formed %s", (_t, o) => {
    expect(parseCallFrame(frame(o))).toBeDefined();
  });

  it("parses screen-share arbitration frames strictly", () => {
    expect(parseCallFrame(frame({ t: "sharer", call: CALL, login: "" }))).toEqual({
      t: "sharer",
      call: CALL,
      login: "",
    });
    expect(parseCallFrame(frame({ t: "sharer", call: CALL, login: "Bob" }))).toEqual({
      t: "sharer",
      call: CALL,
      login: "bob",
    });
    expect(parseCallFrame(frame({ t: "sharer", call: CALL, login: "-x-" }))).toBeUndefined();
    expect(parseCallFrame(frame({ t: "sharer", call: CALL, login: 1 }))).toBeUndefined();
    expect(parseCallFrame(frame({ t: "left", call: CALL, login: "" }))).toBeUndefined();
    expect(parseCallFrame(frame({ t: "share", call: CALL, on: "yes" }))).toBeUndefined();
    expect(parseCallFrame(frame({ t: "share", call: CALL, on: true, x: 1 }))).toBeUndefined();
  });

  it("lowercases logins in a ring", () => {
    expect(parseCallFrame(frame(valid.ring))).toEqual({
      t: "ring",
      call: CALL,
      from: "alice",
      kind: "video",
      members: ["alice", "bob"],
    });
  });

  const extra = (o: unknown) => ({ ...(o as object), extra: 1 });
  const rejects: [string, unknown][] = [
    ["not json", "{"],
    ["an array", []],
    ["an unknown type", { t: "dial", call: CALL }],
    ["a bad call id", { t: "accept", call: "short" }],
    ["ring: extra key", extra(valid.ring)],
    ["ring: bad kind", { ...(valid.ring as object), kind: "screen" }],
    ["ring: from not a member", { ...(valid.ring as object), members: ["bob", "carol"] }],
    [
      "ring: too many members",
      { ...(valid.ring as object), members: ["alice", "b", "c", "d", "e"] },
    ],
    ["ring: duplicate members", { ...(valid.ring as object), members: ["alice", "ALICE"] }],
    ["ring: bad login", { ...(valid.ring as object), from: "-x", members: ["-x", "bob"] }],
    ["ring: one member", { ...(valid.ring as object), members: ["alice"] }],
    ["accept: extra key", extra(valid.accept)],
    ["decline: bad reason", { ...(valid.decline as object), reason: "nope" }],
    ["decline: missing reason", { t: "decline", call: CALL }],
    ["offer: bad sess", { ...(valid.offer as object), sess: "x" }],
    ["offer: not an sdp", { ...(valid.offer as object), sdp: "hello" }],
    ["offer: sdp too big", { ...(valid.offer as object), sdp: `v=0${"a".repeat(MAX_SDP_BYTES)}` }],
    ["offer: bad dtls", { ...(valid.offer as object), dtls: "md5 ab:cd" }],
    ["offer: bad sig", { ...(valid.offer as object), sig: "short" }],
    ["answer: extra key", extra(valid.answer)],
    [
      "ice: candidate too big",
      { ...(valid.ice as object), candidate: { ...CAND, candidate: "c".repeat(MAX_ICE_BYTES) } },
    ],
    ["ice: candidate extra key", { ...(valid.ice as object), candidate: { ...CAND, port: 1 } }],
    ["ice: bad mline", { ...(valid.ice as object), candidate: { ...CAND, sdpMLineIndex: -1 } }],
    ["hangup: extra key", extra(valid.hangup)],
    ["state: not boolean", { ...(valid.state as object), mic: "yes" }],
    ["state: missing key", { t: "state", call: CALL, mic: true, cam: true }],
  ];
  it.each(rejects)("rejects %s", (_name, o) => {
    expect(parseCallFrame(typeof o === "string" ? o : frame(o))).toBeUndefined();
  });

  it("rejects an oversize frame before parsing it", () => {
    expect(parseCallFrame(" ".repeat(MAX_SDP_BYTES + 5000) + frame(valid.accept))).toBeUndefined();
  });
});

describe("fingerprints", () => {
  it("extracts the one fingerprint of an SDP, lowercased", () => {
    expect(sdpDtls(SDP)).toBe(FP);
  });
  it("refuses an SDP with two different fingerprints or none", () => {
    const other = FP.replace(/ab$/, "cd");
    expect(sdpDtls(`${SDP}a=fingerprint:${other}\r\n`)).toBeUndefined();
    expect(sdpDtls("v=0\r\n")).toBeUndefined();
    expect(sdpDtls("v=0\r\na=fingerprint:sha-256 zz\r\n")).toBeUndefined();
  });
  it("binds the signature to type, call, session and direction", () => {
    const base = { t: "offer" as const, call: CALL, sess: SESS, dtls: FP, from: "a", to: "b" };
    const s = fingerprintSigningInput(base);
    expect(fingerprintSigningInput({ ...base, t: "answer" })).not.toBe(s);
    expect(fingerprintSigningInput({ ...base, from: "b", to: "a" })).not.toBe(s);
    expect(fingerprintSigningInput({ ...base, sess: "t".repeat(22) })).not.toBe(s);
  });
});

describe("device requests", () => {
  it("parses call:start", () => {
    expect(parseStartRequest({ logins: ["Bob"], kind: "audio" })).toEqual({
      logins: ["bob"],
      kind: "audio",
    });
    expect(parseStartRequest({ logins: [], kind: "audio" })).toBeUndefined();
    expect(parseStartRequest({ logins: ["a", "b", "c", "d"], kind: "audio" })).toBeUndefined();
    expect(parseStartRequest({ logins: ["a"], kind: "audio", x: 1 })).toBeUndefined();
    expect(parseStartRequest({ logins: ["a"], kind: "fax" })).toBeUndefined();
  });
  it("parses call:signal payloads", () => {
    expect(parseDeviceSignal({ type: "offer", sdp: SDP })).toEqual({ type: "offer", sdp: SDP });
    expect(parseDeviceSignal({ type: "ice", candidate: CAND })).toEqual({
      type: "ice",
      candidate: CAND,
    });
    expect(parseDeviceSignal({ type: "offer", sdp: "nope" })).toBeUndefined();
    expect(parseDeviceSignal({ type: "ice", candidate: "x" })).toBeUndefined();
    expect(parseDeviceSignal({ type: "rollback" })).toBeUndefined();
    expect(parseDeviceSignal({ type: "state", state: "failed" })).toEqual({
      type: "state",
      state: "failed",
    });
    expect(parseDeviceSignal({ type: "state", state: "closed" })).toEqual({
      type: "state",
      state: "closed",
    });
    expect(parseDeviceSignal({ type: "state", state: "connected" })).toBeUndefined();
    expect(parseDeviceSignal({ type: "state", state: "failed", x: 1 })).toBeUndefined();
  });
  it("keeps a usernameFragment and refuses an oversize one", () => {
    expect(parseIceCandidate({ ...CAND, usernameFragment: "abc" })).toEqual({
      ...CAND,
      usernameFragment: "abc",
    });
    expect(parseIceCandidate({ ...CAND, usernameFragment: "u".repeat(300) })).toBeUndefined();
  });
  it("parses media state", () => {
    expect(parseMediaState({ mic: true, cam: false, screen: false })).toEqual({
      mic: true,
      cam: false,
      screen: false,
    });
    expect(parseMediaState({ mic: true, cam: false })).toBeUndefined();
  });
});

// ---- state machine --------------------------------------------------------

function run(call: Call, ...inputs: CallInput[]): { call: Call; effects: CallEffect[] } {
  let cur = call;
  const all: CallEffect[] = [];
  for (const i of inputs) {
    const r = stepCall(cur, i);
    cur = r.call;
    all.push(...r.effects);
  }
  return { call: cur, effects: all };
}
const ring: RingFrame = {
  t: "ring",
  call: CALL,
  from: "alice",
  kind: "audio",
  members: ["alice", "bob"],
};

describe("stepCall", () => {
  it("outgoing: ring -> accept -> connected -> hangup", () => {
    const { call, effects } = createOutgoingCall({
      id: CALL,
      self: "alice",
      kind: "audio",
      others: ["bob"],
    });
    expect(effects).toEqual([{ t: "send", to: ["bob"], frame: { ...ring } }]);
    const a = run(call, { t: "remote-accept", from: "bob" });
    expect(a.call.phase).toBe("connected");
    expect(a.effects).toEqual([{ t: "pair", with: "bob" }]);
    const h = run(a.call, { t: "local-hangup" });
    expect(h.call.phase).toBe("ended");
    expect(h.call.endReason).toBe("completed");
    expect(h.effects).toEqual([
      { t: "send", to: ["bob"], frame: { t: "hangup", call: CALL } },
      { t: "unpair", with: "bob" },
      { t: "ended", reason: "completed" },
    ]);
  });

  it("incoming: accept pairs with the caller; the caller hanging up ends it", () => {
    const call = createIncomingCall(ring, "bob") as Call;
    const a = run(call, { t: "local-accept" });
    expect(a.effects).toEqual([
      { t: "send", to: ["alice"], frame: { t: "accept", call: CALL } },
      { t: "pair", with: "alice" },
    ]);
    const h = run(a.call, { t: "remote-hangup", from: "alice" });
    expect(h.call.endReason).toBe("completed");
    expect(h.effects).toContainEqual({ t: "unpair", with: "alice" });
  });

  it("a ring not addressed to us is no call", () => {
    expect(createIncomingCall(ring, "carol")).toBeUndefined();
  });

  it("decline: both sides end as declined", () => {
    const callee = run(createIncomingCall(ring, "bob") as Call, { t: "local-decline" });
    expect(callee.call.endReason).toBe("declined");
    expect(callee.effects[0]).toEqual({
      t: "send",
      to: ["alice"],
      frame: { t: "decline", call: CALL, reason: "declined" },
    });
    const caller = createOutgoingCall({
      id: CALL,
      self: "alice",
      kind: "audio",
      others: ["bob"],
    }).call;
    expect(
      run(caller, { t: "remote-decline", from: "bob", reason: "declined" }).call.endReason,
    ).toBe("declined");
    expect(run(caller, { t: "remote-decline", from: "bob", reason: "busy" }).call.endReason).toBe(
      "busy",
    );
  });

  it("timeout: the callee misses it, the caller gets no answer and hangs up the ring", () => {
    expect(run(createIncomingCall(ring, "bob") as Call, { t: "timeout" }).call.endReason).toBe(
      "missed",
    );
    const caller = createOutgoingCall({
      id: CALL,
      self: "alice",
      kind: "audio",
      others: ["bob"],
    }).call;
    const t = run(caller, { t: "timeout" });
    expect(t.call.endReason).toBe("no-answer");
    expect(t.effects[0]).toEqual({ t: "send", to: ["bob"], frame: { t: "hangup", call: CALL } });
  });

  it("the caller cancelling a ring is a missed call for the callee", () => {
    const r = run(createIncomingCall(ring, "bob") as Call, { t: "remote-hangup", from: "alice" });
    expect(r.call.endReason).toBe("missed");
  });

  it("a timeout after accepting changes nothing", () => {
    const r = run(createIncomingCall(ring, "bob") as Call, { t: "local-accept" }, { t: "timeout" });
    expect(r.call.phase).toBe("connected");
  });

  it("glare: both sides keep the smaller call id", () => {
    const small = "a".repeat(22);
    const big = "b".repeat(22);
    expect(glareKeepsIncoming(big, small)).toBe(true);
    expect(glareKeepsIncoming(small, big)).toBe(false);
  });

  it("exactly one side of a pair offers", () => {
    expect(isOfferer("alice", "bob")).toBe(true);
    expect(isOfferer("bob", "alice")).toBe(false);
  });

  it("group: members pair as they join; one leaving keeps the rest", () => {
    const g: RingFrame = { ...ring, members: ["alice", "bob", "carol", "dave"] };
    let bob = createIncomingCall(g, "bob") as Call;
    // carol accepted before bob did: bob pairs with her on accepting.
    bob = run(bob, { t: "remote-accept", from: "carol" }).call;
    const a = run(bob, { t: "local-accept" });
    expect(a.effects.filter((e) => e.t === "pair")).toEqual([
      { t: "pair", with: "alice" },
      { t: "pair", with: "carol" },
    ]);
    const d = run(a.call, { t: "remote-accept", from: "dave" });
    expect(d.effects).toEqual([{ t: "pair", with: "dave" }]);
    const left = run(d.call, { t: "remote-hangup", from: "carol" });
    expect(left.call.phase).toBe("connected");
    expect(left.effects).toEqual([{ t: "unpair", with: "carol" }]);
    const gone = run(
      left.call,
      { t: "remote-hangup", from: "alice" },
      { t: "remote-hangup", from: "dave" },
    );
    expect(gone.call.endReason).toBe("completed");
  });

  it("group caller: a decline does not end the call while others ring", () => {
    const caller = createOutgoingCall({
      id: CALL,
      self: "alice",
      kind: "video",
      others: ["bob", "carol"],
    }).call;
    const r = run(caller, { t: "remote-decline", from: "bob", reason: "declined" });
    expect(r.call.phase).toBe("ringing");
    expect(run(r.call, { t: "remote-accept", from: "carol" }).call.phase).toBe("connected");
  });

  it("a failed session ends a 1:1 that never connected as failed", () => {
    const caller = createOutgoingCall({
      id: CALL,
      self: "alice",
      kind: "audio",
      others: ["bob"],
    }).call;
    expect(run(caller, { t: "peer-failed", from: "bob" }).call.endReason).toBe("failed");
  });

  it("a verification failure ends the whole call as failed even after it connected", () => {
    const caller = createOutgoingCall({
      id: CALL,
      self: "alice",
      kind: "video",
      others: ["bob", "carol"],
    }).call;
    const up = run(
      caller,
      { t: "remote-accept", from: "bob" },
      { t: "remote-accept", from: "carol" },
    ).call;
    expect(up.everConnected).toBe(true);
    const r = run(up, { t: "peer-failed", from: "bob" });
    expect(r.call.phase).toBe("ended");
    expect(r.call.endReason).toBe("failed");
    expect(r.effects).toEqual([
      { t: "send", to: ["bob", "carol"], frame: { t: "hangup", call: CALL } },
      { t: "unpair", with: "bob" },
      { t: "unpair", with: "carol" },
      { t: "ended", reason: "failed" },
    ]);
    const callee = run(createIncomingCall(ring, "bob") as Call, { t: "local-accept" }).call;
    expect(run(callee, { t: "peer-failed", from: "alice" }).call.endReason).toBe("failed");
  });

  it("ignores inputs from non-members and after the end", () => {
    const caller = createOutgoingCall({
      id: CALL,
      self: "alice",
      kind: "audio",
      others: ["bob"],
    }).call;
    expect(run(caller, { t: "remote-accept", from: "mallory" }).effects).toEqual([]);
    const ended = run(caller, { t: "local-hangup" }).call;
    expect(run(ended, { t: "remote-accept", from: "bob" }).effects).toEqual([]);
  });
});
