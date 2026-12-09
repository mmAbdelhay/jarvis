// Beta 2: Android picture-in-picture for a live call. The main activity must declare
// android:supportsPictureInPicture="true" and handle the size/layout configuration changes that
// entering the floating window causes (otherwise Android recreates the activity and the call
// screen with it). modules/call-native arms auto-enter while a call is live. Idempotent.
//
// Plain CommonJS so the Expo config loader can require it with no build step.
"use strict";
const { withAndroidManifest } = require("expo/config-plugins");

const CHANGES = ["screenSize", "smallestScreenSize", "screenLayout", "orientation"];

/** The activity's attributes with PiP support and the config changes it needs (idempotent). */
function enablePictureInPicture(attrs) {
  const out = { ...attrs, "android:supportsPictureInPicture": "true" };
  const have = String(out["android:configChanges"] ?? "")
    .split("|")
    .filter((x) => x !== "");
  for (const c of CHANGES) if (!have.includes(c)) have.push(c);
  out["android:configChanges"] = have.join("|");
  return out;
}

function withAndroidCallPip(config) {
  return withAndroidManifest(config, (c) => {
    const app = c.modResults.manifest.application?.[0];
    const main = (app?.activity ?? []).find((a) => a.$?.["android:name"] === ".MainActivity");
    if (main === undefined) throw new Error("android-call-pip: no .MainActivity in the manifest");
    main.$ = enablePictureInPicture(main.$);
    return c;
  });
}

module.exports = withAndroidCallPip;
module.exports.enablePictureInPicture = enablePictureInPicture;
module.exports.withAndroidCallPip = withAndroidCallPip;
