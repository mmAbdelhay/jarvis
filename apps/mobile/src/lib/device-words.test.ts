import { afterEach, describe, expect, it } from "vitest";
import { deviceWords, setDeviceWords } from "./device-words";
import { t } from "./i18n";

afterEach(() => setDeviceWords({ ios: false, pad: false }));

describe("the words for the device in hand", () => {
  it("are an Android phone's until told otherwise", () => {
    expect(t("en", "thisPhone.title")).toBe("This phone");
    expect(t("en", "thisPhone.protection")).toContain("Android");
  });

  it("call an iPad an iPad", () => {
    setDeviceWords({ ios: true, pad: true });
    expect(t("en", "thisPhone.title")).toBe("This iPad");
    expect(t("ar", "thisPhone.title")).toBe("جهاز iPad هذا");
    expect(deviceWords("en", "Phones and another phone")).toBe("Phones and another phone");
    expect(deviceWords("en", "Settings, Phone access")).toBe("Settings, Phone access");
  });

  it("speak of iOS on an iPhone, which stays a phone", () => {
    setDeviceWords({ ios: true, pad: false });
    expect(t("en", "thisPhone.title")).toBe("This phone");
    expect(t("en", "thisPhone.protection")).not.toContain("Android");
  });
});
