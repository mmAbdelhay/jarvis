// M10 Task 5: node:fs/node:path/node:url are fine here — this file is only
// ever evaluated by the Expo CLI's config loader (Node.js), never bundled
// into the app itself (it lives outside `app/` and `src/`, so
// no-node-imports.test.ts's scan doesn't reach it either).
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExpoConfig } from "expo/config";
/** Pre-release builds (betas) cannot be encoded by the major/minor/patch
 *  formula below, so each one is listed here with an explicit Android
 *  versionCode: above the last stable release it follows, below the release
 *  it previews. Any other pre-release version is rejected. */
const PRERELEASE_VERSION_CODES: Readonly<Record<string, number>> = {
  // After 0.1.19 (119); 0.2.0 itself will be 200.
  "0.2.0-beta.1": 120,
  "0.2.0-beta.2": 121,
  "0.2.0-beta.3": 122,
  "0.2.0-beta.4": 123,
  "0.2.0-beta.5": 124,
  "0.2.0-beta.6": 125,
  "0.2.0-beta.7": 126,
  // After 0.2.0 (200); 0.3.0 itself will be 300.
  "0.3.0-beta.1": 201,
  // After 0.5.1 (501); 0.6.0 itself will be 600.
  "0.6.0-beta.1": 502,
  "0.6.0-beta.2": 503,
};

/** Build-time only: the desktop package is the release version's source of truth. */
export function appVersion(desktopPackageJsonText: string): {
  version: string;
  versionCode: number;
} {
  const metadata: unknown = JSON.parse(desktopPackageJsonText);
  const version =
    typeof metadata === "object" && metadata !== null && "version" in metadata
      ? metadata.version
      : undefined;
  if (typeof version === "string" && Object.hasOwn(PRERELEASE_VERSION_CODES, version)) {
    return { version, versionCode: PRERELEASE_VERSION_CODES[version] as number };
  }
  if (typeof version !== "string" || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) {
    throw new Error("Desktop package version must be major.minor.patch");
  }
  const [major, minor, patch] = version.split(".").map(Number);
  const versionCode = major * 10000 + minor * 100 + patch;
  // Each lower component has two decimal places. Reject collisions and
  // codes outside Android's positive, 2100000000 maximum range at build time.
  if (
    minor > 99 ||
    patch > 99 ||
    !Number.isSafeInteger(versionCode) ||
    versionCode < 1 ||
    versionCode > 2100000000
  ) {
    throw new Error("Desktop package version cannot be encoded as an Android versionCode");
  }
  return { version, versionCode };
}

const HERE = dirname(fileURLToPath(import.meta.url));
const { version, versionCode } = appVersion(
  readFileSync(join(HERE, "../../packages/desktop/package.json"), "utf8"),
);
// Rule: `android.googleServicesFile` only if the file actually exists —
// a checkout without Firebase credentials must still produce a valid
// config instead of failing prebuild on a missing path. With the file (see
// docs/guide/phone-notifications.md) closed-app push works through Expo; without it the app
// runs connected mode (notifications while connected, a foreground service in the background).
const GOOGLE_SERVICES_FILE = "./google-services.json";
const HAS_GOOGLE_SERVICES = existsSync(join(HERE, "google-services.json"));
// B2 Task 4: `collab.iosScreenShare` — the iOS ReplayKit screen-share
// extension (plugins/ios-screen-share.cjs). Off unless the build sets
// JARVIS_IOS_SCREEN_SHARE=1; it adds an app extension target and an app
// group, so it needs those provisioned on the Apple developer account.
const IOS_SCREEN_SHARE = process.env.JARVIS_IOS_SCREEN_SHARE === "1";

// A second app, "Jarvis AO test", that installs beside the real one for device tests of the
// phone's own Linux. Its own scheme too, so it never offers to
// open the real app's links. Off unless the build sets JARVIS_AO_TEST=1.
const AO_TEST = process.env.JARVIS_AO_TEST === "1";

// Shared by expo-audio / the infoPlist and the react-native-webrtc plugin
// (B2 calls): that plugin overwrites both Info.plist keys from its own
// options, so all of them must carry the same text.
const CAMERA_TEXT =
  "Jarvis uses the camera to scan the pairing QR code shown by the desktop app and for video calls with your contacts. / يستخدم Jarvis الكاميرا لمسح رمز الاقتران المعروض في تطبيق سطح المكتب ولمكالمات الفيديو مع جهات اتصالك.";
const MICROPHONE_TEXT =
  "Jarvis uses the microphone to record what you say to it and for calls with your contacts. / يستخدم Jarvis الميكروفون لتسجيل ما تقوله له وللمكالمات مع جهات اتصالك.";

const config: ExpoConfig = {
  name: AO_TEST ? "Jarvis AO test" : "Jarvis",
  slug: "jarvis-mobile",
  scheme: AO_TEST ? "jarvis-ao" : "jarvis",
  version,
  // "default" (not "portrait"): orientation is decided at the JS level
  // (`expo-screen-orientation`, src/lib/orientation-policy.ts via
  // app/_layout.tsx). A phone is locked portrait except while the terminal,
  // a session or a sidecar screen is focused, which unlock it (a
  // landscape-friendlier desktop UI such as code-server, DbGate or
  // Headlamp can rotate); a tablet is never locked, since the wide layout
  // handles both orientations. A native `orientation: "portrait"` lock here
  // would override that at the OS level regardless of what the JS side
  // asks for — this is a native config change, so a new EAS build is
  // required for it to take effect on-device.
  orientation: "default",
  // "dark", not "automatic": theme.ts's tokens are dark-only (no light
  // palette exists to switch to), and "automatic" also produces an
  // expo-system-ui warning during `expo prebuild` (deferred minor).
  userInterfaceStyle: "dark",
  // The app icon is the desktop's own J (packages/desktop/assets/icon.svg),
  // rasterised into assets/ so the phone and the dock tile agree.
  icon: "./assets/icon.png",
  // No `newArchEnabled` field: SDK 57's ExpoConfig type dropped it — the New
  // Architecture is the only architecture from SDK 52 on, nothing to opt into.
  ios: {
    bundleIdentifier: "dev.jarvis.mobile",
    // An iPad-native build (Expo's default is `false`: iPhone-only, which
    // an iPad runs in an iPhone-sized compatibility window, so it would
    // never get the wide layout and would be portrait-locked as a phone).
    // Native config: takes effect only in a new EAS build.
    supportsTablet: true,
    infoPlist: {
      NSCameraUsageDescription: CAMERA_TEXT,
      // iOS 14+: shown once, the first time the app dials the laptop over
      // the LAN. Without this key the OS still prompts, but with no
      // app-specific explanation — and App Review rejects that (final
      // review N4).
      NSLocalNetworkUsageDescription:
        "Jarvis connects to the paired computer over your local network. / يتصل Jarvis بالكمبيوتر المقترن عبر شبكتك المحلية.",
      // iOS counts Wi-Fi addresses as local, but not Tailscale's. Without
      // these exceptions it drops the connection to a computer's Tailscale
      // address (-1200) even after pinned-socket accepted its certificate.
      // The certificate is still pinned; every other address keeps the
      // system's own rules.
      NSAppTransportSecurity: {
        NSAllowsArbitraryLoads: false,
        NSAllowsLocalNetworking: true,
        NSExceptionDomains: {
          "100.64.0.0/10": { NSExceptionAllowsInsecureHTTPLoads: true },
          "fd7a:115c:a1e0::/48": { NSExceptionAllowsInsecureHTTPLoads: true },
          "ts.net": { NSExceptionAllowsInsecureHTTPLoads: true, NSIncludesSubdomains: true },
        },
      },
    },
  },
  android: {
    package: AO_TEST ? "dev.jarvis.mobile.ao" : "dev.jarvis.mobile",
    versionCode,
    adaptiveIcon: {
      foregroundImage: "./assets/adaptive-icon.png",
      backgroundColor: "#0B0D12",
    },
    permissions: [
      "CAMERA",
      "RECORD_AUDIO",
      "REQUEST_INSTALL_PACKAGES",
      // The chat's long-press and record taps, and the light tap on selections (src/lib/haptics.ts).
      "VIBRATE",
      // Connected mode (notifications without Firebase; modules/jarvis-connected): a typed
      // foreground service keeps the bridge alive in the background (Android 14 needs the
      // type's own permission: remoteMessaging has no 6-hour limit, unlike dataSync), the
      // notifications themselves (Android 13+), and incoming calls ringing over the lock screen.
      "FOREGROUND_SERVICE",
      "FOREGROUND_SERVICE_REMOTE_MESSAGING",
      "POST_NOTIFICATIONS",
      "USE_FULL_SCREEN_INTENT",
    ],
    // The react-native-webrtc plugin adds "draw over other apps"; calls never use it.
    blockedPermissions: ["android.permission.SYSTEM_ALERT_WINDOW"],
    ...(HAS_GOOGLE_SERVICES ? { googleServicesFile: GOOGLE_SERVICES_FILE } : {}),
  },
  // Browser client (Task 12): a single-page app (one index.html, client-side
  // routing) bundled by Metro, served by the bridge under `script-src 'self'`.
  web: {
    output: "single",
    bundler: "metro",
  },
  // `modules/pinned-socket` (Task 3) needs no entry here: Expo autolinks
  // everything under `modules/*`.
  plugins: [
    "expo-router",
    [
      "expo-splash-screen",
      {
        // The J alone, on the app's own ground: components/AppSplash.tsx draws the same one at
        // the same size over it. A literal, like the notification colour below.
        image: "./assets/splash-icon.png",
        imageWidth: 128,
        backgroundColor: "#0B0D12",
      },
    ],
    [
      "expo-build-properties",
      {
        // iOS 27 closes an app built with its own tools that still opens its window the old
        // way. Expo 58 does this by itself; drop the plugin then.
        ios: { enableSceneSupport: true },
      },
    ],
    "expo-secure-store",
    [
      "expo-local-authentication",
      {
        // Phase 0 owner login: Face ID in front of the stored refresh
        // token (src/lib/device-auth.ts). NSFaceIDUsageDescription.
        faceIDPermission:
          "Jarvis uses Face ID to unlock your session without typing your password.",
      },
    ],
    "expo-camera",
    [
      "expo-image-picker",
      {
        photosPermission:
          "Jarvis attaches the photos you pick to your message to Claude or to a chat.",
        cameraPermission:
          "Jarvis attaches the photo you take to your message to Claude or to a chat.",
      },
    ],
    [
      "expo-audio",
      {
        // Unlike NSCameraUsageDescription above, this string is not set
        // directly in `infoPlist`: the expo-audio config plugin writes it
        // into `NSMicrophoneUsageDescription` itself from this option.
        microphonePermission: MICROPHONE_TEXT,
        // Explicit, not left at the plugin's default `true`: the default
        // pushes `UIBackgroundModes: ["audio"]` into Info.plist and adds
        // `FOREGROUND_SERVICE`/`FOREGROUND_SERVICE_MEDIA_PLAYBACK` plus a
        // foreground media-playback service to the Android manifest at
        // prebuild — this app never plays audio in the background
        // (recording stops when backgrounded, ruling 12), so both are
        // off (fix round 1, Important #1).
        enableBackgroundPlayback: false,
        enableBackgroundRecording: false,
      },
    ],
    [
      "expo-notifications",
      {
        // The app's own existing accent — theme.ts's `theme.colors.primary`.
        // Kept as a literal, not an import: Expo's config loader
        // (`@expo/config`'s `getConfig`) resolves this file outside Metro
        // and cannot follow an extensionless TS import like
        // `./src/lib/theme` (fix round 1, Important #1 — an `import {
        // theme }` here made every prebuild/start/EAS build fail at config
        // load). `app-config.test.ts` imports `theme.ts` directly and
        // asserts this literal never drifts from it. `icon` is the 96 px
        // white-on-transparent J Android tints for the status bar.
        color: "#5CA3FF",
        icon: "./assets/notification-icon.png",
      },
    ],
    // B2 calls (src/lib/call-store.ts + native-webrtc.ts): native WebRTC.
    // Native code — needs a new dev client / EAS build.
    [
      "@config-plugins/react-native-webrtc",
      { cameraPermission: CAMERA_TEXT, microphonePermission: MICROPHONE_TEXT },
    ],
    ["./plugins/ios-screen-share.cjs", { enabled: IOS_SCREEN_SHARE }],
    // Android screen share: react-native-webrtc's media-projection foreground service.
    "./plugins/android-screen-share.cjs",
    // Keeps the builder's folder names out of the native libraries.
    "./plugins/android-no-build-paths.cjs",
    // Chat GIFs animate on Android (Fresco animated-gif via expo.gif.enabled).
    "./plugins/android-gif.cjs",
    "./plugins/android-call-pip.cjs",
    // Phone push: drop expo-notifications' own FCM service; JarvisMessagingService replaces it.
    "./plugins/android-push.cjs",
    // modules/phone-linux: proot must be a real file on disk, and the laptop's USB cable. The test
    // build answers to another name, so a laptop never opens the wrong one of the two.
    [
      "./plugins/android-phone-linux.cjs",
      { cableModel: AO_TEST ? "Jarvis Phone Setup Test" : "Jarvis Phone Setup" },
    ],
  ],
  extra: {
    // Turns on the install link a device test drives (src/lib/this-phone-dev.ts).
    ...(AO_TEST ? { aoTest: true } : {}),
    // The build has google-services.json, so Expo's push token works (push-registration.ts).
    push: { bakedFirebase: HAS_GOOGLE_SERVICES },
    router: {
      origin: false,
    },
    eas: {
      projectId: "508ab972-df39-4a66-958a-b998cd614d78",
    },
    // Read at runtime by call-store.ts's screenShareSupported.
    collab: { iosScreenShare: IOS_SCREEN_SHARE },
  },
  owner: "mmabdelhay",
};

export default config;
