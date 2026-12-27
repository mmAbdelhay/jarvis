// Claude's memories of a project, kept the same on the laptop and This phone. The app compares
// both with what they had after the last sync: a change on one side goes to the other, and when
// both changed nothing is lost. Only the laptop's own deletions count: a wiped phone must never
// empty the laptop.
import { base64ToBytes, bytesToBase64 } from "./base64";
import type { Read } from "./copy-replies";
import type { SecretsDeps } from "./secrets-sync";
import { askCore } from "./transfer";

type Ref = { project: string; folder: string; path: string };
type Item = Ref & { sha256: string };
type Scope = { project: string; folder: string; write: boolean };

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const keyOf = (ref: Ref): string => JSON.stringify([ref.project, ref.folder, ref.path]);
const scopeOf = (ref: { project: string; folder: string }): string =>
  JSON.stringify([ref.project, ref.folder]);

function reply<T>(shape: (raw: Record<string, unknown>) => T): Read<T> {
  return (value) => {
    const raw = record(value);
    if (raw.ok !== true) return { ok: false, reason: String(raw.reason ?? "failed"), text: "" };
    return { ok: true, ...shape(raw) };
  };
}

const readList = reply((raw) => ({
  scope: list(raw.scope).flatMap((value): Scope[] => {
    const { project, folder, write } = record(value);
    return typeof project === "string" && typeof folder === "string"
      ? [{ project, folder, write: write === true }]
      : [];
  }),
  items: list(raw.items).flatMap((value): Item[] => {
    const { project, folder, path, sha256 } = record(value);
    return typeof project === "string" &&
      typeof folder === "string" &&
      typeof path === "string" &&
      typeof sha256 === "string"
      ? [{ project, folder, path, sha256 }]
      : [];
  }),
  /** `<project>: <path>` of what is there but not given. An older laptop may not say. */
  skipped: new Set(list(raw.skipped).filter((name) => typeof name === "string")),
}));
const readFile = reply((raw) => ({ sha256: String(raw.sha256), data: String(raw.data ?? "") }));
const readResult = reply((raw) => ({ written: raw.result === "written" }));
const readBase = reply((raw) => ({
  base: Object.fromEntries(
    Object.entries(record(raw.base)).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  ),
}));
const readDone = reply(() => ({}));

const LINK = /\]\(([^)]+)\)/;

/** The index of both: the laptop's lines, then the phone's that point at something else. */
export function mergeIndex(laptop: string, phone: string): string {
  const lines = laptop.replace(/\n+$/, "").split("\n");
  const seen = new Set(lines);
  const linked = new Set(lines.map((line) => LINK.exec(line)?.[1]).filter(Boolean));
  const added = phone
    .replace(/\n+$/, "")
    .split("\n")
    .filter((line) => line !== "" && !seen.has(line) && !linked.has(LINK.exec(line)?.[1] ?? ""));
  return `${[...lines, ...added].filter((line, at) => at > 0 || line !== "").join("\n")}\n`;
}

/** `notes.md` as the phone had it, beside the laptop's: `notes.phone.md`, then `notes.phone-2.md`. */
export const phoneCopyPath = (path: string, nth = 1): string =>
  path.replace(/\.md$/, nth === 1 ? ".phone.md" : `.phone-${nth}.md`);

/** Returns how many memory files both sides now share. */
export async function syncMemories(deps: SecretsDeps, source: string): Promise<number> {
  const laptop = await askCore(deps, "laptop", "memories:list", [], readList);
  const { base } = await askCore(deps, "phone", "memories:base", [source], readBase);
  // Asked with what was shared before too, so that what may no longer stay is found.
  const before = Object.keys(base).map((key) => JSON.parse(key) as [string, string, string]);
  const asked = new Map<string, { project: string; folder: string }>();
  for (const { project, folder } of laptop.scope) {
    asked.set(scopeOf({ project, folder }), { project, folder });
  }
  for (const [project, folder] of before) {
    asked.set(scopeOf({ project, folder }), { project, folder });
  }
  const phone = await askCore(deps, "phone", "memories:list", [[...asked.values()]], readList);

  const allowed = new Map(laptop.scope.map((entry) => [scopeOf(entry), entry]));
  // A project that is not copied to this phone yet has nowhere to put them.
  const here = new Set(phone.scope.map(scopeOf));
  const there = new Map(laptop.items.map((entry) => [keyOf(entry), entry]));
  const mine = new Map(phone.items.map((entry) => [keyOf(entry), entry]));
  const leftOut = (ref: Ref): boolean => laptop.skipped.has(`${ref.project}: ${ref.path}`);
  const next: Record<string, string> = { ...base };

  const read = (side: "laptop" | "phone", ref: Ref) =>
    askCore(deps, side, "memories:read", [ref], readFile);
  const write = async (
    side: "laptop" | "phone",
    ref: Ref,
    data: string | null,
    expected: string | null,
  ): Promise<boolean> =>
    (await askCore(deps, side, "memories:write", [ref, data, expected], readResult)).written;
  const refOf = ({ project, folder, path }: Ref): Ref => ({ project, folder, path });

  async function carry(to: "laptop" | "phone", ref: Ref, expected: string | null): Promise<void> {
    const file = await read(to === "laptop" ? "phone" : "laptop", ref);
    if (await write(to, ref, file.data, expected)) next[keyOf(ref)] = file.sha256;
  }

  async function both(ref: Ref, l: string, p: string): Promise<void> {
    const [left, right] = [await read("laptop", ref), await read("phone", ref)];
    if (left.sha256 !== l || right.sha256 !== p) return;
    if (ref.path.split("/").at(-1) === "MEMORY.md") {
      const text = (data: string) => new TextDecoder().decode(base64ToBytes(data));
      const merged = bytesToBase64(
        new TextEncoder().encode(mergeIndex(text(left.data), text(right.data))),
      );
      if (!(await write("laptop", ref, merged, l))) return;
      if (!(await write("phone", ref, merged, p))) return;
      next[keyOf(ref)] = (await read("phone", ref)).sha256;
      return;
    }
    // An earlier conflict's text is not written over.
    const free = (copy: Ref): boolean =>
      !leftOut(copy) && [there, mine].every((side) => (side.get(keyOf(copy))?.sha256 ?? p) === p);
    let copy = { ...ref, path: phoneCopyPath(ref.path) };
    for (let nth = 2; !free(copy); nth += 1) copy = { ...ref, path: phoneCopyPath(ref.path, nth) };
    // The phone's text is safe on the laptop before anything here is replaced.
    if (!(await write("laptop", copy, right.data, there.get(keyOf(copy))?.sha256 ?? null))) return;
    if (await write("phone", copy, right.data, mine.get(keyOf(copy))?.sha256 ?? null)) {
      next[keyOf(copy)] = right.sha256;
    }
    if (await write("phone", ref, left.data, p)) next[keyOf(ref)] = left.sha256;
  }

  async function settle(ref: Ref): Promise<void> {
    const key = keyOf(ref);
    const scope = allowed.get(scopeOf(ref));
    const [l, p, b] = [there.get(key)?.sha256, mine.get(key)?.sha256, base[key]];
    if (scope === undefined) {
      // No longer chosen on the laptop: what it sent goes, what was changed here stays.
      if (b !== undefined && p === b) await write("phone", ref, null, p);
      delete next[key];
      return;
    }
    if (!here.has(scopeOf(ref))) return;
    // Too large, or it now looks like a secret: not given, but not deleted there either.
    if (l === undefined && leftOut(ref)) return;
    if (l === p) {
      if (l === undefined) delete next[key];
      else next[key] = l;
    } else if (p === undefined) await carry("phone", ref, null);
    else if (l === undefined) {
      if (b === p) {
        if (await write("phone", ref, null, p)) delete next[key];
      } else if (scope.write) await carry("laptop", ref, null);
    } else if (b === l) {
      if (scope.write) await carry("laptop", ref, l);
    } else if (b === p) await carry("phone", ref, p);
    else if (scope.write) await both(ref, l, p);
  }

  const refs = new Map<string, Ref>();
  for (const [project, folder, path] of before) {
    refs.set(keyOf({ project, folder, path }), { project, folder, path });
  }
  for (const entry of [...laptop.items, ...phone.items]) refs.set(keyOf(entry), refOf(entry));
  try {
    for (const ref of refs.values()) {
      try {
        await settle(ref);
      } catch (error) {
        // One that cannot go does not stop the rest.
        if ((error as { reason?: string }).reason === "interrupted") throw error;
      }
    }
  } finally {
    await askCore(deps, "phone", "memories:saveBase", [source, next], readDone);
  }
  return Object.keys(next).length;
}
