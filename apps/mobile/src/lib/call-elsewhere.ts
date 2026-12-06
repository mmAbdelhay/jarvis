// Beta 2: "In a call with Gaber on your laptop · Join here", on every screen of the phone.
// An app-wide, read-only watcher of the laptop's call:event pushes and call:status: it holds no
// media and never joins by itself (joining is a tap on the call screen, call-store.moveHere).
// While the app is in the foreground the banner is the notice; a push is sent only when the laptop
// asks the phone to take the call ("Move to phone").

import { type CallView, parseCallEvent, parseCallStatus } from "./call-store";
import type { RpcClient } from "./rpc-client";

export type ElsewhereBanner = { call: string; members: string[]; device: "desktop" | "phone" };

/** The live call my laptop holds, for the banner. A call this phone holds is the call screen's. */
export function pickElsewhere(views: Iterable<CallView>): ElsewhereBanner | undefined {
  for (const v of views) {
    if (v.phase !== "connected" || v.owner === undefined || v.device !== "desktop") continue;
    return { call: v.call, members: v.members.filter((m) => m !== v.self), device: "desktop" };
  }
  return undefined;
}

export type ElsewhereStore = {
  get(): ElsewhereBanner | undefined;
  subscribe(fn: (b: ElsewhereBanner | undefined) => void): () => void;
  start(): void;
  stop(): void;
};

export function createElsewhereStore(deps: { client: RpcClient }): ElsewhereStore {
  const { client } = deps;
  const views = new Map<string, CallView>();
  const listeners = new Set<(b: ElsewhereBanner | undefined) => void>();
  let current: ElsewhereBanner | undefined;
  let stops: (() => void)[] = [];
  let running = false;

  const same = (a: ElsewhereBanner | undefined, b: ElsewhereBanner | undefined): boolean =>
    a?.call === b?.call && a?.members.join(",") === b?.members.join(",");
  function emit(): void {
    const next = pickElsewhere(views.values());
    if (same(next, current)) return;
    current = next;
    for (const fn of [...listeners]) fn(next);
  }
  function load(): void {
    void client.call("call:status", []).then((r) => {
      if (!running || !r.ok) return;
      const s = parseCallStatus(r.value);
      if (!s) return;
      views.clear();
      for (const v of s.calls) views.set(v.call, v);
      emit();
    });
  }

  return {
    get: () => current,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    start() {
      if (running) return;
      running = true;
      stops.push(
        client.onPush("call:event", (payload) => {
          const e = parseCallEvent(payload);
          if (!e) return;
          if (e.type === "update") {
            if (e.call.phase === "ended") views.delete(e.call.call);
            else views.set(e.call.call, e.call);
            emit();
          } else if (e.type === "ended") {
            views.delete(e.call);
            emit();
          } else if (e.type === "moved" || e.type === "move-request") load();
        }),
      );
      client.subscribe("call:event");
      stops.push(() => client.unsubscribe("call:event"));
      stops.push(
        client.onState((s) => {
          if (s === "open") load();
        }),
      );
      load();
    },
    stop() {
      if (!running) return;
      running = false;
      for (const s of stops) s();
      stops = [];
      views.clear();
      current = undefined;
    },
  };
}
