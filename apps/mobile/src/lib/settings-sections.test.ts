import { describe, expect, it } from "vitest";
import {
  sectionScope,
  SETTINGS_SCOPES,
  settingsScopes,
  settingsSections,
  modeHelp,
  modeLine,
  notificationRows,
  isSamsung,
  settingsWideLayout,
} from "./settings-sections";

const nativeSections = [
  { id: "general", labelKey: "settings.section.general" },
  { id: "voice", labelKey: "settings.speakReplies" },
  { id: "notifications", labelKey: "settings.notifications" },
  { id: "paired-computer", labelKey: "settings.pairedLaptop" },
  { id: "laptop", labelKey: "laptopSettings.title" },
  { id: "connection", labelKey: "settings.connection" },
  { id: "security", labelKey: "settings.security" },
  { id: "updates", labelKey: "updates.title" },
  { id: "remote-access", labelKey: "settings.section.remoteAccess" },
] as const;

const webSections = [
  ...nativeSections.slice(0, 2),
  ...nativeSections.slice(3, -1),
  { id: "keep-signed-in", labelKey: "auth.keepSignedIn" },
  { id: "passkeys", labelKey: "settings.section.addPasskey" },
  nativeSections.at(-1),
] as const;

describe("settingsSections", () => {
  it("keeps native settings in their screen order", () => {
    expect(settingsSections("native")).toEqual(nativeSections);
  });

  it("adds browser-only account sections in their screen order on web", () => {
    expect(settingsSections("web")).toEqual(webSections);
  });

  it("includes Add a passkey only on web", () => {
    expect(settingsSections("web").map(({ id }) => id)).toContain("passkeys");
    expect(settingsSections("native").map(({ id }) => id)).not.toContain("passkeys");
  });

  it("drops Add a passkey on web when the browser has no WebAuthn, so the rail matches the page", () => {
    const ids = settingsSections("web", { passkeysSupported: false }).map(({ id }) => id);
    expect(ids).not.toContain("passkeys");
    expect(ids).toContain("keep-signed-in");
  });

  it.each(["native", "web"] as const)("uses unique anchor ids on %s", (platform) => {
    const ids = settingsSections(platform).map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("settingsWideLayout", () => {
  it.each([
    { environment: "Arabic native forced RTL", language: "ar", platformRtl: true, side: "right" },
    { environment: "Arabic web", language: "ar", platformRtl: false, side: "right" },
    { environment: "English native", language: "en", platformRtl: false, side: "left" },
    { environment: "English web", language: "en", platformRtl: false, side: "left" },
  ] as const)(
    "puts the section rail on reading-start for $environment",
    ({ language, platformRtl, side }) => {
      expect(settingsWideLayout({ language, platformRtl }).railSide).toBe(side);
    },
  );
});

describe("settingsScopes", () => {
  it("places every section in exactly one scope", () => {
    for (const platform of ["web", "native"] as const) {
      const all = settingsSections(platform);
      const scopes = settingsScopes(all);
      const ids = SETTINGS_SCOPES.flatMap((scope) => scopes[scope].map(({ id }) => id));
      expect([...ids].sort()).toEqual(all.map(({ id }) => id).sort());
    }
  });

  it("puts only the laptop section under The laptop", () => {
    const scopes = settingsScopes(settingsSections("web"));
    expect(scopes.laptop.map(({ id }) => id)).toEqual(["laptop"]);
    expect(scopes.browser.map(({ id }) => id)).toEqual([
      "general",
      "voice",
      "paired-computer",
      "connection",
      "security",
      "updates",
      "keep-signed-in",
      "passkeys",
      "remote-access",
    ]);
  });

  it("opens on This browser", () => {
    expect(SETTINGS_SCOPES[0]).toBe("browser");
    expect(sectionScope("security")).toBe("browser");
  });
});

describe("modeLine", () => {
  const base = { phase: "on", laptopEnabled: undefined, registered: false } as const;
  const names = new Map([["m0", "Work Mac"]]);
  it("says where push comes from, in both languages", () => {
    const push = {
      ...base,
      connected: false,
      via: "firebase",
      firebase: { mode: "push", projectId: "jarvis-5f4f5" },
    } as const;
    expect(modeLine(push, names, "en")).toBe("Push via your laptop's Firebase");
    expect(modeLine(push, names, "ar")).toBe("إشعارات عبر Firebase الخاص بالكمبيوتر");
    expect(modeHelp(push, "en")).toBe(
      "Works when the app is closed. A force-stopped app gets nothing until you open it.",
    );
    expect(modeHelp(push, "ar")).toMatch(/\S/);
  });
  it("names the laptop that owns push, else plain connected mode", () => {
    const elsewhere = {
      ...base,
      connected: true,
      firebase: { mode: "elsewhere", owner: "m0" },
    } as never;
    expect(modeLine(elsewhere, names, "en")).toBe("Connected mode · push comes from Work Mac");
    expect(modeLine(elsewhere, names, "ar")).toBe("وضع الاتصال · الإشعارات تأتي من Work Mac");
    expect(modeLine({ ...base, connected: true }, names, "en")).toBe("Connected mode");
    expect(modeLine({ ...base, connected: true }, names, "ar")).toBe("وضع الاتصال");
    expect(modeHelp({ ...base, connected: true }, "en")).toBeUndefined();
  });
});

describe("notificationRows", () => {
  const base = {
    platform: "android",
    moduleAvailable: true,
    ignoring: false,
    manufacturer: "Google",
  };
  it("battery row shows until exempt", () => {
    expect(notificationRows(base)).toEqual(["battery"]);
    expect(notificationRows({ ...base, ignoring: true })).toEqual([]);
  });
  it("Samsung row only on a Samsung phone, in either battery state", () => {
    expect(notificationRows({ ...base, manufacturer: "samsung" })).toEqual(["battery", "samsung"]);
    expect(notificationRows({ ...base, ignoring: true, manufacturer: "SAMSUNG" })).toEqual([
      "samsung",
    ]);
    expect(isSamsung(undefined)).toBe(false);
  });
  it("nothing off Android or without the module", () => {
    expect(notificationRows({ ...base, platform: "ios" })).toEqual([]);
    expect(notificationRows({ ...base, platform: "web" })).toEqual([]);
    expect(notificationRows({ ...base, moduleAvailable: false, manufacturer: "samsung" })).toEqual(
      [],
    );
  });
});
