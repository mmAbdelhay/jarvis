// Where work is running: both of the person's machines read side by side, whichever is on screen.
// The laptop cannot reach the phone, so what runs here is reported to it on the way. Nothing here
// prompts or starts Linux; a machine that cannot be asked keeps what it last said, marked as old.

import type { MobileWorkspaceTab, PhoneAccessLevel } from "@jarvis/wire";
import { parseProjects } from "./dashboard-store";
import { isGenericSummary } from "./home-active";
import { type Place, readOverview } from "./move-replies";
import { maySend, placeOf } from "./phone-projects";
import { readAccessList } from "./project-access";
import { isLiveState } from "./sessions-merge";
import { type SessionRowView, parseSessionList } from "./sessions-store";
import type { Side, TransferDeps } from "./transfer";
import { parseWorkspaceSnapshot } from "./workspace-store";

/** While a screen that shows it is open, and otherwise. */
export const WATCHED_MS = 10_000;
export const QUIET_MS = 30_000;
/** A laptop that did not answer is left alone this long. */
export const AWAY_MS = 60_000;
/** The laptop's own limits (packages/desktop/src/work-move.ts). */
const MAX_REPORTED = 50;
const MAX_TITLE = 200;

export type SideWork = {
  /** It answered the last time it was asked. */
  reachable: boolean;
  /** When it last answered. */
  seenAt: number;
  sessions: SessionRowView[];
  projects: string[];
  tabs: readonly MobileWorkspaceTab[];
  /** By project; undefined when this machine does not know "Move work". */
  places: ReadonlyMap<string, Place | null> | undefined;
  levels: ReadonlyMap<string, PhoneAccessLevel>;
};

export type WhereView = {
  /** The laptop that is meant: the one on screen, else the one that answered last. */
  laptop?: { id: string; name: string };
  sides: Partial<Record<Side, SideWork>>;
};

export type Where = ReturnType<typeof createWhere>;

type Core = Awaited<ReturnType<TransferDeps["core"]>>;

export function createWhere(deps: {
  laptops(): Promise<{ id: string; name: string }[]>;
  /** The laptop on screen; undefined while this phone is. */
  onScreen(): string | undefined;
  running(): boolean;
  /** The app's lock is open; before that a laptop's silence says nothing about it. */
  unlocked(): boolean;
  sides(laptopId: string): Pick<TransferDeps, "core">;
  release(): void;
  /** What a laptop calls itself, to be remembered. */
  named(laptopId: string, name: string): Promise<void>;
  now(): number;
}) {
  const listeners = new Set<(view: WhereView) => void>();
  const awayUntil = new Map<string, number>();
  let view: WhereView = { sides: {} };
  let last = Number.NEGATIVE_INFINITY;
  let looking: Promise<void> | undefined;
  let again = false;

  const show = (next: WhereView): void => {
    view = next;
    for (const listener of [...listeners]) listener(view);
  };

  function put(side: Side, work: SideWork | undefined, laptop = view.laptop): void {
    const before =
      view.laptop?.id === laptop?.id || side === "phone" ? view.sides[side] : undefined;
    const kept = work ?? (before === undefined ? undefined : { ...before, reachable: false });
    const sides = { ...view.sides };
    // Another laptop's work is never shown under this one's name.
    if (laptop?.id !== view.laptop?.id) delete sides.laptop;
    if (kept !== undefined) sides[side] = kept;
    show({ ...(laptop === undefined ? {} : { laptop }), sides });
  }

  async function read(core: Core): Promise<{ work: SideWork; name: string } | undefined> {
    const ask = async (channel: string): Promise<{ value: unknown } | undefined> => {
      const reply = await core.call(channel, [], { whenNotOpen: "reject" });
      return reply.ok ? { value: reply.value } : undefined;
    };
    const [sessions, projects, tabs, overview, access] = await Promise.all([
      ask("sessions:list"),
      ask("projects:list"),
      ask("workspace:snapshot"),
      ask("move:overview"),
      ask("access:list"),
    ]);
    if (sessions === undefined || projects === undefined) return undefined;
    // An older Jarvis answers neither with a name nor with places.
    const said = overview === undefined ? undefined : readOverview(overview.value);
    return {
      name: said?.ok === true ? said.name : "",
      work: {
        reachable: true,
        seenAt: deps.now(),
        sessions: parseSessionList(sessions.value),
        projects: parseProjects(projects.value).map((project) => project.name),
        tabs: parseWorkspaceSnapshot(tabs?.value)?.tabs ?? [],
        places:
          said?.ok === true
            ? new Map(said.projects.map((row) => [row.project, row.place]))
            : undefined,
        levels: new Map(
          (access === undefined ? [] : readAccessList(access.value)).map((row) => [
            row.project,
            row.phone,
          ]),
        ),
      },
    };
  }

  async function lookAtPhone(laptopId: string): Promise<SideWork | undefined> {
    if (!deps.running()) return undefined;
    try {
      const core = await deps.sides(laptopId).core("phone");
      // An agent typed into a terminal here is only found by looking.
      await core.call("sessions:refresh", [], { whenNotOpen: "reject" });
      return (await read(core))?.work;
    } catch {
      return undefined;
    }
  }

  async function lookAtLaptop(
    laptop: { id: string; name: string },
    phone: SideWork | undefined,
  ): Promise<boolean> {
    try {
      const core = await deps.sides(laptop.id).core("laptop");
      const found = await read(core);
      if (found === undefined) return false;
      const name = found.name === "" ? laptop.name : found.name;
      put("laptop", found.work, { id: laptop.id, name });
      if (name !== laptop.name) await deps.named(laptop.id, name).catch(() => undefined);
      if (phone !== undefined) {
        await core.call("move:report", [reportOf(phone)], { whenNotOpen: "reject" });
      }
      return true;
    } catch {
      return false;
    }
  }

  async function lookNow(): Promise<void> {
    const unlocked = deps.unlocked();
    const laptops = await deps.laptops();
    const onScreen = deps.onScreen();
    const wanted = onScreen ?? view.laptop?.id;
    const order = [
      ...laptops.filter((laptop) => laptop.id === wanted),
      // Only the one on screen is meant when a laptop is.
      ...(onScreen === undefined ? laptops.filter((laptop) => laptop.id !== wanted) : []),
    ];
    const phone = await lookAtPhone(order[0]?.id ?? "");
    put("phone", phone);
    for (const laptop of order) {
      if (laptop.id !== onScreen && deps.now() < (awayUntil.get(laptop.id) ?? 0)) continue;
      if (await lookAtLaptop(laptop, phone)) {
        awayUntil.delete(laptop.id);
        return;
      }
      // Refused because of the lock, not away: the look after the unlock asks it again.
      if (!unlocked) break;
      awayUntil.set(laptop.id, deps.now() + AWAY_MS);
    }
    put("laptop", undefined, order[0]);
  }

  function look(): Promise<void> {
    looking ??= lookNow()
      .catch(() => undefined)
      .finally(() => {
        last = deps.now();
        looking = undefined;
        if (again) {
          again = false;
          void look();
        } else if (listeners.size === 0) deps.release();
      });
    return looking;
  }

  /** The app was just unlocked: a look begun before that found too little. */
  function unlockedNow(): void {
    if (looking === undefined) void look();
    else again = true;
  }

  return {
    get: () => view,
    /** A screen that shows it: asked more often while one is there. */
    subscribe(listener: (view: WhereView) => void): () => void {
      listeners.add(listener);
      if (deps.now() - last >= WATCHED_MS) void look();
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0 && looking === undefined) deps.release();
      };
    },
    look,
    unlockedNow,
    /** The app went away: no connection is held for it. */
    rest(): void {
      if (looking === undefined) deps.release();
    },
    tick(): void {
      const every = listeners.size > 0 ? WATCHED_MS : QUIET_MS;
      if (looking === undefined && deps.now() - last >= every) void look();
    },
  };
}

/** What the laptop is told: running agents and the projects here, nothing they wrote. */
export function reportOf(work: Pick<SideWork, "sessions" | "projects">) {
  return {
    projects: work.projects,
    sessions: running(work.sessions)
      .slice(0, MAX_REPORTED)
      .map((row) => ({
        project: row.project === "" ? null : row.project,
        title: sessionTitle(row).slice(0, MAX_TITLE),
        agent: row.agentId,
        state: row.state === "waiting" ? "waiting" : "running",
        startedAt: row.startedAt,
      })),
  };
}

export const running = <T extends Pick<SessionRowView, "state">>(rows: readonly T[]): T[] =>
  rows.filter((row) => isLiveState(row.state));

/** One the process scan found says the same line for every row: its project says more. */
export function sessionTitle(row: Pick<SessionRowView, "summary" | "project" | "agentId">): string {
  if (!isGenericSummary(row.summary)) return row.summary;
  return row.project !== null && row.project !== "" ? row.project : row.agentId;
}

/** The machines a project is on; the one it is worked on first. */
export function sidesOf(view: WhereView, project: string): Side[] {
  const on = (["laptop", "phone"] as const).filter(
    (side) => view.sides[side]?.projects.includes(project) === true,
  );
  const at = placeOf(
    view.sides.laptop?.places?.get(project) ?? null,
    view.sides.phone?.places?.get(project) ?? null,
  )?.side;
  return on.sort((a, b) => Number(b === at) - Number(a === at));
}

/** Whether a project's work may go to that side: both machines answer and know how, and the laptop
 *  lets this phone. */
export function mayMove(view: WhereView, project: string, to: Side): boolean {
  const { laptop, phone } = view.sides;
  if (laptop?.reachable !== true || phone?.reachable !== true) return false;
  if (laptop.places === undefined || phone.places === undefined) return false;
  const level = laptop.levels.get(project);
  if (level === undefined || level === "live") return false;
  return to === "phone"
    ? laptop.projects.includes(project)
    : phone.projects.includes(project) && maySend(level);
}
