// Chromium switches main.ts sets before the app is ready. Host-side (no core import), so main.ts
// keeps reaching the core only through CoreClient (main-core-seam.test.ts).

/** A `disable-features` value with `feature` added and everything already there kept. */
export function mergeDisableFeatures(existing: string | undefined, feature: string): string {
  const parts = (existing ?? "")
    .split(",")
    .map((p) => p.trim())
    .filter((p) => p !== "");
  if (!parts.includes(feature)) parts.push(feature);
  return parts.join(",");
}

/** Chromium hides host candidates behind mDNS names, which do not resolve over a tailnet
 *  (Tailscale mode calls need the real host candidates). */
export const WEBRTC_MDNS_FEATURE = "WebRtcHideLocalIpsWithMdns";
