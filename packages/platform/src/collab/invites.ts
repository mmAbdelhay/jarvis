import { normalizeLogin } from "@jarvis/core";
import {
  encodeInvitePayload,
  formatInviteUri,
  inviteSigningInput,
  parseInviteUri,
  parseRelayUrl,
} from "@jarvis/wire";
import { type DeviceKey, sshFingerprint, sshMailbox, verifySsh } from "./device-key.js";
import type { GithubClient } from "./github.js";
import type { CollabStore } from "./store.js";

const DAY_MS = 86_400_000;
const DEFAULT_TTL_MS = 7 * DAY_MS;
const MAX_TTL_MS = 30 * DAY_MS;

export type InvitePreview =
  | {
      ok: true;
      login: string;
      displayLogin: string;
      name?: string;
      fp: string;
      mbox: string;
      relay?: string;
      nonce: string;
      exp: number;
    }
  | {
      ok: false;
      reason:
        | "malformed"
        | "expired"
        | "too-long"
        | "self"
        | "already-contact"
        | "blocked"
        | "unknown-key"
        | "bad-signature"
        | "github-unreachable";
    };

export type InviteService = {
  issue(ttlMs?: number): string;
  /** `fresh` skips the key cache (still refreshes it): used by Check and Accept. */
  preview(raw: string, opts?: { fresh?: boolean }): Promise<InvitePreview>;
};

export function createInviteService(deps: {
  key: DeviceKey;
  store: CollabStore;
  github: Pick<GithubClient, "signingKeysOf">;
  self(): { login: string; name?: string } | undefined;
  /** Our home relay's URL for new invites; absent or invalid: the invite carries none. */
  homeRelayUrl?(): string | undefined;
  now(): number;
  randomNonce(): string;
}): InviteService {
  const fail = (reason: Extract<InvitePreview, { ok: false }>["reason"]): InvitePreview => ({
    ok: false,
    reason,
  });

  return {
    issue(ttlMs = DEFAULT_TTL_MS) {
      const self = deps.self();
      if (!self) throw new Error("Sign in to GitHub before creating an invite");
      if (!(ttlMs > 0) || ttlMs > MAX_TTL_MS)
        throw new Error("Invite lifetime must be at most 30 days");
      const now = deps.now();
      const nonce = deps.randomNonce();
      const exp = now + ttlMs;
      const relay = parseRelayUrl(deps.homeRelayUrl?.());
      const payloadB64 = encodeInvitePayload({
        v: 1,
        login: self.login,
        ...(self.name ? { name: self.name } : {}),
        fp: deps.key.fp,
        mbox: deps.key.mbox,
        ...(relay === undefined ? {} : { relay }),
        nonce,
        exp,
      });
      const sig = deps.key.sign(inviteSigningInput(payloadB64));
      const uri = formatInviteUri(payloadB64, sig);
      if (!parseInviteUri(uri)) throw new Error("Could not build a valid invite for this account");
      deps.store.recordIssuedInvite({ nonce, exp, createdAt: now });
      return uri;
    },

    async preview(raw, opts) {
      const signed = parseInviteUri(raw);
      if (!signed) return fail("malformed");
      const { payload } = signed;
      const now = deps.now();
      if (payload.exp <= now) return fail("expired");
      if (payload.exp - now > MAX_TTL_MS) return fail("too-long");
      const login = normalizeLogin(payload.login);
      const self = deps.self();
      if (self && normalizeLogin(self.login) === login) return fail("self");
      const existing = deps.store.contact(login);
      // A pending-incoming contact already asked us: their invite is how we approve.
      if (existing && existing.state !== "pending-incoming")
        return fail(existing.state === "blocked" ? "blocked" : "already-contact");

      let keys: string[];
      try {
        keys = await deps.github.signingKeysOf(
          payload.login,
          opts?.fresh ? { fresh: true } : undefined,
        );
      } catch {
        return fail("github-unreachable");
      }
      const candidates = keys.filter((k) => {
        try {
          return sshFingerprint(k) === payload.fp;
        } catch {
          return false;
        }
      });
      if (candidates.length === 0) return fail("unknown-key");
      // Verify over the received payload string, never a re-encoding of it.
      const signingInput = inviteSigningInput(signed.payloadB64);
      if (
        !candidates.some(
          (k) => sshMailbox(k) === payload.mbox && verifySsh(k, signingInput, signed.sig),
        )
      )
        return fail("bad-signature");
      return {
        ok: true,
        login,
        displayLogin: payload.login,
        ...(payload.name ? { name: payload.name } : {}),
        fp: payload.fp,
        mbox: payload.mbox,
        ...(payload.relay === undefined ? {} : { relay: payload.relay }),
        nonce: payload.nonce,
        exp: payload.exp,
      };
    },
  };
}
