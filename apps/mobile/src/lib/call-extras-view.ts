// Beta 2: what the phone's call screen shows for the extras, decided here (tested) and drawn by
// src/components/CallExtrasLayer.tsx.

import type { CaptionLine } from "@jarvis/wire";
import type { CaptionsState, TranslateLang } from "./call-captions";
import { SELF_KEY } from "./call-extras-store";
import type { MessageKey } from "./i18n";

export type CaptionRow = {
  key: string;
  /** "@login", or null for me (the screen says "You"). */
  login: string | null;
  /** The line to read: the translation when there is one, else the original. */
  primary: string;
  /** The original, smaller, only when a translation is the primary line. */
  original?: string;
  final: boolean;
};

/** The caption bar's rows (newest last), at most `max`. A translation replaces the line only once final. */
export function captionRows(
  lines: readonly CaptionLine[],
  translations: Readonly<Record<string, string>>,
  max = 2,
): CaptionRow[] {
  return lines.slice(-max).map((l) => {
    const translated = l.final ? translations[`${l.login}:${l.id}`] : undefined;
    return {
      key: `${l.login}:${l.id}`,
      login: l.login === SELF_KEY ? null : l.login,
      primary: translated ?? l.text,
      ...(translated !== undefined && translated !== l.text ? { original: l.text } : {}),
      final: l.final,
    };
  });
}

/** The note under the captions button when my own captions cannot run; undefined when fine. */
export function engineNotice(engine: CaptionsState["engine"]): MessageKey | undefined {
  if (typeof engine === "string") return undefined;
  switch (engine.error) {
    case "unavailable":
      return "call.cc.unavailable";
    case "no-language-pack":
      return "call.cc.nolang";
    case "permission":
      return "call.cc.permission";
    case "failed":
      return "call.cc.failed";
  }
}

export const TRANSLATE_CHOICES: readonly (TranslateLang | "off")[] = [
  "off",
  "en",
  "ar",
  "fr",
  "es",
  "de",
  "tr",
  "ur",
  "hi",
  "pt",
  "ru",
];

/** Android's captions engine exists on this phone only for API 31+; elsewhere it is read-only. */
export const BACKGROUND_EFFECTS_SUPPORTED = false;

/** The direction of a caption line from its first strong letter (Arabic and Hebrew read right to left). */
export function lineDirection(text: string): "rtl" | "ltr" {
  for (const ch of text) {
    if (/[֐-ࣿיִ-﷿ﹰ-﻿]/.test(ch)) return "rtl";
    if (/\p{L}/u.test(ch)) return "ltr";
  }
  return "ltr";
}

/** WCAG 2 contrast ratio of two #RRGGBB colours. */
export function contrastRatio(a: string, b: string): number {
  const lum = (hex: string): number => {
    const v = [1, 3, 5].map((i) => {
      const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * (v[0] ?? 0) + 0.7152 * (v[1] ?? 0) + 0.0722 * (v[2] ?? 0);
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return ((hi ?? 0) + 0.05) / ((lo ?? 0) + 0.05);
}

/** A translucent `rgba(r, g, b, a)` laid over an opaque #RRGGBB frame pixel, as #RRGGBB. */
export function overFrame(rgba: string, frame: string): string {
  const m = /rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)/.exec(rgba);
  if (m === null) throw new Error(`not an rgba colour: ${rgba}`);
  const alpha = Number(m[4]);
  const out = [1, 2, 3].map((k, i) => {
    const fg = Number(m[k]);
    const bg = Number.parseInt(frame.slice(1 + i * 2, 3 + i * 2), 16);
    return Math.round(fg * alpha + bg * (1 - alpha))
      .toString(16)
      .padStart(2, "0");
  });
  return `#${out.join("")}`;
}
