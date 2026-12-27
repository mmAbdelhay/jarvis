// Every push channel a paired phone may subscribe to, and how it must be
// delivered.
//
// REMOTE_PUSH_POLICY is typed as a total map over every PushChannels key —
// { readonly [C in keyof PushChannels]: ChannelPolicy | "desktop-only" } —
// so a new push channel that lands in channels.ts without a line here is a
// tsc error, never a channel a phone silently never receives (or, worse,
// silently does). "desktop-only" channels are this window's own chrome or
// name a local child process a phone never started (setup:output,
// voice:hotkeys, the two DevTools notices, the tab-rename and tab-plans
// notices, remote:update); every other
// channel gets a real ChannelPolicy.
//
// The three stream channels (terminal:data, session:output, docker:log)
// carry a key in their payload — paneKey, sessionId, tabId — so their
// codecs read that field defensively: `keyOf` never coerces a non-string
// field into a key, `chunkOf` never throws on a malformed payload, and
// `withChunk` always builds a fresh object with exactly that channel's own
// fields rather than spreading whatever the input happened to carry (a
// spread would let an extra field the sender attached ride along to every
// subscriber, keyed subscription or not).
import type {
  AuthenticatedDevice,
  AuthorizeKey,
  ChannelPolicies,
  ChannelPolicy,
  StreamPolicy,
} from "@jarvis/remote";
import { STREAM_MAX_BYTES } from "@jarvis/remote";
import type { PushChannels } from "./channels.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function stringField(payload: unknown, field: string): string | undefined {
  if (!isRecord(payload)) return undefined;
  const value = payload[field];
  return typeof value === "string" ? value : undefined;
}

function numberField(payload: unknown, field: string): number | undefined {
  if (!isRecord(payload)) return undefined;
  const value = payload[field];
  return typeof value === "number" ? value : undefined;
}

/** Keyed by `paneKey`, offset by `offset` — a Terminal pane's live output. */
const terminalDataPolicy: StreamPolicy = {
  kind: "stream",
  maxBytes: STREAM_MAX_BYTES,
  keyOf: (payload) => stringField(payload, "paneKey"),
  chunkOf: (payload) => stringField(payload, "chunk") ?? "",
  offsetOf: (payload) => numberField(payload, "offset"),
  withChunk: (payload, chunk, offset) => ({
    paneKey: stringField(payload, "paneKey") ?? "",
    chunk,
    offset,
  }),
};

/** Keyed by `sessionId`, offset by `offset` — a session's live transcript. */
const sessionOutputPolicy: StreamPolicy = {
  kind: "stream",
  maxBytes: STREAM_MAX_BYTES,
  keyOf: (payload) => stringField(payload, "sessionId"),
  chunkOf: (payload) => stringField(payload, "chunk") ?? "",
  offsetOf: (payload) => numberField(payload, "offset"),
  withChunk: (payload, chunk, offset) => ({
    sessionId: stringField(payload, "sessionId") ?? "",
    chunk,
    offset,
  }),
};

/** Keyed by `tabId`, no offset — a Docker follower carries no cursor
 *  (PushChannels["docker:log"] is `{ tabId, chunk }`, unchanged by M5). */
const dockerLogPolicy: StreamPolicy = {
  kind: "stream",
  maxBytes: STREAM_MAX_BYTES,
  keyOf: (payload) => stringField(payload, "tabId"),
  chunkOf: (payload) => stringField(payload, "chunk") ?? "",
  offsetOf: () => undefined,
  withChunk: (payload, chunk) => ({
    tabId: stringField(payload, "tabId") ?? "",
    chunk,
  }),
};

export const REMOTE_PUSH_POLICY: {
  readonly [C in keyof PushChannels]: ChannelPolicy | "desktop-only";
} = {
  // This window's own chrome — a phone has no DevTools dock to be told about.
  "workspace:devtoolsDockChosen": "desktop-only",
  "workspace:devtoolsClosed": "desktop-only",
  // A phone has no chip of its own on the laptop's tab strip to rename.
  "workspace:tabRename": "desktop-only",
  // Nor a "+" menu on the laptop whose choice it could be sent.
  "workspace:newTabChosen": "desktop-only",
  "workspace:hostKey": "desktop-only",
  // Task 8: nor a laptop-side plan panel of its own to toggle — a phone
  // reads and edits plans through its own plans-store.ts (mobile) instead.
  "workspace:tabPlans": "desktop-only",
  // The laptop's own app updater (updater.ts).
  "update:state": "desktop-only",
  // This window's own machine views (machine-views.ts).
  "machine:state": "desktop-only",
  // Pop-outs are this host's own windows (popout.ts).
  "popout:changed": "desktop-only",
  "popout:handover": "desktop-only",
  "popout:focusPane": "desktop-only",
  "screenshot:result": "desktop-only",
  // Each names a local child process a phone never started.
  "setup:output": "desktop-only",
  "voice:hotkeys": "desktop-only",
  // Local to this window only (remote-access.ts's onStatus, ruling 36) — the
  // wire protocol has no message that carries a RemoteStatus at all.
  "remote:update": "desktop-only",
  // Settings → Collaboration's own feed (relay setup, Tailscale relay): the laptop's setup.
  "collab:relay": "desktop-only",
  // "Let people find me on GitHub": the gist-scope device-flow code and the owner's GitHub lists.
  "collab:github": "desktop-only",
  // Beta 5: this laptop's own alerts, and main's answers to its notifications.
  "collab:alert": "desktop-only",
  "chat:openTarget": "desktop-only",
  "tray:open": "desktop-only",
  "call:notificationAction": "desktop-only",
  "call:captionModel": "desktop-only",
  "window:appFocus": "desktop-only",
  "window:systemClock": "desktop-only",
  // The Office's activity changed; this window's own.
  "office:changed": "desktop-only",
  // Tracker: the phone re-reads on either; the laptop's own alerts and AI fill stay here.
  "tracker:changed": { kind: "latest" },
  "tracker:actionChanged": { kind: "reliable" },
  "tracker:alert": "desktop-only",
  "tracker:aiFillEvent": "desktop-only",
  "tracker:openApproval": "desktop-only",

  "metrics:update": { kind: "latest" },
  "sessions:update": { kind: "latest" },
  "providers:update": { kind: "latest" },
  "git:counts": { kind: "latest" },

  "turn:new": { kind: "reliable" },
  "voice:listening": { kind: "reliable" },
  "voice:speaking": { kind: "reliable" },
  "voice:notice": { kind: "reliable" },
  "workspace:update": { kind: "reliable" },
  // Collaboration (C0b Task 7): four different shapes share this channel
  // (status, contacts, requests, presence), so a "latest" slot would drop
  // one kind in favour of another; each must arrive.
  "collab:update": { kind: "reliable" },
  // Rooms (A1 Task 6): the whole list each time, with host status; every change must arrive.
  "rooms:update": { kind: "reliable" },
  // Live co-editing (B4 Task 5): one shape, the whole status each time, so the latest wins.
  "coedit:update": { kind: "latest" },
  // B3: the whole work snapshot each time, so only the newest matters.
  "work:update": { kind: "latest" },
  // The push requests waiting for the author: a snapshot each time, so only the newest matters.
  "fixroom:update": { kind: "latest" },
  // I7: the light viewing list; only the newest matters.
  "work:viewingUpdate": { kind: "latest" },
  // Calls (B2): ring, pair, SDP/ICE relay and the end. Every one must arrive in order; a
  // "latest" slot would drop an ICE candidate or an offer.
  "call:event": { kind: "reliable" },
  // Presence statuses (beta 2): the whole snapshot each time (mine + contacts), newest wins.
  "status:update": { kind: "latest" },
  // People chat (B1): `{conv}` or `{list:true}`, a refetch hint; every one must arrive.
  "chat:update": { kind: "reliable" },
  // C3: the Activity log changed (its unread count); the newest count is all that matters.
  "collab:activityUpdate": { kind: "latest" },
  // phone-push: the laptop's Firebase setup changed; the phone asks remote:pushFirebase again.
  "remote:pushFirebaseChanged": { kind: "reliable" },
  // Beta 2: "@x is typing" in a conversation; a repeat every few seconds, so only the newest
  // matters (the phone's chat shows "typing…" for a few seconds after the last one).
  "chat:typingUpdate": { kind: "latest" },
  // Task 5: unkeyed, like the reliable channels above it — plans-store.ts (mobile)
  // subscribes to the bare channel, never a per-path key, since it wants
  // every plan's own change notice regardless of which one it currently
  // has open (it re-derives what to do with each payload itself: reload
  // the open doc if the path matches, refresh the list either way).
  "plans:changed": { kind: "reliable" },
  // Reviews (Task 10): unkeyed, like plans:changed — reviews-store.ts
  // (mobile) subscribes to the bare channel and decides from the payload
  // whether its open thread needs a re-read.
  "reviews:changed": { kind: "reliable" },
  // Todos: no payload; the phone re-reads todos:snapshot.
  "todos:changed": { kind: "reliable" },
  // "Move work": no payload; the phone asks move:asked and move:overview again.
  "move:changed": { kind: "reliable" },
  // This phone's core: a page to open or a text to copy, each asked of the person.
  "phone:openRequest": { kind: "reliable" },
  // Keep awake (Task 18): unkeyed; the payload is the whole status, so a
  // phone's toggle redraws from the push alone.
  "awake:changed": { kind: "reliable" },
  // Keyed, unlike the reliable channels above: a phone that only cares
  // about one pane subscribes to that pane's exit, not every pane's.
  "terminal:exit": { kind: "reliable", keyOf: (payload) => stringField(payload, "paneKey") },
  // Keyed by tab id: a phone looking at one terminal tab learns when another
  // device split or closed one of its panes.
  "terminal:layout": { kind: "reliable", keyOf: (payload) => stringField(payload, "tabId") },
  // Keyed like terminal:exit: the phone's chat view subscribes to the one
  // pane it shows, and re-fetches terminal:claudeView on each push.
  "terminal:claudeViewChanged": {
    kind: "reliable",
    keyOf: (payload) => stringField(payload, "paneKey"),
  },

  // No payload: the phone re-reads terminal:attention.
  "terminal:attentionChanged": { kind: "reliable" },

  "terminal:data": terminalDataPolicy,
  "session:output": sessionOutputPolicy,
  "docker:log": dockerLogPolicy,
};

const DESKTOP_ONLY_PUSH: ReadonlySet<string> = new Set(
  Object.entries(REMOTE_PUSH_POLICY)
    .filter(([, policy]) => policy === "desktop-only")
    .map(([channel]) => channel),
);

/** Every REMOTE_PUSH_POLICY entry that is not "desktop-only", as the
 *  ChannelPolicies map @jarvis/remote's bridge wants. */
export function remotePushPolicies(): ChannelPolicies {
  const map = new Map<string, ChannelPolicy>();
  for (const [channel, policy] of Object.entries(REMOTE_PUSH_POLICY)) {
    if (!DESKTOP_ONLY_PUSH.has(channel)) map.set(channel, policy as ChannelPolicy);
  }
  return map;
}

/** What remoteKeyAuthorizer asks to decide whether a device may subscribe to
 *  one keyed `(channel, key)` pair — real ShellManager/SessionManager/
 *  DockerFollowers methods in main.ts, a fake in tests. `followerOwner`
 *  returns the device id that owns a Docker follower for `tabId`, or
 *  undefined if nobody (or the desktop window itself) does. */
export type StreamOwners = {
  hasPane(paneKey: string): boolean;
  hasSession(sessionId: string): boolean;
  followerOwner(tabId: string): string | undefined;
};

/**
 * Whether `device` may open a keyed subscription to `(channel, key)`
 * (spec, "Capability policy" — a bare channel name never grants a keyed
 * one; this is the other half). `terminal:data`/`terminal:exit`/
 * `terminal:claudeViewChanged` require the
 * pane to still exist; `session:output` requires the session to still
 * exist; `docker:log` requires `key` (a tab id) to be a follower this exact
 * device opened — never another device's, and never the desktop window's
 * own (`followerOwner` returning `"desktop"` compares unequal to any real
 * device id already, so no separate check is needed for it). Every other
 * channel refuses — including every "latest" channel and every unkeyed
 * "reliable" one in REMOTE_PUSH_POLICY, none of which is keyed at all (the
 * keyed reliable ones, terminal:exit and terminal:claudeViewChanged, are
 * the cases above).
 */
export function remoteKeyAuthorizer(owners: StreamOwners): AuthorizeKey {
  return (channel, key, device: AuthenticatedDevice) => {
    switch (channel) {
      case "terminal:data":
      case "terminal:exit":
      case "terminal:claudeViewChanged":
      case "terminal:layout":
        return owners.hasPane(key);
      case "session:output":
        return owners.hasSession(key);
      case "docker:log":
        return owners.followerOwner(key) === device.id;
      default:
        return false;
    }
  };
}

/**
 * What a phone is sent for `payload` on `channel`. A phone must never see the
 * GitHub device-flow user code or verification URL (sign-in is desktop-only
 * and that code is the owner's to enter), so a `signing-in` collab status is
 * reduced to `{ state: "signing-in" }`. Every other payload passes unchanged.
 */
export function remotePushPayload(channel: string, payload: unknown): unknown {
  if (
    channel === "collab:update" &&
    isRecord(payload) &&
    "state" in payload &&
    payload.state === "signing-in"
  ) {
    return { state: "signing-in" };
  }
  return payload;
}
