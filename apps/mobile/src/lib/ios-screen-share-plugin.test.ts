// B2 Task 4: the iOS ReplayKit screen-share config plugin
// (plugins/ios-screen-share.cjs). Its native output — the extension target in
// the Xcode project and the Swift handler — only builds on a Mac with Xcode
// (manual pass); what is pinned here is every plist/entitlements value it
// generates and that it does nothing at all while the flag is off.
import { describe, expect, test } from "vitest";
import config from "../../app.config";
import {
  APP_GROUP,
  appEntitlements,
  appInfoPlist,
  EXTENSION_NAME,
  extensionEntitlements,
  extensionInfoPlist,
  sampleHandlerSwift,
  toPlistXml,
  withIosScreenShare,
} from "../../plugins/ios-screen-share.cjs";

const BUNDLE = "dev.jarvis.mobile";

describe("plist output", () => {
  test("the app's Info.plist names the app group and the extension for react-native-webrtc", () => {
    expect(appInfoPlist({ CFBundleName: "Jarvis" }, BUNDLE)).toEqual({
      CFBundleName: "Jarvis",
      RTCAppGroupIdentifier: "group.dev.jarvis.mobile",
      RTCScreenSharingExtension: `${BUNDLE}.${EXTENSION_NAME}`,
      UIBackgroundModes: ["audio"],
    });
  });

  test("the audio background mode is added once, keeping any others", () => {
    const once = appInfoPlist({ UIBackgroundModes: ["remote-notification"] }, BUNDLE);
    expect(once.UIBackgroundModes).toEqual(["remote-notification", "audio"]);
    expect(appInfoPlist(once, BUNDLE).UIBackgroundModes).toEqual(["remote-notification", "audio"]);
  });

  test("the app's entitlements gain the app group once, keeping any others", () => {
    const once = appEntitlements({
      "aps-environment": "production",
      "com.apple.security.application-groups": ["group.other"],
    });
    expect(once).toEqual({
      "aps-environment": "production",
      "com.apple.security.application-groups": ["group.other", APP_GROUP],
    });
    expect(appEntitlements(once)).toEqual(once);
    expect(appEntitlements({})).toEqual({ "com.apple.security.application-groups": [APP_GROUP] });
  });

  test("the extension is a ReplayKit sample-buffer broadcast upload extension", () => {
    const plist = extensionInfoPlist();
    expect(plist.NSExtension).toEqual({
      NSExtensionPointIdentifier: "com.apple.broadcast-services-upload",
      NSExtensionPrincipalClass: "$(PRODUCT_MODULE_NAME).SampleHandler",
      RPBroadcastProcessMode: "RPBroadcastProcessModeSampleBuffer",
    });
    expect(plist.CFBundlePackageType).toBe("$(PRODUCT_BUNDLE_PACKAGE_TYPE)");
    expect(plist.CFBundleIdentifier).toBe("$(PRODUCT_BUNDLE_IDENTIFIER)");
    // The extension must version along with the app or App Store upload rejects it.
    expect(plist.CFBundleShortVersionString).toBe("$(MARKETING_VERSION)");
    expect(plist.CFBundleVersion).toBe("$(CURRENT_PROJECT_VERSION)");
  });

  test("the extension's entitlements are the app group and nothing else", () => {
    expect(extensionEntitlements()).toEqual({
      "com.apple.security.application-groups": [APP_GROUP],
    });
  });

  test("toPlistXml writes a well-formed, escaped plist", () => {
    const xml = toPlistXml({ a: "x<&>\"'", b: ["1"], c: true, d: { e: false } });
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist')).toBe(true);
    expect(xml).toContain("<key>a</key>\n\t<string>x&lt;&amp;&gt;&quot;&apos;</string>");
    expect(xml).toContain("<key>b</key>\n\t<array>\n\t\t<string>1</string>\n\t</array>");
    expect(xml).toContain("<key>c</key>\n\t<true/>");
    expect(xml).toContain("<key>d</key>\n\t<dict>\n\t\t<key>e</key>\n\t\t<false/>\n\t</dict>");
    expect(xml.trimEnd().endsWith("</dict>\n</plist>")).toBe(true);
  });

  test("the Swift handler uses the same app group and the socket react-native-webrtc listens on", () => {
    const swift = sampleHandlerSwift();
    expect(swift).toContain(`"${APP_GROUP}"`);
    expect(swift).toContain('"rtc_SSFD"');
    expect(swift).toContain("class SampleHandler: RPBroadcastSampleHandler");
    // The framing ScreenCapturer.m parses: an HTTP response with these headers.
    for (const header of [
      "Content-Length",
      "Buffer-Width",
      "Buffer-Height",
      "Buffer-Orientation",
    ]) {
      expect(swift).toContain(header);
    }
  });

  test("the Swift handler claims the in-flight slot before encoding and frees it on every path", () => {
    const swift = sampleHandlerSwift();
    expect(swift).toContain("private let lock = NSLock()");
    const claim = swift.indexOf("guard claim() else { return }");
    expect(claim).toBeGreaterThan(-1);
    expect(claim).toBeLessThan(swift.indexOf("context.jpegRepresentation"));
    // An encode failure and the write both release it.
    expect(swift).toMatch(/else \{\s*release\(\)\s*return\s*\}/);
    expect(swift).toContain("defer { self.release() }");
  });
});

describe("withIosScreenShare", () => {
  const base = () => ({
    name: "Jarvis",
    slug: "jarvis-mobile",
    ios: { bundleIdentifier: BUNDLE },
    extra: { eas: { projectId: "p" } },
  });

  test("off: the config comes back untouched — no mods, no extension", () => {
    const before = base();
    const after = withIosScreenShare(structuredClone(before), { enabled: false });
    expect(after).toEqual(before);
  });

  test("on: registers the iOS mods and declares the extension for EAS credentials", () => {
    const after = withIosScreenShare(base(), { enabled: true }) as ReturnType<typeof base> & {
      mods?: { ios?: Record<string, unknown> };
      extra: { eas: { build?: unknown } };
    };
    expect(Object.keys(after.mods?.ios ?? {}).sort()).toEqual(
      ["dangerous", "entitlements", "infoPlist", "xcodeproj"].sort(),
    );
    expect(after.extra.eas).toEqual({
      projectId: "p",
      build: {
        experimental: {
          ios: {
            appExtensions: [
              {
                targetName: EXTENSION_NAME,
                bundleIdentifier: `${BUNDLE}.${EXTENSION_NAME}`,
                entitlements: { "com.apple.security.application-groups": [APP_GROUP] },
              },
            ],
          },
        },
      },
    });
  });

  test("on without a bundle identifier is a configuration error", () => {
    expect(() => withIosScreenShare({ name: "x", slug: "x" }, { enabled: true })).toThrow(
      /bundleIdentifier/,
    );
  });
});

describe("app.config.ts", () => {
  test("lists the plugin, off unless JARVIS_IOS_SCREEN_SHARE=1, and mirrors the flag in extra", () => {
    const entry = (config.plugins ?? []).find(
      (p) => Array.isArray(p) && p[0] === "./plugins/ios-screen-share.cjs",
    ) as [string, { enabled: boolean }] | undefined;
    expect(entry).toBeDefined();
    const on = process.env.JARVIS_IOS_SCREEN_SHARE === "1";
    expect(entry?.[1]).toEqual({ enabled: on });
    expect(config.extra?.collab).toEqual({ iosScreenShare: on });
  });
});
