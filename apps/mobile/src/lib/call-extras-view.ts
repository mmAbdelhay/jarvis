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
