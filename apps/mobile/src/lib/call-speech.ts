// Beta 2: the phone's on-device speech recognizer for its own captions (Android). The real one wraps
// modules/call-native (Kotlin: SpeechRecognizer.createOnDeviceSpeechRecognizer, API 31+, never a
// server); every decision is here and tested against a fake native module. Where there is no
// on-device recognizer (older Android, iOS, the web build, no language pack) it reports
// `unavailable` and captions stay read-only: the user still sees everyone else's.

import type { Recognizer, RecognizerError, SpokenLang } from "./call-captions";

export type SpeechNative = {
  speechAvailable(): boolean;
  speechStart(lang: string): void;
  speechStop(): void;
  addListener(
    event: "onSpeechPartial" | "onSpeechFinal" | "onSpeechError",
    fn: (e: { text?: string; kind?: string }) => void,
  ): { remove(): void };
};

const KINDS = new Set<RecognizerError>(["unavailable", "no-language-pack", "permission", "failed"]);

export function createSpeechRecognizer(native: SpeechNative | undefined): Recognizer {
  let subs: { remove(): void }[] = [];
  const clear = (): void => {
    for (const s of subs) s.remove();
    subs = [];
  };
  return {
    async start(lang: SpokenLang, on) {
      clear();
      if (native === undefined || !native.speechAvailable()) {
        on.error("unavailable");
        return;
      }
      subs = [
        native.addListener("onSpeechPartial", (e) => {
          if (typeof e.text === "string") on.partial(e.text);
        }),
        native.addListener("onSpeechFinal", (e) => {
          if (typeof e.text === "string") on.final(e.text);
        }),
        native.addListener("onSpeechError", (e) => {
          on.error(KINDS.has(e.kind as RecognizerError) ? (e.kind as RecognizerError) : "failed");
        }),
      ];
      // "auto" is the device language: no language extra at all.
      native.speechStart(lang === "auto" ? "" : lang);
    },
    stop() {
      clear();
      native?.speechStop();
    },
  };
}

declare function require(id: string): unknown;

/** The real native module on Android; undefined everywhere else (never throws). */
export function loadSpeechNative(platform: string): SpeechNative | undefined {
  if (platform !== "android") return undefined;
  try {
    return (require("../../modules/call-native") as { default: SpeechNative }).default;
  } catch {
    return undefined;
  }
}
