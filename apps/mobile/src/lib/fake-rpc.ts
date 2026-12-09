// A scripted RpcClient for store and notifier tests: `answer` maps a channel to its result,
// `pushTo` delivers a push to the subscribed handlers, `emitState` an onState change.
import type { ClientState, RpcClient, RpcResult } from "./rpc-client";

export type FakeRpc = {
  client: Pick<RpcClient, "call" | "onPush" | "onState" | "subscribe" | "unsubscribe" | "state"> &
    RpcClient;
  calls: { channel: string; args: unknown[] }[];
  subscribed: Set<string>;
  answer: (channel: string, handler: (args: unknown[]) => RpcResult | unknown) => void;
  pushTo(channel: string, payload: unknown): void;
  emitState(state: ClientState): void;
  setState(state: ClientState): void;
};

export function createFakeRpc(initial: ClientState = "open"): FakeRpc {
  let state: ClientState = initial;
  const handlers = new Map<string, (args: unknown[]) => RpcResult | unknown>();
  const pushHandlers = new Map<
    string,
    Set<(payload: unknown, dropped: number | undefined) => void>
  >();
  const stateHandlers = new Set<(state: ClientState, detail: Record<string, unknown>) => void>();
  const calls: { channel: string; args: unknown[] }[] = [];
  const subscribed = new Set<string>();
  const client = {
    async call(channel: string, args: unknown[] = []): Promise<RpcResult> {
      calls.push({ channel, args });
      const handler = handlers.get(channel);
      if (handler === undefined) return { ok: false, error: { kind: "unsupported" } };
      const out = handler(args);
      if (typeof out === "object" && out !== null && "ok" in out) return out as RpcResult;
      return { ok: true, value: out } as RpcResult;
    },
    onPush(channel: string, handler: (payload: unknown, dropped: number | undefined) => void) {
      let set = pushHandlers.get(channel);
      if (set === undefined) {
        set = new Set();
        pushHandlers.set(channel, set);
      }
      set.add(handler);
      return () => {
        set.delete(handler);
      };
    },
    onState(handler: (state: ClientState, detail: Record<string, unknown>) => void) {
      stateHandlers.add(handler);
      return () => {
        stateHandlers.delete(handler);
      };
    },
    subscribe(channel: string) {
      subscribed.add(channel);
      return { ok: true, value: undefined } as RpcResult<void>;
    },
    unsubscribe(channel: string) {
      subscribed.delete(channel);
    },
    state: () => state,
  } as unknown as RpcClient;
  return {
    client: client as FakeRpc["client"],
    calls,
    subscribed,
    answer: (channel, handler) => {
      handlers.set(channel, handler);
    },
    pushTo(channel, payload) {
      for (const h of [...(pushHandlers.get(channel) ?? [])]) h(payload, undefined);
    },
    emitState(next) {
      state = next;
      for (const h of [...stateHandlers]) h(next, {});
    },
    setState(next) {
      state = next;
    },
  };
}

export async function flush(): Promise<void> {
  // A macrotask: every chained promise in the code under test settles first.
  await new Promise((resolve) => setTimeout(resolve, 0));
}
