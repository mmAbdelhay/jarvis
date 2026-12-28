// What runs where: this computer, and the phone it is paired with. The phone app says what runs on
// it while it is open (move:report); this keeps the last answer for every screen, and draws the tag
// that marks a machine. Nothing here shows until a phone is known.
import type { Session } from "@jarvis/core";
import type { WorkOverview, WorkSide, WorkThere } from "@jarvis/wire";
import { MESSAGES, PRIMARY_LANGUAGE } from "../src/messages.js";
import { hostPlatform } from "./keys.js";

/** The app reports every 30 seconds at the slowest. */
export const FRESH_MS = 90_000;
/** A phone that has been away longer than this says nothing about now. */
export const FORGET_MS = 24 * 3_600_000;
const POLL_MS = 30_000;

type Device = { name: string; connected: boolean; client?: "web"; lastSeenAt?: number | undefined };

export type Phone = {
  name: string;
  connected: boolean;
  /** When it last said what runs on it; undefined when it has not. */
  at: number | undefined;
};

/** A session on the phone, in the shape this computer's own have. */
export type PhoneSession = Session & { onPhone: true };

let devices: readonly Device[] = [];
let there: WorkThere | null = null;
let places = new Map<string, WorkOverview["projects"][number]["place"]>();
let running = 0;
let drawn = "";
const listeners = new Set<() => void>();

export const whereUi = () => MESSAGES.whereUi(PRIMARY_LANGUAGE, hostPlatform() === "darwin");

/** The paired phone the screens speak of: the one that reported last, else the one in use. */
export function phone(now = Date.now()): Phone | undefined {
  const phones = devices.filter((device) => device.client !== "web");
  const known =
    phones.find((device) => device.name === there?.device) ??
    [...phones].sort(
      (a, b) =>
        Number(b.connected) - Number(a.connected) || (b.lastSeenAt ?? 0) - (a.lastSeenAt ?? 0),
    )[0];
  if (known === undefined) return undefined;
  const at = there?.device === known.name ? there.at : undefined;
  return {
    name: known.name,
    connected: known.connected || (at !== undefined && now - at < FRESH_MS),
    at,
  };
}

/** What the phone last said runs on it. */
export function phoneSessions(now = Date.now()): PhoneSession[] {
  const at = phone(now)?.at;
  if (there === null || at === undefined || now - at > FORGET_MS) return [];
  return there.sessions.map((session, index) => ({
    id: `phone:${index}:${session.startedAt}:${session.title}`,
    project: session.project,
    projectPath: "",
    agentId: session.agent,
    state: session.state,
    summary: session.title,
    startedAt: session.startedAt,
    lastActivityAt: at,
    onPhone: true,
  }));
}

export const isOnPhone = (session: Session): session is PhoneSession =>
  (session as Partial<PhoneSession>).onPhone === true;

/** Whether the phone's last word is recent enough to call "now". */
export function phoneFresh(now = Date.now()): boolean {
  const at = phone(now)?.at;
  return at !== undefined && now - at < FRESH_MS;
}

/** Whether the phone holds the project; undefined when it has not said. */
export function phoneHolds(project: string): boolean | undefined {
  return phone()?.at === undefined ? undefined : there?.projects.includes(project);
}

/** The machines a project is being worked on, this computer first. */
export function sidesOf(project: string, here: readonly Session[]): WorkSide[] {
  if (phone() === undefined) return [];
  const live = here.some(
    (session) => session.project === project && !["done", "dead"].includes(session.state),
  );
  const away = phoneSessions().some((session) => session.project === project);
  const moved = places.get(project)?.here === false;
  return [
    ...(live || !moved ? (["laptop"] as const) : []),
    ...(away || moved ? (["phone"] as const) : []),
  ];
}

export const movedAway = (project: string): boolean => places.get(project)?.here === false;

export const runningHere = (): number => running;

function changed(): void {
  const now = Date.now();
  const paired = phone(now);
  const fresh = phoneFresh(now);
  const next = JSON.stringify([
    paired?.name,
    paired?.connected,
    // How long ago shows only on an old report.
    fresh || paired?.at === undefined ? fresh : Math.floor((now - paired.at) / 60_000),
    phoneSessions(now).map((s) => [s.id, s.state, s.project, s.agentId]),
    there?.projects,
    [...places],
    running,
  ]);
  if (next === drawn) return;
  drawn = next;
  document.body.classList.toggle("has-phone", paired !== undefined);
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch (error) {
      console.error(`where: a screen did not redraw: ${String(error)}`);
    }
  }
}

export function noteDevices(next: readonly Device[]): void {
  devices = next;
  changed();
}

export function noteOverview(next: Pick<WorkOverview, "there" | "projects">): void {
  there = next.there ?? null;
  places = new Map(next.projects.map(({ project, place }) => [project, place]));
  changed();
}

/** How many sessions run on this computer. */
export function noteRunning(count: number): void {
  running = count;
  changed();
}

export function onWhereChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Reads now, when work moves, and every half minute while the window shows. */
export function initWhere(api: {
  moveOverview: Window["jarvis"]["moveOverview"];
  onMoveChanged: Window["jarvis"]["onMoveChanged"];
}): void {
  const read = async (): Promise<void> => {
    // With no phone paired there is nothing to ask about.
    if (!devices.some((device) => device.client !== "web")) return changed();
    try {
      const answer = await api.moveOverview();
      if (answer.ok) noteOverview(answer);
    } catch (error) {
      console.error(`where: ${String(error)}`);
    }
  };
  let had = false;
  onWhereChange(() => {
    const has = phone() !== undefined;
    if (has && !had) void read();
    had = has;
  });
  api.onMoveChanged(() => void read());
  setInterval(() => {
    if (document.visibilityState === "visible") void read();
  }, POLL_MS);
  void read();
}

/** Test seam. */
export function resetWhere(): void {
  devices = [];
  there = null;
  places = new Map();
  running = 0;
  drawn = "";
  listeners.clear();
  document.body.classList.remove("has-phone");
}

const SVG_NS = "http://www.w3.org/2000/svg";
const PATHS: Record<WorkSide, readonly string[]> = {
  laptop: ["M5 5h14a1 1 0 0 1 1 1v10H4V6a1 1 0 0 1 1-1Z", "M2 19.5h20"],
  phone: ["M8 2h8a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Z", "M11 18h2"],
};

/** A laptop or a phone, in that machine's colour. */
export function machineIcon(side: WorkSide, size = 14): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", `machine-ico machine-ico--${side}`);
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  for (const d of PATHS[side]) {
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    svg.append(path);
  }
  return svg;
}

export const machineName = (side: WorkSide): string =>
  side === "laptop" ? whereUi().here : (phone()?.name ?? whereUi().phone);

/** The machine's icon and name on its own ground. */
export function machineTag(side: WorkSide): HTMLElement {
  const tag = document.createElement("span");
  tag.className = `machine-tag machine-tag--${side}`;
  const name = document.createElement("bdi");
  name.textContent = machineName(side);
  tag.append(machineIcon(side), name);
  return tag;
}
