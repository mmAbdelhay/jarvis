// Call devices (the Calls page): the microphone, speaker and camera the user picked, kept in this
// window's localStorage and used by the call window — getUserMedia gets the picked device ids as
// `ideal` constraints (an unplugged device falls back to the default), and every audio/video
// element the call window creates plays through the picked speaker (setSinkId).
//
// Device names need the microphone permission: without it enumerateDevices returns empty labels,
// so the page shows "Mic 1", "Mic 2" until the user tests the microphone.

export type DevicePrefs = { mic?: string; speaker?: string; camera?: string };
export type DeviceKind = "mic" | "speaker" | "camera";

const KEY = "jarvis.call.devices";
const ID_MAX = 256;

export function readDevicePrefs(): DevicePrefs {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, unknown>;
    const out: DevicePrefs = {};
    for (const k of ["mic", "speaker", "camera"] as const) {
      const id = v[k];
      if (typeof id === "string" && id !== "" && id.length <= ID_MAX) out[k] = id;
    }
    return out;
  } catch {
    return {};
  }
}

export function writeDevicePrefs(p: DevicePrefs): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
  } catch {
    // Not remembered; the call still uses the defaults.
  }
}

/** Adds the picked devices to getUserMedia constraints, as `ideal` (never a hard failure). */
export function preferDevices(c: MediaStreamConstraints, p: DevicePrefs): MediaStreamConstraints {
  const merge = (
    v: boolean | MediaTrackConstraints | undefined,
    id: string | undefined,
  ): boolean | MediaTrackConstraints | undefined => {
    if (v === undefined || v === false || id === undefined) return v;
    const base = v === true ? {} : v;
    if (base.deviceId !== undefined) return v;
    return { ...base, deviceId: { ideal: id } };
  };
  const audio = merge(c.audio, p.mic);
  const video = merge(c.video, p.camera);
  return {
    ...c,
    ...(audio === undefined ? {} : { audio }),
    ...(video === undefined ? {} : { video }),
  };
}

export type MediaDevicesLike = {
  getUserMedia(c: MediaStreamConstraints): Promise<MediaStream>;
  getDisplayMedia(o: DisplayMediaStreamOptions): Promise<MediaStream>;
};

/** The call window's devices, with the picked microphone and camera. */
export function withPreferredDevices(
  md: MediaDevicesLike,
  prefs: () => DevicePrefs = readDevicePrefs,
): MediaDevicesLike {
  return {
    getUserMedia: (c) => md.getUserMedia(preferDevices(c, prefs())),
    getDisplayMedia: (o) => md.getDisplayMedia(o),
  };
}

type Sinkable = HTMLMediaElement & { setSinkId?(id: string): Promise<void> };

/** Routes every audio/video element under `root` to the picked speaker, now and as they come. */
export function routeToSpeaker(
  root: HTMLElement,
  prefs: () => DevicePrefs = readDevicePrefs,
): () => void {
  const apply = (node: Node): void => {
    const id = prefs().speaker;
    if (id === undefined) return;
    const els =
      node instanceof HTMLMediaElement
        ? [node]
        : node instanceof Element
          ? [...node.querySelectorAll<HTMLMediaElement>("audio,video")]
          : [];
    for (const m of els as Sinkable[]) {
      if (typeof m.setSinkId === "function") void m.setSinkId(id).catch(() => undefined);
    }
  };
  apply(root);
  if (typeof MutationObserver !== "function") return () => undefined;
  const observer = new MutationObserver((records) => {
    for (const r of records) for (const n of r.addedNodes) apply(n);
  });
  observer.observe(root, { childList: true, subtree: true });
  return () => observer.disconnect();
}

export type DeviceOption = { id: string; label: string };

/** The devices of each kind, labelled; unnamed ones (no permission yet) as "Mic 1" and so on. */
export function deviceOptions(
  list: readonly Pick<MediaDeviceInfo, "deviceId" | "kind" | "label">[],
  names: Record<DeviceKind, string>,
): Record<DeviceKind, DeviceOption[]> {
  const kinds: Record<MediaDeviceKind, DeviceKind> = {
    audioinput: "mic",
    audiooutput: "speaker",
    videoinput: "camera",
  };
  const out: Record<DeviceKind, DeviceOption[]> = { mic: [], speaker: [], camera: [] };
  for (const d of list) {
    const k = kinds[d.kind];
    if (k === undefined || d.deviceId === "" || d.deviceId === "default") continue;
    const n = out[k].length + 1;
    out[k].push({ id: d.deviceId, label: d.label.trim() !== "" ? d.label : `${names[k]} ${n}` });
  }
  return out;
}
