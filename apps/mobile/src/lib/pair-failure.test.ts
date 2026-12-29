import { describe, expect, it } from "vitest";
import { t } from "./i18n";
import { addressKind, unreachableKey } from "./pair-failure";

describe("addressKind", () => {
  it.each([
    [{ host: "100.64.0.1" }, "tailscale"],
    [{ host: "100.127.255.254" }, "tailscale"],
    [{ host: "100.63.0.1" }, "local"],
    [{ host: "100.128.0.1" }, "local"],
    [{ host: "fd7a:115c:a1e0::1" }, "tailscale"],
    [{ host: "fd00::1" }, "local"],
    [{ host: "192.168.1.20", name: "mac.tail1234.ts.net" }, "tailscale"],
    [{ host: "192.168.1.20" }, "local"],
    [{ host: "127.0.0.1" }, "this-device"],
    [{ host: "::1" }, "this-device"],
  ] as const)("%j is %s", (target, kind) => {
    expect(addressKind(target)).toBe(kind);
  });
});

describe("unreachableKey", () => {
  it("sends a Tailscale address to the Tailscale app, on every platform", () => {
    for (const platform of ["ios", "android"] as const) {
      const key = unreachableKey({ host: "100.64.0.1" }, platform);
      expect(t("en", key)).toContain("Open the Tailscale app on this device");
    }
  });

  it("names the local network permission only where there is one", () => {
    const target = { host: "192.168.1.20" };
    expect(t("en", unreachableKey(target, "ios"))).toContain("Local Network");
    expect(t("en", unreachableKey(target, "android"))).not.toContain("Local Network");
  });

  it("says a computer listening only to itself cannot be reached", () => {
    const key = unreachableKey({ host: "127.0.0.1" }, "android");
    expect(t("en", key)).toContain("Reachable on");
  });
});
