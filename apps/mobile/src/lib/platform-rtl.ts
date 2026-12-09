// Whether the screens' own layout direction is right-to-left. On the phone the root view carries
// the direction (the live language switch, app/_layout.tsx), so it follows the language at once.
// The browser build never did (react-native-web ignores forceRTL and the root view takes no
// direction there), so it stays left-to-right as before.
import { Platform } from "react-native";
import { type Language, isRtl } from "./i18n";

export function platformRtl(language: Language, os: string = Platform.OS): boolean {
  return os !== "web" && isRtl(language);
}

/** The root view's direction style: set on native only. */
export function rootDirection(
  language: Language,
  os: string = Platform.OS,
): "rtl" | "ltr" | undefined {
  return os === "web" ? undefined : isRtl(language) ? "rtl" : "ltr";
}
