import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// main.ts is Electron-bound and not loaded in tests; this pins the wiring the beta 5 alerts rely
// on (desktop-alerts.ts itself is tested on its own).
const main = readFileSync(fileURLToPath(new URL("./main.ts", import.meta.url)), "utf8");

describe("main.ts: native collaboration alerts", () => {
  it("never throttles the window, so a ring or a message sound plays while it is hidden", () => {
    expect(main).toMatch(/backgroundThrottling:\s*false/);
  });
  it("shows the core's collab:alert pushes natively, with the Dock bounce and frame flash", () => {
    expect(main).toContain("createDesktopAlerts(");
    expect(main).toMatch(/channel === "collab:alert"/);
    expect(main).toContain('app.dock?.bounce("critical")');
    expect(main).toContain("window.flashFrame(on)");
    expect(main).toContain('local("chat:openTarget", target)');
    expect(main).toContain('local("call:notificationAction"');
  });
});
