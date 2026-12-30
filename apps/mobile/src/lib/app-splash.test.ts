import { describe, expect, test } from "vitest";
import { SPLASH_FADE_MS, SPLASH_SLOW_MS, type SplashInput, splashView } from "./app-splash";
import { STRINGS } from "./i18n";

const starting: SplashInput = { ready: false, fontsLoaded: false, language: null, elapsed: 0 };
const loaded: SplashInput = { ...starting, fontsLoaded: true, language: "en" };

describe("splashView", () => {
  test("shows no words before the fonts are there", () => {
    expect(splashView({ ...starting, language: "en", elapsed: SPLASH_SLOW_MS })).toEqual({
      word: false,
      slow: false,
      leaving: false,
    });
  });

  test("shows the wordmark with the fonts, without waiting for the language", () => {
    expect(splashView({ ...starting, fontsLoaded: true }).word).toBe(true);
  });

  test("says it is still opening only after 2 seconds", () => {
    expect(SPLASH_SLOW_MS).toBe(2000);
    expect(splashView({ ...loaded, elapsed: SPLASH_SLOW_MS - 1 }).slow).toBe(false);
    expect(splashView({ ...loaded, elapsed: SPLASH_SLOW_MS }).slow).toBe(true);
  });

  test("the slow text waits for the language too", () => {
    expect(splashView({ ...loaded, language: null, elapsed: SPLASH_SLOW_MS }).slow).toBe(false);
  });

  test("leaves as soon as the app is ready, with no minimum time", () => {
    expect(splashView({ ...loaded, ready: true }).leaving).toBe(true);
    expect(SPLASH_FADE_MS).toBe(280);
  });

  test("the slow text is worded in both languages", () => {
    expect(STRINGS["splash.opening"].en).toBe("Opening your workspace…");
    expect(STRINGS["splash.opening"].ar).toMatch(/[؀-ۿ]/);
  });
});
