// Beta 2: the picture-in-picture view: whoever is talking, my camera, the latest caption and
// mic / camera / hang up, in a small always-on-top window (design/collab/beta2/call-extras.html 06b).
// Built in the PiP's own document by the main renderer; the videos show the same MediaStreams the
// call already holds (no copy, no second connection). Drag anywhere that is not a button;
// double-click (or Enter) goes back to the full call.

import type { MESSAGES } from "../src/messages.js";
import type { CallWin, PipView } from "./call-popout.js";
import { icon } from "./collab-icons.js";

type Strings = ReturnType<typeof MESSAGES.callExtrasUi>["pip"];

export type PipSource = {
  speaker(): { label: string; stream: MediaStream | null; showVideo: boolean } | undefined;
  self(): { stream: MediaStream | null; showVideo: boolean };
  caption(): { name: string; text: string } | undefined;
  mic(): boolean;
  cam(): boolean;
  labels: { mute: string; unmute: string; cameraOff: string; cameraOn: string; hangUp: string };
  toggleMic(): void;
  toggleCam(): void;
  hangup(): void;
  dock(): void;
};

export function createPipView(strings: Strings, src: PipSource): PipView {
  let nodes:
    | {
        main: HTMLVideoElement;
        mine: HTMLVideoElement;
        name: HTMLElement;
        caption: HTMLElement;
        mic: HTMLButtonElement;
        cam: HTMLButtonElement;
      }
    | undefined;
  let stop: (() => void) | undefined;

  const setStream = (v: HTMLVideoElement, s: MediaStream | null, show: boolean): void => {
    if (v.srcObject !== s) {
      v.srcObject = s;
      void (v.play() as Promise<void> | undefined)?.catch?.(() => {});
    }
    v.hidden = !show || s === null;
  };

  function button(
    doc: Document,
    name: "mic" | "mic-off" | "camera" | "camera-off" | "phone-off",
    label: string,
    onClick: () => void,
    extra = "",
  ): HTMLButtonElement {
    const b = doc.createElement("button");
    b.type = "button";
    b.className = `call-pip-btn${extra}`;
    b.setAttribute("aria-label", label);
    b.title = label;
    b.append(icon(name, 14));
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      onClick();
    });
    // A press on a button is never the start of a drag or a double-click.
    b.addEventListener("pointerdown", (e) => e.stopPropagation());
    b.addEventListener("dblclick", (e) => e.stopPropagation());
    return b;
  }

  function mount(w: CallWin): void {
    const doc = w.document;
    const box = doc.createElement("div");
    box.className = "call-pip";
    box.tabIndex = 0;
    box.setAttribute("role", "group");
    box.setAttribute("aria-label", `${strings.windowTitle}. ${strings.hint}`);
    const main = doc.createElement("video");
    main.className = "call-pip-main";
    main.autoplay = true;
    main.muted = true;
    main.playsInline = true;
    const name = doc.createElement("span");
    name.className = "call-pip-name";
    const mine = doc.createElement("video");
    mine.className = "call-pip-self";
    mine.autoplay = true;
    mine.muted = true;
    mine.playsInline = true;
    const caption = doc.createElement("div");
    caption.className = "call-pip-caption";
    caption.setAttribute("aria-live", "off");
    const bar = doc.createElement("div");
    bar.className = "call-pip-bar";
    const mic = button(doc, "mic", src.labels.mute, src.toggleMic);
    const cam = button(doc, "camera", src.labels.cameraOff, src.toggleCam);
    const end = button(doc, "phone-off", src.labels.hangUp, src.hangup, " call-pip-btn--end");
    bar.append(mic, cam, end);
    box.append(main, name, mine, caption, bar);
    doc.body.replaceChildren(box);
    nodes = { main, mine, name, caption, mic, cam };

    // Drag with the pointer (the window is frameless; an OS drag region would swallow the
    // double-click).
    let drag: { x: number; y: number; wx: number; wy: number } | undefined;
    const down = (e: PointerEvent): void => {
      if (e.button !== 0) return;
      drag = { x: e.screenX, y: e.screenY, wx: w.screenX ?? 0, wy: w.screenY ?? 0 };
      box.setPointerCapture?.(e.pointerId);
    };
    const move = (e: PointerEvent): void => {
      if (drag === undefined) return;
      w.moveTo?.(drag.wx + e.screenX - drag.x, drag.wy + e.screenY - drag.y);
    };
    const up = (): void => {
      drag = undefined;
    };
    const dbl = (): void => src.dock();
    const key = (e: KeyboardEvent): void => {
      if (e.key === "Enter" && e.target === box) src.dock();
    };
    box.addEventListener("pointerdown", down);
    box.addEventListener("pointermove", move);
    box.addEventListener("pointerup", up);
    box.addEventListener("pointercancel", up);
    box.addEventListener("dblclick", dbl);
    box.addEventListener("keydown", key);
    stop = () => {
      box.removeEventListener("pointerdown", down);
      box.removeEventListener("pointermove", move);
      box.removeEventListener("pointerup", up);
      box.removeEventListener("pointercancel", up);
      box.removeEventListener("dblclick", dbl);
      box.removeEventListener("keydown", key);
    };
    update();
  }

  function update(): void {
    const n = nodes;
    if (n === undefined) return;
    const s = src.speaker();
    setStream(n.main, s?.stream ?? null, s?.showVideo === true);
    n.name.textContent = s?.label ?? strings.nobody;
    n.name.dir = "auto";
    const me = src.self();
    setStream(n.mine, me.stream, me.showVideo);
    const c = src.caption();
    n.caption.hidden = c === undefined;
    n.caption.replaceChildren();
    if (c !== undefined) {
      const who = n.caption.ownerDocument.createElement("span");
      who.className = "call-pip-who";
      who.textContent = c.name;
      const text = n.caption.ownerDocument.createElement("bdi");
      text.textContent = c.text;
      n.caption.append(who, text);
    }
    const mic = src.mic();
    const cam = src.cam();
    n.mic.setAttribute("aria-label", mic ? src.labels.mute : src.labels.unmute);
    n.mic.setAttribute("aria-pressed", String(!mic));
    n.mic.replaceChildren(icon(mic ? "mic" : "mic-off", 14));
    n.cam.setAttribute("aria-label", cam ? src.labels.cameraOff : src.labels.cameraOn);
    n.cam.setAttribute("aria-pressed", String(!cam));
    n.cam.replaceChildren(icon(cam ? "camera" : "camera-off", 14));
  }

  return {
    mount,
    update,
    unmount() {
      stop?.();
      stop = undefined;
      if (nodes !== undefined) {
        nodes.main.srcObject = null;
        nodes.mine.srcObject = null;
      }
      nodes = undefined;
    },
  };
}
