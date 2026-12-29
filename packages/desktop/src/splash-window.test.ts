import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createSplash, type SplashDeps, type SplashWindow } from "./splash-window.js";

interface Setup {
  platform?: NodeJS.Platform;
  reducedMotion?: boolean;
  load?: () => Promise<void>;
  createThrows?: boolean;
}

function setup(options: Setup = {}) {
  const calls: string[] = [];
  const logs: string[] = [];
  const timers: { run: () => void; ms: number }[] = [];
  const opacities: number[] = [];
  let ready: () => void = () => undefined;
  let destroyed = false;
  let visible = false;
  let created: Parameters<SplashDeps["createWindow"]>[0] | undefined;
  // Electron throws on a destroyed window.
  const call = (name: string) => {
    if (destroyed) throw new Error(`${name} after destroy`);
    calls.push(name);
  };
  const window: SplashWindow = {
    loadFile: (path) => {
      call(`load ${path}`);
      return options.load?.() ?? Promise.resolve();
    },
    once: (_event, listener) => {
      ready = listener;
    },
    show: () => {
      call("show");
      visible = true;
    },
    hide: () => {
      call("hide");
      visible = false;
    },
    destroy: () => {
      call("destroy");
      destroyed = true;
    },
    moveTop: () => call("moveTop"),
    setOpacity: (value) => {
      call("setOpacity");
      opacities.push(value);
    },
    isDestroyed: () => destroyed,
    isVisible: () => visible,
  };
  const splash = createSplash({
    platform: options.platform ?? "darwin",
    page: "splash.html",
    createWindow: (windowOptions) => {
      if (options.createThrows) throw new Error("no display");
      created = windowOptions;
      return window;
    },
    reducedMotion: () => options.reducedMotion ?? false,
    setTimer: (run, ms) => timers.push({ run, ms }),
    log: (line) => logs.push(line),
  });
  /** Runs every timer, and those they start; the total time asked for. */
  const runTimers = () => {
    let total = 0;
    for (let timer = timers.shift(); timer !== undefined; timer = timers.shift()) {
      total += timer.ms;
      timer.run();
    }
    return total;
  };
  return {
    splash,
    calls,
    logs,
    opacities,
    runTimers,
    ready: () => ready(),
    options: () => created,
  };
}

describe("createSplash", () => {
  it("is a small frameless window the user cannot resize or close, with no preload", () => {
    const { options } = setup();
    expect(options()).toMatchObject({
      width: 440,
      height: 300,
      center: true,
      frame: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      closable: false,
      skipTaskbar: true,
      show: false,
      backgroundColor: "#0b0d12",
      webPreferences: { sandbox: true },
    });
    expect(options()?.webPreferences?.preload).toBeUndefined();
  });

  it("loads its page and shows once ready", () => {
    const { calls, ready } = setup();
    expect(calls).toEqual(["load splash.html"]);
    ready();
    expect(calls).toContain("show");
  });

  it("is never shown when hidden before it is ready", () => {
    const { splash, calls, ready } = setup();
    splash.hide();
    ready();
    expect(calls).not.toContain("show");
  });

  it("hides without ever destroying the window", () => {
    const { splash, calls, ready, runTimers } = setup();
    ready();
    splash.hide();
    splash.hide();
    runTimers();
    expect(calls).toContain("hide");
    expect(calls).not.toContain("destroy");
  });

  it("finish goes on top, fades over 280 ms, then destroys", () => {
    const { splash, calls, opacities, ready, runTimers } = setup();
    ready();
    splash.finish();
    expect(calls).toContain("moveTop");
    expect(calls).not.toContain("destroy");
    expect(runTimers()).toBe(280);
    expect(opacities).toEqual([...opacities].sort((a, b) => b - a));
    expect(opacities.at(-1)).toBe(0);
    expect(calls.at(-1)).toBe("destroy");
  });

  it.each([
    ["on Linux, which has no window opacity", { platform: "linux" as const }],
    ["with reduced motion", { reducedMotion: true }],
  ])("finish destroys at once %s", (_name, options) => {
    const { splash, calls, opacities, ready } = setup(options);
    ready();
    splash.finish();
    expect(calls.at(-1)).toBe("destroy");
    expect(opacities).toEqual([]);
  });

  it("finish is safe to call twice, and hide after it", () => {
    const { splash, calls, ready, runTimers } = setup();
    ready();
    splash.finish();
    splash.finish();
    runTimers();
    splash.finish();
    splash.hide();
    expect(calls.filter((c) => c === "destroy")).toHaveLength(1);
  });

  it("finish before ready destroys at once and never shows", () => {
    const { splash, calls, ready } = setup();
    splash.finish();
    ready();
    expect(calls).toEqual(["load splash.html", "destroy"]);
  });

  it("finish after hide destroys at once, without a fade", () => {
    const { splash, calls, ready } = setup();
    ready();
    splash.hide();
    splash.finish();
    expect(calls.at(-1)).toBe("destroy");
    expect(calls).not.toContain("setOpacity");
  });

  it("logs a page that fails to load, and neither shows nor destroys the window", async () => {
    const { calls, logs, ready } = setup({ load: () => Promise.reject(new Error("gone")) });
    await new Promise((resolve) => setImmediate(resolve));
    ready();
    expect(logs.join("\n")).toContain("gone");
    expect(calls).not.toContain("show");
    expect(calls).not.toContain("destroy");
  });

  it("logs a window that fails to open, and hide and finish still work", () => {
    const { splash, logs } = setup({ createThrows: true });
    splash.hide();
    splash.finish();
    expect(logs.join("\n")).toContain("no display");
  });
});

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");

describe("main.ts: the splash window", () => {
  const main = read("./main.ts");
  const at = (text: string) => {
    const index = main.indexOf(text);
    expect(index, text).toBeGreaterThan(-1);
    return index;
  };

  it("opens after the daemon and second-instance return, after the menu", () => {
    expect(at("const splash = createSplash(")).toBeGreaterThan(
      at("if (launchingDaemon || !onlyInstance) return;"),
    );
    expect(at("const splash = createSplash(")).toBeGreaterThan(at("Menu.setApplicationMenu("));
    expect(at("const splash = createSplash(")).toBeLessThan(at("await mode.launch("));
  });

  it("leaves as soon as the main window shows", () => {
    expect(main).toMatch(/window\.show\(\);\s*splash\.finish\(\);/);
  });

  it("is hidden, not destroyed, before each dialog shown while starting", () => {
    expect(main).toMatch(
      /async chooseFallback\(failure\) \{\s*splash\.hide\(\);\s*const answer = await dialog\./,
    );
    expect(main).toMatch(/async showError\(title, body\) \{\s*splash\.hide\(\);\s*dialog\./);
    expect(main).toMatch(/splash\.hide\(\);\s*dialog\.showErrorBox\("Jarvis failed to start"/);
    expect(main.match(/splash\.finish\(\)/g)).toHaveLength(1);
  });

  it("does not hold up a quit while it cannot be closed", () => {
    expect(main).toMatch(/app\.once\("before-quit", \(\) => \{[^}]*setClosable\(true\)/);
  });
});

describe("splash.html", () => {
  const html = read("../renderer/splash.html");
  const css = read("../renderer/splash.css");

  it("is static, with a policy that allows only its own styles and fonts", () => {
    expect(html).toContain(`content="default-src 'none'; style-src 'self'; font-src 'self'"`);
    expect(html).not.toMatch(/<script|<style|\sstyle=|\son\w+=/);
    expect(html).toContain('href="vendor/fonts.css"');
    expect(html).toContain('href="./splash.css"');
  });

  it("says it is still opening only after 2 seconds, with reduced motion too", () => {
    expect(html).toContain('<p class="slow">Opening your workspace…</p>');
    expect(css).toMatch(/\.slow \{[^}]*animation: appear \S+ 2s both;/);
    expect(css).toMatch(/prefers-reduced-motion: reduce[\s\S]*\.slow \{\s*animation-duration: 0s;/);
  });
});
