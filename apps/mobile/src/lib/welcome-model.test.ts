import { describe, expect, it } from "vitest";
import { STRINGS, type MessageKey } from "./i18n";
import { loadPrefs, loadWelcomeSeen, setWelcomeSeen, type PrefsStore } from "./prefs";
import {
  WELCOME_STEPS,
  backAction,
  gradientColor,
  headlineWords,
  HEADLINE_MAX_FONT_SCALE,
  launchRoute,
  orbSizeFor,
  pairRouteFor,
  nextStep,
  parseMode,
  prevStep,
  primaryAction,
  primaryKey,
  revealUnits,
  skipAction,
} from "./welcome-model";

const applies = { welcomeApplies: true };

describe("launchRoute", () => {
  it("shows the welcome when nothing is paired and it has not been seen", () => {
    expect(launchRoute({ machineStored: false, welcomeSeen: false, ...applies })).toBe("/welcome");
  });
  it("goes to pairing once the welcome was seen", () => {
    expect(launchRoute({ machineStored: false, welcomeSeen: true, ...applies })).toBe("/pair");
  });
  it("goes to the Dashboard whenever a machine is stored, seen or not", () => {
    for (const welcomeSeen of [true, false]) {
      expect(launchRoute({ machineStored: true, welcomeSeen, ...applies })).toBe("/dashboard");
    }
  });
  it("skips the welcome where it does not apply (the browser)", () => {
    expect(launchRoute({ machineStored: false, welcomeSeen: false, welcomeApplies: false })).toBe(
      "/pair",
    );
  });
});

describe("steps", () => {
  it("runs welcome, notifications, pair", () => {
    expect(WELCOME_STEPS).toEqual(["welcome", "notifications", "pair"]);
    expect(nextStep("welcome")).toBe("notifications");
    expect(nextStep("notifications")).toBe("pair");
    expect(nextStep("pair")).toBeUndefined();
    expect(prevStep("pair")).toBe("notifications");
    expect(prevStep("welcome")).toBeUndefined();
  });

  it("steps back to the previous step, then leaves", () => {
    expect(backAction("pair", "first-run")).toEqual({ kind: "step", step: "notifications" });
    expect(backAction("notifications", "revisit")).toEqual({ kind: "step", step: "welcome" });
    expect(backAction("welcome", "first-run")).toEqual({ kind: "system" });
    expect(backAction("welcome", "revisit")).toEqual({ kind: "close" });
  });

  it("only the Notifications step can be skipped, to Pair", () => {
    expect(skipAction("notifications")).toEqual({ step: "pair" });
    expect(skipAction("welcome")).toBeUndefined();
    expect(skipAction("pair")).toBeUndefined();
  });

  it("the primary button moves on, asks for notifications, then finishes", () => {
    expect(primaryAction("welcome", "first-run")).toEqual({ kind: "next", step: "notifications" });
    expect(primaryAction("notifications", "first-run")).toEqual({
      kind: "request-notifications",
      after: "pair",
    });
  });

  it("the first run ends at /pair; Show welcome from Settings ends at Done, not /pair", () => {
    expect(primaryAction("pair", "first-run")).toEqual({ kind: "finish", destination: "/pair" });
    expect(primaryKey("pair", "first-run")).toBe("welcome.scanCode");
    expect(primaryAction("pair", "revisit")).toEqual({ kind: "finish", destination: "close" });
    expect(primaryKey("pair", "revisit")).toBe("welcome.done");
  });

  it("reads the mode from the route param, defaulting to the first run", () => {
    expect(parseMode("revisit")).toBe("revisit");
    expect(parseMode(undefined)).toBe("first-run");
    expect(parseMode("nonsense")).toBe("first-run");
    expect(parseMode(["revisit"])).toBe("first-run");
  });
});

describe("headline", () => {
  const colors = { from: "#000000", to: "#ffffff" };
  it("reveals Latin text letter by letter and groups letters into words", () => {
    expect(revealUnits("Hi", "en")).toEqual(["H", "i"]);
    const words = headlineWords({ pre: "Hello, I'm ", accent: "Jarvis", post: "." }, "en", colors);
    expect(words.map((w) => w.map((u) => u.text).join(""))).toEqual(["Hello, ", "I'm ", "Jarvis."]);
    const accent = words.flat().filter((u) => u.accent);
    expect(accent.map((u) => u.text).join("")).toBe("Jarvis");
    expect(accent[0]?.color).toBe("#000000");
    expect(accent.at(-1)?.color).toBe("#ffffff");
  });
  it("reveals Arabic by whole words so letters keep joining", () => {
    expect(revealUnits("مرحبًا بك", "ar")).toEqual(["مرحبًا ", "بك"]);
    const words = headlineWords({ pre: "مرحبًا، أنا ", accent: "جارفيس", post: "." }, "ar", colors);
    for (const w of words) expect(w).toHaveLength(1);
  });
  it("interpolates the gradient", () => {
    expect(gradientColor("#000000", "#ff0000", 1, 3)).toBe("#800000");
    expect(gradientColor("#102030", "#102030", 0, 1)).toBe("#102030");
    // One unit (an Arabic word) leans to the violet end instead of staying at the pale start.
    expect(gradientColor("#000000", "#ffffff", 0, 1)).toBe("#999999");
  });
});

describe("welcome strings", () => {
  const keys = Object.keys(STRINGS).filter((k) => k.startsWith("welcome.")) as MessageKey[];
  it("has every welcome key in English and Arabic, with Arabic different", () => {
    expect(keys.length).toBeGreaterThan(20);
    for (const k of keys) {
      expect(STRINGS[k].en.length, k).toBeGreaterThan(0);
      expect(STRINGS[k].ar.length, k).toBeGreaterThan(0);
      expect(STRINGS[k].ar, k).not.toBe(STRINGS[k].en);
    }
  });
  it("has the kicker and headline pieces and lead for every step", () => {
    for (const step of WELCOME_STEPS) {
      for (const k of [
        `welcome.kicker.${step}`,
        `welcome.h.${step}.pre`,
        `welcome.h.${step}.accent`,
        `welcome.lead.${step}`,
      ]) {
        expect(k in STRINGS, k).toBe(true);
      }
    }
  });
});

function memoryStore(initial?: string): PrefsStore & { text: string | undefined } {
  const store = {
    text: initial,
    async read() {
      return store.text;
    },
    async write(next: string) {
      store.text = next;
    },
  };
  return store;
}

describe("welcomeSeen pref", () => {
  it("is false until marked, then true, and keeps the other prefs", async () => {
    const store = memoryStore(JSON.stringify({ language: "ar", keepConnected: false }));
    expect(await loadWelcomeSeen(store, "en-US")).toBe(false);
    await setWelcomeSeen(store, "en-US");
    expect(await loadWelcomeSeen(store, "en-US")).toBe(true);
    const p = await loadPrefs(store, "en-US");
    expect(p.language).toBe("ar");
    expect(p.keepConnected).toBe(false);
  });
  it("ignores anything but a stored true", async () => {
    expect(await loadWelcomeSeen(memoryStore(JSON.stringify({ welcomeSeen: "yes" })), "en")).toBe(
      false,
    );
  });
});

describe("pairRouteFor (the layout's unpaired redirect)", () => {
  it("never replaces the welcome that is already showing", () => {
    expect(pairRouteFor({ pathname: "/welcome", welcomeSeen: false, welcomeApplies: true })).toBe(
      undefined,
    );
  });
  it("never replaces the screen a setup from the computer opened", () => {
    const at = { pathname: "/this-phone", welcomeSeen: false, welcomeApplies: true };
    expect(pairRouteFor(at)).toBe(undefined);
  });
  it("goes to the welcome while unseen, else /pair, and /pair in the browser", () => {
    expect(pairRouteFor({ pathname: "/", welcomeSeen: false, welcomeApplies: true })).toBe(
      "/welcome",
    );
    expect(pairRouteFor({ pathname: "/", welcomeSeen: true, welcomeApplies: true })).toBe("/pair");
    expect(pairRouteFor({ pathname: "/", welcomeSeen: false, welcomeApplies: false })).toBe(
      "/pair",
    );
  });
});

describe("orbSizeFor", () => {
  it("shrinks with the font scale but keeps a readable minimum, at 1x, 1.3x and 2x", () => {
    const at = (fontScale: number, height = 800) => orbSizeFor({ width: 360, height, fontScale });
    expect(at(1)).toBeGreaterThan(at(1.3));
    expect(at(1.3)).toBeGreaterThan(at(2));
    for (const f of [1, 1.3, 2]) {
      expect(at(f)).toBeGreaterThanOrEqual(96);
      expect(at(f)).toBeLessThanOrEqual(300);
    }
    expect(at(2, 400)).toBe(96);
  });
  it("caps the headline's font scale below the body's", () => {
    expect(HEADLINE_MAX_FONT_SCALE).toBeLessThan(2);
  });
});
