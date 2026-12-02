// "Let people find me on GitHub" (beta 2, design/collab/beta2/github-friends.html).
//
// Two halves:
// - Publishing: while collab.discoverable is on, a public gist on the owner's account holds
//   `jarvis-card.json`, a card signed by the device key (login, key fingerprint, mailbox, home
//   relay). It is re-signed when the relay or key changes and every week (readers drop a card
//   older than 30 days), and deleted when the switch goes off or on sign-out. Writing a gist
//   needs the `gist` OAuth scope, asked for (device flow) only when the owner switches this on.
// - Lookup: the owner's followers and the people they follow (GitHub lists, at most 500 each),
//   each checked for a card in their public gists, which is verified like an invite. Results are
//   cached in collab.db for 24 hours; at most 4 checks run at once, and a spent rate limit stops
//   the run with what it has.
//
// The receiving side's rule (who may send a card request) is `related()`: they follow us or we
// follow them, checked on GitHub and cached.
import type { ContactState } from "@jarvis/core";
import {
  type CollabStore,
  type DeviceCode,
  type DeviceKey,
  GIST_SCOPE,
  type GithubClient,
  GithubError,
  type GithubGrant,
  SIGN_IN_SCOPE,
  signCard,
  verifyCard,
} from "@jarvis/platform";
import { CARD_FILE, CARD_GIST_DESCRIPTION, type CardPayload, parseRelayUrl } from "@jarvis/wire";
import type { CardConnectResult, GithubSession, VerifiedCard } from "./collab-service.js";

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
/** Follower lists and cards are looked up again after this. */
export const LOOKUP_TTL_MS = DAY_MS;
/** Our card is re-signed after this even when nothing changed (readers allow 30 days). */
export const REPUBLISH_MS = 7 * DAY_MS;
/** A failed publish is not retried on its own before this. */
const RETRY_MS = 5 * 60_000;
/** GitHub checks in flight at once. */
export const LOOKUP_CONCURRENCY = 4;
/** A follow check's answer is kept this long (yes), or this long (no). */
const RELATED_YES_MS = DAY_MS;
const RELATED_NO_MS = HOUR_MS;
const RELATED_MAX = 1000;
/** Progress is pushed after this many checks (and at the end). */
const PUSH_EVERY = 8;

const SELF_GIST = "self:gist";
/** The login the switch was turned on for: another account signed in later is not discoverable. */
const ENABLED_FOR = "self:discoverable-for";
const peopleKey = (login: string): string => `people:${login.toLowerCase()}`;
const cardKey = (login: string): string => `card:${login.toLowerCase()}`;

export type DiscoveryState =
  /** The switch is off (no card published). */
  | "off"
  /** Signed out: nothing can be published. */
  | "signed-out"
  /** On, but the token cannot write gists: "Allow on GitHub". */
  | "needs-permission"
  /** The device flow for the gist scope is waiting for the owner. */
  | "authorizing"
  | "publishing"
  | "published"
  | "error";

export type DiscoveryError =
  | "no-relay"
  | "github"
  | "rate-limited"
  | "wrong-account"
  | "denied"
  | "expired"
  | "write-failed"
  /** The home relay is not wss:// (Tailscale, LAN): a card would point strangers' Jarvis at it. */
  | "insecure-relay"
  /** Switched off, but the token cannot delete the gist: Allow on GitHub to remove it. */
  | "remove-permission"
  /** The card is on another GitHub account (`cardLogin`): sign in as it to remove it. */
  | "other-account";

export type DiscoveryStatus = {
  /** collab.discoverable */
  on: boolean;
  state: DiscoveryState;
  /** authorizing: the code to enter on GitHub. Never sent to a phone (desktop-only channel). */
  userCode?: string;
  verificationUri?: string;
  /** published: the gist's page and when the card was signed. */
  gistUrl?: string;
  updatedAt?: number;
  error?: DiscoveryError;
  /** other-account: the account the card is still published on. */
  cardLogin?: string;
};

export type GithubPersonRow = {
  login: string;
  avatarUrl?: string;
  /** They follow the owner. */
  follower: boolean;
  /** The owner follows them. */
  following: boolean;
  /** A verified card was found ("yes"), none ("no"), or not checked yet ("unknown"). */
  jarvis: "yes" | "no" | "unknown";
  /** What they are to us already. `requested`: they sent us a request waiting in the Inbox. */
  contact?: ContactState;
};

export type GithubPeople = {
  state: "idle" | "loading" | "checking" | "ready" | "signed-out" | "error";
  people: GithubPersonRow[];
  followers: number;
  following: number;
  /** Checks done of `total` (the people not cached). */
  checked: number;
  total: number;
  /** The run stopped at GitHub's rate limit; it refills at this time. */
  rateLimitedUntil?: number;
  error?: "github" | "rate-limited";
};

export type DiscoveryEvent =
  | { type: "discovery"; status: DiscoveryStatus }
  | { type: "people"; people: GithubPeople };

export type GithubConnectResult =
  | CardConnectResult
  | { ok: false; reason: "not-on-jarvis" | "github-unreachable" | "rate-limited" };

export type DiscoveryDeps = {
  github: Pick<
    GithubClient,
    | "startDeviceFlow"
    | "pollForGrant"
    | "people"
    | "follows"
    | "findGist"
    | "gistFile"
    | "createGist"
    | "updateGist"
    | "deleteGist"
    | "signingKeysOf"
  >;
  store: CollabStore;
  session(): Promise<GithubSession | undefined>;
  adoptGrant(grant: GithubGrant): Promise<boolean>;
  key(): Promise<DeviceKey>;
  /** Our home relay's URL now, or undefined. */
  homeRelay(): string | undefined;
  /** collab.discoverable, read live. */
  enabled(): boolean;
  /** The signed-in login now (sync), or undefined. */
  selfLogin(): string | undefined;
  /** Writes collab.discoverable; false when the write failed. */
  setEnabled(on: boolean): Promise<boolean>;
  /** Sends the connect request (collab.connectFromCard). */
  connect(card: VerifiedCard): Promise<CardConnectResult>;
  now(): number;
  push(event: DiscoveryEvent): void;
  log?(line: string): void;
};

export type Discovery = {
  status(): DiscoveryStatus;
  /** The Settings switch. On without the gist scope: "needs-permission" until Allow. */
  setDiscoverable(on: boolean): Promise<DiscoveryStatus>;
  /** "Allow on GitHub": the device flow for the gist scope. Returns at once with the code. */
  allow(): Promise<DiscoveryStatus>;
  cancelAllow(): Promise<DiscoveryStatus>;
  /** Brings the gist in line with the switch, relay and key (start, sign-in, relay change).
   *  `force` re-signs even when nothing changed ("Update now"). */
  reconcile(force?: boolean): Promise<DiscoveryStatus>;
  /** Sign-out: deletes the gist with the session's token (best effort). */
  unpublish(session: GithubSession): Promise<void>;
  /** The followers/following snapshot; starts a lookup when there is none or it is old. */
  people(opts?: { refresh?: boolean }): Promise<GithubPeople>;
  /** Connect from the Add person list: the card is fetched and verified again first. */
  connect(login: string): Promise<GithubConnectResult>;
  /** Does `login` follow us, or do we follow them? (the receiving side's card rule) */
  related(login: string): Promise<boolean>;
  /** `related` from the cache and our cached lists only; undefined when unknown. */
  relatedCached(login: string): boolean | undefined;
  /** Contacts or requests changed: the list's row states follow. */
  contactsChanged(): void;
  /** The switch is on for the account signed in now (card requests are accepted only then). */
  active(): boolean;
};

type SelfGist = {
  id: string;
  url: string;
  login: string;
  fp: string;
  relay: string;
  updatedAt: number;
};
type CachedPeople = {
  followers: { login: string; avatarUrl?: string }[];
  following: { login: string; avatarUrl?: string }[];
};
type CachedCard = { card?: CardPayload };

function parseJson<T>(text: string | undefined): T | undefined {
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text) as T;
  } catch {
    return undefined;
  }
}

const hasGist = (s: GithubSession): boolean => s.scopes.includes(GIST_SCOPE);

/** A card's relay must be wss:// (strangers' Jarvis only dial wss:// for someone not yet a
 *  contact). Loopback is allowed: it reaches no one else (tests and a single machine). */
export function cardRelayOk(relay: string): boolean {
  try {
    const u = new URL(relay);
    if (u.protocol === "wss:") return true;
    return u.hostname === "127.0.0.1" || u.hostname === "localhost" || u.hostname === "[::1]";
  } catch {
    return false;
  }
}

export function createDiscovery(deps: DiscoveryDeps): Discovery {
  const { store, github } = deps;
  const log = deps.log ?? (() => undefined);

  // ---- publishing -----------------------------------------------------------------------------

  const enabledFor = (): string | undefined => store.githubData(ENABLED_FOR)?.value;
  /** On, and on for this account: the config switch alone does not follow an account change. */
  const isOn = (): boolean => {
    const self = deps.selfLogin();
    const forLogin = enabledFor();
    return (
      deps.enabled() &&
      self !== undefined &&
      forLogin !== undefined &&
      self.toLowerCase() === forLogin.toLowerCase()
    );
  };
  let status: DiscoveryStatus = { on: isOn(), state: isOn() ? "publishing" : "off" };
  let authorizing: { abort: AbortController; code: DeviceCode } | undefined;
  let failedAt = 0;
  let chain: Promise<unknown> = Promise.resolve();

  let pushed = "";
  const setStatus = (next: Omit<DiscoveryStatus, "on">): DiscoveryStatus => {
    status = { on: isOn(), ...next };
    // Status pushes arrive often (every rendezvous change reconciles): only a change is sent.
    const text = JSON.stringify(status);
    if (text !== pushed) {
      pushed = text;
      deps.push({ type: "discovery", status });
    }
    return status;
  };
  /** One publish/unpublish at a time, in order. */
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = chain.then(fn, fn);
    chain = run.catch(() => undefined);
    return run;
  };
  const selfGist = (): SelfGist | undefined =>
    parseJson<SelfGist>(store.githubData(SELF_GIST)?.value);

  const errorOf = (e: unknown): DiscoveryError =>
    e instanceof GithubError && e.kind === "rate-limited" ? "rate-limited" : "github";

  /**
   * Takes our card down. The record is dropped only when the gist is known to be gone: GitHub
   * answers 404 both for a deleted gist and for a token without the gist scope, so a 404 counts
   * only with that scope. A card on another account, or one this token may not delete, is kept
   * (and said so) for a later sign-in or grant to remove.
   */
  async function deleteOwn(
    session: GithubSession,
  ): Promise<"done" | "remove-permission" | "other-account"> {
    const own = selfGist();
    if (own === undefined) return "done";
    if (own.login.toLowerCase() !== session.login.toLowerCase()) return "other-account";
    if (!hasGist(session)) return "remove-permission";
    await github.deleteGist(session.token, own.id);
    store.deleteGithubData(SELF_GIST);
    return "done";
  }

  /** The switch is off: remove what is left, and say what stops it. */
  async function offNow(session: GithubSession | undefined): Promise<DiscoveryStatus> {
    const own = selfGist();
    if (own === undefined || session === undefined) return setStatus({ state: "off" });
    try {
      const r = await deleteOwn(session);
      if (r === "done") return setStatus({ state: "off" });
      if (r === "remove-permission")
        return setStatus({ state: "needs-permission", error: "remove-permission" });
      return setStatus({ state: "error", error: "other-account", cardLogin: own.login });
    } catch (e) {
      log(`discovery: could not delete the card gist (${errorOf(e)})`);
      return setStatus({ state: "error", error: errorOf(e) });
    }
  }

  async function reconcileNow(force: boolean): Promise<DiscoveryStatus> {
    const session = await deps.session();
    if (!isOn()) {
      if (authorizing !== undefined) return status;
      return offNow(session);
    }
    if (session === undefined) return setStatus({ state: "signed-out" });
    if (authorizing !== undefined) return status;
    if (!hasGist(session)) return setStatus({ state: "needs-permission" });
    const relay = parseRelayUrl(deps.homeRelay());
    if (relay === undefined) return setStatus({ state: "error", error: "no-relay" });
    if (!cardRelayOk(relay)) return setStatus({ state: "error", error: "insecure-relay" });
    const key = await deps.key();
    const own = selfGist();
    const now = deps.now();
    const same =
      own !== undefined &&
      own.login.toLowerCase() === session.login.toLowerCase() &&
      own.fp === key.fp &&
      own.relay === relay &&
      now - own.updatedAt < REPUBLISH_MS;
    if (same && !force) {
      return setStatus({ state: "published", gistUrl: own.url, updatedAt: own.updatedAt });
    }
    // A failed publish is retried by Update now at once, otherwise not before 5 minutes: every
    // status push reconciles, and GitHub must not be asked again on each.
    if (!force && status.state === "error" && now - failedAt < RETRY_MS) return status;
    if (status.state !== "published") setStatus({ state: "publishing" });
    try {
      const { text, payload } = signCard({ key, login: session.login, relay, now });
      const files = { [CARD_FILE]: text };
      let id = own?.login.toLowerCase() === session.login.toLowerCase() ? own.id : undefined;
      let url = own?.url ?? "";
      if (id !== undefined) {
        const r = await github.updateGist(session.token, id, files);
        if (r === "missing") id = undefined;
        else url = r.url || url;
      }
      if (id === undefined) {
        // A card gist left from an earlier install is reused, not duplicated.
        const found = await github.findGist(session.login, CARD_FILE, session.token);
        if (found !== undefined) {
          const r = await github.updateGist(session.token, found, files);
          if (r !== "missing") {
            id = found;
            url = r.url;
          }
        }
      }
      if (id === undefined) {
        const made = await github.createGist(session.token, {
          description: CARD_GIST_DESCRIPTION,
          files,
        });
        id = made.id;
        url = made.url;
      }
      const record: SelfGist = {
        id,
        url,
        login: session.login,
        fp: key.fp,
        relay,
        updatedAt: payload.updatedAt,
      };
      store.putGithubData({ key: SELF_GIST, value: JSON.stringify(record), at: now });
      // Switched off while GitHub answered: take it down again.
      if (!isOn()) return reconcileNow(false);
      return setStatus({ state: "published", gistUrl: url, updatedAt: payload.updatedAt });
    } catch (e) {
      log(`discovery: could not publish the card (${errorOf(e)})`);
      failedAt = deps.now();
      return setStatus({ state: "error", error: errorOf(e) });
    }
  }

  async function runGrant(mine: { abort: AbortController; code: DeviceCode }): Promise<void> {
    try {
      const grant = await github.pollForGrant(mine.code, mine.abort.signal);
      if (authorizing !== mine) return;
      authorizing = undefined;
      if (grant.scopes.length > 0 && !grant.scopes.includes(GIST_SCOPE)) {
        setStatus({ state: "needs-permission", error: "denied" });
        return;
      }
      if (!(await deps.adoptGrant(grant))) {
        setStatus({ state: "needs-permission", error: "wrong-account" });
        return;
      }
      await serial(() => reconcileNow(true));
    } catch (e) {
      if (authorizing !== mine) return;
      authorizing = undefined;
      const kind = e instanceof GithubError ? e.kind : "http";
      setStatus({
        state: "needs-permission",
        error: kind === "denied" ? "denied" : kind === "expired" ? "expired" : "github",
      });
    }
  }

  // ---- lookup ---------------------------------------------------------------------------------

  let snapshot: GithubPeople = {
    state: "idle",
    people: [],
    followers: 0,
    following: 0,
    checked: 0,
    total: 0,
  };
  let lookupRun: Promise<void> | undefined;
  let lookupGen = 0;
  /** Bumped by sign-out and sign-in as someone else: a run for an older owner stops. */
  let owner: string | undefined;

  const contactStates = (): Map<string, ContactState> => {
    const m = new Map<string, ContactState>();
    for (const c of store.contacts()) m.set(c.login.toLowerCase(), c.state);
    return m;
  };

  function rows(self: string): GithubPersonRow[] {
    const cached = parseJson<CachedPeople>(store.githubData(peopleKey(self))?.value);
    if (cached === undefined) return [];
    const states = contactStates();
    const byLogin = new Map<string, GithubPersonRow>();
    const add = (p: { login: string; avatarUrl?: string }, which: "follower" | "following") => {
      const id = p.login.toLowerCase();
      if (id === self.toLowerCase()) return;
      let row = byLogin.get(id);
      if (row === undefined) {
        const card = store.githubData(cardKey(id));
        const fresh = card !== undefined && deps.now() - card.at < LOOKUP_TTL_MS;
        const parsed = fresh ? parseJson<CachedCard>(card.value) : undefined;
        row = {
          login: p.login,
          ...(p.avatarUrl === undefined ? {} : { avatarUrl: p.avatarUrl }),
          follower: false,
          following: false,
          jarvis: parsed === undefined ? "unknown" : parsed.card ? "yes" : "no",
        };
        const st = states.get(id);
        if (st !== undefined) row.contact = st;
        byLogin.set(id, row);
      }
      row[which] = true;
    };
    for (const p of cached.followers) add(p, "follower");
    for (const p of cached.following) add(p, "following");
    return [...byLogin.values()];
  }

  const publish = (next: Partial<GithubPeople>): void => {
    snapshot = { ...snapshot, ...next };
    deps.push({ type: "people", people: snapshot });
  };

  async function checkOne(login: string, token: string, fresh = false): Promise<void> {
    const id = await github.findGist(login, CARD_FILE, token);
    let found: CachedCard = {};
    if (id !== undefined) {
      const file = await github.gistFile(id, CARD_FILE, token);
      if (file !== undefined && (file.owner ?? login).toLowerCase() === login.toLowerCase()) {
        const keys = await github.signingKeysOf(login, fresh ? { token, fresh: true } : { token });
        const r = verifyCard(file.content, login, keys, deps.now());
        if (r.ok) found = { card: r.card };
      }
    }
    store.putGithubData({ key: cardKey(login), value: JSON.stringify(found), at: deps.now() });
  }

  async function lookup(refresh: boolean): Promise<void> {
    const gen = ++lookupGen;
    const session = await deps.session();
    if (session === undefined) {
      publish({
        state: "signed-out",
        people: [],
        followers: 0,
        following: 0,
        checked: 0,
        total: 0,
      });
      return;
    }
    owner = session.login.toLowerCase();
    const self = session.login;
    const stale = (): boolean => gen !== lookupGen;
    const listRow = store.githubData(peopleKey(self));
    if (refresh || listRow === undefined || deps.now() - listRow.at >= LOOKUP_TTL_MS) {
      publish({ state: "loading" });
      try {
        const [followers, following] = await Promise.all([
          github.people(self, "followers", session.token),
          github.people(self, "following", session.token),
        ]);
        const value: CachedPeople = { followers, following };
        store.putGithubData({ key: peopleKey(self), value: JSON.stringify(value), at: deps.now() });
      } catch (e) {
        if (stale()) return;
        const limited = e instanceof GithubError && e.kind === "rate-limited";
        // Old lists beat none.
        const have = rows(self);
        const cachedLists = parseJson<CachedPeople>(listRow?.value);
        publish({
          state: have.length > 0 ? "ready" : "error",
          people: have,
          followers: cachedLists?.followers.length ?? 0,
          following: cachedLists?.following.length ?? 0,
          error: limited ? "rate-limited" : "github",
          ...(limited && e.resetAt !== undefined ? { rateLimitedUntil: e.resetAt } : {}),
        });
        return;
      }
    }
    if (stale()) return;
    const lists = parseJson<CachedPeople>(store.githubData(peopleKey(self))?.value) ?? {
      followers: [],
      following: [],
    };
    const counts = { followers: lists.followers.length, following: lists.following.length };
    const todo = rows(self)
      .filter((r) => refresh || r.jarvis === "unknown")
      .map((r) => r.login);
    snapshot = { ...snapshot };
    delete snapshot.rateLimitedUntil;
    delete snapshot.error;
    publish({
      state: todo.length > 0 ? "checking" : "ready",
      people: rows(self),
      ...counts,
      checked: 0,
      total: todo.length,
    });
    if (todo.length === 0) return;
    let next = 0;
    let checked = 0;
    let limited: GithubError | undefined;
    const worker = async (): Promise<void> => {
      while (!stale() && limited === undefined && next < todo.length) {
        const login = todo[next++] as string;
        try {
          await checkOne(login, session.token);
        } catch (e) {
          if (e instanceof GithubError && e.kind === "rate-limited") limited = e;
          else if (
            e instanceof GithubError &&
            e.kind === "unreachable" &&
            /HTTP (403|429)/.test(e.message)
          ) {
            // signingKeysOf reports a spent quota as unreachable.
            limited = new GithubError("rate-limited", e.message);
          }
          // Anything else leaves this person "unknown" (not cached): the next run tries again.
        }
        checked++;
        if (!stale() && checked % PUSH_EVERY === 0) {
          publish({ people: rows(self), checked });
        }
      }
    };
    await Promise.all(Array.from({ length: LOOKUP_CONCURRENCY }, () => worker()));
    if (stale()) return;
    publish({
      state: "ready",
      people: rows(self),
      checked,
      ...(limited === undefined
        ? {}
        : {
            error: "rate-limited" as const,
            ...(limited.resetAt === undefined ? {} : { rateLimitedUntil: limited.resetAt }),
          }),
    });
  }

  // ---- the receiving side's rule --------------------------------------------------------------

  const relatedCache = new Map<string, { yes: boolean; until: number }>();
  let lastSelf: string | undefined;
  function relatedCached(login: string): boolean | undefined {
    const id = login.toLowerCase();
    const now = deps.now();
    const hit = relatedCache.get(id);
    if (hit !== undefined && hit.until > now) return hit.yes;
    if (lastSelf === undefined) return undefined;
    const lists = store.githubData(peopleKey(lastSelf));
    if (lists === undefined || now - lists.at >= LOOKUP_TTL_MS) return undefined;
    const p = parseJson<CachedPeople>(lists.value);
    if (p?.followers.some((x) => x.login.toLowerCase() === id)) return true;
    if (p?.following.some((x) => x.login.toLowerCase() === id)) return true;
    return undefined;
  }
  async function related(login: string): Promise<boolean> {
    const session = await deps.session();
    if (session === undefined) return false;
    lastSelf = session.login;
    const id = login.toLowerCase();
    const now = deps.now();
    const hit = relatedCache.get(id);
    if (hit !== undefined && hit.until > now) return hit.yes;
    // Our own cached lists answer "yes" without a call (a "no" there may be past the 500 cap).
    const lists = store.githubData(peopleKey(session.login));
    if (lists !== undefined && now - lists.at < LOOKUP_TTL_MS) {
      const p = parseJson<CachedPeople>(lists.value);
      if (p?.followers.some((x) => x.login.toLowerCase() === id)) return true;
      if (p?.following.some((x) => x.login.toLowerCase() === id)) return true;
    }
    let yes: boolean;
    try {
      yes =
        (await github.follows(login, session.login, session.token)) ||
        (await github.follows(session.login, login, session.token));
    } catch {
      return false;
    }
    relatedCache.delete(id);
    relatedCache.set(id, { yes, until: now + (yes ? RELATED_YES_MS : RELATED_NO_MS) });
    if (relatedCache.size > RELATED_MAX)
      relatedCache.delete(relatedCache.keys().next().value as string);
    return yes;
  }

  return {
    status: () => ({ ...status, on: isOn() }),

    async setDiscoverable(on) {
      if (on) {
        const session = await deps.session();
        if (session === undefined) return setStatus({ state: "signed-out" });
        // Recorded first: the switch is this account's, not whoever signs in next.
        store.putGithubData({ key: ENABLED_FOR, value: session.login, at: deps.now() });
      }
      if (on !== deps.enabled() && !(await deps.setEnabled(on))) {
        return setStatus({ state: status.state, error: "write-failed" });
      }
      if (!on) {
        store.deleteGithubData(ENABLED_FOR);
        if (authorizing !== undefined) {
          authorizing.abort.abort();
          authorizing = undefined;
        }
      }
      return serial(() => reconcileNow(false));
    },

    async allow() {
      // On, or off with a card still to remove (the token could not delete it).
      if (!isOn() && selfGist() === undefined) return setStatus({ state: "off" });
      if (authorizing !== undefined) return status;
      const session = await deps.session();
      if (session === undefined) return setStatus({ state: "signed-out" });
      let code: DeviceCode;
      try {
        code = await github.startDeviceFlow(`${SIGN_IN_SCOPE} ${GIST_SCOPE}`);
      } catch {
        return setStatus({ state: "needs-permission", error: "github" });
      }
      const mine = { abort: new AbortController(), code };
      authorizing = mine;
      const out = setStatus({
        state: "authorizing",
        userCode: code.userCode,
        verificationUri: code.verificationUri,
      });
      void runGrant(mine);
      return out;
    },

    async cancelAllow() {
      const mine = authorizing;
      authorizing = undefined;
      mine?.abort.abort();
      return serial(() => reconcileNow(false));
    },

    reconcile: (force = false) => serial(() => reconcileNow(force)),

    async unpublish(session) {
      authorizing?.abort.abort();
      authorizing = undefined;
      await serial(async () => {
        try {
          const r = await deleteOwn(session);
          if (r !== "done") log(`discovery: card gist kept on sign-out (${r})`);
        } catch (e) {
          log(`discovery: could not delete the card gist on sign-out (${errorOf(e)})`);
          // Kept: the next sign-in as this account deletes it (the switch is off then).
        }
      });
      // Signing out turns the switch off: the next account must choose for itself.
      store.deleteGithubData(ENABLED_FOR);
      if (deps.enabled() && !(await deps.setEnabled(false).catch(() => false))) {
        log("discovery: could not turn the switch off on sign-out");
      }
      // Someone else may sign in next: their lists are not ours.
      store.deleteGithubData("people:");
      store.deleteGithubData("card:");
      lookupGen++;
      owner = undefined;
      relatedCache.clear();
      lastSelf = undefined;
      snapshot = { state: "idle", people: [], followers: 0, following: 0, checked: 0, total: 0 };
      setStatus({ state: "off" });
    },

    async people(opts = {}) {
      const session = await deps.session();
      if (session === undefined) {
        return {
          state: "signed-out",
          people: [],
          followers: 0,
          following: 0,
          checked: 0,
          total: 0,
        };
      }
      if (owner !== undefined && owner !== session.login.toLowerCase()) {
        snapshot = { state: "idle", people: [], followers: 0, following: 0, checked: 0, total: 0 };
      }
      const listRow = store.githubData(peopleKey(session.login));
      const old = listRow === undefined || deps.now() - listRow.at >= LOOKUP_TTL_MS;
      const running = lookupRun !== undefined;
      // A run that stopped (rate limit, a failed check) resumes once the limit has refilled.
      const resume =
        snapshot.state === "ready" &&
        snapshot.people.some((p) => p.jarvis === "unknown") &&
        (snapshot.rateLimitedUntil === undefined || snapshot.rateLimitedUntil <= deps.now());
      if (!running && (opts.refresh || old || snapshot.state === "idle" || resume)) {
        const run: Promise<void> = lookup(opts.refresh === true)
          .catch((e: unknown) => {
            log(`discovery: lookup failed (${e instanceof Error ? e.message : "error"})`);
            publish({ state: "error", error: "github" });
          })
          .finally(() => {
            if (lookupRun === run) lookupRun = undefined;
          });
        lookupRun = run;
      }
      // Give a cached list at once; progress arrives on the push channel.
      if (snapshot.state === "idle" || snapshot.state === "loading") {
        const have = rows(session.login);
        if (have.length > 0) snapshot = { ...snapshot, people: have };
      }
      return snapshot;
    },

    async connect(login) {
      const session = await deps.session();
      if (session === undefined) return { ok: false, reason: "signed-out" };
      // Re-verify: the list the owner saw is not trusted (a day old, or changed since).
      try {
        await checkOne(login, session.token, true);
      } catch (e) {
        return {
          ok: false,
          reason:
            e instanceof GithubError && e.kind === "rate-limited"
              ? "rate-limited"
              : "github-unreachable",
        };
      }
      const cached = parseJson<CachedCard>(store.githubData(cardKey(login))?.value);
      const card = cached?.card;
      if (card === undefined) {
        publish({ people: rows(session.login) });
        return { ok: false, reason: "not-on-jarvis" };
      }
      const r = await deps.connect({
        login: card.login,
        fp: card.fp,
        mbox: card.mbox,
        relay: card.relay,
      });
      publish({ people: rows(session.login) });
      return r;
    },

    related,
    relatedCached,
    active: isOn,

    contactsChanged() {
      if (owner === undefined || snapshot.people.length === 0) return;
      publish({ people: rows(owner) });
    },
  };
}
