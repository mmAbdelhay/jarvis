// Chat GIFs: the Android config plugin (plugins/android-gif.cjs) switches Fresco's animated
// GIF support on through the gradle property the Expo template reads.
import { describe, expect, test } from "vitest";
import { type GradleProperty, setGif } from "../../plugins/android-gif.cjs";

describe("android-gif plugin", () => {
  test("sets expo.gif.enabled=true, replacing any other value and keeping the rest", () => {
    const out = setGif([
      { type: "comment", value: "x" },
      { type: "property", key: "expo.gif.enabled", value: "false" },
      { type: "property", key: "hermesEnabled", value: "true" },
    ]);
    expect(
      out.filter((p: GradleProperty) => p.type === "property" && p.key === "expo.gif.enabled"),
    ).toEqual([{ type: "property", key: "expo.gif.enabled", value: "true" }]);
    expect(out).toContainEqual({ type: "property", key: "hermesEnabled", value: "true" });
    expect(setGif([])).toEqual([{ type: "property", key: "expo.gif.enabled", value: "true" }]);
  });
});
