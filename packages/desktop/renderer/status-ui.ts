// Presence statuses in the renderer (design/collab/beta2/statuses.html): one shared store of my
// status and what contacts told us (status:get, then status:update pushes), and the DOM pieces
// every view uses — the status dot over an avatar, its icon and label, the "Status · message"
// line and the out-of-office banner of a chat.
//
// A contact's message is their untrusted text: textContent only, through cleanText, in <bdi>.
import type {
  ChosenStatus,
  ContactStatus,
  SetStatusInput,
  ShownStatus,
  StatusPush,
  StatusView,
} from "../src/core/collab-status.js";
import type { RendererApi } from "../src/ipc.js";
import { MESSAGES, PRIMARY_LANGUAGE } from "../src/messages.js";
import { cleanText } from "./collab-text.js";
import { announceDnd } from "./dnd.js";

/** What a dot shows: a status, or for a contact on an older Jarvis plain online/offline. */
export type StatusDisplay = ShownStatus | "online";

type Api = Pick<RendererApi, "statusGet" | "statusSet" | "onStatus">;

const S = () => MESSAGES.statusUi(PRIMARY_LANGUAGE);

// ---- the store -----------------------------------------------------------------------------

let api: Api | undefined;
let state: StatusPush | undefined;
const listeners = new Set<() => void>();
let lastDnd: boolean | undefined;

function apply(next: StatusPush): void {
  state = next;
  const dnd = next.mine.chosen === "dnd";
  // The Settings switch and the account menu share Do not disturb: tell the switch.
  if (lastDnd !== undefined && dnd !== lastDnd) announceDnd(dnd);
  lastDnd = dnd;
  for (const cb of [...listeners]) {
    try {
      cb();
    } catch {
      // One view must not stop the others.
    }
  }
}

/** Mount once (app.ts). Later calls are no-ops. */
export function initStatusStore(a: Api): void {
  if (api !== undefined) return;
  api = a;
  a.onStatus((p) => apply(p));
  refreshStatus();
}

/** Reads status:get again (sign-in changed, the DND switch was flipped). */
export function refreshStatus(): void {
  api
    ?.statusGet()
    .then((p) => apply(p))
    .catch(() => undefined);
}

/** Test seam: forget everything. */
export function resetStatusStore(): void {
  api = undefined;
  state = undefined;
  lastDnd = undefined;
  listeners.clear();
}

export const myStatus = (): StatusView | undefined => state?.mine;

/** What a contact told us, while they are shown online. */
export const contactStatus = (login: string): ContactStatus | undefined =>
  state?.contacts[login.toLowerCase()];

export function onStatusChange(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** status:set, then the answer applied at once (the push follows). */
export async function setStatus(input: SetStatusInput | { reset: true }): Promise<StatusPush> {
  if (api === undefined) throw new Error("status store not mounted");
  const next = await api.statusSet(input);
  apply(next);
  return next;
}

/** A contact's dot: their status while online, else offline. An older Jarvis that sends no
 *  status shows plain online. Appear offline reaches us as offline (presence says so). */
export function contactDisplay(login: string, online: boolean): StatusDisplay {
  if (!online) return "offline";
  return contactStatus(login)?.status ?? "online";
}

// ---- labels ---------------------------------------------------------------------------------

/** The name of a status as contacts see it ("Away", "Offline"). */
export function statusLabel(d: StatusDisplay): string {
  const t = S();
  switch (d) {
    case "available":
      return t.available;
    case "busy":
      return t.busy;
    case "dnd":
      return t.dnd;
    case "brb":
      return t.brb;
    case "away":
      return t.away;
    case "offline":
      return t.offline;
    case "ooo":
      return t.ooo;
    case "in-call":
      return t.inCall;
    case "online":
      return t.online;
  }
}

/** The name of a choice in the menu ("Appear away", "Appear offline"). */
export function choiceLabel(c: ChosenStatus): string {
  const t = S();
  if (c === "away") return t.appearAway;
  if (c === "offline") return t.appearOffline;
  return statusLabel(c);
}

/** "🌴 Back on Sunday", cleaned; "" for none. */
export function messageText(m: { emoji?: string; text: string } | undefined): string {
  if (m === undefined) return "";
  const emoji = m.emoji === undefined ? "" : cleanText(m.emoji, 16);
  const text = cleanText(m.text, 100);
  return [emoji, text].filter((x) => x !== "").join(" ");
}

/** "Out of office · 🌴 Back on Sunday" for a contact shown online with a status. */
export function contactLine(login: string, online: boolean): string | undefined {
  if (!online) return undefined;
  const st = contactStatus(login);
  if (st === undefined) return undefined;
  const expired = st.until !== undefined && st.until <= Date.now();
  return S().line(statusLabel(st.status), expired ? "" : messageText(st.message));
}

// ---- the icon and the dot -------------------------------------------------------------------

const PATHS: Partial<Record<StatusDisplay, string>> = {
  available: "M6 12.5l4 4 8-9",
  dnd: "M7 12h10",
  brb: "M12 7v5l3 2",
  away: "M12 7v5l3 2",
  offline: "M8 8l8 8M16 8l-8 8",
  ooo: "M5 12h14M13 6l6 6-6 6",
  "in-call":
    "M8 5h2l1 3-1.5 1a8 8 0 0 0 4.5 4.5l1-1.5 3 1v2a2 2 0 0 1-2 2A12 12 0 0 1 6 7a2 2 0 0 1 2-2z",
};

function glyph(d: StatusDisplay): SVGSVGElement | undefined {
  const path = PATHS[d];
  if (path === undefined) return undefined;
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const p = document.createElementNS(ns, "path");
  p.setAttribute("d", path);
  svg.append(p);
  return svg;
}

/** The round status icon (menu rows, the dialog header): decorative, the row names it. */
export function statusIcon(d: StatusDisplay): HTMLElement {
  const ic = document.createElement("span");
  ic.className = `status-ic status-ic--${d}`;
  ic.setAttribute("aria-hidden", "true");
  const g = glyph(d);
  if (g !== undefined) ic.append(g);
  return ic;
}

/** The dot over an avatar; its status is spelled out in a label too. */
export function statusDot(d: StatusDisplay): HTMLElement {
  const dot = document.createElement("span");
  dot.className = `collab-dot status-dot status-ic--${d}`;
  const g = glyph(d);
  if (g !== undefined) dot.append(g);
  const label = statusLabel(d);
  dot.setAttribute("role", "img");
  dot.setAttribute("aria-label", label);
  dot.title = label;
  return dot;
}

/** Restyles an existing dot element in place (the top bar's own avatar dot). */
export function paintDot(dot: HTMLElement, d: StatusDisplay, base: string): void {
  dot.className = `${base} status-dot status-ic--${d}`;
  dot.replaceChildren();
  const g = glyph(d);
  if (g !== undefined) dot.append(g);
}

// ---- the out-of-office banner ---------------------------------------------------------------

const dateFmt = (ms: number): string =>
  new Date(ms).toLocaleString([], {
    weekday: "short",
    day: "numeric",
    month: "short",
  });

/** Fills `host` with the banner when `login` is out of office, else hides it. */
export function renderOooBanner(
  host: HTMLElement,
  login: string,
  name: string,
  online: boolean,
): void {
  const st = online ? contactStatus(login) : undefined;
  host.replaceChildren();
  host.className = "status-ooo-banner";
  if (st?.status !== "ooo") {
    host.hidden = true;
    return;
  }
  host.hidden = false;
  host.setAttribute("role", "note");
  const live = st.until === undefined || st.until > Date.now();
  const emoji = live && st.message?.emoji !== undefined ? cleanText(st.message.emoji, 16) : "";
  if (emoji !== "") {
    const e = document.createElement("span");
    e.setAttribute("aria-hidden", "true");
    e.textContent = emoji;
    host.append(e);
  }
  const body = document.createElement("span");
  const b = document.createElement("b");
  const who = document.createElement("bdi");
  who.textContent = cleanText(name, 60);
  const t = S();
  const until = st.until !== undefined && live ? dateFmt(st.until) : undefined;
  // The name sits in its own <bdi>; the sentence around it is built from the localized line.
  const sentence = t.oooBanner("\u0000", until);
  const [before = "", after = ""] = sentence.split("\u0000");
  b.append(before, who, after);
  body.append(b);
  const text = live ? (st.message?.text ?? "") : "";
  if (text !== "") {
    const q = document.createElement("bdi");
    q.textContent = cleanText(text, 100);
    body.append(" — “", q, "”");
  }
  body.append(`. ${t.oooStillArrive}`);
  host.append(body);
}
