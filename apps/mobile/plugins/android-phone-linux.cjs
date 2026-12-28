// modules/phone-linux runs proot as a program, so the APK's native libraries must be unpacked to
// disk at install. AGP decides that from `useLegacyPackaging`, which the Expo template reads from
// the gradle property `expo.useLegacyPackaging`; the manifest attribute alone is overridden by it.
//
// Plain CommonJS so the Expo config loader can require it with no build step.
"use strict";
// The editor and database screens load from the phone's own daemon over plain http on loopback,
// which Android refuses unless a network security config allows that host.
const { mkdirSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const {
  withAndroidManifest,
  withDangerousMod,
  withGradleProperties,
} = require("expo/config-plugins");

const KEY = "expo.useLegacyPackaging";

/** Sets `expo.useLegacyPackaging=true` in android/gradle.properties (replacing any other value). */
function setLegacyPackaging(properties) {
  const rest = properties.filter((p) => !(p.type === "property" && p.key === KEY));
  return [...rest, { type: "property", key: KEY, value: "true" }];
}

/** Cleartext to 127.0.0.1 only. A debug build keeps it everywhere, as Metro needs. */
function networkSecurityXml(debug) {
  return `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
${debug ? '  <base-config cleartextTrafficPermitted="true" />\n' : ""}  <domain-config cleartextTrafficPermitted="true">
    <domain includeSubdomains="false">127.0.0.1</domain>
  </domain-config>
</network-security-config>
`;
}

/** The manifest naming that config. */
function useNetworkSecurityConfig(manifest) {
  const app = manifest.manifest.application?.[0];
  if (app === undefined) throw new Error("android-phone-linux: no <application> in the manifest");
  app.$ = { ...app.$, "android:networkSecurityConfig": "@xml/network_security_config" };
  return manifest;
}

const ATTACHED = "android.hardware.usb.action.USB_ACCESSORY_ATTACHED";

/** What a laptop calls itself on the USB cable: packages/wire/src/phone-cable.ts's CABLE_IDENTITY. */
function accessoryFilterXml(model) {
  return `<?xml version="1.0" encoding="utf-8"?>
<resources>
  <usb-accessory manufacturer="Jarvis" model="${model}" />
</resources>
`;
}

/** Android offers to open the app when such a laptop is plugged in, and with the yes comes the
 *  permission to talk to it. */
function useAccessoryFilter(manifest) {
  const activities = manifest.manifest.application?.[0]?.activity ?? [];
  const main = activities.find((a) => a.$["android:name"] === ".MainActivity");
  if (main === undefined) throw new Error("android-phone-linux: no MainActivity in the manifest");
  const others = (main["intent-filter"] ?? []).filter(
    (f) => !f.action?.some((a) => a.$["android:name"] === ATTACHED),
  );
  main["intent-filter"] = [...others, { action: [{ $: { "android:name": ATTACHED } }] }];
  const data = (main["meta-data"] ?? []).filter((d) => d.$["android:name"] !== ATTACHED);
  main["meta-data"] = [
    ...data,
    { $: { "android:name": ATTACHED, "android:resource": "@xml/accessory_filter" } },
  ];
  return manifest;
}

function withResources(config, model) {
  const manifested = withAndroidManifest(config, (c) => {
    c.modResults = useAccessoryFilter(useNetworkSecurityConfig(c.modResults));
    return c;
  });
  return withDangerousMod(manifested, [
    "android",
    (c) => {
      for (const variant of ["main", "debug"]) {
        const dir = join(c.modRequest.platformProjectRoot, "app", "src", variant, "res", "xml");
        mkdirSync(dir, { recursive: true });
        const xml = networkSecurityXml(variant === "debug");
        writeFileSync(join(dir, "network_security_config.xml"), xml);
        if (variant === "main") {
          writeFileSync(join(dir, "accessory_filter.xml"), accessoryFilterXml(model));
        }
      }
      return c;
    },
  ]);
}

const withAndroidPhoneLinux = (config, { cableModel = "Jarvis Phone Setup" } = {}) =>
  withGradleProperties(withResources(config, cableModel), (c) => {
    c.modResults = setLegacyPackaging(c.modResults);
    return c;
  });

module.exports = withAndroidPhoneLinux;
module.exports.setLegacyPackaging = setLegacyPackaging;
module.exports.networkSecurityXml = networkSecurityXml;
module.exports.useNetworkSecurityConfig = useNetworkSecurityConfig;
module.exports.accessoryFilterXml = accessoryFilterXml;
module.exports.useAccessoryFilter = useAccessoryFilter;
