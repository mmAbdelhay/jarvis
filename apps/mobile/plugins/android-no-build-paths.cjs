// The compiler writes the full path of some headers into the app's native libraries, and that path
// starts with the home folder, and so the user name, of whoever built it. It becomes /build.
const { withProjectBuildGradle } = require("expo/config-plugins");

const MARK = "// jarvis: no build paths";
const BLOCK = `${MARK}
subprojects { p ->
  ["com.android.application", "com.android.library"].each { id ->
    p.plugins.withId(id) {
      def map = "-ffile-prefix-map=\${System.getProperty('user.home')}=/build"
      p.android.defaultConfig.externalNativeBuild.cmake.cFlags map
      p.android.defaultConfig.externalNativeBuild.cmake.cppFlags map
    }
  }
}
`;

// Before the first `apply plugin`: React Native's root plugin sets the app module up right there,
// and what comes after it reaches the libraries only.
function addNoBuildPaths(gradle) {
  if (gradle.includes(MARK)) return gradle;
  const at = gradle.search(/^apply plugin:/m);
  if (at === -1) throw new Error("android-no-build-paths: no `apply plugin` in build.gradle");
  return `${gradle.slice(0, at)}${BLOCK}\n${gradle.slice(at)}`;
}

module.exports = (config) =>
  withProjectBuildGradle(config, (c) => {
    c.modResults.contents = addNoBuildPaths(c.modResults.contents);
    return c;
  });
module.exports.addNoBuildPaths = addNoBuildPaths;
