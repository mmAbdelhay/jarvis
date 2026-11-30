// The phone's Live session store (B4 Task 5): a read-only view of the paired laptop's live
// co-editing sessions, and End for the ones it owns. Starting, inviting, kicking, joining and
// leaving stay desktop-only (packages/desktop/src/remote-policy.ts).
//
// The shapes mirror packages/desktop/src/core/collab-coedit.ts (CoeditStatus) structurally and
// are parsed defensively: logins, project names and keys come from other people, so they are
// cleaned here, once, at the parse boundary (collab-store.ts's clean).

import { clean, type AppStateLike } from "./collab-store";
import type { MessageKey } from "./i18n";
import type { RpcClient } from "./rpc-client";

export type CoeditOwnedView = {
  sid: string;
  project: string;
  files: number;
  participants: { login: string; state: "invited" | "joined" }[];
};
/** `alsoHere`: the owner and the other participants, never this laptop's own login. */
export type CoeditJoinedView = { sid: string; owner: string; project: string; alsoHere: string[] };
/** An invitation to someone else's live session. Joining stays on the laptop (desktop-only). */
export type CoeditInvitationView = {
  sid: string;
  owner: string;
  project: string;
  files: number;
  expiresAt: number;
};
export type CoeditView = {
  owned: CoeditOwnedView[];
  joined: CoeditJoinedView[];
  invitations: CoeditInvitationView[];
};

export type CoeditState = CoeditView & {
  /** False until the laptop answered coedit:status (an older laptop never does). */
  available: boolean;
  /** Owned sessions whose End is in flight. */
  ending: string[];
  error?: MessageKey;
};

export type CoeditStore = {
  get(): CoeditState;
  subscribe(fn: (state: CoeditState) => void): () => void;
  open(): void;
  close(): void;
  refresh(): void;
  end(sid: string): Promise<void>;
};

const MAX_SESSIONS = 16;
const MAX_PEOPLE = 8;
const MAX_SID_CHARS = 64;
const MAX_LABEL_CHARS = 200;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
const isSid = (v: unknown): v is string =>
  typeof v === "string" && v !== "" && v.length <= MAX_SID_CHARS;

function logins(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const p of v.slice(0, MAX_PEOPLE)) {
    if (isRecord(p) && typeof p.login === "string") out.push(clean(p.login));
  }
  return out;
}

/** Everyone in a joined session but this laptop's own login: the owner first, then the others. */
function alsoHere(owner: string, me: string | undefined, peers: string[]): string[] {
  const self = me?.toLowerCase();
  const seen = new Set<string>();
  const out: string[] = [];
  for (const login of [owner, ...peers]) {
    const key = login.toLowerCase();
    if (key === self || seen.has(key)) continue;
    seen.add(key);
    out.push(login);
  }
  return out;
}

export function parseCoeditStatus(v: unknown): CoeditView | undefined {
  if (!isRecord(v) || !Array.isArray(v.owned) || !Array.isArray(v.joined)) return undefined;
  const owned: CoeditOwnedView[] = [];
  for (const o of v.owned.slice(0, MAX_SESSIONS)) {
    if (!isRecord(o) || !isSid(o.sid) || typeof o.project !== "string") return undefined;
    const participants: CoeditOwnedView["participants"] = [];
    if (Array.isArray(o.participants)) {
      for (const p of o.participants.slice(0, MAX_PEOPLE)) {
        if (
          isRecord(p) &&
          typeof p.login === "string" &&
          (p.state === "invited" || p.state === "joined")
        )
          participants.push({ login: clean(p.login), state: p.state });
      }
    }
    owned.push({
      sid: o.sid,
      project: clean(o.project, MAX_LABEL_CHARS),
      files: Array.isArray(o.files) ? o.files.length : 0,
      participants,
    });
  }
  const joined: CoeditJoinedView[] = [];
  for (const j of v.joined.slice(0, MAX_SESSIONS)) {
    if (
      !isRecord(j) ||
      !isSid(j.sid) ||
      typeof j.owner !== "string" ||
      typeof j.projectKey !== "string"
    )
      return undefined;
    const owner = clean(j.owner);
    joined.push({
      sid: j.sid,
      owner,
      project: clean(j.projectKey, MAX_LABEL_CHARS),
      alsoHere: alsoHere(
        owner,
        typeof j.me === "string" ? clean(j.me) : undefined,
        logins(j.peers),
      ),
    });
  }
  // Older laptops send no invitations; a malformed one is dropped, not the whole status.
  const invitations: CoeditInvitationView[] = [];
  for (const i of Array.isArray(v.invitations) ? v.invitations.slice(0, MAX_SESSIONS) : []) {
    if (
      !isRecord(i) ||
      !isSid(i.sid) ||
      typeof i.owner !== "string" ||
      typeof i.projectKey !== "string" ||
      typeof i.expiresAt !== "number"
    )
      continue;
    invitations.push({
      sid: i.sid,
      owner: clean(i.owner),
      project: clean(i.projectKey, MAX_LABEL_CHARS),
      files: Array.isArray(i.files) ? i.files.length : 0,
      expiresAt: i.expiresAt,
    });
  }
  return { owned, joined, invitations };
}

export function createCoeditStore(deps: {
  client: RpcClient;
  appState?: AppStateLike;
}): CoeditStore {
  const listeners = new Set<(state: CoeditState) => void>();
  let state: CoeditState = {
    owned: [],
    joined: [],
    invitations: [],
    available: false,
    ending: [],
  };
  let visible = false;
  let attached = false;
  let generation = 0;
  let unsubscribePush: (() => void) | undefined;
  let unsubscribeState: (() => void) | undefined;
  let appStateSub: { remove(): void } | undefined;

  function setState(patch: Partial<CoeditState>): void {
    state = { ...state, ...patch };
    for (const listener of [...listeners]) listener(state);
  }

  function apply(payload: unknown): boolean {
    const view = parseCoeditStatus(payload);
    if (view !== undefined) setState({ ...view, available: true });
    return view !== undefined;
  }

  function load(): void {
    const gen = generation;
    void deps.client.call("coedit:status", [], { whenNotOpen: "reject" }).then((result) => {
      if (!attached || gen !== generation) return;
      // A laptop without live sessions (or an unreadable answer) just hides the section.
      if (!result.ok || !apply(result.value)) setState({ available: false });
    });
  }

  function attach(): void {
    if (!visible || attached) return;
    attached = true;
    generation += 1;
    unsubscribePush = deps.client.onPush("coedit:update", (payload) => {
      if (attached) apply(payload);
    });
    deps.client.subscribe("coedit:update");
    unsubscribeState = deps.client.onState((s) => {
      if (s === "open") load();
    });
    load();
  }

  function detach(): void {
    if (!attached) return;
    attached = false;
    generation += 1;
    deps.client.unsubscribe("coedit:update");
    unsubscribePush?.();
    unsubscribeState?.();
    unsubscribePush = undefined;
    unsubscribeState = undefined;
  }

  return {
    get: () => state,
    subscribe(fn) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    open() {
      if (visible) return;
      visible = true;
      appStateSub = deps.appState?.addEventListener("change", (next) => {
        if (next === "active") attach();
        else detach();
      });
      attach();
    },
    close() {
      if (!visible) return;
      detach();
      visible = false;
      appStateSub?.remove();
      appStateSub = undefined;
      setState({ ending: [] });
    },
    refresh() {
      if (attached) load();
    },
    async end(sid) {
      if (!state.owned.some((o) => o.sid === sid) || state.ending.includes(sid)) return;
      setState({ ending: [...state.ending, sid], error: undefined });
      const result = await deps.client.call("coedit:end", [{ sid }], { whenNotOpen: "reject" });
      const ok = result.ok && isRecord(result.value) && result.value.ok === true;
      setState({
        ending: state.ending.filter((s) => s !== sid),
        ...(ok ? {} : { error: "coedit.err.end" }),
      });
    },
  };
}
