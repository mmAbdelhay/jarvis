// The Android PiP config plugin (plugins/android-call-pip.cjs): the activity attributes it writes.
import { describe, expect, test } from "vitest";
import { enablePictureInPicture } from "../../plugins/android-call-pip.cjs";

describe("enablePictureInPicture", () => {
  test("adds support and the configuration changes, keeping existing ones", () => {
    const out = enablePictureInPicture({
      "android:name": ".MainActivity",
      "android:configChanges": "keyboard|keyboardHidden|orientation",
    });
    expect(out["android:supportsPictureInPicture"]).toBe("true");
    expect(out["android:configChanges"]?.split("|").sort()).toEqual(
      [
        "keyboard",
        "keyboardHidden",
        "orientation",
        "screenLayout",
        "screenSize",
        "smallestScreenSize",
      ].sort(),
    );
    expect(out["android:name"]).toBe(".MainActivity");
  });

  test("is idempotent and works with no configChanges", () => {
    const once = enablePictureInPicture({ "android:name": ".MainActivity" });
    expect(enablePictureInPicture(once)).toEqual(once);
  });
});
