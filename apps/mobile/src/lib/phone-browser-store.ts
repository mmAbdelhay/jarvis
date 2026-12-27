// The browser screen's decisions: the picture loop, the input order and what a refusal means.
// The page lives in the phone's Linux (phoneBrowser:*); only its picture and address come here.
// Nothing typed or shown is kept or logged.
import type {
  PhoneBrowserFile,
  PhoneBrowserKey,
  PhoneBrowserRefusal,
  PhoneBrowserState,
  PhoneBrowserViewport,
} from "@jarvis/wire";
import type { RpcClient } from "./rpc-client";

export type BrowserFrame = { uri: string; width: number; height: number };

export type BrowserView = {
  mode: "starting" | "ready" | "stopped" | "refused";
  /** Why it was refused, or why the last request came to nothing. */
  reason: PhoneBrowserRefusal | undefined;
  state: PhoneBrowserState | undefined;
  frame: BrowserFrame | undefined;
};

export type Area = { width: number; height: number; scale: number };

export const ZOOMS = [1, 1.5, 2, 0.75] as const;

/** Below the bridge's own limit of 200 requests in 10 s, with room for typing and tapping. */
const FRAME_GAP_MS = 150;
const RETRY_MS = 1_500;
const IN_USE_RETRY_MS = 3_000;

/** What a soft keyboard's edit of the box means for the page's field, counted in characters. */
export function typingChange(previous: string, next: string): { erase: number; text: string } {
  const before = [...previous];
  const after = [...next];
  let same = 0;
  while (same < before.length && same < after.length && before[same] === after[same]) same++;
  return { erase: before.length - same, text: after.slice(same).join("") };
}

/** A touch on the view as fractions of the picture drawn in it, or undefined beside it. */
export function toPage(
  x: number,
  y: number,
  area: { width: number; height: number },
  frame: { width: number; height: number },
): { x: number; y: number } | undefined {
  const fit = Math.min(area.width / frame.width, area.height / frame.height);
  const width = frame.width * fit;
  const height = frame.height * fit;
  const px = (x - (area.width - width) / 2) / width;
  const py = (y - (area.height - height) / 2) / height;
  return px >= 0 && px <= 1 && py >= 0 && py <= 1 ? { x: px, y: py } : undefined;
}

export function viewportFor(area: Area, zoom: number): PhoneBrowserViewport {
  const clamp = (value: number, min: number, max: number) =>
    Math.round(Math.min(max, Math.max(min, value)));
  return {
    width: clamp(area.width / zoom, 200, 2400),
    height: clamp(area.height / zoom, 200, 3200),
    scale: Math.min(4, Math.max(0.5, area.scale * zoom)),
  };
}

type Answer = { ok: boolean; reason?: PhoneBrowserRefusal; value: Record<string, unknown> };

const REFUSALS: readonly string[] = [
  "not-available",
  "no-pack",
  "no-project",
  "invalid",
  "in-use",
  "not-running",
  "failed",
];
const NOTICES: readonly string[] = [
  "certificate",
  "load-failed",
  "blocked",
  "downloaded",
  "download-failed",
];
const DIALOGS: readonly string[] = ["alert", "confirm", "prompt", "beforeunload"];

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
const str = (value: unknown): string => (typeof value === "string" ? value : "");

export function parseState(value: unknown): PhoneBrowserState {
  const v = record(value);
  const dialog = record(v["dialog"]);
  const notice = record(v["notice"]);
  return {
    running: v["running"] === true,
    project: typeof v["project"] === "string" ? v["project"] : null,
    tabs: (Array.isArray(v["tabs"]) ? v["tabs"] : []).map((tab) => {
      const t = record(tab);
      return { id: str(t["id"]), title: str(t["title"]), url: str(t["url"]) };
    }),
    activeTab: typeof v["activeTab"] === "string" ? v["activeTab"] : null,
    url: str(v["url"]),
    loading: v["loading"] === true,
    canBack: v["canBack"] === true,
    canForward: v["canForward"] === true,
    kept: v["kept"] === true,
    dialog: DIALOGS.includes(str(dialog["type"]))
      ? {
          type: str(dialog["type"]) as "alert",
          message: str(dialog["message"]),
          defaultPrompt: str(dialog["defaultPrompt"]),
        }
      : null,
    chooser: v["chooser"] ? { multiple: record(v["chooser"])["multiple"] === true } : null,
    notice: NOTICES.includes(str(notice["kind"]))
      ? {
          id: Number(notice["id"]) || 0,
          kind: str(notice["kind"]) as "blocked",
          detail: str(notice["detail"]),
        }
      : null,
  };
}

export type PhoneBrowserStore = ReturnType<typeof createPhoneBrowserStore>;

export function createPhoneBrowserStore(deps: {
  client: Pick<RpcClient, "call">;
  project: string;
  sleep?: (ms: number) => Promise<void>;
}) {
  const sleep =
    deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const listeners = new Set<() => void>();
  let view: BrowserView = {
    mode: "starting",
    reason: undefined,
    state: undefined,
    frame: undefined,
  };
  let area: Area | undefined;
  let zoom = 0;
  let generation = 0;
  let active = false;
  let revision = 0;
  // Keys and text must arrive in the order they were typed.
  let queue: Promise<unknown> = Promise.resolve();
  let scrolled: { x: number; y: number; dx: number; dy: number } | undefined;

  function set(next: Partial<BrowserView>): void {
    view = { ...view, ...next };
    for (const listener of listeners) listener();
  }

  async function ask(
    channel: string,
    args: unknown[],
    options?: { timeoutMs?: number; whenNotOpen?: "reject" },
  ): Promise<Answer> {
    const result = await deps.client.call(
      `phoneBrowser:${channel}`,
      [deps.project, ...args],
      options,
    );
    if (!result.ok) return { ok: false, value: {} };
    const value = record(result.value);
    if (value["ok"] === true) return { ok: true, value };
    const reason = str(value["reason"]);
    return {
      ok: false,
      reason: (REFUSALS.includes(reason) ? reason : "failed") as PhoneBrowserRefusal,
      value,
    };
  }

  function refused(reason: PhoneBrowserRefusal): void {
    set({ mode: reason === "not-running" ? "stopped" : "refused", reason, frame: undefined });
  }

  async function loop(mine: number): Promise<void> {
    const size = area;
    if (size === undefined) return;
    set({ mode: view.frame ? "ready" : "starting", reason: undefined });
    let open = false;
    while (mine === generation) {
      if (!open) {
        const answer = await ask("open", [viewportFor(area ?? size, ZOOMS[zoom] ?? 1)], {
          timeoutMs: 120_000,
        });
        if (mine !== generation) return;
        if (answer.ok) {
          open = true;
          revision = 0;
          set({ mode: "ready", reason: undefined, state: parseState(answer.value["state"]) });
        } else if (answer.reason === "in-use") {
          refused("in-use");
          await sleep(IN_USE_RETRY_MS);
        } else if (answer.reason !== undefined) return refused(answer.reason);
        else await sleep(RETRY_MS);
        continue;
      }
      const answer = await ask("frame", [revision], { timeoutMs: 20_000 });
      if (mine !== generation) return;
      if (!answer.ok) {
        if (answer.reason === "in-use") {
          open = false;
          refused("in-use");
          await sleep(IN_USE_RETRY_MS);
        } else if (answer.reason !== undefined) return refused(answer.reason);
        else await sleep(RETRY_MS);
        continue;
      }
      const state = parseState(answer.value["state"]);
      // Stopped by the idle timer, by another screen or by a restart: not restarted unasked.
      if (!state.running) return set({ mode: "stopped", state, frame: undefined });
      revision = Number(answer.value["revision"]) || 0;
      const frame = record(answer.value["frame"]);
      set({
        mode: "ready",
        reason: undefined,
        state,
        ...(typeof frame["data"] === "string"
          ? {
              frame: {
                uri: `data:image/jpeg;base64,${frame["data"]}`,
                width: Number(frame["width"]) || 1,
                height: Number(frame["height"]) || 1,
              },
            }
          : {}),
      });
      await sleep(FRAME_GAP_MS);
    }
  }

  function start(): void {
    active = true;
    void loop(++generation);
  }

  /** One request after the other; a refusal is shown, never retried. */
  function send(channel: string, ...args: unknown[]): Promise<boolean> {
    const next = queue.then(async () => {
      // A tap kept for later would land on another page.
      const answer = await ask(channel, args, { whenNotOpen: "reject" });
      if (!answer.ok) set({ reason: answer.reason ?? "failed" });
      else if (view.reason !== undefined && view.mode === "ready") set({ reason: undefined });
      return answer.ok;
    });
    queue = next.catch(() => false);
    return next;
  }

  async function flushScroll(): Promise<void> {
    const next = scrolled;
    scrolled = undefined;
    if (next === undefined) return;
    const clamp = (value: number) => Math.min(10, Math.max(-10, value));
    await ask("scroll", [next.x, next.y, clamp(next.dx), clamp(next.dy)], {
      whenNotOpen: "reject",
    });
  }

  return {
    view: () => view,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    zoom: () => ZOOMS[zoom] ?? 1,
    start,
    /** The screen is not being looked at: no more pictures are asked for. */
    pause(): void {
      active = false;
      generation++;
    },
    setArea(next: Area): void {
      if (area && area.width === next.width && area.height === next.height) return;
      area = next;
      if (active) start();
    },
    cycleZoom(): void {
      zoom = (zoom + 1) % ZOOMS.length;
      if (active) start();
    },
    navigate: (url: string) => send("navigate", url),
    history: (action: "back" | "forward" | "reload") => send("history", action),
    tab: (action: "new" | "select" | "close", id?: string) =>
      send("tab", action, ...(id === undefined ? [] : [id])),
    tap: (x: number, y: number) => send("tap", x, y),
    /** Movements made while one is on its way are added up into the next. */
    scroll(x: number, y: number, dx: number, dy: number): void {
      if (scrolled) {
        scrolled.dx += dx;
        scrolled.dy += dy;
        return;
      }
      scrolled = { x, y, dx, dy };
      queue = queue.then(flushScroll, flushScroll);
    },
    typed(previous: string, next: string): void {
      const { erase, text } = typingChange(previous, next);
      if (erase > 0) void send("key", "Backspace", Math.min(erase, 200));
      if (text !== "") void send("text", text.slice(0, 10_000));
    },
    paste: (text: string) => (text === "" ? undefined : send("text", text.slice(0, 10_000))),
    key: (key: PhoneBrowserKey) => send("key", key),
    dialog: (accept: boolean, promptText?: string) =>
      send("dialog", accept, ...(promptText === undefined ? [] : [promptText])),
    chooseFiles: (paths: string[]) => send("upload", paths),
    keep: (kept: boolean) => send("keep", kept),
    async files(dir: string): Promise<PhoneBrowserFile[]> {
      const answer = await ask("files", [dir]);
      const files = answer.value["files"];
      return (Array.isArray(files) ? files : []).map((file) => ({
        name: str(record(file)["name"]),
        dir: record(file)["dir"] === true,
      }));
    },
    async stop(): Promise<void> {
      generation++;
      await send("stop");
      set({ mode: "stopped", frame: undefined });
    },
    async clear(): Promise<void> {
      generation++;
      if (await send("clear")) set({ mode: "stopped", frame: undefined });
      else if (active) start();
    },
  };
}
