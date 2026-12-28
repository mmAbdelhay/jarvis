// The wire format between the terminal page (inside the WebView) and the
// native host (Task 6, task-6-brief.md). `PageMessage` is everything the
// page may post to native; `NativeMessage` is everything native may post to
// the page. Both directions are parsed/encoded field-by-field — never
// forwarded as opaque JSON — so a compromised or confused page can only
// ever produce one of these three shapes (rule 5, global-constraints.md).

/** What the terminal's last lines ask of the user; never the lines. */
export type ScreenHint = "code" | "signin" | "offline";

export type PageMessage =
  | { t: "ready"; cols: number; rows: number }
  | { t: "resize"; cols: number; rows: number }
  | { t: "modes"; applicationCursor: boolean; alternate?: boolean }
  // Bug 9: a touch-drag scroll gesture in the alternate screen buffer,
  // while some program has mouse tracking on — carries only a synthesized
  // direction, never anything read from the terminal's own content. The
  // native side turns this into a `terminal:input`/`session:input` SGR
  // mouse-wheel escape sequence.
  | { t: "wheel"; direction: "up" | "down" }
  // Wide layout (Task 4 fix round 1): the browser build's current mouse
  // selection ("" once cleared). Written to the clipboard on the user's
  // copy chord only; never sent to the pty or any RPC.
  | { t: "selection"; text: string }
  // Where the viewport is: scrolled back from the newest line or not, and
  // whether the shell has marked any command prompts to jump between.
  // Geometry and one bit, never terminal text.
  | { t: "view"; back: boolean; commands: boolean; hint?: ScreenHint; failed?: boolean }
  // A link the user's own tap landed on; `long` offers to copy it.
  | { t: "link"; url: string; long?: boolean }
  // Whether the last find matched — the query was the user's own.
  | { t: "found"; ok: boolean };

export type NativeMessage =
  | { t: "write"; data: string }
  | { t: "reset" }
  | { t: "fit" }
  // Bug 8: the pty's real size, once known — the page resizes its
  // terminal to exactly this rather than fitting to the WebView's own
  // dimensions, so a phone attaching to a pane the desktop already sized
  // renders it correctly instead of garbling wrapped lines.
  | { t: "size"; cols: number; rows: number }
  // Fit toggle: forget the fixed size and fit the WebView again; the
  // screen sends the pty that fitted size itself.
  | { t: "free" }
  // After a copy: drop the selection, so the next Ctrl+C interrupts again.
  | { t: "clearSelection" }
  // Getting around the scrollback.
  | { t: "jump"; to: "latest" | "prevCommand" | "nextCommand" }
  | { t: "find"; query: string; direction: "next" | "prev" };

const MAX_TEXT_LENGTH = 256;
/** The longest selection the page posts (it cuts longer ones). */
export const MAX_SELECTION_CHARS = 100_000;
// A selection message's own envelope: {"t":"selection","text":""} plus
// JSON escaping headroom (a control character escapes to 6 chars).
const MAX_SELECTION_MESSAGE_LENGTH = MAX_SELECTION_CHARS * 6 + 64;

function isDimension(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 1000;
}

export function parsePageMessage(text: unknown): PageMessage | undefined {
  if (typeof text !== "string" || text.length > MAX_SELECTION_MESSAGE_LENGTH) {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return undefined;
  }
  const obj = parsed as Record<string, unknown>;
  // Only a selection may be long; every other message stays tiny.
  if (obj.t !== "selection" && obj.t !== "link" && text.length > MAX_TEXT_LENGTH) return undefined;
  switch (obj.t) {
    case "ready":
    case "resize":
      if (isDimension(obj.cols) && isDimension(obj.rows)) {
        return { t: obj.t, cols: obj.cols, rows: obj.rows };
      }
      return undefined;
    case "modes":
      if (typeof obj.applicationCursor === "boolean") {
        return {
          t: "modes",
          applicationCursor: obj.applicationCursor,
          ...(obj.alternate === true ? { alternate: true } : {}),
        };
      }
      return undefined;
    case "selection":
      if (typeof obj.text === "string" && obj.text.length <= MAX_SELECTION_CHARS) {
        return { t: "selection", text: obj.text };
      }
      return undefined;
    case "view":
      if (typeof obj.back === "boolean" && typeof obj.commands === "boolean") {
        const { hint } = obj;
        return {
          t: "view",
          back: obj.back,
          commands: obj.commands,
          ...(hint === "code" || hint === "signin" || hint === "offline" ? { hint } : {}),
          ...(obj.failed === true ? { failed: true } : {}),
        };
      }
      return undefined;
    case "link":
      // Checked again here: only the web's own schemes ever reach the phone.
      if (typeof obj.url === "string" && /^https?:\/\/[^\s]{1,4096}$/.test(obj.url)) {
        return { t: "link", url: obj.url, ...(obj.long === true ? { long: true } : {}) };
      }
      return undefined;
    case "found":
      if (typeof obj.ok === "boolean") return { t: "found", ok: obj.ok };
      return undefined;
    case "wheel":
      if (obj.direction === "up" || obj.direction === "down") {
        return { t: "wheel", direction: obj.direction };
      }
      return undefined;
    default:
      return undefined;
  }
}

export function encodeNativeMessage(message: NativeMessage): string {
  return JSON.stringify(message);
}

/**
 * The web build's terminal is a sandboxed `srcdoc` iframe (Task 13), so its
 * messages arrive on the app's own `window` alongside anything else any
 * other frame or window posts there. Only a message whose `source` is that
 * iframe's own `contentWindow` is parsed — and then through the same
 * field-by-field `parsePageMessage`, never forwarded raw. A frame with no
 * window yet (`null`/`undefined`) matches nothing.
 */
export function parseFrameMessage(
  event: { source: unknown; data: unknown },
  frameWindow: unknown,
): PageMessage | undefined {
  if (frameWindow === null || frameWindow === undefined) return undefined;
  if (event.source !== frameWindow) return undefined;
  return parsePageMessage(event.data);
}
