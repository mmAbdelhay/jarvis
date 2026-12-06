// The Calls page (design/collab/beta2/calls-page.html), People's "Calls" tab.
//   Left:   "Type a name" over your contacts (Call / Video, presence), a big Call button for the
//           one picked, and the call devices (mic with a live level, speaker, camera, Test sound),
//           which the call window uses (call-devices.ts).
//   Middle: the call history, by day, with All · Missed · Incoming · Outgoing · Video, and hover
//           actions Call back · Video · Message.
//   Right:  Speed dial: contacts pinned here (this window's localStorage) for one-click calls.
// Calling someone offline leaves them a missed call (chat:offlineCall), as the chat header does.
// Every name and login is a contact's text: textContent only, logins in <bdi>.
import type { Contact } from "@jarvis/core";
import {
  type DeviceKind,
  type DeviceOption,
  deviceOptions,
  readDevicePrefs,
  writeDevicePrefs,
} from "./call-devices.js";
import { MESSAGES, PRIMARY_LANGUAGE } from "../src/messages.js";
import { readPipPrefs, writePipPrefs } from "./call-popout.js";
import { ICONS } from "./chat-composer.js";
import { icon } from "./collab-icons.js";
import { avatar, bdi } from "./collab-ui.js";
import { contactLine } from "./status-ui.js";
import {
  type Ctx,
  T,
  at,
  btn,
  clock,
  dayLabel,
  displayName,
  el,
  iconBtn,
  isSelf,
  isolate,
  lc,
  online,
} from "./people-shared.js";

export type CallsFilter = "all" | "missed" | "incoming" | "outgoing" | "video";
export const CALLS_FILTERS: readonly CallsFilter[] = [
  "all",
  "missed",
  "incoming",
  "outgoing",
  "video",
];

type Row = {
  call: string;
  caller: string;
  direction: "in" | "out";
  peer: string;
  members: string;
  kind: "audio" | "video";
  outcome: string;
  startedAt: number;
  endedAt: number;
  answeredAt?: number;
  screen?: true;
};

const MISSED = new Set(["missed", "cancelled", "no-answer"]);
const SPEED_KEY = "jarvis.calls.speedDial";
const SPEED_MAX = 12;
const SUGGEST_MAX = 8;
const METER_BARS = 5;
const METER_MS = 8_000;

export const isMissed = (r: Pick<Row, "direction" | "outcome">): boolean =>
  r.direction === "in" && MISSED.has(r.outcome);

export function matchesFilter(r: Row, f: CallsFilter, peer?: string): boolean {
  if (peer !== undefined && !r.members.split(",").includes(peer) && r.peer !== peer) return false;
  switch (f) {
    case "all":
      return true;
    case "missed":
      return isMissed(r);
    case "incoming":
      return r.direction === "in";
    case "outgoing":
      return r.direction === "out";
    case "video":
      return r.kind === "video";
  }
}

/** "23m 08s", "1h 02m", or "—" for a call nobody answered (or recorded before talk times). */
export function talkTime(r: Pick<Row, "answeredAt" | "endedAt">): string {
  if (r.answeredAt === undefined) return "—";
  const sec = Math.max(0, Math.round((r.endedAt - r.answeredAt) / 1000));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const p = (n: number): string => String(n).padStart(2, "0");
  return h > 0 ? `${h}h ${p(m)}m` : `${m}m ${p(s)}s`;
}

export function readSpeedDial(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(SPEED_KEY) ?? "[]") as unknown;
    return Array.isArray(v)
      ? v
          .filter((x): x is string => typeof x === "string" && /^[a-z0-9-]{1,39}$/.test(x))
          .slice(0, SPEED_MAX)
      : [];
  } catch {
    return [];
  }
}
function writeSpeedDial(list: string[]): void {
  try {
    localStorage.setItem(SPEED_KEY, JSON.stringify(list.slice(0, SPEED_MAX)));
  } catch {
    // Not remembered beyond this window's life.
  }
}

export type PeopleCalls = {
  left: HTMLElement;
  mid: HTMLElement;
  right: HTMLElement;
  render(): void;
  /** Shows only the calls with this person (the profile's "See all calls"), or everyone. */
  showPeer(login: string | undefined): void;
  /** Stops the microphone test (leaving the page). */
  stop(): void;
};

export function createCalls(ctx: Ctx): PeopleCalls {
  const { s } = ctx;
  const left = el("div", "calls-left");
  const mid = el("main", "calls-mid");
  const right = el("aside", "calls-right");
  let filter: CallsFilter = "all";
  let peer: string | undefined;
  let picked: string | undefined;
  let notice: string | undefined;
  let speed = readSpeedDial();
  let adding = false;

  // ---- placing calls -------------------------------------------------------------------------

  const contactName = (login: string): string => {
    const c = s.contacts.find((x) => x.login === lc(login));
    return c !== undefined ? displayName(c) : at(login);
  };

  const place = (logins: string[], kind: "audio" | "video"): void => {
    const one = logins.length === 1 ? logins[0] : undefined;
    if (one !== undefined && !online(s, one)) {
      // Offline: a missed call waits for them (the chat header's flow).
      ctx.api.chatOfflineCall({ to: one, kind }).then(
        () => {
          notice = T().offlineCallNotice(isolate(contactName(one)));
          render();
        },
        () => ctx.fail(T().failed),
      );
      return;
    }
    notice = undefined;
    ctx.opts.startCall(logins, kind).catch(() => ctx.fail(T().failed));
  };

  const openChat = (login: string): void => {
    s.tab = "chats";
    ctx.select({ kind: "direct", login: lc(login) });
  };

  const callButtons = (
    login: string,
    opts: { go?: boolean; video?: boolean } = {},
  ): HTMLElement[] => {
    const call = iconBtn(T().voiceCall, "phone", () => place([login], "audio"), 15);
    call.classList.add("calls-ib");
    if (opts.go === true && online(s, login)) call.classList.add("calls-ib--go");
    const out = [call];
    if (opts.video !== false) {
      const video = iconBtn(T().videoCall, "video", () => place([login], "video"), 15);
      video.classList.add("calls-ib");
      out.push(video);
    }
    return out;
  };

  const active = (): Contact[] => s.contacts.filter((c) => c.state === "active");

  // ---- left: search, big Call button, devices ---------------------------------------------

  const search = el("input", "people-search-input calls-search-input");
  search.type = "search";
  search.placeholder = T().typeName;
  search.setAttribute("aria-label", T().typeName);
  search.autocomplete = "off";
  const searchBox = el("label", "people-search calls-search");
  searchBox.append(icon("search", 15), search);
  const sugg = el("div", "calls-sugg");
  sugg.setAttribute("role", "listbox");
  sugg.setAttribute("aria-label", T().typeName);
  const bigCall = el("button", "calls-big");
  bigCall.type = "button";
  const noticeHost = el("div", "calls-notice");
  noticeHost.setAttribute("role", "status");
  search.addEventListener("input", () => renderLeft());

  const devBox = el("div", "calls-devices");
  devBox.setAttribute("aria-label", T().devices);
  left.append(searchBox, sugg, bigCall, noticeHost, el("div", "calls-spacer"), devBox);

  const suggestions = (): Contact[] => {
    const q = lc(search.value.trim());
    const list = active().filter(
      (c) =>
        q === "" || lc(c.login).includes(q) || (c.name !== undefined && lc(c.name).includes(q)),
    );
    // Online people first, then by name.
    return list
      .sort(
        (a, b) =>
          Number(online(s, b.login)) - Number(online(s, a.login)) ||
          displayName(a).localeCompare(displayName(b)),
      )
      .slice(0, SUGGEST_MAX);
  };

  function renderLeft(): void {
    const list = suggestions();
    if (picked === undefined || !list.some((c) => c.login === picked)) picked = list[0]?.login;
    sugg.replaceChildren();
    sugg.hidden = list.length === 0;
    for (const c of list) {
      const row = el("div", `calls-srow${c.login === picked ? " is-on" : ""}`);
      row.setAttribute("role", "option");
      row.setAttribute("aria-selected", String(c.login === picked));
      row.tabIndex = 0;
      const pick = (): void => {
        picked = c.login;
        renderLeft();
      };
      row.addEventListener("click", (e) => {
        if ((e.target as HTMLElement).closest("button") === null) pick();
      });
      row.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          pick();
        }
      });
      const text = el("div", "calls-srow-text");
      const nm = el("div", "calls-nm");
      nm.append(bdi(displayName(c)));
      const line = contactLine(c.login, online(s, c.login));
      text.append(
        nm,
        el("div", "calls-sub", line ?? (online(s, c.login) ? T().online : T().offlineSeen)),
      );
      const acts = el("span", "calls-acts");
      acts.append(...callButtons(c.login, { go: true }));
      row.append(
        avatar(c.login, { size: "sm", presence: online(s, c.login) ? "online" : "offline" }),
        text,
        acts,
      );
      sugg.append(row);
    }
    bigCall.replaceChildren(icon("phone", 16));
    if (picked === undefined) {
      bigCall.append(T().pickSomeone);
      bigCall.disabled = true;
    } else {
      const who = picked;
      bigCall.append(T().callPerson(isolate(contactName(who))));
      bigCall.disabled = false;
      bigCall.onclick = () => place([who], "audio");
    }
    noticeHost.hidden = notice === undefined;
    noticeHost.textContent = notice ?? "";
  }

  // Devices: selects filled from enumerateDevices (labels once the mic was allowed).
  let options: Record<DeviceKind, DeviceOption[]> = { mic: [], speaker: [], camera: [] };
  const selects: Record<DeviceKind, HTMLSelectElement> = {
    mic: el("select", "calls-select"),
    speaker: el("select", "calls-select"),
    camera: el("select", "calls-select"),
  };
  const meter = el("span", "calls-meter");
  meter.setAttribute("role", "meter");
  meter.setAttribute("aria-label", T().micLevel);
  meter.setAttribute("aria-valuemin", "0");
  meter.setAttribute("aria-valuemax", String(METER_BARS));
  const bars = Array.from({ length: METER_BARS }, () => {
    const i = el("i");
    meter.append(i);
    return i;
  });
  const setLevel = (n: number): void => {
    bars.forEach((b, i) => {
      b.classList.toggle("is-on", i < n);
    });
    meter.setAttribute("aria-valuenow", String(n));
  };
  setLevel(0);
  const noLabels = el("div", "calls-dev-note", T().devicesNoAccess);
  const testBtn = el("button", "calls-test");
  testBtn.type = "button";
  testBtn.append("▶ ", T().testSound);

  const devNames: Record<DeviceKind, string> = {
    mic: T().mic,
    speaker: T().speaker,
    camera: T().camera,
  };
  const devIcons: Record<DeviceKind, () => SVGSVGElement> = {
    mic: ICONS.mic,
    speaker: () => icon("phone", 15),
    camera: ICONS.video,
  };
  for (const k of ["mic", "speaker", "camera"] as DeviceKind[]) {
    selects[k].setAttribute("aria-label", devNames[k]);
    selects[k].addEventListener("change", () => {
      const prefs = readDevicePrefs();
      const v = selects[k].value;
      if (v === "") delete prefs[k];
      else prefs[k] = v;
      writeDevicePrefs(prefs);
    });
  }
  function renderDevices(): void {
    const prefs = readDevicePrefs();
    devBox.replaceChildren();
    for (const k of ["mic", "speaker", "camera"] as DeviceKind[]) {
      const row = el("label", "calls-dev");
      const sel = selects[k];
      sel.replaceChildren();
      const def = el("option", undefined, T().systemDefault);
      def.value = "";
      sel.append(def);
      for (const o of options[k]) {
        const opt = el("option", undefined, o.label);
        opt.value = o.id;
        sel.append(opt);
      }
      sel.value =
        prefs[k] !== undefined && options[k].some((o) => o.id === prefs[k])
          ? (prefs[k] as string)
          : "";
      row.append(devIcons[k](), el("span", "calls-dev-k", devNames[k]), sel);
      if (k === "mic") row.append(meter);
      devBox.append(row);
    }
    const unnamed = [...options.mic, ...options.camera].some((o) => /\s\d+$/.test(o.label));
    if (unnamed) devBox.append(noLabels);
    devBox.append(testBtn);
    const pip = el("label", "calls-dev calls-dev--check");
    const box = el("input");
    box.type = "checkbox";
    box.checked = readPipPrefs().auto;
    box.addEventListener("change", () => writePipPrefs({ auto: box.checked }));
    pip.append(box, el("span", "calls-dev-k", MESSAGES.callExtrasUi(PRIMARY_LANGUAGE).pip.setting));
    devBox.append(pip);
  }
  const loadDevices = async (): Promise<void> => {
    try {
      const list = await navigator.mediaDevices?.enumerateDevices();
      options = deviceOptions(list ?? [], devNames);
    } catch {
      options = { mic: [], speaker: [], camera: [] };
    }
    renderDevices();
  };
  try {
    navigator.mediaDevices?.addEventListener?.("devicechange", () => void loadDevices());
  } catch {
    // No device events here.
  }

  // Test sound: a short tone on the picked speaker, and the mic's live level for a few seconds
  // (the microphone is armed from this click, like a call's).
  let test: { stop(): void } | undefined;
  const stopTest = (): void => {
    test?.stop();
    test = undefined;
    setLevel(0);
  };
  testBtn.addEventListener("click", () => {
    stopTest();
    void runTest();
  });
  async function runTest(): Promise<void> {
    const prefs = readDevicePrefs();
    let ctxA: AudioContext | undefined;
    try {
      ctxA = new AudioContext();
      const sink = (ctxA as AudioContext & { setSinkId?(id: string): Promise<void> }).setSinkId;
      if (prefs.speaker !== undefined && typeof sink === "function") {
        await sink.call(ctxA, prefs.speaker).catch(() => undefined);
      }
      const t0 = ctxA.currentTime;
      for (const [f, at0] of [
        [660, 0],
        [880, 0.18],
        [990, 0.36],
      ] as const) {
        const o = ctxA.createOscillator();
        const g = ctxA.createGain();
        o.frequency.value = f;
        g.gain.setValueAtTime(0, t0 + at0);
        g.gain.linearRampToValueAtTime(0.08, t0 + at0 + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + at0 + 0.16);
        o.connect(g);
        g.connect(ctxA.destination);
        o.start(t0 + at0);
        o.stop(t0 + at0 + 0.18);
      }
    } catch {
      // No Web Audio: the meter alone.
    }
    let stream: MediaStream | undefined;
    try {
      if (!(await ctx.api.chatArmClip({ audio: true, video: false }))) throw new Error("denied");
      stream = await navigator.mediaDevices.getUserMedia({
        audio: prefs.mic === undefined ? true : { deviceId: { ideal: prefs.mic } },
      });
    } catch {
      ctx.fail(T().micDenied);
      void ctxA?.close().catch(() => undefined);
      return;
    }
    // Allowed now: the device names can be read.
    void loadDevices();
    const s0 = stream;
    let raf = 0;
    let done = false;
    const stop = (): void => {
      if (done) return;
      done = true;
      cancelAnimationFrame(raf);
      for (const t of s0.getTracks()) t.stop();
      void ctxA?.close().catch(() => undefined);
      setLevel(0);
    };
    test = { stop };
    setTimeout(stop, METER_MS);
    if (ctxA === undefined) return;
    try {
      const an = ctxA.createAnalyser();
      an.fftSize = 256;
      ctxA.createMediaStreamSource(s0).connect(an);
      const data = new Uint8Array(an.fftSize);
      const tick = (): void => {
        if (done) return;
        an.getByteTimeDomainData(data);
        let sum = 0;
        for (const v of data) sum += ((v - 128) / 128) ** 2;
        const level = Math.min(1, Math.sqrt(sum / data.length) * 4);
        setLevel(Math.round(level * METER_BARS));
        raf = requestAnimationFrame(tick);
      };
      tick();
    } catch {
      // The meter stays still.
    }
  }

  // ---- middle: history -----------------------------------------------------------------------

  const rows = (): Row[] => (s.history as Row[]).slice().sort((a, b) => b.startedAt - a.startedAt);

  const directionLine = (
    r: Row,
  ): { text: string; missed: boolean; icon: "in" | "out" | "miss" } => {
    const members = r.members.split(",").filter((m) => m !== "" && !isSelf(s, m));
    const group = members.length > 1;
    if (isMissed(r)) {
      return {
        text: r.kind === "video" ? T().dirMissedVideo : T().dirMissedVoice,
        missed: true,
        icon: "miss",
      };
    }
    const parts: string[] = [];
    if (group) {
      parts.push(
        r.direction === "in" ? T().groupCallFrom(isolate(contactName(r.caller))) : T().groupCallOut,
      );
    } else parts.push(r.direction === "in" ? T().dirIncoming : T().dirOutgoing);
    if (r.kind === "video") parts.push(T().video);
    if (r.outcome === "declined") parts.push(T().declinedWord);
    else if (r.outcome === "no-answer" || r.outcome === "busy") parts.push(T().noAnswerWord);
    if (r.screen === true) parts.push(T().screenShared);
    return { text: parts.join(" · "), missed: false, icon: r.direction === "in" ? "in" : "out" };
  };

  const DIR_PATHS: Record<"in" | "out" | "miss", string[]> = {
    in: ["M17 7 7 17M7 9v8h8"],
    out: ["M7 17 17 7M9 7h8v8"],
    miss: ["m3 7 6 6 4-4 8 8", "M21 12v5h-5"],
  };
  const dirIcon = (kind: "in" | "out" | "miss"): SVGSVGElement => {
    const NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.classList.add("chat-svg", "calls-dir");
    for (const d of DIR_PATHS[kind]) {
      const p = document.createElementNS(NS, "path");
      p.setAttribute("d", d);
      svg.append(p);
    }
    return svg;
  };

  const whenText = (ms: number): string => {
    const d = new Date(ms);
    const sameDay = new Date().toDateString() === d.toDateString();
    return sameDay ? clock(ms) : `${d.toLocaleDateString([], { weekday: "short" })} ${clock(ms)}`;
  };

  const historyRow = (r: Row): HTMLElement => {
    const members = r.members.split(",").filter((m) => m !== "" && !isSelf(s, m));
    const group = members.length > 1;
    const other = group ? undefined : (members[0] ?? r.peer);
    const row = el("div", "calls-row");
    row.setAttribute("role", "listitem");
    row.tabIndex = 0;
    const av = avatar(other ?? r.caller, {
      size: "md",
      presence: online(s, other ?? r.caller) ? "online" : "offline",
    });
    const who = el("div", "calls-who");
    const nm = el("div", "calls-nm");
    nm.append(bdi(group ? members.map(contactName).join(", ") : contactName(other ?? r.peer)));
    const line = directionLine(r);
    const sub = el("div", `calls-sub${line.missed ? " is-missed" : ""}`);
    sub.append(dirIcon(line.icon), line.text);
    who.append(nm, sub);
    const acts = el("span", "calls-ra");
    const back = iconBtn(
      T().callBack,
      "phone",
      () => place(group ? members : [other as string], "audio"),
      15,
    );
    back.classList.add("calls-ib");
    acts.append(back);
    if (!group) {
      const vid = iconBtn(T().video, "video", () => place([other as string], "video"), 15);
      vid.classList.add("calls-ib");
      const msg = el("button", "people-ibtn calls-ib");
      msg.type = "button";
      msg.setAttribute("aria-label", T().message);
      msg.title = T().message;
      msg.append(ICONS.thread());
      msg.addEventListener("click", () => openChat(other as string));
      acts.append(vid, msg);
    }
    const when = el("div", "calls-when mono");
    when.append(whenText(r.startedAt), el("br"), talkTime(r));
    row.append(av, who, acts, when);
    return row;
  };

  function renderMid(): void {
    const all = rows();
    const head = el("div", "calls-mh");
    head.append(el("h2", undefined, T().history));
    const chips = el("div", "calls-chips");
    chips.setAttribute("role", "group");
    chips.setAttribute("aria-label", T().historyFilters);
    const labels: Record<CallsFilter, string> = {
      all: T().filterAll,
      missed: T().filterMissed,
      incoming: T().filterIncoming,
      outgoing: T().filterOutgoing,
      video: T().filterVideo,
    };
    for (const f of CALLS_FILTERS) {
      const chip = el("button", `calls-chip${f === filter ? " is-on" : ""}`, labels[f]);
      chip.type = "button";
      chip.setAttribute("aria-pressed", String(f === filter));
      if (f === "missed") {
        const n = all.filter((r) => isMissed(r) && matchesFilter(r, "all", peer)).length;
        if (n > 0) chip.append(el("span", "calls-chip-n", String(n)));
      }
      chip.addEventListener("click", () => {
        filter = f;
        renderMid();
      });
      chips.append(chip);
    }
    head.append(chips);
    const parts: HTMLElement[] = [head];
    if (peer !== undefined) {
      const bar = el("div", "calls-peer");
      bar.append(T().withPerson(isolate(contactName(peer))), " ");
      bar.append(btn(T().clearPerson, () => showPeer(undefined), "people-link"));
      parts.push(bar);
    }
    const list = el("div", "calls-list");
    list.setAttribute("role", "list");
    const shown = all.filter((r) => matchesFilter(r, filter, peer));
    if (shown.length === 0) list.append(el("div", "people-note", T().noHistory));
    let day = "";
    for (const r of shown) {
      const d = new Date(r.startedAt).toDateString();
      if (d !== day) {
        day = d;
        list.append(el("div", "calls-day", dayLabel(r.startedAt)));
      }
      list.append(historyRow(r));
    }
    parts.push(list);
    mid.replaceChildren(...parts);
  }

  // ---- right: speed dial ---------------------------------------------------------------------

  function renderRight(): void {
    // Only active contacts stay pinned.
    const live = new Set(active().map((c) => c.login));
    if (s.contacts.length > 0 && speed.some((l) => !live.has(l))) {
      speed = speed.filter((l) => live.has(l));
      writeSpeedDial(speed);
    }
    const head = el("div", "calls-rh");
    head.append(el("h2", undefined, T().speedDial));
    const addBtn = iconBtn(T().addSpeedDial, "plus", () => {
      adding = !adding;
      renderRight();
    });
    addBtn.setAttribute("aria-expanded", String(adding));
    head.append(addBtn);
    const grid = el("div", "calls-fav");
    for (const login of speed) {
      const tile = el("div", "calls-fv");
      const nm = el("div", "calls-nm");
      nm.append(bdi(contactName(login)));
      const fa = el("div", "calls-fa");
      fa.append(...callButtons(login, { go: true }));
      const remove = el("button", "calls-fv-x", "×");
      remove.type = "button";
      remove.setAttribute("aria-label", T().removeSpeedDial(isolate(contactName(login))));
      remove.title = remove.getAttribute("aria-label") ?? "";
      remove.addEventListener("click", () => {
        speed = speed.filter((l) => l !== login);
        writeSpeedDial(speed);
        renderRight();
      });
      tile.append(
        remove,
        avatar(login, { size: "lg", presence: online(s, login) ? "online" : "offline" }),
        nm,
        fa,
      );
      grid.append(tile);
    }
    const add = el("button", "calls-fv calls-fv--add");
    add.type = "button";
    add.append("＋", el("span", undefined, T().add));
    add.setAttribute("aria-label", T().addSpeedDial);
    add.addEventListener("click", () => {
      adding = !adding;
      renderRight();
    });
    if (speed.length < SPEED_MAX) grid.append(add);
    const parts: HTMLElement[] = [head];
    if (speed.length === 0) parts.push(el("div", "people-note", T().speedDialEmpty));
    parts.push(grid);
    if (adding) {
      const pickList = el("div", "calls-pick");
      pickList.setAttribute("role", "listbox");
      pickList.setAttribute("aria-label", T().addSpeedDial);
      const candidates = active().filter((c) => !speed.includes(c.login));
      if (candidates.length === 0) pickList.append(el("div", "people-note", T().nobodyToAdd));
      for (const c of candidates) {
        const b = el("button", "calls-pick-row");
        b.type = "button";
        b.setAttribute("role", "option");
        b.append(avatar(c.login, { size: "sm" }), bdi(displayName(c)));
        b.addEventListener("click", () => {
          speed = [...speed, c.login].slice(0, SPEED_MAX);
          writeSpeedDial(speed);
          adding = false;
          renderRight();
        });
        pickList.append(b);
      }
      parts.push(pickList);
    }
    right.replaceChildren(...parts);
  }

  function render(): void {
    renderLeft();
    renderMid();
    renderRight();
  }

  function showPeer(login: string | undefined): void {
    peer = login === undefined ? undefined : lc(login);
    filter = "all";
    renderMid();
  }

  renderDevices();
  void loadDevices();

  return { left, mid, right, render, showPeer, stop: stopTest };
}
