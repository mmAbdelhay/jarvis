import type { BrowserWindowConstructorOptions } from "electron";

/** The small window on screen while Jarvis starts (renderer/splash.html). */
export interface Splash {
  /** Takes it off screen for a dialog. Never destroys it: before the main window exists it is
   *  the only window, and closing the last window quits the app. */
  hide(): void;
  /** Fades it out and destroys it. Only once the main window is up. */
  finish(): void;
}

/** What is used of a BrowserWindow, so tests need no Electron. */
export interface SplashWindow {
  loadFile(path: string): Promise<void>;
  once(event: "ready-to-show", listener: () => void): unknown;
  show(): void;
  hide(): void;
  destroy(): void;
  moveTop(): void;
  setOpacity(opacity: number): void;
  isDestroyed(): boolean;
  isVisible(): boolean;
}

export interface SplashDeps {
  platform: NodeJS.Platform;
  /** splash.html's path. */
  page: string;
  createWindow(options: BrowserWindowConstructorOptions): SplashWindow;
  reducedMotion(): boolean;
  setTimer(run: () => void, ms: number): unknown;
  log(line: string): void;
}

const FADE_MS = 280;
const FADE_STEPS = 14;

const OPTIONS: BrowserWindowConstructorOptions = {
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
  webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
};

export function createSplash(deps: SplashDeps): Splash {
  const failed = (error: unknown): void =>
    deps.log(`splash: ${error instanceof Error ? error.message : String(error)}`);
  let window: SplashWindow;
  try {
    window = deps.createWindow(OPTIONS);
  } catch (error) {
    failed(error);
    return { hide: () => undefined, finish: () => undefined };
  }
  /** False once hidden, finished or unloadable: it must not appear after that. */
  let mayShow = true;
  let finished = false;
  window.once("ready-to-show", () => {
    if (mayShow && !window.isDestroyed()) window.show();
  });
  window.loadFile(deps.page).catch((error: unknown) => {
    mayShow = false;
    // Destroyed while loading is not a failure.
    if (!finished) failed(error);
  });

  const destroy = (): void => {
    if (!window.isDestroyed()) window.destroy();
  };
  const fade = (step: number): void => {
    if (window.isDestroyed()) return;
    window.setOpacity(1 - step / FADE_STEPS);
    if (step === FADE_STEPS) {
      destroy();
      return;
    }
    deps.setTimer(() => fade(step + 1), FADE_MS / FADE_STEPS);
  };

  return {
    hide() {
      mayShow = false;
      if (!window.isDestroyed()) window.hide();
    },
    finish() {
      if (finished) return;
      finished = true;
      mayShow = false;
      if (window.isDestroyed()) return;
      // Linux has no window opacity; reduced motion wants no fade.
      if (!window.isVisible() || deps.platform === "linux" || deps.reducedMotion()) {
        destroy();
        return;
      }
      window.moveTop();
      // The first step is one frame from now: full opacity is what is on screen already.
      deps.setTimer(() => fade(1), FADE_MS / FADE_STEPS);
    },
  };
}
