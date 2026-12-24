// The Android push config plugin (plugins/android-push.cjs): expo's messaging service is removed.
import { describe, expect, test } from "vitest";
import { type AndroidManifest, removeExpoMessagingService } from "../../plugins/android-push.cjs";

const EXPO = "expo.modules.notifications.service.ExpoFirebaseMessagingService";

function manifestWith(service: { $: Record<string, string> }[]): AndroidManifest {
  return { manifest: { $: { "xmlns:android": "a" }, application: [{ service }] } };
}

describe("removeExpoMessagingService", () => {
  test("removes expo's messaging service once, keeping others", () => {
    const out = removeExpoMessagingService(manifestWith([{ $: { "android:name": ".Other" } }]));
    const out2 = removeExpoMessagingService(out);
    expect(out2.manifest.$["xmlns:tools"]).toBe("http://schemas.android.com/tools");
    expect(out2.manifest.$["xmlns:android"]).toBe("a");
    const services = out2.manifest.application?.[0]?.service ?? [];
    expect(
      services.filter((s) => s.$["tools:node"] === "remove").map((s) => s.$["android:name"]),
    ).toEqual([EXPO]);
    expect(services.some((s) => s.$["android:name"] === ".Other")).toBe(true);
  });

  test("works when the application has no services yet", () => {
    const out = removeExpoMessagingService<AndroidManifest>({
      manifest: { $: {}, application: [{}] },
    });
    expect(out.manifest.application?.[0]?.service).toEqual([
      { $: { "android:name": EXPO, "tools:node": "remove" } },
    ]);
  });
});
