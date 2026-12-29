// The first-launch welcome (design/collab/beta2/welcome-wizard.html, phone counterpart): which
// route the launch takes, the three steps, what back and the primary button do. Pure; the screen
// (app/welcome.tsx) only draws it.
import type { Language } from "./i18n";

export type LaunchRoute = "/welcome" | "/pair" | "/dashboard";

/** No machine stored and the welcome not seen: the welcome, then pairing. A stored machine goes
 *  straight to the Dashboard. The browser build has no welcome. */
export function launchRoute(input: {
  machineStored: boolean;
  welcomeSeen: boolean;
  welcomeApplies: boolean;
}): LaunchRoute {
  if (input.machineStored) return "/dashboard";
  if (!input.welcomeApplies || input.welcomeSeen) return "/pair";
  return "/welcome";
}

export const WELCOME_STEPS = ["welcome", "notifications", "pair"] as const;
export type WelcomeStep = (typeof WELCOME_STEPS)[number];

/** "first-run": before pairing. "revisit": opened from Settings → Show welcome, pairing intact. */
export type WelcomeMode = "first-run" | "revisit";

export function parseMode(raw: string | string[] | undefined): WelcomeMode {
  return raw === "revisit" ? "revisit" : "first-run";
}

export function stepIndex(step: WelcomeStep): number {
  return WELCOME_STEPS.indexOf(step);
}

export function nextStep(step: WelcomeStep): WelcomeStep | undefined {
  return WELCOME_STEPS[stepIndex(step) + 1];
}

export function prevStep(step: WelcomeStep): WelcomeStep | undefined {
  return WELCOME_STEPS[stepIndex(step) - 1];
}

/** Back from a step: the previous step; from the first, leave the screen (a revisit closes, the
 *  first run lets the system handle back, which exits the app). */
export type BackAction =
  | { kind: "step"; step: WelcomeStep }
  | { kind: "close" }
  | { kind: "system" };

export function backAction(step: WelcomeStep, mode: WelcomeMode): BackAction {
  const prev = prevStep(step);
  if (prev !== undefined) return { kind: "step", step: prev };
  return mode === "revisit" ? { kind: "close" } : { kind: "system" };
}

export type PrimaryAction =
  | { kind: "next"; step: WelcomeStep }
  | { kind: "request-notifications"; after: WelcomeStep }
  | { kind: "finish"; destination: "/pair" | "close" };

/** What the primary button does. The Pair step marks the welcome seen and either goes to the
 *  existing pairing screen (first run) or just closes (revisit: "Done"). */
export function primaryAction(step: WelcomeStep, mode: WelcomeMode): PrimaryAction {
  switch (step) {
    case "welcome":
      return { kind: "next", step: "notifications" };
    case "notifications":
      return { kind: "request-notifications", after: "pair" };
    case "pair":
      return { kind: "finish", destination: mode === "revisit" ? "close" : "/pair" };
  }
}

/** "Not now" exists on the Notifications step only; it moves on without asking. */
export function skipAction(step: WelcomeStep): { step: WelcomeStep } | undefined {
  if (step !== "notifications") return undefined;
  return { step: "pair" };
}

export function primaryKey(step: WelcomeStep, mode: WelcomeMode) {
  if (step === "welcome") return "welcome.getStarted" as const;
  if (step === "notifications") return "welcome.allowNotifications" as const;
  return mode === "revisit" ? ("welcome.done" as const) : ("welcome.scanCode" as const);
}

/** The headline's reveal units: letters for Latin script (the one-by-one fade), words for Arabic,
 *  whose letters join and must not be split into separate text runs. */
export function revealUnits(text: string, language: Language): string[] {
  if (language === "ar") return text.split(/(?<=\s)/u).filter((u) => u.length > 0);
  return Array.from(text);
}

function hexToRgb(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** The accent word's colour at position i of n: pale blue to violet (the design's gradient,
 *  without a native masked view). */
export function gradientColor(from: string, to: string, i: number, n: number): string {
  // A single unit (an Arabic word) takes a violet-leaning mid colour, not the pale start.
  const f = n <= 1 ? 0.6 : i / (n - 1);
  const a = hexToRgb(from);
  const b = hexToRgb(to);
  const c = a.map((v, k) => Math.round(v + ((b[k] ?? v) - v) * f));
  return `#${c.map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

export type HeadlineUnit = { text: string; accent: boolean; color?: string };

/** The headline as words, each a list of reveal units (letters in Latin script, the whole word in
 *  Arabic). The accent word's units carry the blue-to-violet colour. */
export function headlineWords(
  parts: { pre: string; accent: string; post: string },
  language: Language,
  colors: { from: string; to: string },
): HeadlineUnit[][] {
  const accentUnits = revealUnits(parts.accent, language);
  const units: HeadlineUnit[] = [
    ...revealUnits(parts.pre, language).map((text) => ({ text, accent: false })),
    ...accentUnits.map((text, i) => ({
      text,
      accent: true,
      color: gradientColor(colors.from, colors.to, i, accentUnits.length),
    })),
    ...revealUnits(parts.post, language).map((text) => ({ text, accent: false })),
  ];
  // Words break after a space (kept as the word's last unit) or, for Arabic, are one unit each.
  const words: HeadlineUnit[][] = [];
  let current: HeadlineUnit[] = [];
  for (const unit of units) {
    current.push(unit);
    if (language === "ar" || /\s$/u.test(unit.text)) {
      words.push(current);
      current = [];
    }
  }
  if (current.length > 0) words.push(current);
  return words;
}

/** Where "no pairing found" sends the app (the layout's redirect): never on top of the welcome
 *  itself, nor of the screen a setup from the computer just opened; otherwise the welcome while unseen, else the pairing screen. */
export function pairRouteFor(input: {
  pathname: string;
  welcomeSeen: boolean;
  welcomeApplies: boolean;
}): "/welcome" | "/pair" | undefined {
  if (input.pathname === "/welcome" || input.pathname === "/this-phone") return undefined;
  const route = launchRoute({
    machineStored: false,
    welcomeSeen: input.welcomeSeen,
    welcomeApplies: input.welcomeApplies,
  });
  return route === "/welcome" ? "/welcome" : "/pair";
}

/** The orb's size: capped by the width and the height, and smaller as the font scale grows (the
 *  text takes more room), never below a readable minimum. */
export function orbSizeFor(input: { width: number; height: number; fontScale: number }): number {
  const scale = Math.max(1, input.fontScale);
  const size = Math.min(input.width * 0.72, (input.height * 0.34) / scale, 300);
  return Math.round(Math.max(96, size));
}

/** The largest font scale the headline follows (it is already 34sp). */
export const HEADLINE_MAX_FONT_SCALE = 1.3;
export const BODY_MAX_FONT_SCALE = 2;
