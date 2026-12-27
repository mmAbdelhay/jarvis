// "Secrets on phone": the app reads what the laptop allows and puts it into This phone, then
// tells the laptop what this phone holds. The laptop decides what may go and the phone's core
// decides what it may overwrite or delete; this only carries. Values are never kept or logged
// here: each is read, handed on and dropped.

import type { Read } from "./copy-replies";
import { type TransferDeps, askCore } from "./transfer";

export type SecretKind = "file" | "github" | "npm" | "composer" | "env" | "setup";

export type SecretRef = { id: string; kind: SecretKind; target: string; project?: string };

export type Conflict = SecretRef & { why: "edited" | "changed" | "removed" };

export type SecretsSummary = {
  count: number;
  /** Files of "Terminal setup", counted apart from the secrets. */
  setupCount: number;
  updatedAt: number | null;
  conflicts: Conflict[];
  signInOnPhone: string[];
  /** Claude's memory files kept the same on both. Undefined until a sync said so. */
  memories?: number;
};

export type SecretsDeps = Pick<TransferDeps, "core" | "sleep">;

type Item = SecretRef & { sha256: string };
type Held = Item & {
  state: string;
  declined?: string;
  conflict?: Conflict["why"];
  kept: boolean;
};

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const strings = (value: unknown): string[] =>
  list(value).filter((entry): entry is string => typeof entry === "string");

const KINDS = ["file", "github", "npm", "composer", "env", "setup"];
const WHY = ["edited", "changed", "removed"];

function item(value: unknown): Item[] {
  const { id, kind, target, project, sha256 } = record(value);
  if (typeof id !== "string" || typeof target !== "string" || typeof sha256 !== "string") return [];
  if (!KINDS.includes(kind as string)) return [];
  return [
    {
      id,
      kind: kind as SecretKind,
      target,
      sha256,
      ...(typeof project === "string" ? { project } : {}),
    },
  ];
}

function held(value: unknown): Held[] {
  const { state, declined, conflict, kept } = record(value);
  return item(value).map((entry) => ({
    ...entry,
    state: String(state),
    kept: kept === true,
    ...(typeof declined === "string" ? { declined } : {}),
    ...(WHY.includes(conflict as string) ? { conflict: conflict as Conflict["why"] } : {}),
  }));
}

/** `{ ok: false, reason }` becomes the failure askCore throws. */
function reply<T>(shape: (raw: Record<string, unknown>) => T): Read<T> {
  return (value) => {
    const raw = record(value);
    if (raw.ok !== true) {
      return { ok: false, reason: String(raw.reason ?? "failed"), text: "" };
    }
    return { ok: true, ...shape(raw) };
  };
}

const readManifest = reply((raw) => ({
  items: list(raw.items).flatMap(item),
  unavailable: strings(raw.unavailable),
  signInOnPhone: strings(raw.signInOnPhone),
}));
const readContent = reply((raw) => ({ item: record(raw.item), data: String(raw.data ?? "") }));
const readState = reply((raw) => ({
  updatedAt: typeof raw.updatedAt === "number" ? raw.updatedAt : null,
  held: list(raw.held).flatMap(held),
  signInOnPhone: strings(raw.signInOnPhone),
}));
const readDone = reply(() => ({}));
export const readSshKey = reply((raw) => ({ key: String(raw.key ?? "") }));

const ref = ({ id, kind, target, project }: SecretRef): SecretRef => ({
  id,
  kind,
  target,
  ...(project === undefined ? {} : { project }),
});

const phoneState = (deps: SecretsDeps, source: string) =>
  askCore(deps, "phone", "secrets:state", [source], readState);

function summarise(state: { updatedAt: number | null; held: Held[]; signInOnPhone: string[] }) {
  const there = state.held.filter((entry) => entry.sha256 !== "" && entry.state !== "missing");
  return {
    count: there.filter((entry) => entry.kind !== "setup").length,
    setupCount: there.filter((entry) => entry.kind === "setup").length,
    updatedAt: state.updatedAt,
    conflicts: state.held.flatMap((entry) =>
      entry.conflict === undefined ? [] : [{ ...ref(entry), why: entry.conflict }],
    ),
    signInOnPhone: state.signInOnPhone,
  };
}

/** What this phone holds from a laptop, without asking the laptop. */
export async function secretsSummary(deps: SecretsDeps, source: string): Promise<SecretsSummary> {
  return summarise(await phoneState(deps, source));
}

async function put(deps: SecretsDeps, source: string, id: string, replace = false) {
  const content = await askCore(deps, "laptop", "secrets:read", [id], readContent);
  await askCore(
    deps,
    "phone",
    "secrets:put",
    [{ source, item: content.item, data: content.data, ...(replace ? { replace } : {}) }],
    readDone,
  );
}

/** `source` is what This phone files the laptop's things under: the app's machine id. */
export async function syncSecrets(deps: SecretsDeps, source: string): Promise<SecretsSummary> {
  const manifest = await askCore(deps, "laptop", "secrets:manifest", [], readManifest);
  const before = await phoneState(deps, source);
  const have = new Map(before.held.map((entry) => [entry.id, entry]));
  for (const wanted of manifest.items) {
    const there = have.get(wanted.id);
    const unchanged =
      there !== undefined &&
      there.state !== "missing" &&
      !there.kept &&
      there.conflict !== "removed" &&
      (there.sha256 === wanted.sha256 || there.declined === wanted.sha256);
    if (unchanged) continue;
    try {
      await put(deps, source, wanted.id);
    } catch (error) {
      // One that cannot go (tracked here, no longer allowed) does not stop the rest.
      if ((error as { reason?: string }).reason === "interrupted") throw error;
    }
  }
  const allowed = new Set([...manifest.items.map((entry) => entry.id), ...manifest.unavailable]);
  const gone = before.held.filter((entry) => !allowed.has(entry.id) && !entry.kept);
  if (gone.length > 0) {
    await askCore(
      deps,
      "phone",
      "secrets:drop",
      [source, gone.map((entry) => entry.id), false],
      readDone,
    );
  }
  await askCore(deps, "phone", "secrets:note", [source, manifest.signInOnPhone], readDone);
  const after = await phoneState(deps, source);
  await askCore(
    deps,
    "laptop",
    "secrets:ack",
    [
      {
        held: after.held.filter((entry) => entry.sha256 !== "").map(ref),
        kept: after.held.filter((entry) => entry.kept).map((entry) => entry.id),
      },
    ],
    readDone,
  );
  return summarise(after);
}

/** The user's answer to a conflict: keep what is on the phone, or take the laptop's (which for
 *  one that was unticked there means deleting it). */
export async function resolveConflict(
  deps: SecretsDeps,
  source: string,
  conflict: Conflict,
  choice: "phone" | "laptop",
): Promise<SecretsSummary> {
  if (choice === "phone") {
    await askCore(deps, "phone", "secrets:keep", [source, conflict.id], readDone);
  } else if (conflict.why === "removed") {
    await askCore(deps, "phone", "secrets:drop", [source, [conflict.id], true], readDone);
  } else {
    await put(deps, source, conflict.id, true);
  }
  return syncSecrets(deps, source);
}
