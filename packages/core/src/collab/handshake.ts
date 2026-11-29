import { normalizeLogin } from "./contacts.js";
import type { ContactState } from "./types.js";

export type IssuedInvite = { nonce: string; exp: number; consumedAt?: number };

export type IncomingRequestResult =
  | "card"
  | "auto-accept"
  | "drop"
  | "reject-replay"
  | "reject-expired";

/** First match wins. `issued` undefined means we never issued that invite. */
export function decideIncomingRequest(input: {
  issued?: IssuedInvite;
  now: number;
  existing?: ContactState;
  requesterLogin: string;
  ownLogin: string;
}): IncomingRequestResult {
  const { issued, now, existing, requesterLogin, ownLogin } = input;
  if (existing === "blocked") return "drop";
  if (normalizeLogin(requesterLogin) === normalizeLogin(ownLogin)) return "drop";
  if (existing === "active") return "auto-accept";
  if (existing === "pending-outgoing") return "auto-accept";
  if (issued === undefined || issued.consumedAt !== undefined) return "reject-replay";
  if (now >= issued.exp) return "reject-expired";
  return "card";
}
