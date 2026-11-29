// Fix round 1 (I2): the Android screen-share config plugin
// (plugins/android-screen-share.cjs). The native build is a manual pass; what
// is pinned here is the MainApplication source and the manifest permissions
// it generates, by running its registered mods on fixtures.
import { describe, expect, test } from "vitest";
import {
  enableMediaProjection,
  PERMISSIONS,
  withAndroidScreenShare,
} from "../../plugins/android-screen-share.cjs";

const KOTLIN = `package dev.jarvis.mobile

import android.app.Application
import expo.modules.ApplicationLifecycleDispatcher

class MainApplication : Application(), ReactApplication {
  override fun onCreate() {
    super.onCreate()
    loadReactNative(this)
    ApplicationLifecycleDispatcher.onApplicationCreate(this)
  }
}
`;

const JAVA = `package dev.jarvis.mobile;

import android.app.Application;

public class MainApplication extends Application implements ReactApplication {
  @Override
  public void onCreate() {
    super.onCreate();
    SoLoader.init(this, false);
  }
}
`;

type Mod = (c: Record<string, unknown>) => Promise<{ modResults: unknown }>;
/** Runs one of the plugin's registered Android mods on a fixture. */
function run(modName: string, modResults: unknown) {
  const c = withAndroidScreenShare({ name: "Jarvis", slug: "jarvis" }) as Record<
    string,
    unknown
  > & {
    mods?: { android?: Record<string, Mod> };
  };
  const mod = c.mods?.android?.[modName] as Mod;
  return mod({ ...c, modResults, modRequest: { platform: "android", modName, introspect: false } });
}

describe("enableMediaProjection", () => {
  test("Kotlin: imports the options and sets the flag right after super.onCreate()", () => {
    const out = enableMediaProjection(KOTLIN, "kt");
    expect(out).toContain(
      "package dev.jarvis.mobile\n\nimport com.oney.WebRTCModule.WebRTCModuleOptions\n",
    );
    expect(out).toContain(
      "    super.onCreate()\n    WebRTCModuleOptions.getInstance().enableMediaProjectionService = true\n    loadReactNative(this)",
    );
    expect(enableMediaProjection(out, "kt")).toBe(out);
  });

  test("Java: the same, with semicolons", () => {
    const out = enableMediaProjection(JAVA, "java");
    expect(out).toContain("import com.oney.WebRTCModule.WebRTCModuleOptions;\n");
    expect(out).toContain(
      "    super.onCreate();\n    WebRTCModuleOptions.getInstance().enableMediaProjectionService = true;\n",
    );
  });

  test("an existing `= false` assignment is flipped to true, not skipped", () => {
    const off = enableMediaProjection(KOTLIN, "kt").replace(
      "enableMediaProjectionService = true",
      "enableMediaProjectionService = false",
    );
    const out = enableMediaProjection(off, "kt");
    expect(out).toBe(enableMediaProjection(KOTLIN, "kt"));
    expect(out.match(/enableMediaProjectionService/g)).toHaveLength(1);
  });

  test("a `= false` line without the import gets the import too (Java)", () => {
    const src = JAVA.replace(
      "    super.onCreate();\n",
      "    super.onCreate();\n    WebRTCModuleOptions.getInstance().enableMediaProjectionService = false;\n",
    );
    const out = enableMediaProjection(src, "java");
    expect(out).toContain("enableMediaProjectionService = true;");
    expect(out).not.toContain("= false");
    expect(out).toContain("import com.oney.WebRTCModule.WebRTCModuleOptions;\n");
  });

  test("a commented-out assignment is ignored: the real one is still added", () => {
    for (const comment of [
      "    // WebRTCModuleOptions.getInstance().enableMediaProjectionService = true\n",
      "    /* WebRTCModuleOptions.getInstance().enableMediaProjectionService = true */\n",
      "     * WebRTCModuleOptions.getInstance().enableMediaProjectionService = false\n",
    ]) {
      const src = KOTLIN.replace("    super.onCreate()\n", `${comment}    super.onCreate()\n`);
      const out = enableMediaProjection(src, "kt");
      expect(out).toContain(comment);
      expect(out).toContain(
        "    super.onCreate()\n    WebRTCModuleOptions.getInstance().enableMediaProjectionService = true\n",
      );
      expect(enableMediaProjection(out, "kt")).toBe(out);
    }
  });

  test("a mere mention of the name is not taken for the assignment", () => {
    const src = KOTLIN.replace(
      "    super.onCreate()\n",
      "    super.onCreate()\n    // TODO enableMediaProjectionService\n",
    );
    const out = enableMediaProjection(src, "kt");
    expect(out).toContain(
      "    super.onCreate()\n    WebRTCModuleOptions.getInstance().enableMediaProjectionService = true\n",
    );
  });

  test("an unrecognised MainApplication is a build error, not a silent no-op", () => {
    expect(() => enableMediaProjection("class X {}", "kt")).toThrow(/package/);
    expect(() => enableMediaProjection("package a.b\nclass X {}", "kt")).toThrow(/onCreate/);
  });
});

describe("withAndroidScreenShare", () => {
  test("the mainApplication mod writes the flag", async () => {
    const r = await run("mainApplication", {
      contents: KOTLIN,
      language: "kt",
    });
    expect((r.modResults as { contents: string }).contents).toContain(
      "enableMediaProjectionService = true",
    );
  });

  test("the manifest mod adds the foreground-service and notification permissions", async () => {
    const r = await run("manifest", { manifest: { $: {}, application: [] } });
    const names = (
      r.modResults as { manifest: { "uses-permission": { $: { "android:name": string } }[] } }
    ).manifest["uses-permission"].map((p) => p.$["android:name"]);
    expect(names).toEqual([
      "android.permission.FOREGROUND_SERVICE",
      "android.permission.FOREGROUND_SERVICE_MEDIA_PROJECTION",
      "android.permission.POST_NOTIFICATIONS",
    ]);
    expect(PERMISSIONS).toEqual(names);
  });
});
