// Pure decision logic for the connection banner (Task 5, behaviour rule 5):
// which message key to show, and whether the one-tap "Pair again" button
// shows alongside it. Pulled out of `ConnectionBanner.tsx` so it is unit
// testable without a React Native renderer — the `.tsx` stays layout.

import { CLOSE } from "@jarvis/wire";
import type { ConnectionView } from "./connection-store";
import type { MessageKey } from "./i18n";

export type BannerModel = { key: MessageKey; pairAgain: boolean };

/**
 * `undefined` means the banner renders nothing — the same "open and not
 * stale" case `ConnectionBanner.tsx` always had. `pairAgain` is true for
 * the latched pin-mismatch warning (rulings.md 2) and for refused
 * credentials: the states where re-pairing from a tap, rather than a trip to
 * Settings, makes sense — every other state either resolves on its own
 * (reconnecting, stale) or already offers its own way forward (offline's
 * retry tap, a revocation's automatic route to /pair).
 *
 * `revoked`: this tree came from a revocation that left no machine
 * (revoked-signal.ts). Its null scope's client is idle, with nothing to say, and
 * the user at /pair must still be told why.
 */
export function bannerModel(
  view: ConnectionView,
  revoked = false,
  thisPhone = false,
  linuxWait?: MessageKey,
): BannerModel | undefined {
  const model = connectionModel(view);
  if (thisPhone && linuxWait !== undefined && waiting(model)) {
    return { key: linuxWait, pairAgain: false };
  }
  // Their own words speak of a computer and a code to scan.
  if (thisPhone && model?.pairAgain === true) {
    return { key: "thisPhone.banner.pairAgain", pairAgain: true };
  }
  if (model === undefined && revoked) return { key: "conn.removed", pairAgain: false };
  return model;
}

function waiting(model: BannerModel | undefined): boolean {
  return model?.key === "conn.connecting" || model?.key === "conn.reconnecting";
}

function connectionModel(view: ConnectionView): BannerModel | undefined {
  if (view.pinMismatch) {
    return { key: "conn.pinMismatch", pairAgain: true };
  }
  switch (view.state) {
    case "idle":
      return undefined;
    case "connecting":
    case "authenticating":
      return { key: "conn.connecting", pairAgain: false };
    case "reconnecting":
      return { key: "conn.reconnecting", pairAgain: false };
    case "closed":
      return { key: "conn.offline", pairAgain: false };
    case "unpaired":
      if (view.closeCode === CLOSE.unauthorized) return { key: "conn.refused", pairAgain: true };
      return {
        key: view.closeCode === CLOSE.revoked ? "conn.removed" : "conn.unpaired",
        pairAgain: false,
      };
    case "incompatible":
      return { key: "conn.incompatible", pairAgain: false };
    // The unlock screen covers the whole app while locked: nothing to add.
    case "locked":
      return undefined;
    case "open":
      return view.stale ? { key: "conn.stale", pairAgain: false } : undefined;
  }
}

/** What the banner's "Pair again" forgets the old pairing as. */
export function pairAgainCause(view: ConnectionView): "pair-again" | "refused" {
  return view.state === "unpaired" && view.closeCode === CLOSE.unauthorized
    ? "refused"
    : "pair-again";
}
