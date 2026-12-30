import { copyFile, readFile } from "node:fs/promises";
import { noSecrets, parseSecrets, secretsForFile } from "./phone-secrets-config.js";
import { parse, parseDocument, stringify } from "yaml";
import { DEFAULT_REVIEWS_CONFIG } from "@jarvis/core";
import { writeAtomically } from "@jarvis/platform";
import type { JarvisConfig, RemoteConfig } from "./config.js";
import {
  DEFAULT_BROWSER,
  DEFAULT_DAEMON,
  DEFAULT_PERFORMANCE,
  DEFAULT_PRAYER,
  DEFAULT_REMOTE,
  DEFAULT_SESSIONS,
  DEFAULT_TERMINAL,
  DEFAULT_AWAKE,
  DEFAULT_WORKSPACE,
  parseConfig,
  parseCollabSection,
  parseAccess,
  parseDaemon,
  parseRemotePushFirebase,
  parseRemoteTailnet,
} from "./config.js";

export type SettingsWriteResult = { ok: true } | { ok: false; detail: string };

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The only validation Settings ever does. parseConfig reads the *file's*
 * shape (agents/routing/projects/brain/whisper as top-level siblings), not
 * JarvisConfig's own shape (agents/routing nested under `registry`, plus a
 * computed sessionsDbPath) — so a draft built from a prior settings:read()
 * has to go through toRawConfig first, the same transform writeSettingsFile
 * uses just before stringifying. This function does not assume `draft` is
 * really JarvisConfig-shaped at all: a malformed draft can throw inside
 * toRawConfig itself (e.g. no `registry` property to read), and that is
 * caught here exactly like a parseConfig rejection — validateDraft's own
 * contract is that it never throws, regardless of what it is handed.
 */
export function validateDraft(
  draft: unknown,
): { ok: true; value: JarvisConfig } | { ok: false; detail: string } {
  try {
    const raw = toRawConfig(draft as JarvisConfig);
    return { ok: true, value: parseConfig(raw) };
  } catch (error) {
    return { ok: false, detail: errorMessage(error) };
  }
}

/**
 * JarvisConfig's shape is not jarvis.yaml's shape: the file has agents,
 * routing, projects, brain, whisper as top-level siblings, while
 * JarvisConfig nests agents/routing under `registry` and adds a computed
 * sessionsDbPath the file has no key for at all. This is the one place
 * that difference is bridged, in both directions being made explicit here
 * rather than left implicit in a raw YAML.stringify(draft) call, which
 * would write a `registry:` key and a `sessionsDbPath:` key the file
 * format has never had.
 *
 * brain.configDir is deliberately left out: it is computed by parseConfig
 * from brain.accountId at load time (by looking up that agent's own
 * configDir), never itself a source of truth. Writing it back would be
 * redundant at best and stale at worst, the moment an agent's configDir
 * changes without brain.accountId also being re-saved.
 */
/**
 * Whether a whole-config section says anything its defaults do not.
 *
 * Structural rather than field-by-field: a section that grows a field would
 * otherwise keep comparing equal on the fields this function happened to
 * know about, and stop being written the moment the user set only the new
 * one. Both sides come from parseConfig or from a draft parseConfig
 * validated, so both are plain data with no ordering to worry about — but
 * the keys are sorted anyway, because "same JSON" must not depend on which
 * order two objects were built in.
 *
 * `undefined` counts as default: validateDraft hands toRawConfig
 * renderer-supplied data cast to JarvisConfig, and an older renderer may
 * never have filled a section in.
 */
function isDefault<T>(section: T | undefined, defaults: T): boolean {
  if (section === undefined) return true;
  return stableJson(section) === stableJson(defaults);
}

function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) => {
    if (inner === null || typeof inner !== "object" || Array.isArray(inner)) return inner;
    return Object.fromEntries(
      Object.entries(inner as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1)),
    );
  });
}

/** `remote:` as it goes into the file. An empty `tls:` is the self-signed
 *  default written out as noise, so it is left out — and a key a renderer
 *  draft carried as `undefined` counts as empty, because YAML would drop
 *  the value and keep a bare `tls: {}`. */
function rawRemote(remote: RemoteConfig): unknown {
  const { tls, ...rest } = remote;
  return Object.values(tls ?? {}).every((value) => value === undefined) ? rest : remote;
}

/** `access:` without the entries of projects no longer configured: a removed or
 *  renamed project must not leave a config that fails to load. The new name of
 *  a renamed project starts at the default, which copies nothing. */
function configuredAccess(config: JarvisConfig): NonNullable<JarvisConfig["access"]> {
  return Object.fromEntries(
    Object.entries(config.access ?? {}).filter(([project]) =>
      Object.hasOwn(config.projects, project),
    ),
  );
}

export function toRawConfig(config: JarvisConfig): unknown {
  const access = configuredAccess(config);
  const secrets = secretsForFile(config.secrets, config.projects);
  return {
    agents: config.registry.agents,
    routing: config.registry.routing ?? [],
    projects: config.projects,
    ...(config.contexts === undefined ? {} : { contexts: config.contexts }),
    ...(Object.keys(access).length === 0 ? {} : { access }),
    ...(secrets === undefined ? {} : { secrets }),
    // Written only when there is something to write: an empty `databases:
    // {}` key in a file that never had one is noise in a config that is
    // still hand-edited, and parseConfig treats absent and empty alike.
    ...(Object.keys(config.databases ?? {}).length === 0 ? {} : { databases: config.databases }),
    // Same rule as `databases:` above — written only when a project
    // actually has editor roots, so a file that never had the key does not
    // grow an empty one on the first save.
    ...(Object.keys(config.editors ?? {}).length === 0 ? {} : { editors: config.editors }),
    // Same rule as `databases:` and `editors:` above — written only when
    // there is something to write, and guarded because validateDraft hands
    // this function renderer-supplied data cast to JarvisConfig, which an
    // older renderer may not have filled in.
    ...(Object.keys(config.clusters ?? {}).length === 0 ? {} : { clusters: config.clusters }),
    // Same rule as `clusters:` above — written only when a project actually
    // declares containers, and guarded for the same reason: a draft that
    // reached here from an older renderer may not have the key at all.
    ...(Object.keys(config.docker ?? {}).length === 0 ? {} : { docker: config.docker }),
    // Same rule as `docker:` above. This line is the whole reason a new
    // per-project section is not done when it parses: `toRawConfig` is the
    // sole allowlist of keys that reach the file, so a section missing from
    // it is deleted on the next save — which is what 5d70188 fixed for
    // `docker:` and what settings-io.test.ts now guards for both.
    ...(Object.keys(config.chat ?? {}).length === 0 ? {} : { chat: config.chat }),
    ...(config.headlamp?.binary === undefined
      ? {}
      : { headlamp: { binary: config.headlamp.binary } }),
    // Written only when it says something the defaults do not, by the same
    // rule as `databases:` above — but present here for the reason the
    // `chat:` comment gives: this function is the sole allowlist of keys
    // that reach the file, so a section left out of it is deleted on the
    // next save. A `performance:` block silently wiped by opening Settings
    // is exactly that bug.
    ...(isDefault(config.performance, DEFAULT_PERFORMANCE)
      ? {}
      : { performance: config.performance }),
    ...(isDefault(config.browser, DEFAULT_BROWSER) ? {} : { browser: config.browser }),
    ...(isDefault(config.workspace, DEFAULT_WORKSPACE) ? {} : { workspace: config.workspace }),
    ...(isDefault(config.prayer, DEFAULT_PRAYER) ? {} : { prayer: config.prayer }),
    // The three sections below were missing from this list until 2026-09-06,
    // which meant every save through the Settings route silently deleted
    // them from the user's jarvis.yaml — recoverable only from the
    // timestamped backup, and only if you noticed. settings-io.test.ts now
    // derives the expected key list from JarvisConfig itself, so a section
    // added later cannot be forgotten the same way.
    ...(Object.keys(config.workflows ?? {}).length === 0 ? {} : { workflows: config.workflows }),
    ...(isDefault(config.terminal, DEFAULT_TERMINAL) ? {} : { terminal: config.terminal }),
    ...(isDefault(config.sessions, DEFAULT_SESSIONS) ? {} : { sessions: config.sessions }),
    // Never written at its defaults, by the rule `sessions:` follows — and
    // here it is load-bearing rather than tidy: the spec requires that a
    // fresh jarvis.yaml has no `remote:` section, so opening Settings and
    // saving must not grow one. Absent parses to "off, on loopback", so
    // nothing is lost by leaving it out.
    ...(isDefault(config.remote, DEFAULT_REMOTE) ? {} : { remote: rawRemote(config.remote) }),
    // Never written at its default, by the rule `remote:` follows: a fresh
    // jarvis.yaml has no `daemon:` section.
    ...(isDefault(config.daemon, DEFAULT_DAEMON) ? {} : { daemon: config.daemon }),
    // toRawConfig is an allowlist: without this a Settings save would delete
    // the user's `collab:` section from jarvis.yaml.
    ...(config.collab === undefined ? {} : { collab: config.collab }),
    // Never written at its defaults, like `daemon:`; guarded because a
    // draft from an older renderer may not carry the key at all.
    ...(isDefault(config.reviews, DEFAULT_REVIEWS_CONFIG) ? {} : { reviews: config.reviews }),
    // Same rule: a fresh jarvis.yaml has no `awake:` section.
    ...(isDefault(config.awake, DEFAULT_AWAKE) ? {} : { awake: config.awake }),
    brain: {
      ...(config.brain.accountId === undefined ? {} : { accountId: config.brain.accountId }),
      cwd: config.brain.cwd,
      systemPrompt: config.brain.systemPrompt,
    },
    voice: config.voice,
    whisper: config.whisper,
  };
}

/**
 * Validates, backs up whatever is currently at `path` (if anything), then
 * overwrites it with the validated draft. A draft that fails validation
 * never reaches the filesystem at all — the existing file is left exactly
 * as it was, backup or no backup.
 */
export async function writeSettingsFile(
  path: string,
  draft: JarvisConfig,
  options: {
    writesTailnet?: boolean;
    writesCollab?: boolean;
    writesFirebase?: boolean;
    writesAccess?: boolean;
    writesSecrets?: boolean;
  } = {},
): Promise<SettingsWriteResult> {
  const validated = validateDraft(draft);
  if (!validated.ok) return validated;

  let current: string | undefined;
  try {
    current = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      return { ok: false, detail: errorMessage(error) };
    }
  }
  if (current !== undefined) {
    try {
      // An older client must not silently flatten the hierarchy on save.
      if (validated.value.contexts === undefined && parseDocument(current).has("contexts")) {
        return { ok: false, detail: "Project settings changed. Reopen Settings before saving." };
      }
      await copyFile(path, `${path}.bak-${Date.now()}`);
    } catch (error) {
      return { ok: false, detail: errorMessage(error) };
    }
  }

  // `daemon:` is the desktop app's own toggle (daemon/config-file.ts), never
  // a draft's: a draft read before the toggle changed — or one from a phone
  // or an older renderer that never carried the key — must not turn the
  // background service off or on by saving something else.
  const daemon = daemonInFile(current);
  // `remote.tailnet` is the Tailscale access switch's (tailnet-switch.ts), for
  // the same reason, and worse if lost: a draft read before the switch moved
  // would turn access back on with none of the enable's checks. Only a write
  // that read this file inside the queue may set it (`writesTailnet`).
  const remoteBase = options.writesTailnet
    ? validated.value.remote
    : { ...validated.value.remote, tailnet: tailnetInFile(current) };
  // `remote.push.firebase` is the Firebase store's (core/push-firebase.ts), which writes it
  // beside the secret key: a draft read before a Save or Remove must not put the old summary
  // back or drop the new one, while the two push switches beside it still save.
  const remote = options.writesFirebase
    ? remoteBase
    : { ...remoteBase, push: withFirebase(remoteBase.push, firebaseInFile(current)) };
  // `collab:` belongs to Settings → Collaboration, which writes it only through an updater that
  // read this file inside the queue (relay setup, the connection method, the GitHub app). A
  // draft read before such a write would otherwise put the old relay back on the next save.
  const inFile = options.writesCollab ? undefined : collabInFile(current);
  const collab = inFile === undefined ? validated.value.collab : inFile.collab;
  // `access:` is changed by access:set alone, through an updater that read this
  // file inside the queue: a draft read before that must not widen it again.
  const accessKept = options.writesAccess ? undefined : accessInFile(current);
  const access = accessKept ?? validated.value.access ?? {};
  // `secrets:` the same, for secrets:set*: a draft never widens what may reach the phone.
  const secretsKept = options.writesSecrets ? undefined : secretsInFile(current);
  const secrets = secretsKept ?? validated.value.secrets ?? noSecrets();
  const next = { ...validated.value, remote, daemon, access, secrets };
  if (collab === undefined) delete next.collab;
  else next.collab = collab;
  await writeAtomically(path, stringify(toRawConfig(next)));
  return { ok: true };
}

/** The `remote.tailnet` section of the file as it is now; off when there is
 *  no file, or it or the section does not parse. */
function tailnetInFile(text: string | undefined): RemoteConfig["tailnet"] {
  if (text === undefined) return { ...DEFAULT_REMOTE.tailnet };
  try {
    const remote = (parse(text) as { remote?: { tailnet?: unknown } } | null)?.remote;
    return parseRemoteTailnet(remote?.tailnet);
  } catch {
    return { ...DEFAULT_REMOTE.tailnet };
  }
}

/** `push` with its Firebase summary set to `firebase`, or removed when there is none. */
function withFirebase(
  push: RemoteConfig["push"],
  firebase: RemoteConfig["push"]["firebase"],
): RemoteConfig["push"] {
  const { firebase: _drop, ...rest } = push;
  return firebase === undefined ? rest : { ...rest, firebase };
}

/** The `remote.push.firebase` summary of the file as it is now; none when there is no file, no
 *  summary, or one that does not parse. */
function firebaseInFile(text: string | undefined): RemoteConfig["push"]["firebase"] {
  if (text === undefined) return undefined;
  try {
    const remote = (parse(text) as { remote?: { push?: { firebase?: unknown } } } | null)?.remote;
    return parseRemotePushFirebase(remote?.push?.firebase);
  } catch {
    return undefined;
  }
}

/** The `collab:` section of the file as it is now (`collab` undefined: the file has none).
 *  Undefined when there is no file or it does not parse: nothing to keep, so the draft's own
 *  section is written rather than dropped. */
function collabInFile(text: string | undefined): { collab: JarvisConfig["collab"] } | undefined {
  if (text === undefined) return undefined;
  try {
    const root: unknown = parse(text);
    if (typeof root !== "object" || root === null) return undefined;
    return { collab: parseCollabSection((root as Record<string, unknown>)["collab"]) };
  } catch {
    return undefined;
  }
}

/** The `access:` section of the file as it is now (empty: the file has none).
 *  Undefined when there is no file or it does not parse, as collabInFile. */
function accessInFile(text: string | undefined): JarvisConfig["access"] {
  if (text === undefined) return undefined;
  try {
    const root: unknown = parse(text);
    if (typeof root !== "object" || root === null) return undefined;
    const { access, projects } = root as Record<string, unknown>;
    return parseAccess(access, (projects ?? {}) as Record<string, unknown>);
  } catch {
    return undefined;
  }
}

/** The `secrets:` section of the file as it is now, as accessInFile. */
function secretsInFile(text: string | undefined): JarvisConfig["secrets"] {
  if (text === undefined) return undefined;
  try {
    const root: unknown = parse(text);
    if (typeof root !== "object" || root === null) return undefined;
    const { secrets, projects } = root as Record<string, unknown>;
    return parseSecrets(secrets, (projects ?? {}) as Record<string, unknown>);
  } catch {
    return undefined;
  }
}

/** The `daemon:` section of the file as it is now; the default when there
 *  is no file or it does not parse. */
function daemonInFile(text: string | undefined): JarvisConfig["daemon"] {
  if (text === undefined) return { ...DEFAULT_DAEMON };
  try {
    const root: unknown = parse(text);
    if (typeof root !== "object" || root === null) return { ...DEFAULT_DAEMON };
    return parseDaemon((root as Record<string, unknown>)["daemon"]);
  } catch {
    return { ...DEFAULT_DAEMON };
  }
}
