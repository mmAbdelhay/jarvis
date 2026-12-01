import { describe, expect, it } from "vitest";
import { WEBRTC_MDNS_FEATURE, mergeDisableFeatures } from "./chromium-features.js";

describe("mergeDisableFeatures", () => {
  it("sets it when empty, keeps existing values, never duplicates", () => {
    expect(mergeDisableFeatures(undefined, "X")).toBe("X");
    expect(mergeDisableFeatures("", "X")).toBe("X");
    expect(mergeDisableFeatures("A,B", "X")).toBe("A,B,X");
    expect(mergeDisableFeatures("A, X ,B", "X")).toBe("A,X,B");
  });

  it("names the mDNS host-candidate feature Tailscale calls need off", () => {
    expect(WEBRTC_MDNS_FEATURE).toBe("WebRtcHideLocalIpsWithMdns");
  });
});
