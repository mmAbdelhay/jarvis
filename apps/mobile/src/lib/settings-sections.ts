import type { ClientPlatform } from "./client-platform";
import { type Language, type MessageKey, t } from "./i18n";
import type { PushView } from "./push-registration";
import { firstChildSide, splitLayout, type SplitLayout } from "./session-nav";

export type SettingsSection = {
  id: string;
  labelKey: MessageKey;
};

const NATIVE_SECTIONS = [
  { id: "general", labelKey: "settings.section.general" },
  { id: "voice", labelKey: "settings.speakReplies" },
  { id: "notifications", labelKey: "settings.notifications" },
  { id: "paired-computer", labelKey: "settings.pairedLaptop" },
  { id: "laptop", labelKey: "laptopSettings.title" },
  { id: "connection", labelKey: "settings.connection" },
  { id: "security", labelKey: "settings.security" },
  { id: "updates", labelKey: "updates.title" },
] as const satisfies readonly SettingsSection[];

const WEB_SECTIONS = [
  ...NATIVE_SECTIONS.slice(0, 2),
  ...NATIVE_SECTIONS.slice(3),
  { id: "keep-signed-in", labelKey: "auth.keepSignedIn" },
  { id: "passkeys", labelKey: "settings.section.addPasskey" },
] as const satisfies readonly SettingsSection[];

const REMOTE_ACCESS = {
  id: "remote-access",
  labelKey: "settings.section.remoteAccess",
} as const satisfies SettingsSection;

/** The sections the screen renders, in order. `passkeysSupported` mirrors
 *  the screen's own `passkeys.isSupported()` gate, so a browser without
 *  WebAuthn gets no rail link to a section that isn't there. */
export function settingsSections(
  platform: ClientPlatform,
  options: { passkeysSupported: boolean } = { passkeysSupported: true },
): SettingsSection[] {
  const sections: SettingsSection[] = platform === "web" ? [...WEB_SECTIONS] : [...NATIVE_SECTIONS];
  return [
    ...sections.filter((section) => options.passkeysSupported || section.id !== "passkeys"),
    REMOTE_ACCESS,
  ];
}

export function settingsWideLayout(input: {
  language: Language;
  platformRtl: boolean;
}): SplitLayout & { railSide: "left" | "right" } {
  const layout = splitLayout(input);
  return { ...layout, railSide: firstChildSide(layout.direction) };
}

export type SettingsScope = "browser" | "laptop";

export const SETTINGS_SCOPES: readonly SettingsScope[] = ["browser", "laptop"];

/** The wide layout splits the sections in two: the laptop's own
 *  configuration, and everything about this browser (or app) itself. */
export function sectionScope(id: string): SettingsScope {
  return id === "laptop" ? "laptop" : "browser";
}

/** The sections of one scope, in screen order. */
export function settingsScopes(
  sections: readonly SettingsSection[],
): Record<SettingsScope, SettingsSection[]> {
  return {
    browser: sections.filter((section) => sectionScope(section.id) === "browser"),
    laptop: sections.filter((section) => sectionScope(section.id) === "laptop"),
  };
}

/** The one line under the Notifications switch saying how notifications reach a closed app. */
export function modeLine(
  view: PushView,
  names: ReadonlyMap<string, string>,
  language: Language,
): string {
  if (view.via === "firebase") return t(language, "settings.mode.push");
  if (view.firebase?.mode === "elsewhere") {
    const name = names.get(view.firebase.owner) ?? t(language, "settings.mode.otherLaptop");
    return t(language, "settings.mode.elsewhere").replace("{name}", name);
  }
  return t(language, "settings.mode.connected");
}

/** Extra help under the mode line; only Firebase push has any. */
export function modeHelp(view: PushView, language: Language): string | undefined {
  return view.via === "firebase" ? t(language, "settings.mode.pushHelp") : undefined;
}

/** True for a Samsung device (`Platform.constants.Manufacturer`; case differs between builds). */
export function isSamsung(manufacturer: unknown): boolean {
  return typeof manufacturer === "string" && manufacturer.toLowerCase() === "samsung";
}

/** Which battery rows Settings → Notifications shows under the switch, Android only and only
 *  with the native module: "battery" until Jarvis is exempt, "samsung" on a Samsung phone. */
export function notificationRows(view: {
  platform: string;
  moduleAvailable: boolean;
  ignoring: boolean;
  manufacturer: unknown;
}): string[] {
  if (view.platform !== "android" || !view.moduleAvailable) return [];
  const rows: string[] = [];
  if (!view.ignoring) rows.push("battery");
  if (isSamsung(view.manufacturer)) rows.push("samsung");
  return rows;
}
