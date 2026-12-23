import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  isApplePlatform,
  paneCountText,
  sendHintText,
  sendNotesText,
  todaySessionsText,
  type Language,
  type MessageKey,
  STRINGS,
  isRtl,
  languageFromLocale,
  platformKey,
  t,
} from "./i18n";

const LANGUAGES: Language[] = ["ar", "en"];

describe("STRINGS", () => {
  it("has every key present, non-empty, in both languages, with ar different from en", () => {
    for (const key of Object.keys(STRINGS) as MessageKey[]) {
      for (const language of LANGUAGES) {
        const value = STRINGS[key][language];
        expect(value, `${key}.${language} should be defined`).toBeDefined();
        expect(value.length, `${key}.${language} should be non-empty`).toBeGreaterThan(0);
      }
      expect(STRINGS[key].ar, `${key}: ar should differ from en`).not.toBe(STRINGS[key].en);
    }
  });

  // M12 Task 8, rule 12 — fix round 1 (Minor): pins a dead key's removal so
  // a later edit can't silently reintroduce it. `nav.voice` left this list
  // with the 2026-09-19 redesign: the Voice tab reads it through
  // `t(language, `nav.${name}`)` in app/(tabs)/_layout.tsx, so it is live.
  it("conn.incompatible tells the owner to update the Jarvis app (protocol v2), in both languages", () => {
    expect(STRINGS["conn.incompatible"].en).toContain("Update the Jarvis app");
    expect(STRINGS["conn.incompatible"].ar).toContain("حدّث تطبيق Jarvis");
  });

  it("voice.targetSession stays removed", () => {
    const keys = Object.keys(STRINGS);
    expect(keys).not.toContain("voice.targetSession");
  });
});

describe("t", () => {
  it("returns the plain string for a key with no placeholders", () => {
    expect(t("en", "app.title")).toBe(STRINGS["app.title"].en);
    expect(t("ar", "app.title")).toBe(STRINGS["app.title"].ar);
  });

  it("substitutes a single {name}-style param", () => {
    const result = t("en", "settings.restartToApply", { app: "Jarvis", language: "Arabic" });
    expect(result).toContain("Jarvis");
    expect(result).toContain("Arabic");
    expect(result).not.toContain("{app}");
    expect(result).not.toContain("{language}");
  });

  it("substitutes both params of a two-placeholder template", () => {
    const en = t("en", "settings.restartToApply", { app: "Jarvis", language: "English" });
    const ar = t("ar", "settings.restartToApply", { app: "Jarvis", language: "العربية" });
    expect(en).toBe(
      STRINGS["settings.restartToApply"].en
        .replace("{app}", "Jarvis")
        .replace("{language}", "English"),
    );
    expect(ar).toBe(
      STRINGS["settings.restartToApply"].ar
        .replace("{app}", "Jarvis")
        .replace("{language}", "العربية"),
    );
  });

  it("leaves a missing param's placeholder in place", () => {
    const result = t("en", "settings.restartToApply", { app: "Jarvis" });
    expect(result).toContain("{language}");
  });

  it("leaves an unknown placeholder literal when no params are given at all", () => {
    const result = t("en", "settings.restartToApply");
    expect(result).toBe(STRINGS["settings.restartToApply"].en);
    expect(result).toContain("{app}");
    expect(result).toContain("{language}");
  });

  it("substitutes all three params of pair.confirm, in both languages", () => {
    const params = { host: "192.168.1.5", port: 4317, tail: "beef" };
    const en = t("en", "pair.confirm", params);
    const ar = t("ar", "pair.confirm", params);
    for (const result of [en, ar]) {
      expect(result).toContain("192.168.1.5");
      expect(result).toContain("4317");
      expect(result).toContain("beef");
      expect(result).not.toContain("{host}");
      expect(result).not.toContain("{port}");
      expect(result).not.toContain("{tail}");
    }
  });
});

describe("languageFromLocale", () => {
  it("maps ar to ar", () => {
    expect(languageFromLocale("ar")).toBe("ar");
  });

  it("maps ar-EG to ar", () => {
    expect(languageFromLocale("ar-EG")).toBe("ar");
  });

  it("maps ar_SA to ar", () => {
    expect(languageFromLocale("ar_SA")).toBe("ar");
  });

  it("maps en-US to en", () => {
    expect(languageFromLocale("en-US")).toBe("en");
  });

  it("maps fr to en", () => {
    expect(languageFromLocale("fr")).toBe("en");
  });

  it("maps an empty string to en", () => {
    expect(languageFromLocale("")).toBe("en");
  });
});

describe("isRtl", () => {
  it("is true for ar", () => {
    expect(isRtl("ar")).toBe(true);
  });

  it("is false for en", () => {
    expect(isRtl("en")).toBe(false);
  });
});

describe("t: single-{param} interpolation", () => {
  it("substitutes session.trimmed's one {amount} placeholder", () => {
    const en = t("en", "session.trimmed", { amount: "3 lines" });
    const ar = t("ar", "session.trimmed", { amount: "3 lines" });
    expect(en).toBe(STRINGS["session.trimmed"].en.replace("{amount}", "3 lines"));
    expect(ar).toBe(STRINGS["session.trimmed"].ar.replace("{amount}", "3 lines"));
    expect(en).not.toContain("{amount}");
    expect(ar).not.toContain("{amount}");
  });
});

// M12 Task 8, rule 12: `nav.voice` and `voice.targetSession` were defined
// but never referenced anywhere (a source scan proved it before removal —
// see task-8-report.md); the dedicated test right below this block asserts
// they stay gone. REQUIRED_KEYS is a *different* hygiene net: it matches
// only a literal `t(lang, "key")` call's second argument, so it proves a
// key some screen still calls `t()` with can never quietly lose its entry
// in `STRINGS` — fix round 1 correction: it does *not* reach a key used
// only through a dynamic table (e.g. a `NOTICE_KEYS: Record<string,
// MessageKey>` lookup elsewhere in the app), since those values never
// appear as a literal second argument to `t(`.
describe("REQUIRED_KEYS: every message key referenced by app/ or src/ source exists in both languages", () => {
  const HERE = dirname(fileURLToPath(import.meta.url));
  const MOBILE_ROOT = resolve(HERE, "../..");
  // Matches a `t(`'s literal second-argument key, dotted lower-case
  // segments only (the shape every real MessageKey has).
  const KEY_CALL =
    /\bt\(\s*[a-zA-Z0-9_.]+\s*,\s*["']([a-z][a-zA-Z0-9]*(?:\.[a-zA-Z][a-zA-Z0-9]*)+)["']/g;

  function collectSourceFiles(dir: string): string[] {
    const files: string[] = [];
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      const stats = statSync(full);
      if (stats.isDirectory()) {
        files.push(...collectSourceFiles(full));
        continue;
      }
      if (/\.tsx?$/.test(entry)) files.push(full);
    }
    return files;
  }

  function scanReferencedKeys(): Set<string> {
    const required = new Set<string>();
    for (const dir of [join(MOBILE_ROOT, "app"), join(MOBILE_ROOT, "src")]) {
      for (const file of collectSourceFiles(dir)) {
        if (file.endsWith(join("lib", "i18n.ts"))) continue;
        if (file.endsWith(".test.ts") || file.endsWith(".test.tsx")) continue;
        const text = readFileSync(file, "utf8");
        for (const match of text.matchAll(KEY_CALL)) {
          const key = match[1];
          if (key !== undefined) required.add(key);
        }
      }
    }
    return required;
  }

  it("REQUIRED_KEYS is non-trivial and every entry is present, non-empty, in both languages", () => {
    const required = scanReferencedKeys();
    // Sanity: the scan itself actually found real usages — an empty or
    // near-empty set would mean the regex broke, not that nothing calls
    // t() anymore.
    expect(required.size).toBeGreaterThan(50);

    const missing: string[] = [];
    for (const key of required) {
      const entry = (STRINGS as Record<string, { en?: string; ar?: string }>)[key];
      if (entry === undefined || !entry.en || !entry.ar) missing.push(key);
    }
    expect(missing, `referenced but missing/empty in STRINGS: ${missing.join(", ")}`).toEqual([]);
  });
});

describe("platformKey (D8)", () => {
  it("says browser, not phone, on web in both languages", () => {
    for (const key of ["settings.unpair", "conn.unpaired", "settings.speakRepliesHint"] as const) {
      const web = platformKey(key, "web");
      expect(web).toBe(`${key}.web`);
      expect(t("en", web)).toContain("browser");
      expect(t("ar", web)).toContain("المتصفح");
      expect(platformKey(key, "native")).toBe(key);
    }
  });

  it("falls back to the shared key when there is no web wording", () => {
    expect(platformKey("settings.notifications", "web")).toBe("settings.notifications");
  });

  it("every .web key has a shared base key, and no web string says phone", () => {
    for (const key of Object.keys(STRINGS)) {
      if (!key.endsWith(".web")) continue;
      expect(Object.hasOwn(STRINGS, key.slice(0, -".web".length)), key).toBe(true);
      expect(STRINGS[key as MessageKey].en.toLowerCase()).not.toContain("phone");
      expect(STRINGS[key as MessageKey].ar).not.toContain("الهاتف");
    }
  });
});

describe("paneCountText", () => {
  it("counts panes in English", () => {
    expect(paneCountText("en", 1)).toBe("1 pane");
    expect(paneCountText("en", 3)).toBe("3 panes");
  });
  it("uses the Arabic singular, dual, plural and post-number singular", () => {
    expect(paneCountText("ar", 1)).toBe("لوحة واحدة");
    expect(paneCountText("ar", 2)).toBe("لوحتان");
    expect(paneCountText("ar", 3)).toBe("3 لوحات");
    expect(paneCountText("ar", 10)).toBe("10 لوحات");
    expect(paneCountText("ar", 11)).toBe("11 لوحة");
    expect(paneCountText("ar", 102)).toBe("102 لوحة");
  });
});

describe("counted nouns and the send hint", () => {
  it("todaySessionsText: English singular/plural, Arabic one/two/3-10/11+", () => {
    expect(todaySessionsText("en", 1)).toBe("today: 1 session");
    expect(todaySessionsText("en", 0)).toBe("today: 0 sessions");
    expect(todaySessionsText("ar", 1)).toBe("اليوم: جلسة واحدة");
    expect(todaySessionsText("ar", 2)).toBe("اليوم: جلستان");
    expect(todaySessionsText("ar", 5)).toBe("اليوم: 5 جلسات");
    expect(todaySessionsText("ar", 11)).toBe("اليوم: 11 جلسة");
    expect(todaySessionsText("ar", 103)).toBe("اليوم: 103 جلسات");
  });

  it("sendNotesText: English singular/plural, Arabic one/two/3-10/11+", () => {
    expect(sendNotesText("en", 1)).toBe("Send 1 note to Claude");
    expect(sendNotesText("en", 3)).toBe("Send 3 notes to Claude");
    expect(sendNotesText("ar", 1)).toBe("إرسال ملاحظة واحدة إلى Claude");
    expect(sendNotesText("ar", 2)).toBe("إرسال ملاحظتين إلى Claude");
    expect(sendNotesText("ar", 4)).toBe("إرسال 4 ملاحظات إلى Claude");
    expect(sendNotesText("ar", 12)).toBe("إرسال 12 ملاحظة إلى Claude");
  });

  it("picks Cmd on Apple platforms and Ctrl elsewhere", () => {
    expect(isApplePlatform({ platform: "MacIntel" })).toBe(true);
    expect(isApplePlatform({ userAgent: "Mozilla/5.0 (iPad; CPU OS 17)" })).toBe(true);
    expect(isApplePlatform({ platform: "Win32" })).toBe(false);
    expect(isApplePlatform({ platform: "Linux x86_64" })).toBe(false);
    expect(isApplePlatform({})).toBe(false);
    expect(sendHintText("en", true)).toBe("( ⌘ Enter to send )");
    expect(sendHintText("en", false)).toBe("( Ctrl Enter to send )");
    expect(sendHintText("ar", false)).toBe("( Ctrl Enter للإرسال )");
  });

  it("names the paired device by platform", () => {
    expect(t("en", platformKey("settings.thisDevice", "native"))).toBe("This device");
    expect(t("en", platformKey("settings.thisDevice", "web"))).toBe("This browser");
  });
});

it("labels unsupported review delivery in both languages", () => {
  expect(t("en", "reviews.wait.unsupported")).toBe("agent not supported for auto-delivery");
  expect(t("ar", "reviews.wait.unsupported")).toBe("الوكيل غير مدعوم للتسليم التلقائي");
});

it("Reviews setup strings exist in both languages", () => {
  for (const key of [
    "reviews.setup.noGh",
    "reviews.setup.loggedOut",
    "reviews.setup.off",
    "reviews.setup.unreachable",
    "reviews.setup.checking",
    "reviews.setup.noGhHint",
    "reviews.setup.loggedOutHint",
    "reviews.setup.offHint",
    "reviews.setup.unreachableHint",
    "reviews.rateLimited",
    "reviews.truncated",
    "reviews.repoError",
    "reviews.listening",
    "reviews.notChecked",
    "reviews.stale",
  ] as const) {
    expect(t("en", key, { time: "x", repo: "r", message: "m" }).length).toBeGreaterThan(0);
    expect(t("ar", key, { time: "x", repo: "r", message: "m" }).length).toBeGreaterThan(0);
  }
});
