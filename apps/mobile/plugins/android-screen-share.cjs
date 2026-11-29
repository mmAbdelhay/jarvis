// Fix round 1 (I2): Android screen share. Android 10+ requires a running
// foreground service of type mediaProjection before MediaProjection may
// capture; react-native-webrtc ships one (MediaProjectionService, declared in
// its own manifest) but only starts it when
// WebRTCModuleOptions.enableMediaProjectionService is set before the module
// loads. This plugin sets it in MainApplication.onCreate and adds the
// permissions the service needs (FOREGROUND_SERVICE, its mediaProjection type
// on Android 14+, and POST_NOTIFICATIONS for its ongoing notification on 13+).
//
// Plain CommonJS so the Expo config loader can require it with no build step;
// types in android-screen-share.d.cts.
"use strict";
const { AndroidConfig, withMainApplication } = require("expo/config-plugins");

const PERMISSIONS = [
  "android.permission.FOREGROUND_SERVICE",
  "android.permission.FOREGROUND_SERVICE_MEDIA_PROJECTION",
  "android.permission.POST_NOTIFICATIONS",
];
const IMPORT = "com.oney.WebRTCModule.WebRTCModuleOptions";
const FLAG = "WebRTCModuleOptions.getInstance().enableMediaProjectionService = true";

/** MainApplication source with the import and the flag added (idempotent). */
function enableMediaProjection(src, language) {
  if (src.includes("enableMediaProjectionService")) return src;
  const java = language === "java";
  const end = java ? ";" : "";
  const pkg = /^package [\w.]+;?[ \t]*$/m.exec(src);
  if (pkg === null) throw new Error("android-screen-share: no package line in MainApplication");
  const call = java ? /super\.onCreate\(\);/ : /super\.onCreate\(\)/;
  const found = call.exec(src);
  if (found === null)
    throw new Error("android-screen-share: no super.onCreate() in MainApplication");
  const indent = /([ \t]*)$/.exec(src.slice(0, found.index))?.[1] ?? "    ";
  const at = found.index + found[0].length;
  const withFlag = `${src.slice(0, at)}\n${indent}${FLAG}${end}${src.slice(at)}`;
  const after = pkg.index + pkg[0].length;
  return `${withFlag.slice(0, after)}\n\nimport ${IMPORT}${end}${withFlag.slice(after)}`;
}

function withAndroidScreenShare(config) {
  config = withMainApplication(config, (c) => {
    c.modResults.contents = enableMediaProjection(c.modResults.contents, c.modResults.language);
    return c;
  });
  return AndroidConfig.Permissions.withPermissions(config, PERMISSIONS);
}

module.exports = withAndroidScreenShare;
module.exports.withAndroidScreenShare = withAndroidScreenShare;
module.exports.enableMediaProjection = enableMediaProjection;
module.exports.PERMISSIONS = PERMISSIONS;
