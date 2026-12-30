// Asserts the shape of `../app.config.ts` that the expo-camera (M6) and
// expo-audio (M8 Task 6) permission strings depend on: bilingual usage
// text, the Android permission list, no background-audio opt-in, and that
// this task did not drop an existing plugin. `app.config.ts` has no native
// code of its own — plain data — so it is safe to import directly here,
// unlike a `native-*.ts(x)` file.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import config, { appVersion } from "../app.config";
import { theme } from "./lib/theme";

const AR_CODE_POINT = /[؀-ۿ]/;
const LATIN_LETTER = /[A-Za-z]/;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function findPlugin(name: string): [string, Record<string, unknown>] | undefined {
  const plugins = config.plugins ?? [];
  for (const plugin of plugins) {
    if (Array.isArray(plugin) && plugin[0] === name) {
      return plugin as [string, Record<string, unknown>];
    }
  }
  return undefined;
}

function findExpoAudioPlugin(): [string, Record<string, unknown>] | undefined {
  return findPlugin("expo-audio");
}

describe("app.config.ts", () => {
  test("plugins contains an expo-audio entry with a bilingual microphonePermission", () => {
    const entry = findExpoAudioPlugin();
    expect(entry).toBeDefined();
    const microphonePermission = entry?.[1].microphonePermission;
    expect(typeof microphonePermission).toBe("string");
    const text = microphonePermission as string;
    // [bite-proof: an English-only string]
    expect(AR_CODE_POINT.test(text)).toBe(true);
    expect(LATIN_LETTER.test(text)).toBe(true);
  });

  test("android.permissions includes RECORD_AUDIO and CAMERA", () => {
    expect(config.android?.permissions).toContain("RECORD_AUDIO");
    expect(config.android?.permissions).toContain("CAMERA");
  });

  test("android.permissions includes VIBRATE for the chat's haptics", () => {
    expect(config.android?.permissions).toContain("VIBRATE");
  });

  test("android.permissions lets the phone updater open the installer", () => {
    expect(config.android?.permissions).toContain("REQUEST_INSTALL_PACKAGES");
  });

  test("iOS may reach a computer's Tailscale address, and nothing else changes", () => {
    expect(config.ios?.infoPlist?.NSAppTransportSecurity).toEqual({
      NSAllowsArbitraryLoads: false,
      NSAllowsLocalNetworking: true,
      NSExceptionDomains: {
        "100.64.0.0/10": { NSExceptionAllowsInsecureHTTPLoads: true },
        "fd7a:115c:a1e0::/48": { NSExceptionAllowsInsecureHTTPLoads: true },
        "ts.net": { NSExceptionAllowsInsecureHTTPLoads: true, NSIncludesSubdomains: true },
      },
    });
  });

  test("ios.infoPlist has no UIBackgroundModes", () => {
    expect(config.ios?.infoPlist?.UIBackgroundModes).toBeUndefined();
  });

  // Fix round 1, Important #1: the source config having no `UIBackgroundModes`
  // is not enough — the expo-audio plugin's own default (`true`) writes it
  // into the built Info.plist regardless. This guards the option that
  // actually controls the prebuild output.
  test("the expo-audio entry disables background playback and recording", () => {
    const entry = findExpoAudioPlugin();
    expect(entry?.[1].enableBackgroundPlayback).toBe(false);
    expect(entry?.[1].enableBackgroundRecording).not.toBe(true);
  });

  // Phase 0 owner login: the stored refresh token sits behind the
  // device-owner check (device-auth.ts), which needs
  // NSFaceIDUsageDescription — written by the expo-local-authentication
  // plugin (English: one plist string per app).
  test("the expo-local-authentication entry carries a faceIDPermission", () => {
    const text = findPlugin("expo-local-authentication")?.[1].faceIDPermission;
    expect(typeof text).toBe("string");
    expect(LATIN_LETTER.test(text as string)).toBe(true);
  });

  test("the splash is the J at 128 on the theme's ground", () => {
    const options = findPlugin("expo-splash-screen")?.[1];
    expect(options).toEqual({
      image: "./assets/splash-icon.png",
      imageWidth: 128,
      backgroundColor: theme.colors.ground,
    });
    // One character per byte. The IHDR chunk: width, height, colour type 6 (RGBA: nothing
    // behind the J).
    const png = readFileSync(
      fileURLToPath(new URL("../assets/splash-icon.png", import.meta.url)),
      "latin1",
    );
    const uint32 = (at: number) =>
      [0, 1, 2, 3].reduce((sum, i) => sum * 256 + png.charCodeAt(at + i), 0);
    expect([uint32(16), uint32(20), png.charCodeAt(25)]).toEqual([1024, 1024, 6]);
  });

  test("the existing plugins are still present", () => {
    const names = (config.plugins ?? []).map((plugin) =>
      Array.isArray(plugin) ? plugin[0] : plugin,
    );
    expect(names).toContain("expo-router");
    expect(names).toContain("expo-secure-store");
    expect(names).toContain("expo-camera");
  });
});

// M10 Task 5, Files: `src/app-config.test.ts` ("an expo-notifications
// plugin entry exists; extra.eas.projectId is a UUID").
describe("app.config.ts: push (M10 Task 5)", () => {
  test("plugins contains an expo-notifications entry with a color", () => {
    const entry = findPlugin("expo-notifications");
    expect(entry).toBeDefined();
    const color = entry?.[1].color;
    expect(typeof color).toBe("string");
    expect((color as string).length).toBeGreaterThan(0);
  });

  // Fix round 1, Important #1: the color is a literal in app.config.ts (an
  // `import { theme }` there breaks Expo's own config loader), so this is
  // the one place that literal is checked against theme.ts's real value —
  // a future theme change that forgets to update app.config.ts fails here.
  test("the expo-notifications color literal never drifts from theme.colors.primary", () => {
    const entry = findPlugin("expo-notifications");
    expect(entry?.[1].color).toBe(theme.colors.primary);
  });

  test("extra.eas.projectId is a UUID", () => {
    const projectId = config.extra?.eas?.projectId;
    expect(typeof projectId).toBe("string");
    expect(UUID_PATTERN.test(projectId as string)).toBe(true);
  });

  test("android.googleServicesFile is set only when the file exists on disk", () => {
    const has = existsSync(fileURLToPath(new URL("../google-services.json", import.meta.url)));
    if (has) {
      expect(config.android?.googleServicesFile).toBe("./google-services.json");
    } else {
      expect(config.android?.googleServicesFile).toBeUndefined();
    }
  });
});

// Sidecar landscape fix: the app locks portrait itself (expo-screen-
// orientation, app/_layout.tsx) rather than relying on this native config
// field, so the sidecar screen can unlock to landscape — a native
// `orientation: "portrait"` here would override that regardless of what
// the JS side asks for. This is a native config change: it takes effect
// only in a new EAS build, not an OTA/JS update.
describe("app.config.ts: orientation (sidecar landscape fix)", () => {
  test('orientation is "default", not "portrait" [bite-proof: revert this and the sidecar can never rotate]', () => {
    expect(config.orientation).toBe("default");
  });

  test("expo-screen-orientation is a real dependency, not just imported and hoped for", () => {
    const packageJson = JSON.parse(
      readFileSync(fileURLToPath(new URL("../package.json", import.meta.url)), "utf8"),
    ) as { dependencies?: Record<string, string> };
    expect(packageJson.dependencies?.["expo-screen-orientation"]).toBeDefined();
  });
});

// Wide layout final review I2: Expo's default is `supportsTablet: false`,
// which ships an iPhone-only build that an iPad runs in an iPhone-sized
// compatibility window — never wide, and portrait-locked as a phone.
describe("app.config.ts: iPad (wide layout)", () => {
  test("ios.supportsTablet is true [bite-proof: drop it and an iPad never gets the wide layout]", () => {
    expect(config.ios?.supportsTablet).toBe(true);
  });
});

describe("app.config.ts: web target (Task 12)", () => {
  test("web is a single-page Metro export", () => {
    expect(config.web).toMatchObject({ output: "single", bundler: "metro" });
  });

  test("export:web writes to dist-web then emits the static terminal page, and react-dom/react-native-web are exact pins", () => {
    const packageJson = JSON.parse(
      readFileSync(fileURLToPath(new URL("../package.json", import.meta.url)), "utf8"),
    ) as { dependencies?: Record<string, string>; scripts?: Record<string, string> };
    expect(packageJson.scripts?.["export:web"]).toBe(
      "expo export --platform web --output-dir dist-web && node scripts/emit-terminal-web.mjs dist-web",
    );
    expect(packageJson.dependencies?.["react-dom"]).toBe("19.2.3");
    expect(packageJson.dependencies?.["react-native-web"]).toBe("0.21.3");
  });
});

// B2 Task 3: react-native-webrtc (calls). Its config plugin writes
// NSCameraUsageDescription/NSMicrophoneUsageDescription from its own options,
// overriding whatever ran before it — so both options must be the exact same
// bilingual text the app already uses, and that text must now cover calls.
describe("app.config.ts: calls (B2 Task 3)", () => {
  test("a react-native-webrtc plugin entry carries the app's own camera and microphone text", () => {
    const entry = findPlugin("@config-plugins/react-native-webrtc");
    expect(entry).toBeDefined();
    expect(entry?.[1].cameraPermission).toBe(config.ios?.infoPlist?.NSCameraUsageDescription);
    expect(entry?.[1].microphonePermission).toBe(
      findPlugin("expo-audio")?.[1].microphonePermission,
    );
  });

  test("the camera and microphone text mention calls in both languages", () => {
    for (const text of [
      config.ios?.infoPlist?.NSCameraUsageDescription as string,
      findPlugin("expo-audio")?.[1].microphonePermission as string,
    ]) {
      expect(text).toMatch(/call/i);
      expect(text).toContain("مكالم");
    }
  });

  // Fix round 1 (I2): Android screen share needs the media-projection service.
  test("the Android screen-share plugin is listed, after react-native-webrtc's", () => {
    const names = (config.plugins ?? []).map((p) => (Array.isArray(p) ? p[0] : p));
    const own = names.indexOf("./plugins/android-screen-share.cjs");
    expect(own).toBeGreaterThan(names.indexOf("@config-plugins/react-native-webrtc"));
  });

  // The plugin also asks for "draw over other apps", which calls never use.
  test("SYSTEM_ALERT_WINDOW is blocked", () => {
    expect(config.android?.blockedPermissions).toContain("android.permission.SYSTEM_ALERT_WINDOW");
  });
});

describe("app.config.ts: release version", () => {
  test("Expo loads release config without Node TypeScript stripping", () => {
    const result = spawnSync(
      process.execPath,
      [
        "--no-experimental-strip-types",
        fileURLToPath(new URL("../node_modules/expo/bin/cli", import.meta.url)),
        "config",
        "--json",
      ],
      { cwd: fileURLToPath(new URL("..", import.meta.url)), encoding: "utf8" },
    );
    expect(result.status, result.stderr).toBe(0);
    const loaded = JSON.parse(result.stdout);
    expect(loaded.version).toBe(config.version);
    expect(loaded.android.versionCode).toBe(config.android?.versionCode);
  }, 30_000);

  test("uses the desktop release version and Android versionCode", () => {
    const desktopText = readFileSync(
      fileURLToPath(new URL("../../../packages/desktop/package.json", import.meta.url)),
      "utf8",
    );
    const { version, versionCode } = appVersion(desktopText);
    expect(config.version).toBe(version);
    expect(config.android?.versionCode).toBe(versionCode);
  });
});

describe("connected mode (notifications without Firebase)", () => {
  test("android.permissions carries the typed foreground service, notifications and full-screen calls", () => {
    for (const permission of [
      "FOREGROUND_SERVICE",
      "FOREGROUND_SERVICE_REMOTE_MESSAGING",
      "POST_NOTIFICATIONS",
      "USE_FULL_SCREEN_INTENT",
    ]) {
      expect(config.android?.permissions).toContain(permission);
    }
  });

  test("the module's own manifest declares the service with the remoteMessaging type", () => {
    const manifest = readFileSync(
      fileURLToPath(
        new URL(
          "../modules/jarvis-connected/android/src/main/AndroidManifest.xml",
          import.meta.url,
        ),
      ),
      "utf8",
    );
    expect(manifest).toMatch(
      /ConnectedService"[^>]*android:foregroundServiceType="remoteMessaging"/s,
    );
    expect(manifest).toContain("android.permission.FOREGROUND_SERVICE_REMOTE_MESSAGING");
    expect(manifest).toContain("android.permission.USE_FULL_SCREEN_INTENT");
    // Never exported: only this app starts it.
    expect(manifest).toMatch(/ConnectedService"[^>]*android:exported="false"/s);
    expect(manifest).toMatch(/CallActionReceiver"[^>]*android:exported="false"/s);
    // A dataSync service would be cut off after six hours on Android 15.
    expect(manifest).not.toMatch(/foregroundServiceType="[^"]*dataSync/);
  });

  test("the native service passes the same type on Android 14", () => {
    const source = readFileSync(
      fileURLToPath(
        new URL(
          "../modules/jarvis-connected/android/src/main/java/expo/modules/jarvisconnected/ConnectedService.kt",
          import.meta.url,
        ),
      ),
      "utf8",
    );
    expect(source).toContain("FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING");
    expect(source).toContain("START_NOT_STICKY");
  });

  test("lists the push plugin and still bakes no google-services.json without the file", () => {
    expect(config.plugins).toContain("./plugins/android-push.cjs");
    const hasFile = existsSync(fileURLToPath(new URL("../google-services.json", import.meta.url)));
    expect(config.android?.googleServicesFile !== undefined).toBe(hasFile);
  });

  test("google-services.json is read only when the file exists", () => {
    const hasFile = existsSync(fileURLToPath(new URL("../google-services.json", import.meta.url)));
    expect(config.android?.googleServicesFile !== undefined).toBe(hasFile);
  });
});
