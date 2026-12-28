// The `ownTodos:*` service, the same in the laptop's core and the phone's: it lists, reads and
// writes the person's own todos and decides nothing about which side wins (the app does,
// apps/mobile/src/lib/own-todos-sync.ts). The laptop gives the lists of no project and of the
// projects a phone may hold, and never lets a phone remove anything.
import {
  isOwnTodo,
  listOwnTodos,
  type OwnTodosScope,
  type OwnTodoWrite,
  ownTodosBase,
  readOwnTodos,
  saveOwnTodosBase,
  waitingOwnTodos,
  wipeOwnTodos,
  writeOwnTodos,
} from "@jarvis/platform";
import type { ProjectAccess } from "@jarvis/wire";
import type { Handler, Origin } from "./dispatch.js";
import { SecretRefused } from "./phone-secrets-run.js";

export type OwnTodosChannel =
  | "ownTodos:list"
  | "ownTodos:read"
  | "ownTodos:write"
  | "ownTodos:base"
  | "ownTodos:saveBase"
  | "ownTodos:waiting";

const MAX_IDS = 20_000;
const MAX_WRITES = 500;

export type OwnTodosDeps = {
  isPhone: boolean;
  dbPath: string;
  projects(): Record<string, string>;
  level(project: string): ProjectAccess["phone"];
  /** Throws unless this is the paired phone app. */
  checkPhone(origin: Origin): void;
  changed(): void;
};

const refused = (): never => {
  throw new SecretRefused("invalid");
};
const isKey = (value: unknown): value is string =>
  typeof value === "string" && value !== "" && value.length <= 300 && value !== "__proto__";

export function ownTodosScope(
  deps: Pick<OwnTodosDeps, "isPhone" | "projects" | "level">,
): OwnTodosScope {
  const names = Object.keys(deps.projects());
  const known = new Set(names);
  if (deps.isPhone) return { known, removes: true };
  return {
    known,
    removes: false,
    read: new Set(names.filter((name) => deps.level(name) !== "live")),
    write: new Set(names.filter((name) => !["live", "read"].includes(deps.level(name)))),
  };
}

/** The pairing with this laptop is gone (phone-secrets-store.ts). */
export function wipeSyncedTodos(
  deps: Pick<OwnTodosDeps, "dbPath" | "projects">,
  source: string,
): void {
  const scope = ownTodosScope({ isPhone: true, level: () => "live", projects: deps.projects });
  wipeOwnTodos(deps.dbPath, source, scope);
}

export function createOwnTodosHandlers(deps: OwnTodosDeps): Record<OwnTodosChannel, Handler> {
  const handler =
    (work: (args: readonly unknown[]) => object, phoneOnly = false): Handler =>
    async (args, origin) => {
      if (deps.isPhone ? origin.kind !== "remote" : phoneOnly) {
        throw new Error("ownTodos: not allowed");
      }
      deps.checkPhone(origin);
      try {
        return { ok: true, ...work(args) };
      } catch (error) {
        return { ok: false, reason: error instanceof SecretRefused ? error.message : "failed" };
      }
    };
  const scope = () => ownTodosScope(deps);

  return {
    "ownTodos:list": handler(() => listOwnTodos(deps.dbPath, scope())),
    "ownTodos:read": handler(([ids]) => {
      if (!Array.isArray(ids) || ids.length > MAX_IDS || !ids.every(isKey)) return refused();
      return { todos: readOwnTodos(deps.dbPath, scope(), ids) };
    }),
    /** `todo` null removes, on the phone only. `expected` null: nothing is there yet. */
    "ownTodos:write": handler(([writes]) => {
      if (!Array.isArray(writes) || writes.length > MAX_WRITES) return refused();
      const checked = writes.map((value): OwnTodoWrite => {
        const { id, todo, expected } = (value ?? {}) as Record<string, unknown>;
        if (!isKey(id) || (expected !== null && typeof expected !== "string")) return refused();
        if (todo === null) return { id, todo, expected };
        if (!isOwnTodo(todo) || todo.id !== id) return refused();
        return { id, todo, expected };
      });
      const results = writeOwnTodos(deps.dbPath, scope(), checked);
      if (results.some((entry) => entry.result === "written")) deps.changed();
      return { results };
    }),
    "ownTodos:base": handler(([source]) => {
      if (!isKey(source)) return refused();
      return { base: ownTodosBase(deps.dbPath, source) };
    }, true),
    "ownTodos:saveBase": handler(([source, base, done]) => {
      const entries = Object.entries((base ?? {}) as Record<string, unknown>);
      if (!isKey(source) || entries.length > MAX_IDS) return refused();
      if (!entries.every(([id, sha]) => isKey(id) && isKey(sha))) return refused();
      const at = done === true ? Date.now() : undefined;
      saveOwnTodosBase(deps.dbPath, source, base as Record<string, string>, at);
      return {};
    }, true),
    "ownTodos:waiting": handler(() => waitingOwnTodos(deps.dbPath, scope()), true),
  };
}
