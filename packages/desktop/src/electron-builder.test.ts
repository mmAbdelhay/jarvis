import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

// The packaging config is the one part of this app no unit test can exercise
// by running it — a wrong glob here produces a bundle that installs, launches
// and fails at the first session. These are the properties that were actually
// got wrong, each pinned so it stays got right.

async function config(): Promise<Record<string, never>> {
  return parse(await readFile("packages/desktop/electron-builder.yml", "utf8"));
}

describe("electron-builder.yml", () => {
  it("keeps only the host's own agent SDK runtime on each platform", async () => {
    // @anthropic-ai/claude-agent-sdk ships one ~200 MB runtime per platform
    // and pnpm installs all eight. The shared exclusion glob used to name
    // `linux`, which is how a Linux build would ship with no agent runtime at
    // all — and fail at the first session rather than at build time.
    const c = (await config()) as unknown as {
      mac: { files: string[] };
      linux: { files: string[] };
      files: string[];
    };

    expect(c.linux.files.join(" ")).not.toContain("claude-agent-sdk-linux-x64");
    expect(c.linux.files.join(" ")).toContain("darwin");
    expect(c.mac.files.join(" ")).not.toContain("claude-agent-sdk-darwin-arm64");
    expect(c.mac.files.join(" ")).toContain("linux");

    // And the shared block must not exclude any of them, or the per-platform
    // keeps below it are pointless.
    expect(c.files.join(" ")).not.toContain("claude-agent-sdk");
  });

  it("keeps the shared includes and exclusions in every platform's own files list", async () => {
    // A platform's `files:` replaces the shared list for that platform: the
    // task-25 mac package shipped renderer .ts sources, tests and
    // tsconfig.tsbuildinfo in app.asar because mac.files held only the
    // SDK exclusions (phase 2 fix-wave ruling).
    const c = (await config()) as unknown as {
      files: string[];
      mac: { files: string[] };
      win: { files: string[] };
      linux: { files: string[] };
    };
    for (const platform of [c.mac, c.win, c.linux]) {
      expect(platform.files.slice(0, c.files.length)).toEqual(c.files);
    }
    for (const exclusion of [
      "!dist/**/*.test.js",
      "!**/*.tsbuildinfo",
      "!dist/**/*.d.ts",
      "!renderer/**/*.ts",
      "!dist/renderer/**/*.ts",
    ]) {
      expect(c.mac.files).toContain(exclusion);
    }
    // Only what is listed is shipped: no renderer/*.ts, no scripts/.
    expect(c.mac.files.filter((glob) => !glob.startsWith("!"))).toEqual([
      "dist/**/*",
      "renderer/index.html",
      "renderer/popout.html",
      "renderer/styles.css",
      "renderer/splash.html",
      "renderer/splash.css",
      "renderer/vendor/**/*",
      "package.json",
    ]);
  });

  it("excludes the probe client from the bundle", async () => {
    // scripts/remote-probe.mjs is a manual-pass CLI tool, never imported by
    // main.ts — shipping it would be dead weight with no runtime path that
    // ever loads it.
    const c = (await config()) as unknown as { files: string[] };
    expect(c.files).toContain("!**/node_modules/@jarvis/remote/dist/probe-client.*");
  });

  it("excludes the probe CLI script and @jarvis/remote's TypeScript sources", async () => {
    // scripts/remote-probe.mjs (the manual-pass CLI's own entry point,
    // beside the excluded dist/probe-client.* above) and src/ (build
    // inputs — nothing at runtime reads them) are both dead weight in a
    // shipped app.
    const c = (await config()) as unknown as { files: string[] };
    expect(c.files).toContain("!**/node_modules/@jarvis/remote/scripts/**");
    expect(c.files).toContain("!**/node_modules/@jarvis/remote/src/**");
  });

  it("keeps the workspace packages' compiled test kits out of the bundle", async () => {
    // @jarvis/platform's tracker/__fixtures__ (fixture git repos, a fake
    // GitHub HTTP server) compiles into dist/ like everything else, but only
    // tests import it. The shared list carries the exclusion and the
    // shared-prefix test above carries it into every platform's own list.
    const c = (await config()) as unknown as {
      files: string[];
      mac: { files: string[] };
      win: { files: string[] };
      linux: { files: string[] };
    };
    const glob = "!**/node_modules/@jarvis/*/dist/**/__fixtures__/**";
    for (const files of [c.files, c.mac.files, c.win.files, c.linux.files]) {
      expect(files).toContain(glob);
    }
  });

  it("ships the renderer's runtime assets, both copies of vendor included", async () => {
    // index.html is loaded from the source tree, not from dist, so renderer/
    // is a runtime asset. A missing vendor file is not a crash — it is a
    // blank terminal, which is far harder to notice.
    const c = (await config()) as unknown as { files: string[] };
    for (const glob of [
      "renderer/index.html",
      "renderer/popout.html",
      "renderer/styles.css",
      "renderer/splash.html",
      "renderer/splash.css",
      "renderer/vendor/**/*",
    ]) {
      expect(c.files).toContain(glob);
    }
  });

  it("unpacks node-pty on every target", async () => {
    // dlopen() needs a real path and cannot read out of an asar archive. The
    // Linux binding is a source build in build/Release rather than a shipped
    // prebuild — same constraint, different directory, same glob.
    const c = (await config()) as unknown as { asarUnpack: string[] };
    expect(c.asarUnpack).toContain("**/node_modules/node-pty/**");
  });

  it("still does not rebuild native modules", async () => {
    // npmRebuild writes into the pnpm store's own copy of node-pty, and
    // node-pty's loader searches build/Release before prebuilds/ — so the
    // first packaging run on a machine silently changes what every later run
    // ships. See the comment in the file.
    const c = (await config()) as unknown as { npmRebuild: boolean };
    expect(c.npmRebuild).toBe(false);
  });

  it("builds an AppImage for Linux and a dmg for macOS", async () => {
    const c = (await config()) as unknown as {
      mac: { target: { target: string }[] };
      linux: { target: { target: string }[] };
    };
    expect(c.linux.target.map((t) => t.target)).toContain("AppImage");
    expect(c.mac.target.map((t) => t.target)).toContain("dmg");
  });

  it("names the Linux executable itself", async () => {
    // electron-builder derives it from the package name otherwise, and this
    // package is `@jarvis/desktop` — which becomes `@jarvisdesktop`, a name it
    // then refuses as unsafe in a file path. The whole AppImage build fails on
    // it, and only on Linux: macOS names the .app from productName.
    const c = (await config()) as unknown as { linux: { executableName: string } };
    expect(c.linux.executableName).toBe("jarvis");
    expect(c.linux.executableName).toMatch(/^[a-z0-9._-]+$/);
  });

  it("keeps the desktop entry and Electron's app_id in step", async () => {
    // Without the match the window manager cannot link the running window to
    // the launcher that started it, and the app shows up twice in the dock.
    //
    // The entry's name comes from package.json rather than from here —
    // desktopName is not a `linux:` key, and putting it there fails the whole
    // build on a schema error that names nothing.
    const c = (await config()) as unknown as { linux: { syncDesktopName: boolean } };
    expect(c.linux.syncDesktopName).toBe(true);

    const pkg = JSON.parse(await readFile("packages/desktop/package.json", "utf8")) as {
      desktopName: string;
    };
    expect(pkg.desktopName).toBe("jarvis.desktop");
  });

  it("points Linux at the PNG icon, not the icns", async () => {
    const c = (await config()) as unknown as { linux: { icon: string } };
    expect(c.linux.icon).toMatch(/\.png$/);
  });

  it("runs the VMP signing hook", async () => {
    // Without it the packaged app plays no DRM at all — Netflix answers a
    // development-signed client with E100.
    const c = (await config()) as unknown as { afterPack: string };
    expect(c.afterPack).toBe("scripts/vmp-sign.cjs");
  });

  it("ships the browser client's export beside the archive, at resources/web", async () => {
    // main.ts reads `<process.resourcesPath>/web` when packaged
    // (web-export.ts webExportDir); anywhere else and Settings says "not built".
    const c = (await config()) as unknown as { extraResources: unknown };
    expect(c.extraResources).toContainEqual({ from: "web", to: "web" });
  });

  it("ships the jarvisd launchers beside the archive, at resources/bin", async () => {
    // bin/jarvisd and bin/jarvisd.cmd find the app binary relative to
    // resources/bin (jarvisd-launcher.test.ts); anywhere else they cannot.
    const c = (await config()) as unknown as { extraResources: unknown };
    expect(c.extraResources).toContainEqual({ from: "bin", to: "bin" });
  });

  it("keeps the daemon and its CLI inside app.asar, where script-path.ts looks", async () => {
    // Packaged, the daemon runs as <resources>/app.asar/dist/src/daemon-main.js
    // and the CLI as .../dist/src/daemon/cli/jarvisd.js. Both come in through
    // dist/**; an exclusion that caught either would ship an app whose
    // background toggle starts nothing.
    const c = (await config()) as unknown as { files: string[] };
    expect(c.files).toContain("dist/**/*");
    for (const glob of c.files.filter((f) => f.startsWith("!"))) {
      expect(glob).not.toMatch(/daemon|dist\/\*\*\/\*\.js$/);
    }
  });

  it("builds the web export after packages/wire/dist exists, then copies it in", async () => {
    // `expo export` resolves @jarvis/wire through its dist/, which `tsc -b`
    // emits; the copy is what electron-builder's `from: web` picks up.
    const pkg = JSON.parse(await readFile("packages/desktop/package.json", "utf8")) as {
      scripts: { build: string };
    };
    const steps = pkg.scripts.build.split(" && ");
    const tsc = steps.indexOf("tsc -b ../../tsconfig.json");
    const exportWeb = steps.indexOf("pnpm --dir ../../apps/mobile export:web");
    const copyWeb = steps.indexOf("node scripts/copy-web.mjs");
    expect(tsc).toBeGreaterThanOrEqual(0);
    expect(exportWeb).toBeGreaterThan(tsc);
    expect(copyWeb).toBe(exportWeb + 1);
  });

  it("ships the partyline rooms host bundle and its licence", async () => {
    const c = (await config()) as unknown as {
      extraResources: { from: string; to: string; filter?: string[] }[];
    };
    const entry = c.extraResources.find((r) => r.to === "partyline-host");
    expect(entry?.filter).toEqual(expect.arrayContaining(["index.mjs", "LICENSE-partyline"]));
  });

  it("bundles the Cloudflare relay Worker after tsc and ships it", async () => {
    const pkg = JSON.parse(await readFile("packages/desktop/package.json", "utf8")) as {
      scripts: { build: string };
    };
    const steps = pkg.scripts.build.split(" && ");
    expect(steps.indexOf("pnpm --filter @jarvis/rendezvous bundle")).toBeGreaterThan(
      steps.indexOf("tsc -b ../../tsconfig.json"),
    );
    const c = (await config()) as unknown as {
      extraResources: { from: string; to: string; filter?: string[] }[];
    };
    const entry = c.extraResources.find((r) => r.to === "rendezvous-worker");
    expect(entry).toEqual({
      from: "../rendezvous/dist",
      to: "rendezvous-worker",
      filter: ["relay-worker.mjs"],
    });
  });
});
