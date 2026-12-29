// What a pairing that never reached the computer tells the user to do. The
// address in the code decides it: each kind of address fails for its own reason.

import type { MessageKey } from "./i18n";

export type PairTarget = { host: string; name?: string };

export type AddressKind = "tailscale" | "this-device" | "local";

/** Tailscale gives machines 100.64.0.0/10 and fd7a:115c:a1e0::/48. */
export function addressKind(target: PairTarget): AddressKind {
  if (target.name?.toLowerCase().endsWith(".ts.net")) return "tailscale";
  const host = target.host.toLowerCase();
  if (host.startsWith("fd7a:115c:a1e0:")) return "tailscale";
  if (host === "::1" || host.startsWith("127.")) return "this-device";
  const [first, second] = host.split(".").map(Number);
  if (first === 100 && second !== undefined && second >= 64 && second <= 127) return "tailscale";
  return "local";
}

export function unreachableKey(target: PairTarget, os: string): MessageKey {
  switch (addressKind(target)) {
    case "tailscale":
      return "pair.unreachable.tailscale";
    case "this-device":
      return "pair.unreachable.thisDevice";
    case "local":
      // Only iOS asks before an app may use the local network, and a refusal
      // looks the same as a computer that is off.
      return os === "ios" ? "pair.unreachable.localIos" : "pair.unreachable.local";
  }
}
