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

const addNoBuildPaths = (gradle) => (gradle.includes(MARK) ? gradle : `${gradle}\n${BLOCK}`);

module.exports = (config) =>
  withProjectBuildGradle(config, (c) => {
    c.modResults.contents = addNoBuildPaths(c.modResults.contents);
    return c;
  });
module.exports.addNoBuildPaths = addNoBuildPaths;
