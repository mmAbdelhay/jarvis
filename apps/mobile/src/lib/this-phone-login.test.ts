import { describe, expect, it } from "vitest";
import { createFakeClock } from "./clock";
import type { ClientState, RpcResult } from "./rpc-client";
import { LOGIN_LIMIT_MS, passwordLogin } from "./this-phone-login";

const endpoint = { host: "127.0.0.1", port: 7727, fingerprint: "f".repeat(64) };
const credential = { deviceId: "d".repeat(32), token: "t" };
const tokens = { accessToken: "a".repeat(64), refreshToken: "b".repeat(64), accessExpiresAt: 9 };

function client(reply: RpcResult) {
  const seen: string[] = [];
  let handler: (state: ClientState) => void = () => {};
  return {
    seen,
    reach: (state: ClientState) => handler(state),
    connect: () => {
      seen.push("connect");
    },
    disconnect: () => {
      seen.push("disconnect");
    },
    async call(channel: string): Promise<RpcResult> {
      seen.push(channel);
      return reply;
    },
    onState(next: (state: ClientState, detail: object) => void) {
      handler = (state) => next(state, {});
      return () => {};
    },
  };
}

describe("the first sign-in of a new pairing", () => {
  it("logs in on a socket of its own and closes it", async () => {
    const rpc = client({ ok: true, value: tokens });
    const login = passwordLogin(rpc, createFakeClock(), endpoint, credential, "pw");
    rpc.reach("locked");
    const result = await login;
    expect(result).toEqual(tokens);
    expect(rpc.seen).toEqual(["connect", "auth:login", "disconnect"]);
  });

  it("says a refused password apart from a failure", async () => {
    const refused = client({ ok: false, error: { kind: "remote", code: "forbidden" } } as never);
    const first = passwordLogin(refused, createFakeClock(), endpoint, credential, "pw");
    refused.reach("locked");
    expect(await first).toBe("refused");
  });

  it("gives up on a daemon that never answers", async () => {
    const rpc = client({ ok: true, value: tokens });
    const clock = createFakeClock();
    const login = passwordLogin(rpc, clock, endpoint, credential, "pw");
    clock.advance(LOGIN_LIMIT_MS);
    expect(await login).toBe("failed");
    expect(rpc.seen).toEqual(["connect", "disconnect"]);
  });
});
