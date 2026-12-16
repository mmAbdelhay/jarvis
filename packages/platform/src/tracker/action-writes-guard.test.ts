import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, posix, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Every push, branch delete and restore follows plan → confirm (P4), so the code that does one is
// reached only through an action. Beside github/writes-only-from-actions.test.ts (GitHub writes):
// - the mirror's push/delete/restore primitives are named only in mirror/ and actions/, and the
//   actions' guarded helpers (pushPlannedBranch …) only there and in the service;
// - outside the tracker, nothing passes `actionExecutors` or a `testing` option to the service;
// - no shipped file outside actions/ and mirror/ imports a value actions/ exports, nor a mirror
//   write primitive: not from the module itself, not through the package index or
//   `@jarvis/platform/tracker`, not by a dynamic import() or require(). The exceptions are the
//   service, with exactly the names PT's tracker-service.ts imports, and the index's test executor.

const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const TRACKER = "packages/platform/src/tracker/";
const ACTIONS = `${TRACKER}actions/`;
const MIRROR = `${TRACKER}mirror/`;
const SERVICE = `${TRACKER}tracker-service.ts`;
const INDEX = `${TRACKER}index.ts`;
const MIRROR_WRITE_MODULES = [`${MIRROR}mirror-push.ts`, `${MIRROR}mirror-delete.ts`];
const DESKTOP_RENDERER = "packages/desktop/renderer";

/** mirror/'s remote writes: only an action's guarded helpers may call them. */
const MIRROR_WRITE_PRIMITIVES = [
  "pushBranch",
  "pushFastForward",
  "runLeasedPush",
  "deleteRemoteBranch",
  "restoreRemoteBranch",
];

/** The actions' guarded push/delete/restore helpers: named only in actions/, mirror/ and the service. */
const GUARDED_WRITE_HELPERS = [
  "pushPlannedBranch",
  "pushRewrittenBranch",
  "deletePlannedBranch",
  "restoreDeletedBranch",
];

/**
 * The other values mirror-push.ts and mirror-delete.ts export: reads, checks and constants. A new
 * export there fails "classifies every value" until it is put in one list or the other.
 */
const MIRROR_WRITE_MODULE_NON_WRITES = [
  "PUSH_TIMEOUT_MILLISECONDS",
  "LS_REMOTE_TIMEOUT_MILLISECONDS",
  "sshEnvironment",
  "checkedBranchRef",
  "parsePushPorcelain",
  "classifyPushStatus",
  "UnknownPushOutcomeError",
  "assertMirrorPushIsSafe",
  "readRemoteBranchSha",
  "DELETED_BRANCH_REF_PREFIX",
  "MissingRestoreRefError",
  "PushTransportError",
  "deletedBranchRef",
  "listDeletedBranchRefs",
  "hasDeletedBranchRef",
];

/**
 * What PT's tracker-service.ts imports from actions/ that lives in platform here (the pure modules,
 * approval-mode, force-push-guard, freshness, state-machine and user-only-kinds, are in core).
 */
const SERVICE_ACTION_IMPORTS: Record<string, readonly string[]> = {
  "action-failure": ["ActionFailedWithOutcome", "describeActionFailure", "sanitizeActionOutcome"],
  "action-tools": [
    "ActionTools",
    "BranchDeletion",
    "BranchHeadMove",
    "BranchRestore",
    "ConflictReference",
    "NewKeptConflict",
    "PlannedDeletionResult",
    "PlannedRestoreResult",
    "TrackerCopy",
    "TrackerCopyLink",
    "WorktreeCommitter",
    "WorktreeSession",
  ],
  "continue-conflict": ["continuedConflictOf"],
  "delete-branches": ["judgeDeletion", "plannedDeletionCount", "readDeletionFacts"],
  executors: [
    "ActionBranch",
    "ActionExecutor",
    "ActionExecutorRegistry",
    "ActionPlanDraft",
    "productionActionExecutors",
  ],
  "guarded-delete": ["deletePlannedBranch", "restoreDeletedBranch"],
  "guarded-push": ["PlannedPush", "pushPlannedBranch", "pushRewrittenBranch"],
  "kept-worktree": ["isKeptWorktreeUnchanged"],
  "worktree-sweep": ["parseActionWorktreeId", "sweepOrphanWorktrees"],
};

/** Desktop's IPC tests run actions through a do-nothing kind; it writes nothing. */
const INDEX_ACTION_VALUES: Record<string, readonly string[]> = {
  executors: ["testNoopExecutor"],
};

const SOURCE_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".mjs"];
const SKIPPED_DIRS = new Set(["node_modules", "dist", "vendor", "__fixtures__"]);

const sourceFiles = (directory: string): string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      return SKIPPED_DIRS.has(entry.name) ? [] : sourceFiles(path);
    }
    return SOURCE_EXTENSIONS.some((extension) => entry.name.endsWith(extension)) &&
      !/\.test\./u.test(entry.name)
      ? [path]
      : [];
  });

const repoPaths = (root: string): string[] =>
  sourceFiles(join(REPO_ROOT, root)).map((path) => relative(REPO_ROOT, path).split("\\").join("/"));

/** Every package's src plus the renderer: all the code that ships. */
const shippedPaths = (): string[] =>
  [
    ...readdirSync(join(REPO_ROOT, "packages"), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => `packages/${entry.name}/src`)
      .filter((root) => existsSync(join(REPO_ROOT, root))),
    DESKTOP_RENDERER,
  ].flatMap(repoPaths);

const read = (path: string): string => readFileSync(join(REPO_ROOT, path), "utf8");

const stripComments = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//gu, "").replace(/^\s*\/\/.*$/gmu, "");

/** The names of the values (not types) a module exports, its own or re-exported by name. */
const exportedValues = (source: string): string[] => {
  const code = stripComments(source);
  const declared = [
    ...code.matchAll(
      /^export\s+(?:declare\s+)?(?:default\s+)?(?:async\s+)?(?:const|let|var|function\*?|class|abstract\s+class|enum)\s+([\w$]+)/gmu,
    ),
  ].map(([, name = ""]) => name);
  const listed = [...code.matchAll(/^export\s*\{([^}]*)\}/gmu)].flatMap(([, list = ""]) =>
    bindingNames(list).map(({ exported }) => exported),
  );
  return [...new Set([...declared, ...listed])];
};

/** `a, type B, c as d` → the value bindings, by their name in the module and as exported. */
const bindingNames = (list: string) =>
  list
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part !== "" && !/^type\s/u.test(part))
    .map((part) => {
      const [imported = "", exported = imported] = part.split(/\s+as\s+/u).map((s) => s.trim());
      return { imported, exported };
    });

// `from "x"` (import and re-export), `import "x"`, `import("x")`, `require("x")` (and so
// `import x = require("x")`), with any quote style: as fixtures-only-in-tests.test.ts finds them.
const IMPORT_SPECIFIER =
  /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)(["'`])([^"'`]+)\1/gu;
// The clause of a static `import … from` / `export … from`, ending where its specifier starts. It
// starts a statement (a line), and holds no `import`/`export` of its own: an earlier statement with
// no `;` (`export interface Empty {}`, `export type X = { a: string }`) can't swallow the next one.
const STATIC_CLAUSE =
  /^[ \t]*(import|export)\s+((?:(?!\b(?:import|export)\b)[^;])*?)\s*from\s*(["'`])([^"'`]+)\3/gmu;

interface ImportOf {
  specifier: string;
  /** A namespace, `export *`, dynamic import(), require() or side-effect import: no names. */
  whole: boolean;
  /** `import type` / `export type`: brings in no value. */
  typeOnly: boolean;
  /** The value names it takes from the module (types dropped). */
  names: string[];
}

/** Every import, re-export, dynamic import() and require() in a file, with the values it names. */
const importsOf = (source: string): ImportOf[] => {
  const code = stripComments(source);
  const clauses = new Map<number, string>();
  for (const match of code.matchAll(STATIC_CLAUSE)) {
    const specifierAt = match.index + match[0].length - (match[4]?.length ?? 0) - 2;
    clauses.set(specifierAt, match[2] ?? "");
  }
  return [...code.matchAll(IMPORT_SPECIFIER)].map((match) => {
    const specifier = match[2] ?? "";
    const clause = clauses.get(match.index + match[0].length - specifier.length - 2);
    if (clause === undefined) {
      return { specifier, whole: true, typeOnly: false, names: [] };
    }
    const typeOnly = /^type\s/u.test(clause);
    const braces = /\{([^}]*)\}/u.exec(clause)?.[1];
    return {
      specifier,
      whole: !typeOnly && braces === undefined,
      typeOnly,
      names: typeOnly || braces === undefined ? [] : bindingNames(braces).map((b) => b.imported),
    };
  });
};

/** Where a specifier in `file` leads, as a repo path without extension; undefined for a package. */
const resolveSpecifier = (file: string, specifier: string): string | undefined => {
  const packaged = /^@jarvis\/([^/]+)(?:\/(.*))?$/u.exec(specifier);
  let target: string;
  if (packaged !== null) {
    const [, name = "", rest] = packaged;
    target = posix.join(`packages/${name}/src`, rest ?? "index");
  } else if (specifier.startsWith(".")) {
    target = posix.join(dirname(file), specifier);
  } else {
    return undefined;
  }
  return target.replace(/\.(?:[cm]?[jt]sx?)$/u, "").replace(/\/$/u, "");
};

const ACTIONS_MODULE = /^packages\/platform\/src\/tracker\/actions\/([^/]+)$/u;
const INDEX_MODULE = INDEX.replace(/\.ts$/u, "");
const TRACKER_MODULE = TRACKER.replace(/\/$/u, "");
const MIRROR_WRITE_MODULE_NAMES = MIRROR_WRITE_MODULES.map((path) => path.replace(/\.ts$/u, ""));

/** What a file outside actions/ and mirror/ takes from the write code that it may not. */
const writeImportOffences = (file: string, source: string, banned: ReadonlySet<string>): string[] =>
  importsOf(source).flatMap(({ specifier, whole, typeOnly, names }) => {
    const target = resolveSpecifier(file, specifier);
    if (target === undefined || typeOnly) {
      return [];
    }
    const actionModule = ACTIONS_MODULE.exec(target)?.[1];
    const isWriteModule = actionModule !== undefined || MIRROR_WRITE_MODULE_NAMES.includes(target);
    const isIndex = target === INDEX_MODULE || target === TRACKER_MODULE;
    if (!isWriteModule && !isIndex) {
      return [];
    }
    // The index exports no banned name ("the index re-exports no write" checks it), so taking it
    // whole brings none in; a write module taken whole brings them all.
    if (whole) {
      return isWriteModule ? [`${file} -> ${specifier} (whole module)`] : [];
    }
    const allowed =
      actionModule === undefined
        ? []
        : file === SERVICE
          ? (SERVICE_ACTION_IMPORTS[actionModule] ?? [])
          : file === INDEX
            ? (INDEX_ACTION_VALUES[actionModule] ?? [])
            : [];
    return names
      .filter((name) => banned.has(name) && !allowed.includes(name))
      .map((name) => `${file} -> ${specifier}: ${name}`);
  });

const outsideActionsAndMirror = (path: string) =>
  !path.startsWith(ACTIONS) && !path.startsWith(MIRROR);

/** The write names a file outside actions/ and mirror/ says: no primitive, nor (but the service) a helper. */
const writeNameOffences = (path: string, source: string): string[] => {
  if (!outsideActionsAndMirror(path)) {
    return [];
  }
  const code = stripComments(source);
  const names =
    path === SERVICE
      ? MIRROR_WRITE_PRIMITIVES
      : [...MIRROR_WRITE_PRIMITIVES, ...GUARDED_WRITE_HELPERS];
  return names
    .filter((name) => new RegExp(`\\b${name}\\b`, "u").test(code))
    .map((name) => `${path} -> ${name}`);
};

/**
 * Outside the tracker, the app opens the service with the kinds it ships: no `actionExecutors`
 * anywhere, and no `testing` option in a file that opens or builds options for TrackerService.
 */
const executorOptionOffences = (path: string, source: string): string[] => {
  if (path.startsWith(TRACKER)) {
    return [];
  }
  const code = stripComments(source).replace(/\/\/.*$/gmu, "");
  return [
    ...(/\bactionExecutors\b/u.test(code) ? [`${path} -> actionExecutors`] : []),
    ...(/\bTrackerService(?:Options)?\b/u.test(code) &&
    /\btesting\s*:|[{,]\s*testing\s*[,}]/u.test(code)
      ? [`${path} -> testing`]
      : []),
  ];
};

const actionValues = () =>
  repoPaths(ACTIONS).flatMap((path) => exportedValues(read(path)).map((name) => ({ path, name })));

const bannedNames = (): Set<string> =>
  new Set([...actionValues().map(({ name }) => name), ...MIRROR_WRITE_PRIMITIVES]);

describe("action writes", () => {
  it("names the mirror's write primitives only in mirror/ and actions/, its guarded helpers also in the service", () => {
    const offenders = shippedPaths().flatMap((path) => writeNameOffences(path, read(path)));
    expect(offenders).toEqual([]);
  });

  it("passes no actionExecutors or testing option to TrackerService.open outside the tracker", () => {
    const offenders = shippedPaths().flatMap((path) => executorOptionOffences(path, read(path)));
    expect(offenders).toEqual([]);
  });

  it("imports no action value or mirror write outside actions/ and mirror/, but PT's service list", () => {
    const banned = bannedNames();
    const offenders = shippedPaths()
      .filter(outsideActionsAndMirror)
      .flatMap((path) => writeImportOffences(path, read(path), banned));
    expect(offenders).toEqual([]);
  });

  it("the index re-exports no write", () => {
    const banned = bannedNames();
    const leaked = exportedValues(read(INDEX)).filter(
      (name) => banned.has(name) && !Object.values(INDEX_ACTION_VALUES).flat().includes(name),
    );
    expect(leaked).toEqual([]);
  });

  it("classifies every value mirror-push.ts and mirror-delete.ts export", () => {
    const exported = MIRROR_WRITE_MODULES.flatMap((path) => exportedValues(read(path))).sort();
    expect(exported).toEqual(
      [...MIRROR_WRITE_PRIMITIVES, ...MIRROR_WRITE_MODULE_NON_WRITES].sort(),
    );
  });

  it("finds real names, so the scans are not empty", () => {
    const banned = bannedNames();
    // Every action module is read, and the names the service and executors live by are in.
    const modules = new Set(actionValues().map(({ path }) => path));
    expect(modules.size).toBeGreaterThanOrEqual(14);
    for (const name of [
      "pushPlannedBranch",
      "pushRewrittenBranch",
      "deletePlannedBranch",
      "restoreDeletedBranch",
      "productionActionExecutors",
      "testNoopExecutor",
      "ActionFailedWithOutcome",
      "DELETE_BRANCHES_KIND",
      ...MIRROR_WRITE_PRIMITIVES,
    ]) {
      expect(banned.has(name), name).toBe(true);
    }
    // Types are not values.
    expect(banned.has("ActionExecutor")).toBe(false);
    expect(banned.has("PlannedPush")).toBe(false);
    // The service is scanned, its imports found, each module with exactly PT's names.
    const found = new Map<string, Set<string>>();
    for (const { specifier, names } of importsOf(read(SERVICE))) {
      const module = ACTIONS_MODULE.exec(resolveSpecifier(SERVICE, specifier) ?? "")?.[1];
      if (module !== undefined) {
        found.set(module, new Set([...(found.get(module) ?? []), ...names]));
      }
    }
    const valueNames = (names: Iterable<string>) => [...names].filter((n) => banned.has(n)).sort();
    expect(
      Object.fromEntries([...found].map(([module, names]) => [module, valueNames(names)])),
    ).toEqual(
      Object.fromEntries(
        Object.entries(SERVICE_ACTION_IMPORTS).map(([module, names]) => [
          module,
          valueNames(names),
        ]),
      ),
    );
    // Desktop's main process and the renderer are among the files scanned.
    const scanned = shippedPaths();
    expect(scanned).toContain("packages/desktop/src/tracker-service.ts");
    expect(scanned.some((path) => path.startsWith(`${DESKTOP_RENDERER}/`))).toBe(true);
    expect(scanned).toContain(SERVICE);
  });
});

describe("the write-name and executor-option detectors", () => {
  const desktop = "packages/desktop/src/somewhere.ts";
  const status = `${TRACKER}status/run-status.ts`;

  it("bans the guarded helpers outside actions/, mirror/ and the service", () => {
    const source = "await pushPlannedBranch(plan);\nrestoreDeletedBranch(x);\npushBranch(y);";
    expect(writeNameOffences(status, source)).toEqual([
      `${status} -> pushBranch`,
      `${status} -> pushPlannedBranch`,
      `${status} -> restoreDeletedBranch`,
    ]);
    expect(writeNameOffences(desktop, "pushRewrittenBranch; deletePlannedBranch")).toEqual([
      `${desktop} -> pushRewrittenBranch`,
      `${desktop} -> deletePlannedBranch`,
    ]);
    // The service runs the guarded helpers, but never a mirror primitive itself.
    expect(writeNameOffences(SERVICE, source)).toEqual([`${SERVICE} -> pushBranch`]);
    expect(writeNameOffences(`${ACTIONS}sync-copy.ts`, source)).toEqual([]);
    expect(writeNameOffences(`${MIRROR}mirror-push.ts`, source)).toEqual([]);
    expect(writeNameOffences(status, "// pushPlannedBranch(plan);\npushPlannedBranches;")).toEqual(
      [],
    );
  });

  it("bans actionExecutors and a testing option to TrackerService.open outside the tracker", () => {
    expect(
      executorOptionOffences(
        desktop,
        "TrackerService.open({ dataDirectory, testing: { actionExecutors: registry } });",
      ),
    ).toEqual([`${desktop} -> actionExecutors`, `${desktop} -> testing`]);
    expect(
      executorOptionOffences(desktop, "const options: TrackerServiceOptions = { a, testing };"),
    ).toEqual([`${desktop} -> testing`]);
    expect(executorOptionOffences(desktop, "open({ actionExecutors })")).toEqual([
      `${desktop} -> actionExecutors`,
    ]);
    // A `testing:` key that has nothing to do with the service, the tracker itself, comments.
    expect(executorOptionOffences(desktop, 'const copy = { testing: "Testing…" };')).toEqual([]);
    expect(
      executorOptionOffences(SERVICE, "TrackerService.open({ testing: { actionExecutors } });"),
    ).toEqual([]);
    expect(
      executorOptionOffences(desktop, "TrackerService.open(o); // testing: { actionExecutors }"),
    ).toEqual([]);
  });
});

describe("the write-import detector", () => {
  const banned = new Set(["pushPlannedBranch", "pushBranch", "productionActionExecutors"]);
  const desktop = "packages/desktop/src/somewhere.ts";
  const status = `${TRACKER}status/run-status.ts`;

  it("catches a named import through the package index", () => {
    expect(
      writeImportOffences(
        desktop,
        'import { TrackerService, pushPlannedBranch as push } from "@jarvis/platform/tracker";',
        banned,
      ),
    ).toEqual([`${desktop} -> @jarvis/platform/tracker: pushPlannedBranch`]);
    expect(
      writeImportOffences(status, 'import { pushPlannedBranch } from "../index.js";', banned),
    ).toEqual([`${status} -> ../index.js: pushPlannedBranch`]);
    expect(writeImportOffences(status, 'export { pushBranch } from "..";', banned)).toEqual([
      `${status} -> ..: pushBranch`,
    ]);
  });

  it("catches imports of the write modules themselves, static, dynamic and required", () => {
    expect(
      writeImportOffences(
        status,
        'import {\n  type PlannedPush,\n  pushPlannedBranch,\n} from "../actions/guarded-push.js";',
        banned,
      ),
    ).toEqual([`${status} -> ../actions/guarded-push.js: pushPlannedBranch`]);
    expect(
      writeImportOffences(status, 'const m = await import("../mirror/mirror-push.js");', banned),
    ).toEqual([`${status} -> ../mirror/mirror-push.js (whole module)`]);
    expect(
      writeImportOffences(
        desktop,
        'const m = require("@jarvis/platform/tracker/actions/executors");',
        banned,
      ),
    ).toEqual([`${desktop} -> @jarvis/platform/tracker/actions/executors (whole module)`]);
    expect(writeImportOffences(status, 'export * from "../actions/sync-copy.js";', banned)).toEqual(
      [`${status} -> ../actions/sync-copy.js (whole module)`],
    );
  });

  it("does not let an earlier export without `;` swallow the next import or re-export", () => {
    for (const before of [
      "export interface Empty {}",
      "export type X = { a: string }",
      "export class Foo {}",
    ]) {
      expect(
        writeImportOffences(
          status,
          `${before}\nimport { pushPlannedBranch } from "../index.js";`,
          banned,
        ),
        before,
      ).toEqual([`${status} -> ../index.js: pushPlannedBranch`]);
      expect(
        writeImportOffences(status, `${before}\nexport { pushBranch } from "..";`, banned),
        before,
      ).toEqual([`${status} -> ..: pushBranch`]);
    }
  });

  it("lets through types, other modules, reads, comments and the service's own list", () => {
    expect(
      writeImportOffences(
        desktop,
        [
          'import type { ActionExecutor } from "@jarvis/platform/tracker";',
          'import { TrackerService, type TrackerServiceOptions } from "@jarvis/platform/tracker";',
          'import * as tracker from "@jarvis/platform/tracker";',
          'import { pushBranch } from "./local-thing.js";',
          '// import { pushPlannedBranch } from "@jarvis/platform/tracker";',
        ].join("\n"),
        banned,
      ),
    ).toEqual([]);
    expect(
      writeImportOffences(
        SERVICE,
        'import { pushPlannedBranch } from "./actions/guarded-push.js";',
        banned,
      ),
    ).toEqual([]);
    expect(
      writeImportOffences(
        SERVICE,
        'import { productionActionExecutors } from "./actions/guarded-push.js";',
        banned,
      ),
    ).toEqual([`${SERVICE} -> ./actions/guarded-push.js: productionActionExecutors`]);
  });

  it("reads a module's exported values, not its types", () => {
    expect(
      exportedValues(
        [
          "export const a = 1;",
          "export async function b() {}",
          "export class C {}",
          "export interface D {}",
          "export type E = string;",
          "export { f, type G, h as i };",
          "// export const j = 2;",
        ].join("\n"),
      ).sort(),
    ).toEqual(["C", "a", "b", "f", "i"]);
  });
});
