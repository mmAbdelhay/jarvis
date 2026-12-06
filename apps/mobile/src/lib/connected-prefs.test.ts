import { describe, expect, it } from "vitest";
import { createConnectedPrefs } from "./connected-prefs";
import { loadPrefs, type PrefsStore } from "./prefs";

function store(initial?: string): PrefsStore & { text(): string | undefined } {
  let text = initial;
  return {
    read: async () => text,
    write: async (t) => {
      text = t;
    },
    text: () => text,
  };
}

describe("connected prefs", () => {
  it("both default on, and nothing extra is stored for the defaults", async () => {
    const s = store();
    const prefs = createConnectedPrefs({ store: s, localeTag: "en-US" });
    await prefs.load();
    expect(prefs.get()).toEqual({ keepConnected: true, notificationPreviews: true });
    const loaded = await loadPrefs(s, "en-US");
    expect("keepConnected" in loaded).toBe(false);
    expect("notificationPreviews" in loaded).toBe(false);
  });

  it("turning one off is saved, published, and read back; turning it on again removes the key", async () => {
    const s = store();
    const prefs = createConnectedPrefs({ store: s, localeTag: "en-US" });
    const seen: boolean[] = [];
    prefs.subscribe((v) => seen.push(v.keepConnected));
    await prefs.set({ keepConnected: false });
    expect(prefs.get().keepConnected).toBe(false);
    expect(JSON.parse(s.text() ?? "{}").keepConnected).toBe(false);
    const again = createConnectedPrefs({ store: s, localeTag: "en-US" });
    await again.load();
    expect(again.get()).toEqual({ keepConnected: false, notificationPreviews: true });
    await prefs.set({ keepConnected: true });
    expect("keepConnected" in JSON.parse(s.text() ?? "{}")).toBe(false);
    expect(seen).toEqual([false, true]);
  });

  it("never clobbers the other prefs (language, notifications, pairing flags)", async () => {
    const s = store(JSON.stringify({ language: "ar", notifications: true, speakReplies: false }));
    const prefs = createConnectedPrefs({ store: s, localeTag: "en-US" });
    await prefs.set({ notificationPreviews: false });
    const loaded = await loadPrefs(s, "en-US");
    expect(loaded).toMatchObject({
      language: "ar",
      notifications: true,
      speakReplies: false,
      notificationPreviews: false,
    });
  });

  it("an unreadable value reads as on", async () => {
    const s = store(JSON.stringify({ keepConnected: "no", notificationPreviews: 0 }));
    const prefs = createConnectedPrefs({ store: s, localeTag: "en-US" });
    await prefs.load();
    expect(prefs.get()).toEqual({ keepConnected: true, notificationPreviews: true });
  });
});
