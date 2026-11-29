// B2: the main-process half of a call's media access. Nothing here imports
// electron, so it is testable in Node; main.ts binds it to systemPreferences
// and desktopCapturer.
//
// The renderer may open the camera or microphone only right after a click
// armed exactly those kinds while a call is live (one grant per arm), and may
// share only the screen or window the user picked from Jarvis's own picker.

/** How long a click keeps the camera/microphone armed for getUserMedia. */
export const MEDIA_ARM_MS = 15_000;
/** How long a picked screen stays available to getDisplayMedia. */
export const PICK_MS = 30_000;
const MAX_SOURCES = 32;
const MAX_SOURCE_NAME = 128;

export type MediaKinds = { audio: boolean; video: boolean };
export type ScreenSource = { id: string; name: string; thumbnail: string };

type CapturerSource = { id: string; name: string; thumbnail: { toDataURL(): string } };

export type CallMediaDeps<S extends CapturerSource> = {
  platform: NodeJS.Platform;
  /** systemPreferences.askForMediaAccess (macOS only). */
  askForMediaAccess(kind: "microphone" | "camera"): Promise<boolean>;
  /** desktopCapturer.getSources for screens and windows. */
  getSources(): Promise<S[]>;
  /** The daemon has a call that is not over (call:status). */
  callLive(): Promise<boolean>;
  now?(): number;
};

export type CallMedia<S extends CapturerSource> = {
  /** Called from the renderer's click handler. False when the OS refused. */
  arm(kinds: MediaKinds): Promise<boolean>;
  /** The permission handler's answer for a "media" request of these types; a yes uses the arm. */
  allowsMedia(mediaTypes: readonly string[]): boolean;
  /** The permission-check handler's answer for one media type (does not use the arm). */
  checkMedia(mediaType: string): boolean;
  /** A picked source is waiting for getDisplayMedia. */
  hasPick(): boolean;
  sources(): Promise<ScreenSource[]>;
  /** The user picked one of the listed sources. */
  pick(id: string): boolean;
  /** The picked source, once; the display-media handler's answer. */
  takeSource(): S | undefined;
};

export function createCallMedia<S extends CapturerSource>(deps: CallMediaDeps<S>): CallMedia<S> {
  const now = deps.now ?? Date.now;
  let armed: (MediaKinds & { until: number }) | undefined;
  let listed = new Map<string, S>();
  let picked: { source: S; until: number } | undefined;

  return {
    async arm(kinds) {
      armed = undefined;
      if (!kinds.audio && !kinds.video) return false;
      if (!(await deps.callLive().catch(() => false))) return false;
      if (deps.platform === "darwin") {
        if (kinds.audio && !(await deps.askForMediaAccess("microphone"))) return false;
        if (kinds.video && !(await deps.askForMediaAccess("camera"))) return false;
      }
      armed = { audio: kinds.audio, video: kinds.video, until: now() + MEDIA_ARM_MS };
      return true;
    },
    allowsMedia(mediaTypes) {
      if (armed === undefined || now() > armed.until || mediaTypes.length === 0) return false;
      const kinds = armed;
      const ok = mediaTypes.every((t) =>
        t === "audio" ? kinds.audio : t === "video" ? kinds.video : false,
      );
      if (ok) armed = undefined;
      return ok;
    },
    checkMedia(mediaType) {
      if (armed === undefined || now() > armed.until) return false;
      return mediaType === "audio" ? armed.audio : mediaType === "video" ? armed.video : false;
    },
    hasPick() {
      return picked !== undefined && now() <= picked.until;
    },
    async sources() {
      const all = (await deps.getSources()).slice(0, MAX_SOURCES);
      listed = new Map(all.map((s) => [s.id, s]));
      return all.map((s) => {
        const url = s.thumbnail.toDataURL();
        return {
          id: s.id,
          name: [...s.name].slice(0, MAX_SOURCE_NAME).join(""),
          thumbnail: url.startsWith("data:image/") ? url : "",
        };
      });
    },
    pick(id) {
      const source = listed.get(id);
      if (source === undefined) return false;
      picked = { source, until: now() + PICK_MS };
      return true;
    },
    takeSource() {
      const p = picked;
      picked = undefined;
      return p !== undefined && now() <= p.until ? p.source : undefined;
    },
  };
}
