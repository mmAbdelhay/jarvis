// What the tray icon shows (tray.ts): what is unread, the agents working or waiting for an answer,
// and my own status. It follows the core's pushes, so it is right while the window is minimised,
// and it works the same with the core in the app or in jarvisd.
//
// Unread is the chat count (unread-badge.ts gives it, so the list is read once) plus the Activity
// log's `extra`: the unread lines no other counter shows. Nothing is counted twice. A contact
// request counts until it is answered.
import { CHOSEN_STATUSES, type ChosenStatus } from "./core/collab-status.js";

export type TrayState = {
  chatUnread: number;
  extraUnread: number;
  /** Contact requests waiting for an answer. */
  requests: number;
  working: number;
  waiting: number;
  /** Undefined while signed out. */
  status?: ChosenStatus;
};

type ReadChannel =
  | "collab:status"
  | "collab:activity"
  | "collab:requests"
  | "status:get"
  | "office:activity";

export type TrayStateFollower = {
  /** Reads everything again (startup, another core). */
  refresh(): void;
  /** The app icon's own count (unread-badge.ts). */
  setChatUnread(n: number): void;
  /** Feed every core push here. */
  handle(channel: string, payload?: unknown): void;
  current(): TrayState;
  stop(): void;
};

function field(value: unknown, name: string): unknown {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)[name]
    : undefined;
}

const isCount = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

const isChosen = (v: unknown): v is ChosenStatus =>
  (CHOSEN_STATUSES as readonly unknown[]).includes(v);

export function createTrayState(deps: {
  invoke(channel: ReadChannel, args: unknown[]): Promise<unknown>;
  /** Only when something differs. */
  changed(state: TrayState): void;
}): TrayStateFollower {
  let signedIn = false;
  let chatUnread = 0;
  let extraUnread = 0;
  let requests = 0;
  let working = 0;
  let waiting = 0;
  let status: ChosenStatus | undefined;
  let stopped = false;
  /** The latest read or push of each source: an older read that ends later is dropped. */
  const latest = new Map<ReadChannel, number>();

  const current = (): TrayState => ({
    chatUnread: signedIn ? chatUnread : 0,
    extraUnread: signedIn ? extraUnread : 0,
    requests: signedIn ? requests : 0,
    working,
    waiting,
    ...(signedIn && status !== undefined ? { status } : {}),
  });

  let shown = JSON.stringify(current());
  const announce = (): void => {
    const state = current();
    const next = JSON.stringify(state);
    if (stopped || next === shown) return;
    shown = next;
    deps.changed(state);
  };

  const newer = (source: ReadChannel): number => {
    const mine = (latest.get(source) ?? 0) + 1;
    latest.set(source, mine);
    return mine;
  };

  const take: Record<ReadChannel, (value: unknown) => void> = {
    "collab:status": (value) => {
      const state = field(value, "state");
      if (typeof state === "string") signedIn = state === "signed-in";
    },
    "collab:activity": (value) => {
      const extra = field(value, "extra");
      if (isCount(extra)) extraUnread = extra;
    },
    "collab:requests": (value) => {
      if (Array.isArray(value)) requests = value.length;
    },
    "status:get": (value) => {
      const chosen = field(field(value, "mine"), "chosen");
      if (isChosen(chosen)) status = chosen;
    },
    "office:activity": (value) => {
      let busy = 0;
      let asking = 0;
      for (const group of ["panes", "sessions"]) {
        for (const entry of Object.values(field(value, group) ?? {})) {
          const state = field(entry, "state");
          if (state === "busy") busy += 1;
          else if (state === "question") asking += 1;
        }
      }
      working = busy;
      waiting = asking;
    },
  };

  const read = (source: ReadChannel, args: unknown[] = []): void => {
    const mine = newer(source);
    deps.invoke(source, args).then(
      (value) => {
        if (stopped || latest.get(source) !== mine) return;
        take[source](value);
        announce();
      },
      // The earlier value stays: a core that is restarting pushes again.
      () => undefined,
    );
  };

  /** A push that carries its value: newer than any read under way. */
  const pushed = (source: ReadChannel, payload: unknown): void => {
    newer(source);
    take[source](payload);
    announce();
  };

  /** What only a signed-in person has. */
  const readMine = (): void => {
    read("collab:activity", [{ limit: 1 }]);
    read("collab:requests");
    read("status:get");
  };

  const refresh = (): void => {
    if (stopped) return;
    read("collab:status");
    readMine();
    read("office:activity");
  };

  return {
    refresh,
    setChatUnread(n) {
      chatUnread = n;
      announce();
    },
    handle(channel, payload) {
      if (stopped) return;
      switch (channel) {
        case "collab:activityUpdate":
          pushed("collab:activity", payload);
          return;
        case "status:update":
          pushed("status:get", payload);
          return;
        case "office:changed":
          read("office:activity");
          return;
        case "collab:update":
          // Contacts and presence share the channel; only a sign-in state has `state`.
          if (Array.isArray(field(payload, "requests"))) {
            pushed("collab:requests", field(payload, "requests"));
          }
          if (typeof field(payload, "state") !== "string") return;
          pushed("collab:status", payload);
          readMine();
      }
    },
    current,
    stop() {
      stopped = true;
    },
  };
}
