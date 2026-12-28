// The `memories:*` service, the same in the laptop's core and the phone's: it lists, reads and
// writes Claude's memory files of a project and decides nothing about which side wins (the app
// does, apps/mobile/src/lib/memory-sync.ts). Every write names what it expects to replace.
// The laptop gives only what "Terminal setup" and the project's level allow, and never deletes.
import { createHash, randomBytes } from "node:crypto";
import { lstat, mkdir, readdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { isWithin } from "@jarvis/platform";
import type {
  MemoryBase,
  MemoryItem,
  MemoryList,
  MemoryScope,
  MemoryWriteResult,
} from "@jarvis/wire";
import type { Handler, Origin } from "./dispatch.js";
import { SecretRefused } from "./phone-secrets-run.js";
import { isAccountFolder } from "./phone-setup-paths.js";
import { looksSecret } from "./phone-setup-screen.js";
import { claudeProjectFolder } from "./session-copy.js";

export type MemoriesChannel =
  | "memories:list"
  | "memories:read"
  | "memories:write"
  | "memories:base"
  | "memories:saveBase";

const MAX_BYTES = 262_144;
const MAX_FILES = 2_000;
const MAX_DEPTH = 4;
const RECORD = ".config/jarvis/phone-memories.json";

export type MemoriesDeps = {
  isPhone: boolean;
  home: string;
  projects(): Record<string, string>;
  /** Laptop: the ticked accounts' folders here and there, and the projects that may go. */
  chosen?(): Promise<{
    folders: { laptop: string; phone: string }[];
    projects: { name: string; write: boolean }[];
  }>;
  /** Throws unless this is the paired phone app. */
  checkPhone(origin: Origin): void;
};

const refused = (reason: string): never => {
  throw new SecretRefused(reason);
};
const sha = (data: Buffer): string => createHash("sha256").update(data).digest("hex");

/** Relative, Markdown, and nothing hidden or outside. */
export function isMemoryPath(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 300 &&
    !/[\p{Cc}\\]/u.test(value) &&
    value.endsWith(".md") &&
    value.split("/").length <= MAX_DEPTH &&
    value.split("/").every((part) => part !== "" && !part.startsWith("."))
  );
}

async function writeAtomically(path: string, data: string | Buffer): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temp = `${path}.${randomBytes(6).toString("hex")}.tmp`;
  await writeFile(temp, data, { mode: 0o600 });
  await rename(temp, path);
}

type Kept = { sha256: string; path: string };
type Record_ = Record<string, Record<string, Kept>>;

async function loadRecord(home: string): Promise<Record_> {
  try {
    return JSON.parse(await readFile(join(home, RECORD), "utf8")) as Record_;
  } catch {
    return {};
  }
}

/** The pairing with a laptop is gone: the memories it shared go too. Returns how many could not. */
export async function wipeMemories(home: string, source: string): Promise<number> {
  const record = await loadRecord(home);
  if (!Object.hasOwn(record, source)) return 0;
  let failed = 0;
  for (const { path } of Object.values(record[source] ?? {})) {
    const full = join(home, path);
    if (!isWithin(full, home)) continue;
    await rm(full, { force: true }).catch(() => {
      failed += 1;
    });
  }
  if (failed === 0) {
    delete record[source];
    await writeAtomically(join(home, RECORD), JSON.stringify(record));
  }
  return failed;
}

export function createMemoriesHandlers(deps: MemoriesDeps): Record<MemoriesChannel, Handler> {
  /** Where this machine keeps that account's memory of that project; undefined without either. */
  async function place(project: string, account: string): Promise<string | undefined> {
    const projects = deps.projects();
    if (!Object.hasOwn(projects, project)) return undefined;
    const root = await realpath(projects[project] as string).catch(() => undefined);
    if (root === undefined) return undefined;
    const folder = claudeProjectFolder(root);
    // Claude shortens a longer one with a hash of its own.
    if (folder.length > 200) return undefined;
    return join(account, "projects", folder, "memory");
  }

  async function scope(asked: unknown): Promise<(MemoryScope & { dir: string })[]> {
    const found: (MemoryScope & { dir: string })[] = [];
    const add = async (entry: MemoryScope, account: string) => {
      const dir = await place(entry.project, account);
      if (dir !== undefined) found.push({ ...entry, dir });
    };
    if (!deps.isPhone) {
      const chosen = await deps.chosen?.();
      for (const { name, write } of chosen?.projects ?? []) {
        for (const folder of chosen?.folders ?? []) {
          await add({ project: name, folder: folder.phone, write }, folder.laptop);
        }
      }
      return found;
    }
    if (!Array.isArray(asked) || asked.length > 2_000) return refused("invalid");
    for (const value of asked) {
      const { project, folder } = (value ?? {}) as Record<string, unknown>;
      if (typeof project !== "string" || !isAccountFolder(folder)) return refused("invalid");
      await add({ project, folder, write: true }, join(deps.home, folder));
    }
    return found;
  }

  /** The file's place, refusing a link on the way; its folders are made when `create`. */
  async function fileOf(value: unknown, create: boolean) {
    const { project, folder, path } = (value ?? {}) as Record<string, unknown>;
    if (typeof project !== "string" || !isAccountFolder(folder) || !isMemoryPath(path)) {
      return refused("invalid");
    }
    const entry = (await scope([{ project, folder }])).find(
      (known) => known.project === project && known.folder === folder,
    );
    if (entry === undefined) return refused("not-found");
    const full = join(entry.dir, path);
    if (create) await mkdir(dirname(full), { recursive: true, mode: 0o700 });
    const parent = await realpath(dirname(full)).catch(() => undefined);
    const top = await realpath(entry.dir).catch(() => undefined);
    if (parent !== undefined && top !== undefined && !isWithin(parent, top)) refused("outside");
    const info = await lstat(full).catch(() => undefined);
    if (info !== undefined && !info.isFile()) refused("outside");
    const data = info === undefined || info.size > MAX_BYTES ? undefined : await readFile(full);
    return { entry, full, exists: info !== undefined, data };
  }

  async function walk(dir: string): Promise<string[]> {
    const found: string[] = [];
    const visit = async (at: string): Promise<void> => {
      const entries = await readdir(join(dir, at), { withFileTypes: true }).catch(
        (error: NodeJS.ErrnoException) => {
          // One that cannot be read is not empty: its files would count as deleted on this side.
          if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
          return [];
        },
      );
      for (const entry of entries) {
        const path = at === "" ? entry.name : `${at}/${entry.name}`;
        if (entry.isDirectory() && path.split("/").length < MAX_DEPTH) await visit(path);
        else if (entry.isFile() && isMemoryPath(path)) found.push(path);
      }
    };
    await visit("");
    return found.sort();
  }

  async function list(asked: unknown): Promise<MemoryList> {
    const scopes = await scope(asked);
    const items: MemoryItem[] = [];
    const skipped: string[] = [];
    for (const { project, folder, dir } of scopes) {
      for (const path of await walk(dir)) {
        const info = await lstat(join(dir, path)).catch(() => undefined);
        if (info === undefined) continue;
        const name = `${project}: ${path}`;
        if (info.size > MAX_BYTES || items.length >= MAX_FILES) {
          skipped.push(name);
          continue;
        }
        const data = await readFile(join(dir, path));
        if (!deps.isPhone && looksSecret(data.toString("utf8"))) skipped.push(name);
        else items.push({ project, folder, path, sha256: sha(data), size: data.length });
      }
    }
    return { scope: scopes.map(({ dir: _dir, ...entry }) => entry), items, skipped };
  }

  let queue: Promise<unknown> = Promise.resolve();
  const handler =
    (work: (args: readonly unknown[]) => Promise<object>, phoneOnly = false): Handler =>
    (args, origin) => {
      if (deps.isPhone ? origin.kind !== "remote" : phoneOnly) {
        throw new Error("memories: not allowed");
      }
      deps.checkPhone(origin);
      const next = queue.then(async () => {
        try {
          return { ok: true, ...(await work(args)) };
        } catch (error) {
          return { ok: false, reason: error instanceof SecretRefused ? error.message : "failed" };
        }
      });
      queue = next;
      return next;
    };

  const sourceName = (value: unknown): string =>
    typeof value === "string" && value !== "" && value.length <= 300 && value !== "__proto__"
      ? value
      : refused("invalid");

  return {
    "memories:list": handler(([asked]) => list(asked)),
    "memories:read": handler(async ([ref]) => {
      const { data } = await fileOf(ref, false);
      if (data === undefined) return refused("not-found");
      if (!deps.isPhone && looksSecret(data.toString("utf8"))) return refused("not-found");
      return { sha256: sha(data), data: data.toString("base64") };
    }),
    /** `data` null deletes, on the phone only. `expected` null: nothing is there yet. */
    "memories:write": handler(async ([ref, data, expected]) => {
      if (data !== null && typeof data !== "string") return refused("invalid");
      if (expected !== null && typeof expected !== "string") return refused("invalid");
      const content = data === null ? null : Buffer.from(data, "base64");
      if (content !== null && content.length > MAX_BYTES) return refused("too-large");
      if (content === null && !deps.isPhone) return refused("not-allowed");
      const file = await fileOf(ref, content !== null);
      if (!file.entry.write) return refused("not-allowed");
      const there = !file.exists ? null : file.data === undefined ? "other" : sha(file.data);
      const result = (value: MemoryWriteResult) => ({ result: value });
      if (there !== expected) return result("changed");
      if (content === null) await rm(file.full, { force: true });
      else await writeAtomically(file.full, content);
      return result("written");
    }),
    "memories:base": handler(async ([source]) => {
      const known = (await loadRecord(deps.home))[sourceName(source)] ?? {};
      const base: MemoryBase = {};
      for (const [key, { sha256 }] of Object.entries(known)) base[key] = sha256;
      return { base };
    }, true),
    "memories:saveBase": handler(async ([source, base]) => {
      const name = sourceName(source);
      const record = await loadRecord(deps.home);
      const kept: Record<string, Kept> = {};
      for (const [key, sha256] of Object.entries((base ?? {}) as Record<string, unknown>)) {
        if (typeof sha256 !== "string" || key === "__proto__") return refused("invalid");
        const [project, folder, path] = JSON.parse(key) as [string, string, string];
        const before = record[name]?.[key]?.path;
        if (typeof project !== "string" || !isAccountFolder(folder) || !isMemoryPath(path)) {
          return refused("invalid");
        }
        const dir = await place(project, folder);
        const at = dir === undefined ? before : join(dir, path);
        if (at !== undefined) kept[key] = { sha256, path: at };
      }
      record[name] = kept;
      await writeAtomically(join(deps.home, RECORD), JSON.stringify(record));
      return {};
    }, true),
  };
}
