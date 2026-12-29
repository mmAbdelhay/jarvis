// What the splash (components/AppSplash.tsx) shows while the app starts. Pure, so it is testable
// without React Native.
import type { Language } from "./i18n";

export const SPLASH_SLOW_MS = 2000;
export const SPLASH_FADE_MS = 280;

export type SplashInput = {
  ready: boolean;
  fontsLoaded: boolean;
  language: Language | null;
  /** Milliseconds since the splash appeared. */
  elapsed: number;
};

export function splashView(input: SplashInput): {
  /** The wordmark: never in a fallback font. */
  word: boolean;
  /** "Opening your workspace…", which needs a language to be said in. */
  slow: boolean;
  /** Ready: it fades out at once, however far it got. */
  leaving: boolean;
} {
  return {
    word: input.fontsLoaded,
    slow: input.fontsLoaded && input.language !== null && input.elapsed >= SPLASH_SLOW_MS,
    leaving: input.ready,
  };
}
