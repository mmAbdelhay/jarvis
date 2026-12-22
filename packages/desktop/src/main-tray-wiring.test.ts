import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// main.ts is Electron-bound and not loaded in tests; this pins the wiring the tray relies on
// (tray.ts and tray-state.ts are tested on their own).
const main = readFileSync(fileURLToPath(new URL("./main.ts", import.meta.url)), "utf8");

describe("main.ts: the tray icon", () => {
  it("goes with the window, and closing the window still quits", () => {
    expect(main).toMatch(
      /window\.on\("closed", \(\) => \{[^}]*trayState\.stop\(\);[^}]*tray\.destroy\(\);/,
    );
    expect(main).toContain('app.on("window-all-closed", () => app.quit());');
  });
  it("leaves the app icon's number to chat alone, and gives the tray the same count", () => {
    expect(main).toContain("app.setBadgeCount(n);");
    expect(main).toContain("trayState.setChatUnread(n);");
  });
  it("feeds it every core push", () => {
    expect(main).toContain("trayState.handle(channel, payload);");
  });
  it("reads again for another core or a restarted jarvisd", () => {
    expect(main).toContain('window.webContents.on("did-finish-load", refreshUnread);');
    expect(main).toMatch(
      /onConnectionChange\(\(state\) => \{\s*if \(state\.kind === "connected"\) refreshUnread\(\);/,
    );
    expect(main.match(/followConnection\(/g)?.length).toBe(2);
  });
  it("opens a page once the window has loaded", () => {
    expect(main).toContain('whenLoaded(window, () => local("tray:open", { target }))');
  });
});
