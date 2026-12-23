// Spike: removes expo-notifications' own FirebaseMessagingService so Jarvis's one handles every message.
"use strict";
const { withAndroidManifest } = require("expo/config-plugins");

const withPushSpike = (config) =>
  withAndroidManifest(config, (c) => {
    const m = c.modResults.manifest;
    m.$["xmlns:tools"] = "http://schemas.android.com/tools";
    const app = m.application[0];
    app.service = app.service ?? [];
    app.service.push({
      $: { "android:name": "expo.modules.notifications.service.ExpoFirebaseMessagingService", "tools:node": "remove" },
    });
    return c;
  });

module.exports = withPushSpike;
