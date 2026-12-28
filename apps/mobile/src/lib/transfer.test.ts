import { describe, expect, it } from "vitest";
import type { RpcResult } from "./rpc-client";
import { type Side, type TransferDeps, TransferStopped, runTransfer } from "./transfer";

const sha = (c: string) => c.repeat(40);
const FILE = "abcdefghij";
const HASH = "f".repeat(64);
const CHUNK = 4;

/** A core that offers FILE and receives it, as packages/desktop/src/project-copy.ts does. */
function fakeCore(name: Side) {
  const calls: string[] = [];
  const core = {
    name,
    calls,
    received: "",
    /** Answers the next call to a channel with these, in order, before the real one. */
    script: new Map<string, (RpcResult | (() => RpcResult))[]>(),
    have: [sha("1")],
    limits: new Map<string, number | undefined>(),
    /** This channel never answers. */
    hangs: undefined as string | undefined,
    async call(
      channel: string,
      args: unknown[],
      options?: { timeoutMs?: number },
    ): Promise<RpcResult> {
      calls.push(channel);
      core.limits.set(channel, options?.timeoutMs);
      if (channel === core.hangs) return new Promise(() => {});
      const scripted = core.script.get(channel)?.shift();
      if (scripted !== undefined) return typeof scripted === "function" ? scripted() : scripted;
      const ok = (value: object): RpcResult => ({ ok: true, value: { ok: true, ...value } });
      switch (channel) {
        case "copy:info":
          return ok({ exists: true, have: core.have });
        case "copy:offer":
        case "sessionCopy:offer":
          return ok({
            offerId: "offer",
            size: FILE.length,
            sha256: HASH,
            branches: [{ name: "main", sha: sha("2") }],
            tags: [],
            currentBranch: "main",
            origin: null,
            agentId: "claude",
          });
        case "copy:read":
        case "sessionCopy:read": {
          const offset = args[1] as number;
          return ok({ data: FILE.slice(offset, offset + CHUNK), offset });
        }
        case "copy:receiveBegin":
        case "sessionCopy:receiveBegin":
          return ok({ receiveId: "receive", received: core.received.length });
        case "copy:receiveAppend":
        case "sessionCopy:receiveAppend": {
          const [, offset, data] = args as [string, number, string];
          if (offset === core.received.length) core.received += data;
          return ok({ received: core.received.length });
        }
        case "copy:receiveFinish":
          return ok({ branches: [{ name: "main", sha: sha("2") }], from: "Laptop" });
        case "sessionCopy:receiveFinish":
          return ok({ sessionId: "s1", result: "kept-both", text: "both kept" });
        case "copy:confirm":
          return ok({ unsent: 0 });
        default:
          return ok({});
      }
    },
  };
  return core;
}

function world() {
  const laptop = fakeCore("laptop");
  const phone = fakeCore("phone");
  const waits: number[] = [];
  const progress: [number, number][] = [];
  let stopped = false;
  const deps: TransferDeps = {
    core: async (side) => (side === "laptop" ? laptop : phone),
    sleep: async (ms) => {
      waits.push(ms);
    },
    progress: (done, total) => progress.push([done, total]),
    cancelled: () => stopped,
  };
  return {
    laptop,
    phone,
    deps,
    waits,
    progress,
    cancel: () => {
      stopped = true;
    },
  };
}

const toPhone = { kind: "project", project: "app", from: "laptop", deviceName: "Laptop" } as const;
const toLaptop = { ...toPhone, from: "phone" } as const;
const offline: RpcResult = { ok: false, error: { kind: "offline" } };
const limited: RpcResult = {
  ok: false,
  error: { kind: "remote", code: "rate-limited", text: "slow", language: "en" },
};
const refused = (reason: string): RpcResult => ({
  ok: true,
  value: { ok: false, reason, text: `refused: ${reason}` },
});

describe("a project from the laptop to the phone", () => {
  it("asks what the phone has, moves it a chunk at a time, finishes and closes", async () => {
    const w = world();
    const result = await runTransfer(toPhone, w.deps);
    expect(result).toEqual({ kind: "project", size: FILE.length, from: "Laptop" });
    expect(w.phone.received).toBe(FILE);
    expect(w.phone.calls).toEqual([
      "copy:info",
      "copy:receiveBegin",
      "copy:receiveAppend",
      "copy:receiveAppend",
      "copy:receiveAppend",
      "copy:receiveFinish",
    ]);
    expect(w.laptop.calls).toEqual([
      "copy:offer",
      "copy:read",
      "copy:read",
      "copy:read",
      "copy:close",
    ]);
    expect(w.progress.at(-1)).toEqual([10, 10]);
  });

  it("goes from begin to finish when there is nothing to move", async () => {
    const w = world();
    w.laptop.script.set("copy:offer", [
      { ok: true, value: { ok: true, offerId: null, size: 0, sha256: "", branches: [] } },
    ]);
    await runTransfer(toPhone, w.deps);
    expect(w.phone.calls).toEqual(["copy:info", "copy:receiveBegin", "copy:receiveFinish"]);
    expect(w.laptop.calls).toEqual(["copy:offer"]);
  });

  it("carries on from what the receiver already holds", async () => {
    const w = world();
    w.phone.received = "abcdefgh";
    await runTransfer(toPhone, w.deps);
    expect(w.laptop.calls.filter((c) => c === "copy:read")).toHaveLength(1);
    expect(w.phone.received).toBe(FILE);
  });
});

describe("from the phone to the laptop", () => {
  it("tells the phone which commits arrived", async () => {
    const w = world();
    await runTransfer(toLaptop, w.deps);
    expect(w.phone.calls).toContain("copy:confirm");
    expect(w.laptop.calls).toContain("copy:receiveFinish");
  });
});

describe("trouble", () => {
  it("backs off when told to slow down", async () => {
    const w = world();
    w.phone.script.set("copy:receiveAppend", [limited, limited, limited]);
    await runTransfer(toPhone, w.deps);
    expect(w.waits).toEqual([1000, 2000, 4000]);
    expect(w.phone.received).toBe(FILE);
  });

  it("goes on after a lost connection", async () => {
    const w = world();
    w.laptop.script.set("copy:read", [offline, offline]);
    await runTransfer(toPhone, w.deps);
    expect(w.phone.received).toBe(FILE);
  });

  it("gives up as resumable, keeping what was received and closing the offer", async () => {
    const w = world();
    w.laptop.script.set("copy:read", Array(20).fill(offline));
    await expect(runTransfer(toPhone, w.deps)).rejects.toMatchObject({ reason: "interrupted" });
    expect(w.phone.calls).not.toContain("copy:receiveCancel");
    expect(w.laptop.calls.at(-1)).toBe("copy:close");
  });

  it("starts over when the other side has forgotten the transfer", async () => {
    const w = world();
    w.phone.script.set("copy:receiveAppend", [refused("not-found")]);
    await runTransfer(toPhone, w.deps);
    expect(w.phone.calls.filter((c) => c === "copy:receiveBegin")).toHaveLength(2);
    expect(w.phone.received).toBe(FILE);
  });

  it("passes on a refusal in the machine's own words, and drops the half file", async () => {
    const w = world();
    w.phone.script.set("copy:receiveFinish", [refused("dirty")]);
    await expect(runTransfer(toPhone, w.deps)).rejects.toMatchObject({
      reason: "dirty",
      text: "refused: dirty",
    });
    expect(w.phone.calls.at(-1)).toBe("copy:receiveCancel");
    expect(w.laptop.calls.at(-1)).toBe("copy:close");
  });

  it("stops between chunks when cancelled, and cancels both sides", async () => {
    const w = world();
    w.phone.script.set("copy:receiveAppend", [
      () => {
        w.cancel();
        return { ok: true, value: { ok: true, received: 4 } };
      },
    ]);
    await expect(runTransfer(toPhone, w.deps)).rejects.toBeInstanceOf(TransferStopped);
    expect(w.phone.calls.at(-1)).toBe("copy:receiveCancel");
    expect(w.laptop.calls.at(-1)).toBe("copy:close");
  });

  it("does not spin on a receiver that takes nothing", async () => {
    const w = world();
    const stuck: RpcResult = { ok: true, value: { ok: true, received: 0 } };
    w.phone.script.set("copy:receiveAppend", Array(50).fill(stuck));
    await expect(runTransfer(toPhone, w.deps)).rejects.toMatchObject({ reason: "failed" });
  });
});

describe("a conversation", () => {
  it("moves the same way and says when both were kept", async () => {
    const w = world();
    const result = await runTransfer(
      { kind: "session", project: "app", from: "laptop", sessionId: "s1", deviceName: "L" },
      w.deps,
    );
    expect(result).toEqual({
      kind: "session",
      size: FILE.length,
      sessionId: "s1",
      keptBoth: true,
      text: "both kept",
    });
    expect(w.phone.received).toBe(FILE);
    expect(w.laptop.calls.at(-1)).toBe("sessionCopy:close");
  });

  it("asks which account when the receiver has none of that name", async () => {
    const w = world();
    w.phone.script.set("sessionCopy:receiveBegin", [
      {
        ok: true,
        value: { ok: false, reason: "choose-agent", text: "choose", agents: ["a", "b"] },
      },
    ]);
    await expect(
      runTransfer(
        { kind: "session", project: "app", from: "laptop", sessionId: "s1", deviceName: "L" },
        w.deps,
      ),
    ).rejects.toMatchObject({ reason: "choose-agent", agents: ["a", "b"] });
  });
});

describe("steps that take minutes", () => {
  const session = { ...toPhone, kind: "session", sessionId: "s1" } as const;
  it.each([
    { job: toPhone, prefix: "copy" },
    { job: session, prefix: "sessionCopy" },
  ])("are not asked again after the usual half minute ($prefix)", async ({ job, prefix }) => {
    const w = world();
    await runTransfer(job, w.deps);
    expect(w.laptop.limits.get(`${prefix}:offer`)).toBe(600_000);
    expect(w.phone.limits.get(`${prefix}:receiveFinish`)).toBe(600_000);
    expect(w.laptop.limits.get(`${prefix}:read`)).toBeUndefined();
  });

  it("still stop at once when cancelled", async () => {
    const w = world();
    w.laptop.hangs = "copy:offer";
    const running = runTransfer(toPhone, w.deps);
    setTimeout(w.cancel, 10);
    await expect(running).rejects.toBeInstanceOf(TransferStopped);
  });

  it("are not pulled from under a receiver that is putting the work in place", async () => {
    const w = world();
    w.phone.hangs = "copy:receiveFinish";
    const running = runTransfer(toPhone, w.deps);
    setTimeout(w.cancel, 10);
    await expect(running).rejects.toBeInstanceOf(TransferStopped);
    expect(w.phone.calls).not.toContain("copy:receiveCancel");
    expect(w.laptop.calls.at(-1)).toBe("copy:close");
  });

  it("end as interrupted when the connection goes", async () => {
    const w = world();
    w.phone.script.set("copy:receiveFinish", Array(20).fill(offline));
    await expect(runTransfer(toPhone, w.deps)).rejects.toMatchObject({ reason: "interrupted" });
  });
});
