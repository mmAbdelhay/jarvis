import { afterEach, describe, expect, it } from "vitest";
import { type MessageKey, t } from "./i18n";
import { setOnThisPhone } from "./on-this-phone";

describe("texts while the machine on screen is this phone", () => {
  afterEach(() => setOnThisPhone(false));

  const keys: MessageKey[] = [
    "home.terminalConfirm",
    "activity.unsupported",
    "activity.loadFailed",
    "inbox.loadFailed",
    "changes.noOpenSessions",
    "settings.notifications.connected",
    "call.err.load",
    "chat.file.saved",
  ];

  it.each(keys)("%s does not send the person to the laptop", (key) => {
    expect(t("en", key)).toMatch(/laptop|computer/);
    setOnThisPhone(true);
    expect(t("en", key)).not.toMatch(/laptop|computer/);
    expect(t("ar", key)).not.toMatch(/الحاسوب|الكمبيوتر|اللابتوب/);
  });

  it("asks to open a terminal where it opens", () => {
    setOnThisPhone(true);
    expect(t("en", "home.terminalConfirm", { project: "shop-api" })).toBe(
      "Open a terminal for shop-api on this phone?",
    );
  });
});
