import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@jarvis/core/tracker": fileURLToPath(
        new URL("./packages/core/src/tracker/index.ts", import.meta.url),
      ),
      "@jarvis/core": fileURLToPath(new URL("./packages/core/src/index.ts", import.meta.url)),
      "@jarvis/partyline-host": fileURLToPath(
        new URL("./packages/partyline-host/src/index.ts", import.meta.url),
      ),
      "@jarvis/platform/tracker": fileURLToPath(
        new URL("./packages/platform/src/tracker/index.ts", import.meta.url),
      ),
      "@jarvis/platform": fileURLToPath(
        new URL("./packages/platform/src/index.ts", import.meta.url),
      ),
      "@jarvis/remote/listen": fileURLToPath(
        new URL("./packages/remote/src/listen.ts", import.meta.url),
      ),
      "@jarvis/remote": fileURLToPath(new URL("./packages/remote/src/index.ts", import.meta.url)),
      "@jarvis/rendezvous/node": fileURLToPath(
        new URL("./packages/rendezvous/src/node.ts", import.meta.url),
      ),
      "@jarvis/rendezvous": fileURLToPath(
        new URL("./packages/rendezvous/src/index.ts", import.meta.url),
      ),
      "@jarvis/wire": fileURLToPath(new URL("./packages/wire/src/index.ts", import.meta.url)),
    },
  },
  test: {
    // partyline ships TypeScript sources and no build, so vite must transform them.
    server: { deps: { inline: ["partyline"] } },
    include: [
      "packages/*/src/**/*.test.ts",
      "packages/*/renderer/**/*.test.ts",
      "scripts/**/*.test.ts",
    ],
    // The programs inside the phone's Linux: unix sockets, file modes and paths. Never on Windows.
    exclude: [
      ...configDefaults.exclude,
      ...(process.platform === "win32" ? ["packages/phone-image/**"] : []),
    ],
    environment: "node",
    // Many tests run git, sqlite or real files: on the Windows runner, or on a machine whose
    // virus scanner reads every new file, one can pass 5 s on a busy run. A hung test still fails.
    testTimeout: 30_000,
    hookTimeout: 60_000,
    // Runs in every environment, and does nothing outside jsdom. See the
    // file for why xterm cannot be constructed in a jsdom test without it.
    setupFiles: ["./vitest.setup.ts"],
  },
});
