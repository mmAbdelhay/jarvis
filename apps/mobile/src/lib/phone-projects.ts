// "Projects on this phone": the laptop's projects beside the phone's copies of them, and what can be
// done with a copy. Nothing here moves commits (transfer.ts does).

import type { PhoneAccessLevel } from "@jarvis/wire";
import { type Info, readDone, readInfo } from "./copy-replies";
import {
  type Kept,
  type MoveChat,
  type OverviewRow,
  type Place,
  readOverview,
} from "./move-replies";
import { readAccessList } from "./project-access";
import { type Side, type TransferDeps, TransferFailed, askCore } from "./transfer";

type Deps = Pick<TransferDeps, "core" | "sleep">;

export type SyncState = "none" | "same" | "laptop" | "phone" | "both";

export type ProjectRow = {
  project: string;
  level: PhoneAccessLevel;
  /** Undefined when one side could not be asked (Live only, or a refusal). */
  state: SyncState | undefined;
  onPhone: boolean;
  unsent: number;
  /** On the laptop: these do not come along. */
  uncommitted: number;
  ignoredFiles: string[];
  githubUser: string | null;
  /** Both machines know "Move work". */
  canMove: boolean;
  /** Where it is being worked on, as last moved; undefined when it never was. `device`: on another
   *  phone or tablet than this one, by the name the laptop knows. */
  at?: { side: Side; since: number; device?: string };
  /** Set aside on this phone. */
  kept: Kept[];
};

/** The later word wins: a move cut before the first side heard leaves two. */
export function placeOf(laptop: Place | null, phone: Place | null): ProjectRow["at"] {
  if (laptop?.here === false && phone?.here !== true) {
    return { side: "phone", since: laptop.at, device: laptop.device };
  }
  const said = [
    ...(laptop === null ? [] : [{ side: laptop.here ? "laptop" : "phone", since: laptop.at }]),
    ...(phone === null ? [] : [{ side: phone.here ? "phone" : "laptop", since: phone.at }]),
  ] as { side: Side; since: number }[];
  // Each machine's own clock: the one that says "here" is asked first.
  const here = [laptop?.here === true, phone?.here === true];
  if (here[0] !== here[1]) return said.find((s) => s.side === (here[0] ? "laptop" : "phone"));
  return said.sort((a, b) => b.since - a.since)[0];
}

/** An older Jarvis has no such channel. */
async function overviewOf(deps: Deps, side: Side): Promise<Map<string, OverviewRow> | undefined> {
  try {
    const { projects } = await askCore(deps, side, "move:overview", [], readOverview);
    return new Map(projects.map((row) => [row.project, row]));
  } catch (error) {
    if (error instanceof TransferFailed && error.reason !== "interrupted") return undefined;
    throw error;
  }
}

export function syncState(laptop: Info, phone: Info): SyncState {
  if (!phone.exists) return "none";
  // What arrived stays among the receiver's commits, so a laptop tip it lacks is new work there.
  const laptopNewer = laptop.branches.some((branch) => !phone.have.includes(branch.sha));
  if (phone.unsent > 0) return laptopNewer ? "both" : "phone";
  return laptopNewer ? "laptop" : "same";
}

/** A refusal about one project leaves the rest of the list standing. */
async function infoOf(deps: Deps, side: "laptop" | "phone", project: string) {
  try {
    return await askCore(deps, side, "copy:info", [project], readInfo);
  } catch (error) {
    if (error instanceof TransferFailed && error.reason !== "interrupted") return undefined;
    throw error;
  }
}

export async function loadPhoneProjects(deps: Deps): Promise<ProjectRow[]> {
  const access = await askCore(deps, "laptop", "access:list", [], (value) => ({
    ok: true as const,
    rows: readAccessList(value),
  }));
  const moves = {
    laptop: await overviewOf(deps, "laptop"),
    phone: await overviewOf(deps, "phone"),
  };
  const rows: ProjectRow[] = [];
  for (const { project, phone: level } of access.rows) {
    const laptop = level === "live" ? undefined : await infoOf(deps, "laptop", project);
    const phone = await infoOf(deps, "phone", project);
    rows.push({
      project,
      level,
      state: laptop === undefined || phone === undefined ? undefined : syncState(laptop, phone),
      onPhone: phone?.exists === true,
      unsent: phone?.unsent ?? 0,
      uncommitted: (laptop?.uncommitted ?? 0) + (laptop?.untracked ?? 0),
      ignoredFiles: laptop?.ignoredFiles ?? [],
      githubUser: phone?.githubUser ?? null,
      canMove: moves.laptop !== undefined && moves.phone !== undefined && level !== "live",
      at: placeOf(
        moves.laptop?.get(project)?.place ?? null,
        moves.phone?.get(project)?.place ?? null,
      ),
      kept: moves.phone?.get(project)?.kept ?? [],
    });
  }
  return rows;
}

/** The laptop takes work only for a project at Edit or above. */
export const maySend = (level: PhoneAccessLevel): boolean => level === "edit" || level === "full";

/** Which way a move goes: away from where the work is, and never back for a Read only one. What is
 *  on another phone can only come from the laptop, as it was there last. */
export const moveTo = (row: ProjectRow): Side =>
  row.at?.device === undefined &&
  maySend(row.level) &&
  (row.at?.side ?? (row.unsent > 0 ? "phone" : "laptop")) === "phone"
    ? "laptop"
    : "phone";

/** What "Move everything" takes to that side. */
export const movable = (rows: readonly ProjectRow[], to: Side): ProjectRow[] =>
  rows.filter(
    (row) =>
      row.canMove &&
      (to === "phone"
        ? row.at?.side !== "phone"
        : row.onPhone &&
          maySend(row.level) &&
          row.at?.side !== "laptop" &&
          row.at?.device === undefined),
  );

const RECENT_MS = 3 * 24 * 3_600_000;
const MAX_RECENT = 5;

/** The chats ticked at first: the ones of these days. */
export const recentChats = (chats: readonly MoveChat[], now: number): string[] =>
  chats
    .filter((chat) => now - chat.updatedAt < RECENT_MS)
    .slice(0, MAX_RECENT)
    .map((chat) => chat.sessionId);

export const unsentWork = (rows: readonly ProjectRow[]): ProjectRow[] =>
  rows.filter((row) => row.unsent > 0 && maySend(row.level));

export type Removal =
  | { removed: true }
  | {
      removed: false;
      needsName: boolean;
      text: string;
      unsent: number;
      uncommitted: number;
    };

export async function removeCopy(deps: Deps, project: string, typed?: string): Promise<Removal> {
  const core = await deps.core("phone");
  const result = await core.call(
    "copy:remove",
    typed === undefined ? [project] : [project, typed],
    { whenNotOpen: "reject" },
  );
  const parsed = result.ok ? readDone(result.value) : undefined;
  if (parsed?.ok === true) return { removed: true };
  return {
    removed: false,
    needsName: parsed?.reason === "unsent" || parsed?.reason === "uncommitted",
    text: parsed?.text ?? "",
    unsent: parsed?.unsent ?? 0,
    uncommitted: parsed?.uncommitted ?? 0,
  };
}
