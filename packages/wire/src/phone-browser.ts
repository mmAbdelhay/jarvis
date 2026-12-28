// phoneBrowser:* — the Chromium in the phone's own Linux, seen and driven from the phone app.
// Answers are data: the app words each refusal itself.
// Page text, addresses and typed text travel only between that app and that core.

export const PHONE_BROWSER_MAX_URL = 4096;
export const PHONE_BROWSER_MAX_TEXT = 10_000;
/** Times one key can be pressed in a call: a long correction by the soft keyboard. */
export const PHONE_BROWSER_MAX_KEY_REPEAT = 200;
export const PHONE_BROWSER_MAX_TABS = 8;
export const PHONE_BROWSER_MAX_UPLOADS = 10;

export const PHONE_BROWSER_KEYS = [
  "Enter",
  "Backspace",
  "Delete",
  "Tab",
  "Escape",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
  "PageUp",
  "PageDown",
] as const;
export type PhoneBrowserKey = (typeof PHONE_BROWSER_KEYS)[number];

export type PhoneBrowserRefusal =
  | "not-available"
  | "no-pack"
  | "no-project"
  | "invalid"
  /** A jarvis-browser script holds the project profiles. */
  | "in-use"
  | "not-running"
  | "failed";

/** `width` and `height` are CSS pixels of the page; `scale` is its device pixel ratio. */
export type PhoneBrowserViewport = { width: number; height: number; scale: number };

export type PhoneBrowserTab = { id: string; title: string; url: string };

export type PhoneBrowserState = {
  running: boolean;
  project: string | null;
  tabs: PhoneBrowserTab[];
  activeTab: string | null;
  url: string;
  loading: boolean;
  canBack: boolean;
  canForward: boolean;
  /** Kept running while nobody is looking. */
  kept: boolean;
  dialog: {
    type: "alert" | "confirm" | "prompt" | "beforeunload";
    message: string;
    defaultPrompt: string;
  } | null;
  /** The page asked for a file. */
  chooser: { multiple: boolean } | null;
  /** The last thing worth saying once; a new one has a new id. */
  notice: {
    id: number;
    kind: "certificate" | "load-failed" | "blocked" | "downloaded" | "download-failed";
    detail: string;
  } | null;
};

export type PhoneBrowserFrame = { data: string; width: number; height: number };

export type PhoneBrowserResult<T = object> =
  | ({ ok: true } & T)
  | { ok: false; reason: PhoneBrowserRefusal };

export type PhoneBrowserUpdate = {
  /** Passed back as `after`; the call waits until there is something newer. */
  revision: number;
  state: PhoneBrowserState;
  /** A JPEG in base64, only when it is newer than `after`. */
  frame: PhoneBrowserFrame | null;
};

/** One entry of a project folder, for choosing a file to upload. */
export type PhoneBrowserFile = { name: string; dir: boolean };
