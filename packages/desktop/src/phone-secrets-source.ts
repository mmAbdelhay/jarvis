// The laptop's side of "Secrets on phone": the choices (desktop only), and the manifest and
// content a paired, signed-in phone may ask for. Content is read and checked again at the moment
// it is asked for, so nothing unticked or no longer safe can be fetched.
//
// Who may ask: the existing model gives every paired device the same access (levels are per
// project, not per device). The one difference it records is how a device paired: the app, or a
// browser. A browser (the web client, another computer's window) gets nothing here.
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type {
  SecretContent,
  SecretItem,
  SecretKind,
  SecretProjectView,
  SecretRef,
  SecretsDesktopView,
  SecretsManifest,
} from "@jarvis/wire";
import type { JarvisConfig } from "./config.js";
import type { Origin } from "./dispatch.js";
import {
  isGithubLogin,
  isProductionName,
  isSecretCandidate,
  isSecretEnvName,
  isSecretPath,
  isSetupName,
  isSetupPart,
  MAX_SECRET_FILES,
  MAX_SETUP_NAMES,
  MAX_SECRET_NAMES,
  noSecrets,
  parseSetupChoices,
  type SecretsConfig,
} from "./phone-secrets-config.js";
import { readProjectSecret, secretCandidates } from "./phone-secrets-git.js";
import { runQuietly, type SecretRun } from "./phone-secrets-run.js";
import {
  ghAccounts,
  ghToken,
  laptopComposer,
  laptopNpm,
  shellVariables,
} from "./phone-secrets-signins.js";
import {
  memoryFolders,
  noSetup,
  planSetup,
  type SetupDeps,
  type SetupPlan,
} from "./phone-setup-source.js";
import { projectAccess } from "./project-access.js";

export type SecretsSourceDeps = {
  /** The phone's own core never hands secrets on. */
  isPhone: boolean;
  config(): Pick<JarvisConfig, "projects" | "access" | "secrets"> & {
    registry?: JarvisConfig["registry"];
  };
  writeConfig(
    update: (current: JarvisConfig) => JarvisConfig,
  ): Promise<{ ok: true } | { ok: false; detail: string }>;
  devices(): readonly { id: string; name: string; client?: "web" }[];
  env(): NodeJS.ProcessEnv;
  home: string;
  /** Which names each phone holds: ~/.config/jarvis/secrets-sent.json. */
  ledgerPath: string;
  run?: SecretRun;
  /** What "Build your phone" chose. */
  parts?: () => Promise<SetupDeps["parts"]>;
};

/** Setup files (4,000) on top of the secrets. */
const MAX_HELD = 5_000;

type Ledger = Record<string, { name: string; items: SecretRef[]; kept: string[] }>;

export type SecretsSource = ReturnType<typeof createSecretsSource>;

const hash = (content: Buffer): string => createHash("sha256").update(content).digest("hex");

const fileRef = (project: string, path: string): SecretRef => ({
  id: `file/${project}/${path}`,
  kind: "file",
  target: path,
  project,
});

const setupRef = (target: string): SecretRef => ({ id: `setup/${target}`, kind: "setup", target });

const signinRef = (kind: Exclude<SecretKind, "file" | "setup">, target: string): SecretRef => ({
  id: kind === "npm" || kind === "composer" ? kind : `${kind}/${target}`,
  kind,
  target: target === "" ? kind : target,
});

function refOf(value: unknown): SecretRef | undefined {
  const entry = value as Partial<SecretRef> | null;
  const text = (v: unknown): v is string => typeof v === "string" && v !== "" && v.length <= 700;
  if (!text(entry?.id) || !text(entry.target)) return undefined;
  if (!["file", "github", "npm", "composer", "env", "setup"].includes(entry.kind as string)) {
    return undefined;
  }
  return {
    id: entry.id,
    kind: entry.kind as SecretKind,
    target: entry.target,
    ...(text(entry.project) ? { project: entry.project } : {}),
  };
}

export function createSecretsSource(deps: SecretsSourceDeps) {
  const run = deps.run ?? runQuietly;

  const choices = (): SecretsConfig => deps.config().secrets ?? noSecrets();

  /** Ticked files that may go now: switch on, level above Live only, same folder as chosen. */
  function allowedFiles(): SecretRef[] {
    const config = deps.config();
    return Object.entries(choices().projects).flatMap(([project, choice]) => {
      const allowed =
        choice.on &&
        Object.hasOwn(config.projects, project) &&
        config.projects[project] === choice.root &&
        projectAccess(config, project).phone !== "live";
      return allowed ? choice.files.map((path) => fileRef(project, path)) : [];
    });
  }

  /** The projects whose level lets a phone hold anything. */
  function keptProjects(): Record<string, string> {
    const config = deps.config();
    return Object.fromEntries(
      Object.entries(config.projects).filter(
        ([name]) => projectAccess(config, name).phone !== "live",
      ),
    );
  }

  // Kept a moment: a sync reads hundreds of items one by one. A change of choices reads again.
  const setupDeps = (): SetupDeps => {
    const agents = deps.config().registry?.agents ?? {};
    return { home: deps.home, env: deps.env, agents: () => agents, run, projects: keptProjects };
  };

  let planned: { key: string; at: number; plan: Promise<SetupPlan> } | undefined;
  function setupPlan(fresh = false): Promise<SetupPlan> {
    const terminal = choices().terminal ?? noSetup();
    const agents = deps.config().registry?.agents ?? {};
    const projects = keptProjects();
    const key = JSON.stringify([terminal, agents, projects]);
    if (fresh || planned?.key !== key || Date.now() - planned.at > 5_000) {
      const plan = (async () => {
        const parts = await deps.parts?.();
        return planSetup(
          {
            home: deps.home,
            env: deps.env,
            agents: () => agents,
            run,
            projects: () => projects,
            ...(parts === undefined ? {} : { parts }),
          },
          terminal,
        );
      })();
      planned = { key, at: Date.now(), plan };
    }
    return planned.plan;
  }

  const setupItems = async () => (choices().terminal?.on === true ? (await setupPlan()).items : []);

  async function allowed(): Promise<SecretRef[]> {
    const { github, npm, composer, env } = choices().signins;
    return [
      ...(await setupItems()).map((item) => setupRef(item.target)),
      ...allowedFiles(),
      ...github.map((login) => signinRef("github", login)),
      ...(npm ? [signinRef("npm", "")] : []),
      ...(composer ? [signinRef("composer", "")] : []),
      ...env.map((name) => signinRef("env", name)),
    ];
  }

  /** The content of one allowed item as it is now; undefined when it cannot be sent. */
  async function contentOf(
    ref: SecretRef,
    variables: () => Promise<NodeJS.ProcessEnv>,
  ): Promise<Buffer | undefined> {
    const env = deps.env();
    switch (ref.kind) {
      case "setup":
        return (await setupItems()).find((item) => item.target === ref.target)?.content;
      case "file": {
        const project = deps.config().projects[ref.project as string] as string;
        const file = await readProjectSecret(project, ref.target, env);
        return file.ok ? file.content : undefined;
      }
      case "github": {
        const token = await ghToken(run, env, ref.target);
        return token === undefined ? undefined : Buffer.from(token);
      }
      case "npm":
      case "composer": {
        const read = ref.kind === "npm" ? laptopNpm : laptopComposer;
        const text = await read(deps.home, env);
        return text === undefined ? undefined : Buffer.from(text);
      }
      case "env": {
        const value = (await variables())[ref.target];
        return value === undefined || value === "" || value.length > 32_768
          ? undefined
          : Buffer.from(value);
      }
    }
  }

  const once = () => {
    let read: Promise<NodeJS.ProcessEnv> | undefined;
    return () => {
      read ??= shellVariables(run, deps.env());
      return read;
    };
  };

  async function readLedger(): Promise<Ledger> {
    try {
      return JSON.parse(await readFile(deps.ledgerPath, "utf8")) as Ledger;
    } catch {
      return {};
    }
  }

  let queue: Promise<unknown> = Promise.resolve();
  function updateLedger(change: (ledger: Ledger) => void): Promise<void> {
    const next = queue.then(async () => {
      const ledger = await readLedger();
      change(ledger);
      await mkdir(dirname(deps.ledgerPath), { recursive: true, mode: 0o700 });
      await writeFile(`${deps.ledgerPath}.new`, JSON.stringify(ledger), { mode: 0o600 });
      await rename(`${deps.ledgerPath}.new`, deps.ledgerPath);
    });
    queue = next.catch(() => undefined);
    return next;
  }

  /** The signed-in phone app asking; anything else is turned away. */
  function phone(origin: Origin): { id: string; name: string } {
    if (deps.isPhone || origin.kind !== "remote") throw new Error("secrets: not allowed");
    const device = deps.devices().find((entry) => entry.id === origin.deviceId);
    if (device === undefined || device.client === "web") throw new Error("secrets: not allowed");
    return { id: device.id, name: device.name };
  }

  function desktop(origin: Origin): void {
    if (origin.kind === "remote") throw new Error("secrets: only on this computer");
  }

  async function projectView(project: string, path: string): Promise<SecretProjectView> {
    const config = deps.config();
    const choice = choices().projects[project];
    const current = choice?.root === path ? choice : undefined;
    const ticked = current?.files ?? [];
    const offered = await secretCandidates(path, deps.env(), isSecretCandidate);
    const files = await Promise.all(
      [...new Set([...ticked, ...offered])].sort().map(async (file) => {
        const isTicked = ticked.includes(file);
        const checked = isTicked ? await readProjectSecret(path, file, deps.env()) : undefined;
        return {
          path: file,
          ticked: isTicked,
          production: isProductionName(file),
          ...(checked === undefined || checked.ok ? {} : { problem: checked.problem }),
        };
      }),
    );
    return {
      project,
      allowed: projectAccess(config, project).phone !== "live",
      on: current?.on === true,
      files,
    };
  }

  async function view(origin: Origin): Promise<SecretsDesktopView> {
    desktop(origin);
    const projects = await Promise.all(
      Object.entries(deps.config().projects).map(([name, path]) => projectView(name, path)),
    );
    // Read again for the window: it is what the user looks at to decide.
    const plan = await setupPlan(true);
    const now = new Set((await allowed()).map((ref) => ref.id));
    const paired = deps.devices();
    const phones = Object.entries(await readLedger()).flatMap(([deviceId, entry]) => {
      const removed = !paired.some((device) => device.id === deviceId);
      const waiting = entry.items.filter(
        (item) => (removed || !now.has(item.id)) && !entry.kept.includes(item.id),
      );
      const kept = entry.items.filter((item) => entry.kept.includes(item.id));
      return waiting.length + kept.length === 0
        ? []
        : [{ deviceId, name: entry.name, removed, waiting, kept }];
    });
    return {
      projects,
      setup: { ...(choices().terminal ?? noSetup()), ...plan.view },
      signins: choices().signins,
      accounts: await ghAccounts(run, deps.env()),
      phones,
    };
  }

  async function save(change: (secrets: SecretsConfig) => void): Promise<void> {
    const written = await deps.writeConfig((current) => {
      const before = current.secrets ?? noSecrets();
      const secrets: SecretsConfig = {
        projects: { ...before.projects },
        signins: { ...before.signins },
        ...(before.terminal === undefined ? {} : { terminal: before.terminal }),
      };
      change(secrets);
      return { ...current, secrets };
    });
    if (!written.ok) throw new Error("secrets: save failed");
  }

  const list = (value: unknown, ok: (entry: unknown) => entry is string, max: number): string[] => {
    if (!Array.isArray(value) || value.length > max || !value.every(ok)) {
      throw new Error("secrets: invalid values");
    }
    return [...new Set(value)];
  };

  return {
    view,
    setupDeps,

    /** For `memories:*`: throws unless this is the paired phone app. */
    checkPhone: (origin: Origin): void => void phone(origin),

    /** For `memories:*`: the ticked accounts, and the projects a phone may hold. */
    async memories() {
      const config = deps.config();
      return {
        folders: await memoryFolders(
          { home: deps.home, env: deps.env, agents: () => config.registry?.agents ?? {}, run },
          choices().terminal ?? noSetup(),
        ),
        projects: Object.keys(keptProjects()).map((name) => ({
          name,
          write: projectAccess(config, name).phone !== "read",
        })),
      };
    },

    /** `confirmed` names the production-sounding files the user agreed to twice. */
    async setProject(origin: Origin, project: unknown, patch: unknown) {
      desktop(origin);
      const projects = deps.config().projects;
      if (typeof project !== "string" || !Object.hasOwn(projects, project)) {
        throw new Error("secrets: invalid project");
      }
      const { on, files, confirmed } = (patch ?? {}) as Record<string, unknown>;
      if (on !== undefined && typeof on !== "boolean") throw new Error("secrets: invalid values");
      const wanted = files === undefined ? undefined : list(files, isSecretPath, MAX_SECRET_FILES);
      const agreed = Array.isArray(confirmed) ? confirmed : [];
      const root = projects[project] as string;
      await save((secrets) => {
        const before = secrets.projects[project];
        const kept = before?.root === root ? before : { on: false, root, files: [] };
        const next = wanted ?? kept.files;
        const unconfirmed = next.filter(
          (path) => !kept.files.includes(path) && isProductionName(path) && !agreed.includes(path),
        );
        if (unconfirmed.length > 0) throw new Error("secrets: confirm the production file");
        secrets.projects[project] = { on: on ?? kept.on, root, files: next };
      });
      return view(origin);
    },

    async setSignins(origin: Origin, patch: unknown) {
      desktop(origin);
      const { github, npm, composer, env, confirmed } = (patch ?? {}) as Record<string, unknown>;
      for (const flag of [npm, composer]) {
        if (flag !== undefined && typeof flag !== "boolean") {
          throw new Error("secrets: invalid values");
        }
      }
      const logins =
        github === undefined ? undefined : list(github, isGithubLogin, MAX_SECRET_NAMES);
      const variables =
        env === undefined ? undefined : list(env, isSecretEnvName, MAX_SECRET_NAMES);
      const agreed = Array.isArray(confirmed) ? confirmed : [];
      await save((secrets) => {
        const before = secrets.signins;
        const unconfirmed = (variables ?? []).filter(
          (name) => !before.env.includes(name) && isProductionName(name) && !agreed.includes(name),
        );
        if (unconfirmed.length > 0) throw new Error("secrets: confirm the production name");
        secrets.signins = {
          github: logins ?? before.github,
          npm: (npm as boolean | undefined) ?? before.npm,
          composer: (composer as boolean | undefined) ?? before.composer,
          env: variables ?? before.env,
        };
      });
      return view(origin);
    },

    async setTerminal(origin: Origin, patch: unknown) {
      desktop(origin);
      const { on, agents, shell, folders, git } = (patch ?? {}) as Record<string, unknown>;
      for (const flag of [on, git]) {
        if (flag !== undefined && typeof flag !== "boolean") {
          throw new Error("secrets: invalid values");
        }
      }
      const ids = agents === undefined ? undefined : list(agents, isSetupName, MAX_SECRET_NAMES);
      const names = shell === undefined ? undefined : list(shell, isSetupName, MAX_SETUP_NAMES);
      const parts =
        folders === undefined
          ? undefined
          : Object.fromEntries(
              Object.entries(folders as Record<string, unknown>).map(([id, value]) => {
                if (!isSetupName(id) || !Array.isArray(value) || !value.every(isSetupPart)) {
                  throw new Error("secrets: invalid values");
                }
                return [id, value];
              }),
            );
      await save((secrets) => {
        const before = secrets.terminal ?? noSetup();
        secrets.terminal = parseSetupChoices({
          on: on ?? before.on,
          agents: ids ?? before.agents,
          shell: names ?? before.shell,
          folders: parts ?? before.folders,
          git: git ?? before.git,
        });
      });
      return view(origin);
    },

    /** Drops the notice about a removed phone, which can never report again. */
    async forget(origin: Origin, deviceId: unknown) {
      desktop(origin);
      if (typeof deviceId !== "string") throw new Error("secrets: invalid values");
      if (deps.devices().some((device) => device.id === deviceId)) {
        throw new Error("secrets: the phone is still paired");
      }
      await updateLedger((ledger) => {
        delete ledger[deviceId];
      });
      return view(origin);
    },

    async manifest(origin: Origin): Promise<SecretsManifest> {
      phone(origin);
      const variables = once();
      const items: SecretItem[] = [];
      const unavailable: string[] = [];
      await setupPlan(true);
      for (const ref of await allowed()) {
        const content = await contentOf(ref, variables).catch(() => undefined);
        if (content === undefined) unavailable.push(ref.id);
        else items.push({ ...ref, sha256: hash(content), size: content.length });
      }
      const accounts = await ghAccounts(run, deps.env());
      const signInOnPhone = choices().signins.github.filter(
        (login) => accounts.find((entry) => entry.login === login)?.sendable !== true,
      );
      return { items, unavailable, signInOnPhone };
    },

    async read(origin: Origin, id: unknown): Promise<SecretContent | null> {
      const device = phone(origin);
      const ref = (await allowed()).find((entry) => entry.id === id);
      if (ref === undefined) return null;
      const content = await contentOf(ref, once()).catch(() => undefined);
      if (content === undefined) return null;
      await updateLedger((ledger) => {
        const entry = ledger[device.id] ?? { name: device.name, items: [], kept: [] };
        entry.name = device.name;
        entry.items = [...entry.items.filter((item) => item.id !== ref.id), ref];
        entry.kept = entry.kept.filter((kept) => kept !== ref.id);
        ledger[device.id] = entry;
      });
      return {
        item: { ...ref, sha256: hash(content), size: content.length },
        data: content.toString("base64"),
      };
    },

    /** The phone's own account of what it still holds. */
    async ack(origin: Origin, value: unknown): Promise<{ ok: true }> {
      const device = phone(origin);
      const { held, kept } = (value ?? {}) as Record<string, unknown>;
      if (
        !Array.isArray(held) ||
        !Array.isArray(kept) ||
        held.length > MAX_HELD ||
        kept.length > MAX_HELD
      ) {
        throw new Error("secrets: invalid values");
      }
      const items = held.flatMap((entry) => refOf(entry) ?? []);
      await updateLedger((ledger) => {
        if (items.length === 0) delete ledger[device.id];
        else {
          ledger[device.id] = {
            name: device.name,
            items,
            kept: kept.filter((id): id is string => typeof id === "string"),
          };
        }
      });
      return { ok: true };
    },
  };
}
