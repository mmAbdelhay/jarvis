// The phone's side of "Secrets on phone": writes what the app brought from the laptop, keeps the
// hash of each thing as sent, and never replaces or deletes one that was changed here unless the
// user says so. The record holds hashes and names, never a value.
import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import {
  appendFile,
  chmod,
  lstat,
  mkdir,
  readFile,
  realpath,
  rename,
  rm,
  rmdir,
  writeFile,
} from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { githubAccounts, isWithin, openSafeGit, type SafeGit } from "@jarvis/platform";
import {
  MAX_SECRET_BYTES,
  MAX_SETUP_FILE_BYTES,
  type SecretPutResult,
  type SecretRef,
  type SecretsHeld,
  type SecretsPhoneState,
} from "@jarvis/wire";
import { isGithubLogin, isSecretEnvName, isSecretPath } from "./phone-secrets-config.js";
import { phoneEnvPath, readPhoneEnv } from "./phone-secrets-env.js";
import { ghEnv, runQuietly, SecretRefused, type SecretRun } from "./phone-secrets-run.js";
import { npmAuth, npmKey } from "./phone-secrets-signins.js";
import { wipeMemories } from "./phone-memories.js";
import { isPictureOrFont, isSetupTarget, SETUP_DIR } from "./phone-setup-paths.js";
import {
  addAgent,
  type EditAgents,
  editAgentsInFile,
  readDescriptor,
  removeAgent,
  setSourceLine,
} from "./phone-setup-phone.js";
import { applyTools, parseTools } from "./phone-setup-tools.js";

export { SecretRefused };

export type SecretsStoreDeps = {
  /** Removes the todos that came from this laptop (phone-todos.ts). */
  wipeTodos?(source: string): void;
  home: string;
  env(): NodeJS.ProcessEnv;
  projects(): Record<string, string>;
  run?: SecretRun;
  now?: () => number;
  /** The running daemon's way to change its agents; without one the file is edited. */
  editAgents?: EditAgents;
};

type Entry = SecretRef & {
  sha256: string;
  /** The project's folder, so it can be removed after the project is. */
  root?: string;
  /** npm: the keys of the lines that were written. */
  keys?: string[];
  /** What Jarvis's own work here made of it: not a change by the person. */
  here?: string;
  /** The phone's own content the user chose to keep. */
  accepted?: string;
  /** A newer laptop hash that was not written, and the one the user said no to. */
  pending?: string;
  declined?: string;
  /** Unticked on the laptop after it was changed here. */
  removed?: boolean;
  kept?: boolean;
};

type Source = {
  updatedAt: number | null;
  items: Record<string, Entry>;
  signInOnPhone: string[];
};

type Record_ = { sources: Record<string, Source> };

export type SecretsStore = ReturnType<typeof createSecretsStore>;

const sha = (content: string | Buffer): string =>
  createHash("sha256").update(content).digest("hex");

const refused = (reason: string): never => {
  throw new SecretRefused(reason);
};

const isToolsTarget = (target: string) => target.startsWith(`${SETUP_DIR}/tools/`);

/** An account's settings without what installing a plugin writes there. */
function withoutPlugins(text: string): object | undefined {
  try {
    const { enabledPlugins, extraKnownMarketplaces, ...rest } = JSON.parse(text);
    return rest;
  } catch {
    return undefined;
  }
}

/** Characters git's ignore files read as patterns. */
const ignoreLine = (path: string): string => `/${path.replace(/[*?[\]\\]/g, "\\$&")}\n`;

export function createSecretsStore(deps: SecretsStoreDeps) {
  const run = deps.run ?? runQuietly;
  const now = deps.now ?? Date.now;
  const editAgents = deps.editAgents ?? editAgentsInFile(deps.home);
  const recordPath = join(deps.home, ".config/jarvis/phone-secrets.json");
  const npmrc = join(deps.home, ".npmrc");
  const composer = join(deps.home, ".config/composer/auth.json");

  async function readText(path: string): Promise<string | undefined> {
    try {
      return await readFile(path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      return refused("unreadable");
    }
  }

  /** Atomic and private. `tmpDir` is where the half-written file lives. */
  async function writePrivate(path: string, content: string | Buffer, tmpDir = dirname(path)) {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    const tmp = join(tmpDir, `.jarvis-secret-${randomBytes(8).toString("hex")}.tmp`);
    try {
      await writeFile(tmp, content, { mode: 0o600, flag: "wx" });
      await chmod(tmp, 0o600);
      await rename(tmp, path);
    } finally {
      await rm(tmp, { force: true });
    }
  }

  async function load(): Promise<Record_> {
    const text = await readText(recordPath);
    if (text === undefined) return { sources: {} };
    try {
      return JSON.parse(text) as Record_;
    } catch {
      return refused("record-unreadable");
    }
  }

  const save = (record: Record_) => writePrivate(recordPath, JSON.stringify(record));

  let queue: Promise<unknown> = Promise.resolve();
  function inTurn<T>(work: () => Promise<T>): Promise<T> {
    const next = queue.then(work);
    queue = next.catch(() => undefined);
    return next;
  }

  /** The file's place in the project, refusing anything that leads out of it. */
  async function place(root: string, path: string, create: boolean): Promise<string | undefined> {
    if (!isSecretPath(path)) refused("invalid");
    const top = await realpath(root);
    let folder = top;
    const parts = path.split("/");
    for (const part of parts.slice(0, -1)) {
      const next = join(folder, part);
      if (!existsSync(next)) {
        if (!create) return undefined;
        await mkdir(next, { mode: 0o700 });
      }
      folder = await realpath(next);
      if (!isWithin(folder, top)) refused("outside");
    }
    return join(folder, parts.at(-1) as string);
  }

  /** A setup file's place under the home, refusing a folder that leads out of it. */
  async function setupPlace(target: string, create: boolean): Promise<string | undefined> {
    if (!isSetupTarget(target)) refused("invalid");
    const top = await realpath(deps.home);
    let folder = top;
    const parts = target.split("/");
    for (const part of parts.slice(0, -1)) {
      const next = join(folder, part);
      if (!existsSync(next)) {
        if (!create) return undefined;
        await mkdir(next, { mode: 0o700 });
      }
      folder = await realpath(next);
      if (!isWithin(folder, top)) refused("outside");
    }
    return join(folder, parts.at(-1) as string);
  }

  async function writeSetup(target: string, content: Buffer): Promise<void> {
    const path = (await setupPlace(target, true)) as string;
    const info = await lstat(path).catch(() => undefined);
    if (info !== undefined && !info.isFile()) refused("outside");
    if (target.startsWith(`${SETUP_DIR}/agents/`)) {
      const agent = readDescriptor(content) ?? refused("invalid");
      await addAgent(deps.home, agent, editAgents);
    }
    if (isToolsTarget(target)) {
      const before = parseTools(await readFile(path).catch(() => undefined));
      await applyTools(deps.home, before, parseTools(content), deps.projects());
    }
    await writePrivate(path, content);
    if (content.subarray(0, 2).toString() === "#!") await chmod(path, 0o700);
    await setSourceLine(deps.home, target, true);
  }

  async function eraseSetup(target: string): Promise<void> {
    const path = await setupPlace(target, false);
    if (path === undefined) return;
    if (target.startsWith(`${SETUP_DIR}/agents/`)) {
      const content = await readFile(path).catch(() => undefined);
      const agent = content === undefined ? undefined : readDescriptor(content);
      if (agent !== undefined) await removeAgent(deps.home, agent, editAgents);
    }
    if (isToolsTarget(target)) {
      const before = parseTools(await readFile(path).catch(() => undefined));
      await applyTools(deps.home, before, undefined, deps.projects());
    }
    await setSourceLine(deps.home, target, false);
    await rm(path, { force: true });
    // Folders that only held this: a skill's own, and those above it inside the account's.
    const parts = target.split("/");
    for (
      let end = parts.length - 1;
      end > parts.findIndex((p) => /^(skills|commands|agents|prompts)$/.test(p));
      end--
    ) {
      if (end <= 0 || !/(skills|commands|agents|prompts)/.test(parts.slice(0, end).join("/")))
        break;
      const empty = await rmdir(join(deps.home, ...parts.slice(0, end))).then(
        () => true,
        () => false,
      );
      if (!empty) break;
    }
  }

  /** Git must ignore it here too, so that it cannot end up in a commit. */
  async function ignoreInGit(target: string): Promise<SafeGit> {
    const git = (await openSafeGit(dirname(target), deps.env())) ?? refused("not-a-repo");
    const top = await realpath(git.root);
    const inRepo = relative(top, target).split(sep).join("/");
    const tracked = await git.run(["ls-files", "--error-unmatch", "--", `:(literal)${inRepo}`]);
    if (tracked.code === 0) refused("tracked");
    const ignored = async () => (await git.run(["check-ignore", "-q", "--", inRepo])).code === 0;
    if (!(await ignored())) {
      const where = (await git.out(["rev-parse", "--git-path", "info/exclude"])).trim();
      const exclude = resolve(git.root, where);
      await mkdir(dirname(exclude), { recursive: true });
      const text = (await readText(exclude)) ?? "";
      const gap = text === "" || text.endsWith("\n") ? "" : "\n";
      await appendFile(exclude, `${gap}${ignoreLine(inRepo)}`);
      // A "!" line in the project's own .gitignore would win over this one.
      if (!(await ignored())) refused("not-ignored");
    }
    return git;
  }

  async function ghCurrent(login: string): Promise<string | undefined> {
    const result = await run("gh", ["auth", "token", "--hostname", "github.com", "--user", login], {
      env: ghEnv(deps.env()),
    });
    const token = result.stdout.trim();
    return result.code === 0 && token !== "" ? token : undefined;
  }

  const npmLines = (text: string, keys: ReadonlySet<string>, ours: boolean): string[] =>
    text.split("\n").filter((line) => keys.has(npmKey(line) ?? "") === ours);

  /** What is there now, as a hash; undefined when nothing is. */
  async function current(entry: Entry): Promise<string | undefined> {
    switch (entry.kind) {
      case "setup": {
        const path = await setupPlace(entry.target, false);
        if (path === undefined) return undefined;
        const info = await lstat(path).catch(() => undefined);
        if (info === undefined) return undefined;
        if (!info.isFile() || info.size > MAX_SETUP_FILE_BYTES) return "other";
        const there = sha(await readFile(path));
        return there === entry.here ? entry.sha256 : there;
      }
      case "file": {
        const root = entry.root as string;
        if (!existsSync(root)) return undefined;
        const path = await place(root, entry.target, false);
        if (path === undefined) return undefined;
        const info = await lstat(path).catch(() => undefined);
        if (info === undefined) return undefined;
        if (!info.isFile() || info.size > MAX_SECRET_BYTES) return "other";
        return sha(await readFile(path));
      }
      case "github": {
        const token = await ghCurrent(entry.target);
        return token === undefined ? undefined : sha(token);
      }
      case "npm": {
        const text = npmAuth(
          npmLines((await readText(npmrc)) ?? "", new Set(entry.keys), true).join("\n"),
        );
        return text === undefined ? undefined : sha(text);
      }
      case "composer": {
        const text = await readText(composer);
        return text === undefined ? undefined : sha(text);
      }
      case "env": {
        const value = readPhoneEnv(deps.home)[entry.target];
        return value === undefined ? undefined : sha(value);
      }
    }
  }

  async function writeEnv(name: string, value: string | undefined): Promise<void> {
    const variables = readPhoneEnv(deps.home);
    if (value === undefined) delete variables[name];
    else variables[name] = value;
    await writePrivate(phoneEnvPath(deps.home), JSON.stringify(variables));
  }

  async function writeNpm(remove: ReadonlySet<string>, add: string): Promise<void> {
    const kept = npmLines((await readText(npmrc)) ?? "", remove, false)
      .join("\n")
      .replace(/\n+$/, "");
    const text = `${kept === "" ? "" : `${kept}\n`}${add}`;
    if (text === "") await rm(npmrc, { force: true });
    else await writePrivate(npmrc, text);
  }

  async function write(entry: Entry, content: Buffer, oldKeys: string[]): Promise<void> {
    switch (entry.kind) {
      case "setup":
        await writeSetup(entry.target, content);
        return;
      case "file": {
        const path = (await place(entry.root as string, entry.target, true)) as string;
        const info = await lstat(path).catch(() => undefined);
        if (info !== undefined && !info.isFile()) refused("outside");
        const git = await ignoreInGit(path);
        const gitDir = resolve(git.root, (await git.out(["rev-parse", "--git-dir"])).trim());
        // The half-written file is inside git's own folder: a crash cannot leave a copy that
        // a commit would take.
        await writePrivate(path, content, gitDir);
        return;
      }
      case "github": {
        // `gh` makes the newest sign-in the default, which projects with no account push as.
        const before = (await githubAccounts(ghEnv(deps.env()), deps.home))?.find((a) => a.active);
        const result = await run(
          "gh",
          ["auth", "login", "--hostname", "github.com", "--git-protocol", "https", "--with-token"],
          { env: ghEnv(deps.env()), input: `${content.toString("utf8")}\n` },
        );
        if (result.code !== 0) refused("gh-failed");
        if (before !== undefined && before.login !== entry.target) {
          await run("gh", ["auth", "switch", "--hostname", "github.com", "--user", before.login], {
            env: ghEnv(deps.env()),
          });
        }
        return;
      }
      case "npm": {
        const keys = new Set([...oldKeys, ...(entry.keys as string[])]);
        await writeNpm(keys, content.toString("utf8"));
        return;
      }
      case "composer":
        await writePrivate(composer, content);
        return;
      case "env":
        await writeEnv(entry.target, content.toString("utf8"));
        return;
    }
  }

  async function erase(entry: Entry): Promise<void> {
    switch (entry.kind) {
      case "setup":
        await eraseSetup(entry.target);
        return;
      case "file": {
        if (!existsSync(entry.root as string)) return;
        const path = await place(entry.root as string, entry.target, false);
        if (path !== undefined) await rm(path, { force: true });
        return;
      }
      case "github": {
        if ((await ghCurrent(entry.target)) === undefined) return;
        const result = await run(
          "gh",
          ["auth", "logout", "--hostname", "github.com", "--user", entry.target],
          { env: ghEnv(deps.env()) },
        );
        if (result.code !== 0) refused("gh-failed");
        return;
      }
      case "npm":
        await writeNpm(new Set(entry.keys), "");
        return;
      case "composer":
        await rm(composer, { force: true });
        return;
      case "env":
        await writeEnv(entry.target, undefined);
        return;
    }
  }

  const sourceName = (value: unknown): string =>
    typeof value === "string" && value !== "" && value.length <= 300 && value !== "__proto__"
      ? value
      : refused("invalid");

  function sourceOf(record: Record_, source: string): Source {
    const found = Object.hasOwn(record.sources, source) ? record.sources[source] : undefined;
    record.sources[source] = found ?? { updatedAt: null, items: {}, signInOnPhone: [] };
    return record.sources[source] as Source;
  }

  /** The item as sent, checked field by field: it names files and programs' arguments here. */
  function incoming(value: unknown, data: unknown): { entry: Entry; content: Buffer } | "waiting" {
    const item = (value ?? {}) as Record<string, unknown>;
    const { id, kind, target, project, sha256 } = item;
    if (typeof id !== "string" || id === "" || id.length > 700 || id === "__proto__") {
      return refused("invalid");
    }
    if (typeof target !== "string" || typeof sha256 !== "string") return refused("invalid");
    const limit = kind === "setup" ? MAX_SETUP_FILE_BYTES : MAX_SECRET_BYTES;
    if (typeof data !== "string" || data.length > Math.ceil(limit / 3) * 4) {
      return refused("too-large");
    }
    const content = Buffer.from(data, "base64");
    if (content.length > limit) return refused("too-large");
    if (sha(content) !== sha256) return refused("bad-hash");
    const entry: Entry = { id, kind: kind as Entry["kind"], target, sha256 };
    switch (kind) {
      case "file": {
        if (typeof project !== "string" || !isSecretPath(target)) return refused("invalid");
        const projects = deps.projects();
        // Not copied to this phone yet: sent again after it is.
        if (!Object.hasOwn(projects, project)) return "waiting";
        const root = projects[project] as string;
        if (!existsSync(root)) return "waiting";
        return { entry: { ...entry, project, root }, content };
      }
      case "github":
        if (!isGithubLogin(target) || !/^[A-Za-z0-9_]+$/.test(content.toString("utf8"))) {
          return refused("invalid");
        }
        return { entry, content };
      case "npm": {
        const text = content.toString("utf8");
        if (npmAuth(text) !== text) return refused("invalid");
        const keys = text.split("\n").flatMap((line) => npmKey(line) ?? []);
        return { entry: { ...entry, keys }, content };
      }
      case "composer":
        return { entry, content };
      case "setup":
        if (!isSetupTarget(target)) return refused("invalid");
        if (content.includes(0) && !isPictureOrFont(target)) return refused("invalid");
        if (isToolsTarget(target) && parseTools(content) === undefined) return refused("invalid");
        return { entry, content };
      case "env":
        if (!isSecretEnvName(target) || content.includes(0)) return refused("invalid");
        return { entry, content };
      default:
        return refused("invalid");
    }
  }

  function heldOf(entry: Entry, now_: string | undefined): SecretsHeld {
    const changedHere = now_ !== undefined && now_ !== entry.sha256;
    const conflict = entry.removed
      ? "removed"
      : entry.pending !== undefined && entry.pending !== entry.declined
        ? "changed"
        : changedHere && now_ !== entry.accepted
          ? "edited"
          : undefined;
    return {
      id: entry.id,
      kind: entry.kind,
      target: entry.target,
      ...(entry.project === undefined ? {} : { project: entry.project }),
      sha256: entry.sha256,
      state: now_ === undefined ? "missing" : changedHere ? "edited" : "same",
      ...(entry.declined === undefined ? {} : { declined: entry.declined }),
      ...(conflict === undefined || entry.kept ? {} : { conflict }),
      ...(entry.kept ? { kept: true } : {}),
    };
  }

  return {
    state: (source: unknown): Promise<SecretsPhoneState> =>
      inTurn(async () => {
        const found = sourceOf(await load(), sourceName(source));
        const held: SecretsHeld[] = [];
        for (const entry of Object.values(found.items)) {
          held.push(heldOf(entry, await current(entry)));
        }
        return { updatedAt: found.updatedAt, held, signInOnPhone: found.signInOnPhone };
      }),

    put: (input: unknown): Promise<{ result: SecretPutResult }> =>
      inTurn(async () => {
        const { source, item, data, replace } = (input ?? {}) as Record<string, unknown>;
        const name = sourceName(source);
        const read = incoming(item, data);
        if (read === "waiting") return { result: "waiting" as const };
        const { entry, content } = read;
        const record = await load();
        const found = sourceOf(record, name);
        const before = Object.hasOwn(found.items, entry.id) ? found.items[entry.id] : undefined;
        const there = await current({
          ...entry,
          keys: before?.keys ?? entry.keys,
          ...(before?.here === undefined ? {} : { sha256: before.sha256, here: before.here }),
        });
        const same = there === entry.sha256;
        if (!same && replace !== true && there !== undefined && there !== before?.sha256) {
          // Changed here, or here before anything was sent: the user chooses.
          found.items[entry.id] = {
            ...(before ?? { ...entry, sha256: "" }),
            pending: entry.sha256,
          };
          delete found.items[entry.id]?.removed;
          delete found.items[entry.id]?.kept;
          await save(record);
          return { result: "conflict" as const };
        }
        if (!same) await write(entry, content, before?.keys ?? []);
        // Sent again while it is as a plugin's install left it: that stays known.
        const here = same ? before?.here : undefined;
        found.items[entry.id] = here === undefined ? entry : { ...entry, here };
        found.updatedAt = now();
        await save(record);
        return { result: same ? ("same" as const) : ("written" as const) };
      }),

    /** Installing plugins writes in an account's settings: that is not the person's change, so
     *  it is not asked about. Anything else that changed meanwhile still is. */
    async duringPlugins(work: () => Promise<void>): Promise<void> {
      const settings = () =>
        inTurn(async () => {
          const found = new Map<string, string>();
          for (const { items } of Object.values((await load()).sources)) {
            for (const entry of Object.values(items)) {
              if (entry.kind !== "setup" || !entry.target.endsWith("/settings.json")) continue;
              if ((await current(entry)) !== entry.sha256) continue;
              const path = await setupPlace(entry.target, false);
              if (path !== undefined) found.set(entry.target, await readFile(path, "utf8"));
            }
          }
          return found;
        });
      const before = await settings();
      await work();
      await inTurn(async () => {
        const record = await load();
        for (const { items } of Object.values(record.sources)) {
          for (const entry of Object.values(items)) {
            const text = entry.kind === "setup" ? before.get(entry.target) : undefined;
            const path = text === undefined ? undefined : await setupPlace(entry.target, false);
            if (text === undefined || path === undefined) continue;
            const after = await readText(path);
            if (after === undefined || after === text) continue;
            const rest = withoutPlugins(after);
            // Whatever the order of the keys: Claude writes them back in its own.
            if (rest !== undefined && isDeepStrictEqual(rest, withoutPlugins(text))) {
              entry.here = sha(after);
            }
          }
        }
        await save(record);
      });
    },

    /** Removes what the laptop no longer allows. A changed one stays unless `force`. */
    drop: (source: unknown, ids: unknown, force: unknown): Promise<{ removed: string[] }> =>
      inTurn(async () => {
        const name = sourceName(source);
        if (!Array.isArray(ids)) return refused("invalid");
        const record = await load();
        const found = sourceOf(record, name);
        const removed: string[] = [];
        for (const id of ids) {
          const entry = typeof id === "string" ? found.items[id] : undefined;
          if (entry === undefined || (entry.kept && force !== true)) continue;
          // Never written (the phone had its own): only the record goes.
          if (entry.sha256 === "") {
            delete found.items[entry.id];
            continue;
          }
          const there = await current(entry);
          if (force !== true && there !== undefined && there !== entry.sha256) {
            entry.removed = true;
            delete entry.pending;
            continue;
          }
          await erase(entry);
          delete found.items[entry.id];
          removed.push(entry.id);
          found.updatedAt = now();
        }
        await save(record);
        return { removed };
      }),

    /** "Keep the phone's": it stays as it is, and is asked about again only when the laptop
     *  has something new. */
    keep: (source: unknown, id: unknown): Promise<{ ok: true }> =>
      inTurn(async () => {
        const record = await load();
        const found = sourceOf(record, sourceName(source));
        const entry = typeof id === "string" ? found.items[id] : undefined;
        if (entry === undefined) return refused("not-found");
        if (entry.removed) entry.kept = true;
        else {
          entry.accepted = await current(entry);
          if (entry.pending !== undefined) entry.declined = entry.pending;
          delete entry.pending;
        }
        await save(record);
        return { ok: true as const };
      }),

    /** What the laptop said it cannot send but the phone must do itself. */
    note: (source: unknown, signInOnPhone: unknown): Promise<{ ok: true }> =>
      inTurn(async () => {
        const record = await load();
        const found = sourceOf(record, sourceName(source));
        found.signInOnPhone = Array.isArray(signInOnPhone)
          ? signInOnPhone.filter(isGithubLogin)
          : [];
        await save(record);
        // A project may have been copied since its tools arrived.
        for (const { target, sha256 } of Object.values(found.items)) {
          if (sha256 === "" || !isToolsTarget(target)) continue;
          const path = await setupPlace(target, false);
          const set = path && parseTools(await readFile(path).catch(() => undefined));
          if (set) await applyTools(deps.home, set, set, deps.projects());
        }
        return { ok: true as const };
      }),

    /** The pairing with this laptop is gone: everything it sent goes, changed or not. */
    wipe: (source: unknown): Promise<{ removed: number; failed: number }> =>
      inTurn(async () => {
        const name = sourceName(source);
        const record = await load();
        const found = sourceOf(record, name);
        let removed = 0;
        let failed = await wipeMemories(deps.home, name);
        try {
          deps.wipeTodos?.(name);
        } catch {
          failed += 1;
        }
        for (const entry of Object.values(found.items)) {
          try {
            // An entry with no hash was never written: what is there is the phone's own.
            if (entry.sha256 !== "") await erase(entry);
            delete found.items[entry.id];
            removed += 1;
          } catch {
            failed += 1;
          }
        }
        if (failed === 0) delete record.sources[name];
        await save(record);
        return { removed, failed };
      }),
  };
}

/** The phone's own public SSH key, made on first use. The private half never leaves. */
export async function phoneSshKey(
  home: string,
  env: NodeJS.ProcessEnv,
  run: SecretRun = runQuietly,
): Promise<string> {
  const key = join(home, ".ssh/id_ed25519");
  if (!existsSync(`${key}.pub`)) {
    await mkdir(dirname(key), { recursive: true, mode: 0o700 });
    if (!existsSync(key)) {
      await run("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", "jarvis-phone", "-f", key], {
        env,
      });
    }
  }
  try {
    return (await readFile(`${key}.pub`, "utf8")).trim();
  } catch {
    return refused("no-key");
  }
}
