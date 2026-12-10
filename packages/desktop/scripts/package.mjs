// `pnpm package` — packages for whichever platform this is.
//
// Each platform is built on itself, and that is not a preference. The
// electronDist in electron-builder.yml points at node_modules/electron/dist,
// which holds the *host's* castLabs build — `--linux` from a Mac would wrap a
// darwin Electron in a Linux bundle without complaining. node-pty forces the
// same constraint independently: it ships no Linux prebuild, so its native
// binding is compiled by `pnpm bootstrap` on the machine that will ship it.
//
// So this dispatches rather than offering a choice, and says so when it is
// asked for something it cannot honestly produce.
import { spawn, spawnSync } from "node:child_process";

const TARGETS = { darwin: "package:mac", linux: "package:linux", win32: "package:win" };

const script = TARGETS[process.platform];
if (script === undefined) {
  console.error(
    `Nothing to package on ${process.platform}: Jarvis targets macOS (dmg), Linux (AppImage) ` +
      "and Windows (a folder), and each is built on its own platform.",
  );
  process.exit(1);
}

// macOS only delivers notifications to a validly signed bundle whose identifier is its own, so
// the packaged .app is checked here and a bad signature fails the run (electron-builder signs it
// ad hoc: `identity: "-"`).
function verifySignature() {
  const app = "release/mac-arm64/Jarvis.app";
  const run = (args) => spawnSync("codesign", args, { encoding: "utf8" });
  const verify = run(["--verify", "--deep", "--strict", app]);
  if (verify.status !== 0) {
    console.error(`codesign --verify failed for ${app}:\n${verify.stderr}`);
    return false;
  }
  const info = run(["-dv", app]);
  if (!/^Identifier=com\.jarvis\.desktop$/m.test(info.stderr)) {
    console.error(`${app} is not signed as com.jarvis.desktop:\n${info.stderr}`);
    return false;
  }
  return true;
}

const child = spawn("pnpm", ["run", script], { stdio: "inherit" });
child.on("close", (code) => {
  if ((code ?? 0) === 0 && process.platform === "darwin" && !verifySignature()) process.exit(1);
  process.exit(code ?? 0);
});
