// Phone push: expo-notifications registers its own FirebaseMessagingService, which would compete
// with modules/jarvis-connected's JarvisMessagingService (that one extends it and handles every
// message). Remove the stock registration from the merged manifest. Idempotent.
//
// Plain CommonJS so the Expo config loader can require it with no build step.
"use strict";
const { withAndroidManifest } = require("expo/config-plugins");

const EXPO_SERVICE = "expo.modules.notifications.service.ExpoFirebaseMessagingService";
const TOOLS_NS = "http://schemas.android.com/tools";

/** The manifest with `tools:node="remove"` on expo's messaging service, added once. */
function removeExpoMessagingService(manifest) {
  const root = manifest.manifest;
  root.$ = { ...root.$, "xmlns:tools": TOOLS_NS };
  const app = root.application?.[0];
  if (app === undefined) throw new Error("android-push: no <application> in the manifest");
  const services = app.service ?? [];
  const present = services.some(
    (s) => s.$?.["android:name"] === EXPO_SERVICE && s.$?.["tools:node"] === "remove",
  );
  if (!present) {
    services.push({ $: { "android:name": EXPO_SERVICE, "tools:node": "remove" } });
  }
  app.service = services;
  return manifest;
}

function withAndroidPush(config) {
  return withAndroidManifest(config, (c) => {
    c.modResults = removeExpoMessagingService(c.modResults);
    return c;
  });
}

module.exports = withAndroidPush;
module.exports.removeExpoMessagingService = removeExpoMessagingService;
module.exports.withAndroidPush = withAndroidPush;
