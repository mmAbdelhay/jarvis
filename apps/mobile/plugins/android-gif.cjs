// Chat GIFs (beta 6): React Native's Image animates GIFs on Android only when Fresco's
// animated-gif support is built in, which the Expo template switches on with the gradle
// property `expo.gif.enabled`. This plugin sets it to true whatever the template says, so a
// GIF message plays instead of showing its first frame.
//
// Plain CommonJS so the Expo config loader can require it with no build step.
"use strict";
const { withGradleProperties } = require("expo/config-plugins");

const KEY = "expo.gif.enabled";

/** Sets `expo.gif.enabled=true` in android/gradle.properties (replacing any other value). */
function setGif(properties) {
  const rest = properties.filter((p) => !(p.type === "property" && p.key === KEY));
  return [...rest, { type: "property", key: KEY, value: "true" }];
}

const withAndroidGif = (config) =>
  withGradleProperties(config, (c) => {
    c.modResults = setGif(c.modResults);
    return c;
  });

module.exports = withAndroidGif;
module.exports.setGif = setGif;
module.exports.withAndroidGif = withAndroidGif;
