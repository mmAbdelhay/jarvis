import { generateKeyPairSync, sign as nodeSign } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fakeClock } from "./clock-double.js";
import {
  buildFcmBody,
  classifyFcmResponse,
  createFcmSender,
  FCM_OAUTH_URL,
  FCM_SEND_HOST,
  type FcmCredentials,
  type FcmMessage,
  type FcmSender,
  fcmSendUrl,
  jwtSigningInput,
  type SealedPush,
} from "./fcm.js";
import type { FetchLike } from "./push.js";

const PROJECT = "jarvis-5f4f5";
const TOKEN = `APA91b${"A".repeat(80)}`;
const TOKEN_B = `APA91b${"B".repeat(80)}`;
const SEALED: SealedPush = { v: "1", kind: "message", iv: "aXY=", ct: "Y3Q=" };
const KEY_ID = "k".repeat(40);

// A throwaway key made for this test run only; never a real credential.
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const credentials: FcmCredentials = {
  projectId: PROJECT,
  clientEmail: "a@p.iam.gserviceaccount.com",
  keyId: KEY_ID,
  sign: async (input) => nodeSign("sha256", Buffer.from(input), privateKey).toString("base64url"),
};
const msg = (token = TOKEN): FcmMessage => ({ token, data: SEALED, priority: "HIGH" });

type Call = { url: string; at: number; init: Parameters<FetchLike>[1] };
type Reply = { status: number; body?: unknown } | "throw";

let clock: ReturnType<typeof fakeClock>;
let calls: Call[];
let logs: string[];
let dead: string[];
let authFailed: number;
let sendReplies: Reply[];
let oauthN: number;
let creds: FcmCredentials | undefined;
let s: FcmSender;

const oauthCalls = () => calls.filter((c) => c.url === FCM_OAUTH_URL).map((c) => c.at);
const sends = () => calls.filter((c) => c.url.startsWith(FCM_SEND_HOST));
const fcmError = (status: number, code: string) => ({
  status,
  body: {
    error: {
      details: [
        { "@type": "type.googleapis.com/google.firebase.fcm.v1.FcmError", errorCode: code },
      ],
    },
  },
});

const fakeFetch: FetchLike = async (url, init) => {
  calls.push({ url, at: clock.now(), init });
  if (url === FCM_OAUTH_URL) {
    oauthN += 1;
    return { status: 200, json: async () => ({ access_token: `at-${oauthN}`, expires_in: 3_600 }) };
  }
  const reply = sendReplies.shift() ?? { status: 200, body: { name: "x" } };
  if (reply === "throw") throw new Error(`boom ${TOKEN}`);
  return { status: reply.status, json: async () => reply.body ?? {} };
};

function make(): FcmSender {
  return createFcmSender({
    fetch: fakeFetch,
    now: clock.now,
    timers: clock.timers,
    log: (l) => logs.push(l),
    credentials: () => creds,
    onDead: (t) => dead.push(t),
    onAuthFailed: () => {
      authFailed += 1;
    },
  });
}

beforeEach(() => {
  clock = fakeClock(0);
  calls = [];
  logs = [];
  dead = [];
  authFailed = 0;
  sendReplies = [];
  oauthN = 0;
  creds = credentials;
  s = make();
});
afterEach(() => s.stop());

describe("fcm pure helpers", () => {
  it("jwt claim set", () => {
    const [h, c] = jwtSigningInput(
      { clientEmail: "a@p.iam.gserviceaccount.com", keyId: KEY_ID },
      1_000,
    )
      .split(".")
      .map((p) => JSON.parse(Buffer.from(p, "base64url").toString()));
    expect(h).toEqual({ alg: "RS256", typ: "JWT", kid: KEY_ID });
    expect(c).toEqual({
      iss: "a@p.iam.gserviceaccount.com",
      scope: "https://www.googleapis.com/auth/firebase.messaging",
      aud: FCM_OAUTH_URL,
      iat: 1_000,
      exp: 4_600,
    });
  });

  it("fcmSendUrl validates the project id", () => {
    expect(fcmSendUrl(PROJECT)).toBe(`${FCM_SEND_HOST}${PROJECT}/messages:send`);
    expect(() => fcmSendUrl("../evil")).toThrow("bad-project");
    expect(() => fcmSendUrl("A")).toThrow("bad-project");
  });

  it("body is data-only with android priority and ttl", () => {
    const parsed = JSON.parse(buildFcmBody(msg()));
    expect(parsed).toEqual({
      message: { token: TOKEN, data: SEALED, android: { priority: "HIGH", ttl: "1800s" } },
    });
    expect(parsed.message.notification).toBeUndefined();
    expect(parsed.priority).toBeUndefined();
  });

  it.each([
    [200, {}, "ok"],
    [404, fcmError(404, "UNREGISTERED").body, "dead"],
    [403, fcmError(403, "SENDER_ID_MISMATCH").body, "dead"],
    [401, {}, "auth"],
    [403, fcmError(403, "PERMISSION_DENIED").body, "auth"],
    [403, undefined, "auth"],
    [429, {}, "retry"],
    [503, {}, "retry"],
    [400, fcmError(400, "INVALID_ARGUMENT").body, "invalid"],
    [404, undefined, "invalid"],
    [418, "x", "invalid"],
  ])("classify %s %j → %s", (status, json, outcome) => {
    expect(classifyFcmResponse(status as number, json)).toBe(outcome);
  });
});

describe("fcm sender", () => {
  it("request shape is data-only HIGH with the push TTL at the constant host", async () => {
    s.enqueue(msg());
    await s.flush();
    const send = sends()[0] as Call;
    expect(send.url).toBe(`${FCM_SEND_HOST}jarvis-5f4f5/messages:send`);
    expect(send.init.headers["authorization"]).toBe("Bearer at-1");
    expect(JSON.parse(send.init.body)).toEqual({
      message: { token: TOKEN, data: SEALED, android: { priority: "HIGH", ttl: "1800s" } },
    });
    const oauth = calls.find((c) => c.url === FCM_OAUTH_URL) as Call;
    expect(oauth.init.headers["content-type"]).toBe("application/x-www-form-urlencoded");
    expect(oauth.init.body).toMatch(
      /^grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=[\w-]+\.[\w-]+\.[\w-]+$/,
    );
  });

  it("caches the access token until 5 min before expiry, one mint for concurrent sends", async () => {
    s.enqueue(msg());
    s.enqueue(msg(TOKEN_B));
    await s.flush();
    expect(oauthCalls()).toEqual([0]);
    clock.advance(3_294_999);
    s.enqueue(msg());
    await s.flush();
    expect(oauthCalls()).toEqual([0]);
    clock.advance(5_001);
    s.enqueue(msg());
    await s.flush();
    expect(oauthCalls()).toEqual([0, 3_300_000]);
  });

  it("UNREGISTERED and SENDER_ID_MISMATCH clear the token; 401, 403-other and INVALID_ARGUMENT never do", async () => {
    const C = `APA91b${"C".repeat(80)}`;
    const D = `APA91b${"D".repeat(80)}`;
    const E = `APA91b${"E".repeat(80)}`;
    sendReplies = [
      fcmError(404, "UNREGISTERED"),
      fcmError(403, "SENDER_ID_MISMATCH"),
      fcmError(400, "INVALID_ARGUMENT"),
      fcmError(403, "PERMISSION_DENIED"),
      fcmError(403, "PERMISSION_DENIED"),
    ];
    for (const t of [TOKEN, TOKEN_B, C, D]) s.enqueue(msg(t));
    await s.flush();
    s.enqueue(msg(E));
    await s.flush();
    expect(dead).toEqual([TOKEN, TOKEN_B]);
  });

  it("401 re-mints once then resends; a second 401 reports auth failure and drops", async () => {
    sendReplies = [{ status: 401 }, { status: 401 }];
    s.enqueue(msg());
    await s.flush();
    expect(authFailed).toBe(1);
    expect(sends()).toHaveLength(2);
    expect(oauthN).toBe(2);
    expect(dead).toEqual([]);
  });

  it("401 then success recovers without reporting failure", async () => {
    sendReplies = [{ status: 401 }];
    s.enqueue(msg());
    await s.flush();
    expect(authFailed).toBe(0);
    expect(sends()).toHaveLength(2);
  });

  it("a refused OAuth exchange reports auth failure and drops", async () => {
    const refusing: FetchLike = async (url, init) => {
      calls.push({ url, at: clock.now(), init });
      return { status: 400, json: async () => ({ error: "invalid_grant" }) };
    };
    const r = createFcmSender({
      fetch: refusing,
      now: clock.now,
      timers: clock.timers,
      log: (l) => logs.push(l),
      credentials: () => creds,
      onDead: () => {},
      onAuthFailed: () => {
        authFailed += 1;
      },
    });
    r.enqueue(msg());
    await r.flush();
    expect(authFailed).toBe(1);
    expect(sends()).toEqual([]);
    r.stop();
  });

  it("429/503 retry at 1s and 4s then give up", async () => {
    sendReplies = [{ status: 429 }, { status: 503 }, { status: 503 }];
    s.enqueue(msg());
    const done = s.flush();
    await clock.advance(0);
    await Promise.resolve();
    for (let i = 0; i < 20; i++) {
      await Promise.resolve();
    }
    clock.advance(1_000);
    for (let i = 0; i < 20; i++) await Promise.resolve();
    clock.advance(4_000);
    await done;
    expect(sends().map((c) => c.at)).toEqual([0, 1_000, 5_000]);
    expect(logs).toContain("fcm: dropped n=1");
  });

  it("a thrown fetch is retried and its message never reaches the log", async () => {
    sendReplies = ["throw", { status: 200 }];
    s.enqueue(msg());
    const done = s.flush();
    for (let i = 0; i < 20; i++) await Promise.resolve();
    clock.advance(1_000);
    await done;
    expect(sends()).toHaveLength(2);
    expect(logs.join("\n")).not.toContain("APA91b");
  });

  it("rate-limits the 7th push to one token within 60s", () => {
    expect(Array.from({ length: 7 }, () => s.enqueue(msg())).at(-1)).toBe("dropped-rate");
    clock.advance(60_000);
    expect(s.enqueue(msg())).toBe("queued");
  });

  it("caps the queue at 200", () => {
    const outcomes = Array.from({ length: 201 }, (_, i) =>
      s.enqueue(msg(`APA91b${String(i).padStart(80, "0")}`)),
    );
    expect(outcomes.at(-1)).toBe("dropped-full");
    expect(s.pending()).toBe(200);
  });

  it("the flush timer sends without an explicit flush", async () => {
    s.enqueue(msg());
    clock.advance(500);
    for (let i = 0; i < 30; i++) await Promise.resolve();
    expect(sends()).toHaveLength(1);
  });

  it("reset drops the cached access token and the queue", async () => {
    s.enqueue(msg());
    await s.flush();
    s.reset();
    s.enqueue(msg());
    await s.flush();
    expect(oauthCalls()).toHaveLength(2);
    s.enqueue(msg(TOKEN_B));
    s.reset();
    expect(s.pending()).toBe(0);
  });

  it("no credentials → dropped-off, nothing fetched", () => {
    creds = undefined;
    expect(s.enqueue(msg())).toBe("dropped-off");
    expect(calls).toEqual([]);
  });

  it("stop makes enqueue refuse and clears timers", () => {
    s.enqueue(msg());
    s.stop();
    expect(clock.pending()).toBe(0);
    expect(s.enqueue(msg())).toBe("dropped-off");
  });

  it("drops an oversize data payload without sending", async () => {
    s.enqueue({ ...msg(), data: { ...SEALED, ct: "x".repeat(5_000) } });
    await s.flush();
    expect(calls).toEqual([]);
  });

  it("logs counts only and never the token, access token or assertion", async () => {
    sendReplies = [{ status: 200 }, fcmError(404, "UNREGISTERED")];
    s.enqueue(msg());
    s.enqueue(msg(TOKEN_B));
    await s.flush();
    expect(logs).toContain("fcm: sent n=2 ok=1 dead=1");
    expect(logs.join("\n")).not.toMatch(/at-1|APA91b|eyJ/);
  });

  it("the success summary goes to info when given, never to the error log", async () => {
    const infos: string[] = [];
    const sender = createFcmSender({
      fetch: fakeFetch,
      now: clock.now,
      timers: clock.timers,
      log: (l) => logs.push(l),
      info: (l) => infos.push(l),
      credentials: () => creds,
      onDead: () => {},
      onAuthFailed: () => {},
    });
    sender.enqueue(msg());
    await sender.flush();
    expect(infos).toContain("fcm: sent n=1 ok=1 dead=0");
    expect(logs).not.toContain("fcm: sent n=1 ok=1 dead=0");
  });
});
