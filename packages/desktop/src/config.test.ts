import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { afterEach, describe, expect, it } from "vitest";
import { homedir } from "node:os";
import { DEFAULT_PROJECT_ACCESS } from "@jarvis/wire";
import { projectAccess } from "./project-access.js";
import {
  DEFAULT_AWAKE,
  DEFAULT_BROWSER,
  DEFAULT_DAEMON,
  DEFAULT_PERFORMANCE,
  DEFAULT_PRAYER,
  DEFAULT_REMOTE,
  DEFAULT_SESSIONS,
  DEFAULT_TERMINAL,
  defaultSessionsDbPath,
  effectiveWebPort,
  ensureConfigFile,
  loadConfig,
  mergeConfigInPlace,
  providerAgentListsEqual,
  parseConfig,
  parseAwake,
  parseDaemon,
  parseReviews,
  DEFAULT_GITHUB_CLIENT_ID,
  collabGithubClientId,
} from "./config.js";
import { DEFAULT_REVIEWS_CONFIG } from "@jarvis/core";

const valid = {
  agents: { "claude-main": { command: "claude-main", model: "opus", default: true } },
  routing: [{ match: { project: "acme" }, agent: "claude-main" }],
  projects: { acme: "~/projects/acme" },
  brain: { systemPrompt: "You are Jarvis.", cwd: "/tmp/jarvis-brain" },
};

describe("parseConfig", () => {
  it("compares provider registries by id, command, and vendor only", () => {
    const before = [
      { id: "claude", command: "claude", vendor: "anthropic" as const, model: "old" },
    ];
    expect(
      providerAgentListsEqual(before, [
        { id: "claude", command: "claude", vendor: "anthropic", model: "new" },
      ]),
    ).toBe(true);
    expect(
      providerAgentListsEqual(before, [{ id: "claude", command: "other", vendor: "anthropic" }]),
    ).toBe(false);
  });
  it("defaults prayer off and validates configured locations", () => {
    expect(parseConfig(valid).prayer).toEqual({ enabled: false });
    expect(
      parseConfig({
        ...valid,
        prayer: {
          enabled: true,
          location: { latitude: 31.2, longitude: 29.9, name: "Alexandria" },
        },
      }).prayer.enabled,
    ).toBe(true);
    for (const prayer of [
      { enabled: true, location: { latitude: 91, longitude: 0, name: "x" } },
      { enabled: true, location: { latitude: 0, longitude: 181, name: "x" } },
      { enabled: true, location: { latitude: 0, longitude: 0, name: "x\u202E" } },
      { enabled: true, location: { latitude: 0, longitude: 0, name: "x".repeat(61) } },
    ])
      expect(() => parseConfig({ ...valid, prayer })).toThrow(/prayer\.location/);
  });

  it("defaults prayer.notify to before/atTime on and 10 minutes, and validates it when set", () => {
    // Absent entirely: the field itself is left out, the same way `location`
    // is — callers resolve the default at the point of use.
    expect(parseConfig({ ...valid, prayer: { enabled: true } }).prayer.notify).toBeUndefined();
    // Given but empty: each field falls back independently.
    expect(parseConfig({ ...valid, prayer: { enabled: true, notify: {} } }).prayer.notify).toEqual({
      before: true,
      beforeMinutes: 10,
      atTime: true,
    });
    // Fully specified, non-default values round-trip exactly.
    expect(
      parseConfig({
        ...valid,
        prayer: { enabled: true, notify: { before: false, beforeMinutes: 25, atTime: false } },
      }).prayer.notify,
    ).toEqual({ before: false, beforeMinutes: 25, atTime: false });
    // One field given, the rest default.
    expect(
      parseConfig({ ...valid, prayer: { enabled: true, notify: { beforeMinutes: 1 } } }).prayer
        .notify,
    ).toEqual({ before: true, beforeMinutes: 1, atTime: true });
    for (const notify of [
      { before: "yes" },
      { atTime: 1 },
      { beforeMinutes: 0 },
      { beforeMinutes: 61 },
      { beforeMinutes: 5.5 },
      { beforeMinutes: "10" },
    ])
      expect(() => parseConfig({ ...valid, prayer: { enabled: true, notify } })).toThrow(
        /prayer\.notify/,
      );
    expect(() => parseConfig({ ...valid, prayer: { enabled: true, notify: null } })).toThrow(
      /prayer\.notify/,
    );
    expect(() => parseConfig({ ...valid, prayer: { enabled: true, notify: [] } })).toThrow(
      /prayer\.notify/,
    );
  });

  it("merges config while preserving nested and array references", () => {
    const nested = { stale: true };
    const list = [1, 2];
    const target: Record<string, unknown> = { nested, list, primitive: 1, removed: true };
    mergeConfigInPlace(target, { nested: { fresh: true }, list: [3], primitive: 2 });
    expect(target).toEqual({ nested: { fresh: true }, list: [3], primitive: 2 });
    expect(target.nested).toBe(nested);
    expect(target.list).toBe(list);
  });

  it("keeps a nested object's values in place when target and next alias the very same object", () => {
    // Regression: the old implementation deleted destination's own keys and
    // then Object.assign'd newValue's keys in — if oldValue and newValue are
    // literally the same object (two parses that both fell back to one
    // shared default, say), the delete empties newValue too, and the
    // "copy" that follows copies nothing back in.
    const shared = { historyPath: "/keep/me" };
    const target: Record<string, unknown> = { terminal: shared };
    const next: Record<string, unknown> = { terminal: shared };
    mergeConfigInPlace(target, next);
    expect(target.terminal).toBe(shared);
    expect(shared).toEqual({ historyPath: "/keep/me" });
  });
  it("maps agents and routing into a registry config", () => {
    const config = parseConfig(valid);
    expect(config.registry.agents["claude-main"]?.command).toBe("claude-main");
    expect(config.registry.routing?.[0]?.agent).toBe("claude-main");
  });

  it("rejects a routing rule whose agent names no configured agent", () => {
    const raw = {
      agents: { "claude-main": { command: "claude-main" } },
      brain: { cwd: "/tmp/brain" },
      routing: [{ match: { project: "acme" }, agent: "claude-typo" }],
    };

    expect(() => parseConfig(raw)).toThrow(
      'Config `routing[0].agent` names no configured agent: "claude-typo"',
    );
  });

  it("accepts a routing rule whose agent matches a configured one", () => {
    const raw = {
      agents: { "claude-main": { command: "claude-main" } },
      brain: { cwd: "/tmp/brain" },
      routing: [{ match: { project: "acme" }, agent: "claude-main" }],
    };

    expect(() => parseConfig(raw)).not.toThrow();
  });

  it("expands a leading tilde in project paths", () => {
    const config = parseConfig(valid);
    expect(config.projects["acme"]?.startsWith("~")).toBe(false);
    expect(config.projects["acme"]).toBe(join(homedir(), "projects", "acme"));
  });

  it("leaves absolute project paths untouched", () => {
    const config = parseConfig({ ...valid, projects: { a: "/tmp/a" } });
    expect(config.projects["a"]).toBe("/tmp/a");
  });

  // [bite-proof: prototype names are not projects] parseProjects building
  // `{}` instead of `Object.create(null)` fails this.
  it("builds `projects` with no prototype, so prototype method names read back as undefined", () => {
    const config = parseConfig(valid);
    expect(Object.getPrototypeOf(config.projects)).toBe(null);
    for (const name of ["constructor", "__proto__", "toString"]) {
      expect(config.projects[name]).toBeUndefined();
    }
  });

  it("throws when agents is missing", () => {
    expect(() => parseConfig({ projects: {}, brain: valid.brain })).toThrow(/agents/);
  });

  it("throws when brain is missing or not an object", () => {
    expect(() => parseConfig({ ...valid, brain: undefined })).toThrow(/brain/);
    expect(() => parseConfig({ ...valid, brain: "nope" })).toThrow(/brain/);
  });

  it("defaults routing to an empty list", () => {
    const config = parseConfig({ ...valid, routing: undefined });
    expect(config.registry.routing).toEqual([]);
  });

  it("throws when a routing entry is missing agent", () => {
    expect(() => parseConfig({ ...valid, routing: [{ match: { project: "x" } }] })).toThrow(
      /routing\[0\]\.agent/,
    );
  });

  it("throws when an agent entry is not an object", () => {
    expect(() => parseConfig({ ...valid, agents: { foo: "not-an-object" } })).toThrow(
      /agents\.foo/,
    );
  });

  // The personal browser is a project key that deliberately has no path.
  // A jarvis.yaml that claimed it would give it a directory, and with it an
  // Editor, a Terminal and a place in git polling — the exact opposite of
  // what it is for. See personal.ts.
  it("refuses a project that claims the reserved personal key", () => {
    expect(() => parseConfig({ ...valid, projects: { __personal__: "/tmp/p" } })).toThrow(
      /__personal__/,
    );
  });

  it("throws when a projects value is not a string", () => {
    expect(() => parseConfig({ ...valid, projects: { acme: 123 } })).toThrow(/projects\.acme/);
  });

  it("throws when agents is an array", () => {
    expect(() => parseConfig({ ...valid, agents: [] })).toThrow(/agents/);
  });

  // 30 days is 90 of the 125 transcripts on the machine this was measured
  // against, and 90 days is all of them — generous without being unbounded
  // on a machine with years of history.
  it("defaults the session import window to 30 days", () => {
    expect(parseConfig(valid).sessions.importWindowDays).toBe(30);
  });

  it("uses a configured session import window", () => {
    expect(
      parseConfig({ ...valid, sessions: { importWindowDays: 90 } }).sessions.importWindowDays,
    ).toBe(90);
  });

  it("throws when sessions.importWindowDays is not a number", () => {
    expect(() => parseConfig({ ...valid, sessions: { importWindowDays: "90" } })).toThrow(
      /sessions\.importWindowDays/,
    );
  });

  it("reads sessions.worktrees, and drops an explicit off so it parses like an absent key", () => {
    expect(parseConfig({ ...valid, sessions: { worktrees: "parallel" } }).sessions).toEqual({
      importWindowDays: 30,
      worktrees: "parallel",
    });
    expect(parseConfig({ ...valid, sessions: { worktrees: "off" } }).sessions).toEqual(
      parseConfig(valid).sessions,
    );
    expect(() => parseConfig({ ...valid, sessions: { worktrees: "yes" } })).toThrow(
      /sessions\.worktrees/,
    );
  });

  it("throws when sessions.importWindowDays is not positive", () => {
    // A window of zero would import nothing and read as a bug in the
    // importer rather than in the config that caused it.
    expect(() => parseConfig({ ...valid, sessions: { importWindowDays: 0 } })).toThrow(
      /sessions\.importWindowDays/,
    );
  });

  it("throws when sessions is not an object", () => {
    expect(() => parseConfig({ ...valid, sessions: [] })).toThrow(/sessions/);
  });

  // The three numbers of the memory pass. Every one has a default, and 0
  // restores exactly what Jarvis did before the section existed.
  it("defaults the performance section when it is absent", () => {
    expect(parseConfig(valid).performance).toEqual({
      suspendTabsAfterMinutes: 15,
      stopSidecarsAfterMinutes: 10,
      terminalScrollback: 5000,
    });
  });

  it("reads the performance section, and takes 0 as off", () => {
    expect(
      parseConfig({
        ...valid,
        performance: {
          suspendTabsAfterMinutes: 0,
          stopSidecarsAfterMinutes: 30,
          terminalScrollback: 20000,
        },
      }).performance,
    ).toEqual({
      suspendTabsAfterMinutes: 0,
      stopSidecarsAfterMinutes: 30,
      terminalScrollback: 20000,
    });
  });

  it("keeps the defaults for the performance keys a config does not name", () => {
    expect(parseConfig({ ...valid, performance: { terminalScrollback: 100 } }).performance).toEqual(
      {
        suspendTabsAfterMinutes: 15,
        stopSidecarsAfterMinutes: 10,
        terminalScrollback: 100,
      },
    );
  });

  it("throws when a performance value is negative or not a number", () => {
    expect(() => parseConfig({ ...valid, performance: { suspendTabsAfterMinutes: -1 } })).toThrow(
      /performance\.suspendTabsAfterMinutes/,
    );
    expect(() => parseConfig({ ...valid, performance: { terminalScrollback: "lots" } })).toThrow(
      /performance\.terminalScrollback/,
    );
  });

  it("throws when performance is not an object", () => {
    expect(() => parseConfig({ ...valid, performance: [] })).toThrow(/performance/);
  });

  it("defaults the whisper paths when the section is absent", () => {
    const config = parseConfig(valid);
    expect(config.whisper.binaryPath).toContain("whisper-cli");
    expect(config.whisper.binaryPath.startsWith("~")).toBe(false);
  });

  // Important 7: base corrupts the Arabic project name itself in testing,
  // returning a similar-sounding word that names no project — so the shipped
  // default must be large-v3-turbo, not base.
  it("defaults to the large-v3-turbo whisper model, expanded", () => {
    const config = parseConfig(valid);
    expect(config.whisper.modelPath).toContain("ggml-large-v3-turbo.bin");
    expect(config.whisper.modelPath.startsWith("~")).toBe(false);
  });

  it("uses explicit whisper paths and expands a leading tilde", () => {
    const config = parseConfig({
      ...valid,
      whisper: { binaryPath: "~/custom/whisper-cli", modelPath: "/models/ggml.bin" },
    });
    expect(config.whisper.binaryPath.startsWith("~")).toBe(false);
    expect(config.whisper.binaryPath).toBe(join(homedir(), "custom", "whisper-cli"));
    expect(config.whisper.modelPath).toBe("/models/ggml.bin");
  });

  it("throws when whisper.binaryPath is not a string", () => {
    expect(() => parseConfig({ ...valid, whisper: { binaryPath: 123 } })).toThrow(
      /whisper\.binaryPath/,
    );
  });

  it("throws when whisper is not an object", () => {
    expect(() => parseConfig({ ...valid, whisper: "nope" })).toThrow(/whisper/);
  });

  // Critical 3: the shipped example config sets `brain.cwd: ~/.config/jarvis/brain`,
  // and `~/…` resolved against the SDK's own working-directory logic (not
  // the shell) is not a real path — every turn would fail.
  it("expands a leading tilde in brain.cwd", () => {
    const config = parseConfig({
      ...valid,
      brain: { ...valid.brain, cwd: "~/.config/jarvis/brain" },
    });
    expect(config.brain.cwd.startsWith("~")).toBe(false);
    expect(config.brain.cwd).toBe(join(homedir(), ".config", "jarvis", "brain"));
  });

  it("expands a leading tilde in the default brain.cwd", () => {
    const config = parseConfig({ ...valid, brain: { systemPrompt: "You are Jarvis." } });
    expect(config.brain.cwd.startsWith("~")).toBe(false);
    expect(config.brain.cwd).toBe(join(homedir(), ".config", "jarvis", "brain"));
  });

  it("leaves an absolute brain.cwd untouched", () => {
    const config = parseConfig(valid);
    expect(config.brain.cwd).toBe("/tmp/jarvis-brain");
  });

  it("points sessionsDbPath at sessions.db beside the config directory", () => {
    const config = parseConfig(valid);
    expect(config.sessionsDbPath).toBe(join(homedir(), ".config/jarvis/sessions.db"));
    expect(config.sessionsDbPath).toBe(defaultSessionsDbPath());
  });
});

// The example is the file a new machine is told to copy (see SETUP.md), and
// nothing else reads it — so without this it can drift out of parseConfig's
// reach silently, and the first person to find out is someone whose Jarvis
// will not start.
describe("the shipped example config", () => {
  const examplePath = fileURLToPath(
    new URL("../../../config/jarvis.example.yaml", import.meta.url),
  );

  it("parses", () => {
    const config = parseConfig(parse(readFileSync(examplePath, "utf8")));

    expect(Object.keys(config.projects)).toContain("orbit");
    expect(config.chat["acme"]).toEqual([{ name: "Acme", driver: "slack", account: "acme" }]);
    expect(config.chat["orbit"]).toEqual([{ name: "Globex", driver: "teams" }]);
  });
});

describe("ensureConfigFile", () => {
  let dir: string | undefined;

  afterEach(async () => {
    if (dir !== undefined) await rm(dir, { recursive: true, force: true });
    dir = undefined;
  });

  // Jarvis read jarvis.yaml with a plain readFile and let the startup catch
  // turn a missing one into "Jarvis failed to start" and a quit. That is the
  // right contract for a file the user wrote and then broke; it is the wrong
  // one for a machine that has never run Jarvis, where it means a downloaded
  // build opens a dialog and dies. First run now gets a working file, which
  // Settings can then edit in place.
  it("writes a starting config when there is none", async () => {
    dir = await mkdtemp(join(tmpdir(), "jarvis-first-run-"));
    const path = join(dir, "nested", "jarvis.yaml");

    const created = await ensureConfigFile(path);

    expect(created).toBe(true);
    // Whatever is seeded has to survive the very parser about to read it,
    // or first run trades one failure dialog for another.
    expect(() => parseConfig(parse(readFileSync(path, "utf8")))).not.toThrow();
  });

  // The file is the user's the moment it exists — including one they cut
  // down on purpose, and one that is invalid because they are mid-edit.
  it("never touches a config that is already there", async () => {
    dir = await mkdtemp(join(tmpdir(), "jarvis-first-run-"));
    const path = join(dir, "jarvis.yaml");
    await writeFile(path, "agents: {}\n", "utf8");

    const created = await ensureConfigFile(path);

    expect(created).toBe(false);
    expect(readFileSync(path, "utf8")).toBe("agents: {}\n");
  });

  // Nothing seeded may depend on a path existing: a new machine has no
  // projects checked out, and a missing agent command is reported as a
  // broken agent at startup rather than refusing to open.
  it("seeds an agent and a brain, and no projects", async () => {
    dir = await mkdtemp(join(tmpdir(), "jarvis-first-run-"));
    const path = join(dir, "jarvis.yaml");
    await ensureConfigFile(path);

    const config = parseConfig(parse(readFileSync(path, "utf8")));

    expect(Object.keys(config.registry.agents)).toContain("claude");
    expect(config.projects).toEqual({});
  });
});

describe("loadConfig", () => {
  let dir: string | undefined;

  afterEach(async () => {
    if (dir !== undefined) await rm(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it("creates the brain cwd directory if it does not already exist", async () => {
    dir = await mkdtemp(join(tmpdir(), "jarvis-config-test-"));
    const brainCwd = join(dir, "brain-does-not-exist-yet");
    const configPath = join(dir, "jarvis.yaml");
    await writeFile(
      configPath,
      [
        "agents:",
        "  claude-main:",
        "    command: claude-main",
        "    default: true",
        "brain:",
        "  systemPrompt: You are Jarvis.",
        `  cwd: ${brainCwd}`,
      ].join("\n"),
    );

    const config = await loadConfig(configPath);

    expect(config.brain.cwd).toBe(brainCwd);
    const stats = await stat(brainCwd);
    expect(stats.isDirectory()).toBe(true);
  });
});

describe("agent provider fields", () => {
  it("parses configDir and vendor, expanding a tilde in configDir", () => {
    const config = parseConfig({
      agents: {
        "claude-main": { command: "claude-main", configDir: "~/.claude-main", vendor: "anthropic" },
      },
      brain: {},
    });
    expect(config.registry.agents["claude-main"]?.configDir).toBe(join(homedir(), ".claude-main"));
    expect(config.registry.agents["claude-main"]?.vendor).toBe("anthropic");
  });

  it("leaves both fields absent when the config omits them", () => {
    const config = parseConfig({ agents: { copilot: { command: "copilot" } }, brain: {} });
    expect(config.registry.agents["copilot"]).not.toHaveProperty("configDir");
    expect(config.registry.agents["copilot"]).not.toHaveProperty("vendor");
  });

  it("rejects a vendor it does not know rather than passing it through", () => {
    expect(() =>
      parseConfig({ agents: { x: { command: "x", vendor: "acme" } }, brain: {} }),
    ).toThrow(/vendor/);
  });

  it("rejects a non-string configDir", () => {
    expect(() => parseConfig({ agents: { x: { command: "x", configDir: 7 } }, brain: {} })).toThrow(
      /configDir/,
    );
  });
});

describe("brain.accountId", () => {
  it("resolves the named account's config dir onto the brain config", () => {
    const config = parseConfig({
      agents: { "claude-main": { command: "claude-main", configDir: "/c/mm" } },
      brain: { accountId: "claude-main" },
    });
    expect(config.brain.accountId).toBe("claude-main");
    expect(config.brain.configDir).toBe("/c/mm");
  });

  it("rejects an accountId that names no agent, rather than silently ignoring it", () => {
    expect(() =>
      parseConfig({
        agents: { "claude-main": { command: "claude-main" } },
        brain: { accountId: "ghost" },
      }),
    ).toThrow(/accountId/);
  });

  it("rejects an accountId whose agent declares no configDir", () => {
    expect(() =>
      parseConfig({ agents: { copilot: { command: "copilot" } }, brain: { accountId: "copilot" } }),
    ).toThrow(/configDir/);
  });

  it("leaves the brain unchanged when accountId is absent", () => {
    const config = parseConfig({ agents: { x: { command: "x" } }, brain: {} });
    expect(config.brain).not.toHaveProperty("accountId");
    expect(config.brain).not.toHaveProperty("configDir");
  });
});

describe("databases", () => {
  const base = {
    agents: { "claude-main": { command: "claude-main", default: true } },
    brain: { cwd: "/tmp/brain" },
    projects: { storefront: "/p/storefront" },
  };

  it("defaults to an empty record when the section is absent", () => {
    expect(parseConfig(base).databases).toEqual({});
  });

  it("parses a connection list for a configured project", () => {
    const config = parseConfig({
      ...base,
      databases: {
        storefront: [
          {
            id: "main",
            label: "Sail (local)",
            engine: "mysql",
            host: "127.0.0.1",
            port: 3306,
            user: "sail",
            database: "store_saas",
            passwordEnv: "STORE_SAAS_DB_PASSWORD",
          },
        ],
      },
    });

    expect(config.databases["storefront"]).toEqual([
      {
        id: "main",
        label: "Sail (local)",
        engine: "mysql",
        host: "127.0.0.1",
        port: 3306,
        user: "sail",
        database: "store_saas",
        passwordEnv: "STORE_SAAS_DB_PASSWORD",
      },
    ]);
  });

  it("keeps a connection that declares nothing but an id and an engine", () => {
    const config = parseConfig({
      ...base,
      databases: { storefront: [{ id: "main", engine: "sqlite" }] },
    });

    expect(config.databases["storefront"]).toEqual([{ id: "main", engine: "sqlite" }]);
  });

  it("rejects a key naming no configured project", () => {
    expect(() => parseConfig({ ...base, databases: { nope: [] } })).toThrow(
      'Config `databases` names no configured project: "nope"',
    );
  });

  it("rejects an unknown engine", () => {
    expect(() =>
      parseConfig({ ...base, databases: { storefront: [{ id: "main", engine: "oracle" }] } }),
    ).toThrow(
      "Config `databases.storefront[0].engine` must be one of mysql, mariadb, postgres, sqlite",
    );
  });

  it("rejects a duplicate id within one project", () => {
    expect(() =>
      parseConfig({
        ...base,
        databases: {
          storefront: [
            { id: "main", engine: "mysql" },
            { id: "main", engine: "mysql" },
          ],
        },
      }),
    ).toThrow('Config `databases.storefront[1].id` duplicates an earlier connection: "main"');
  });

  it("rejects an id that is not usable as an environment-variable suffix", () => {
    expect(() =>
      parseConfig({ ...base, databases: { storefront: [{ id: "main db", engine: "mysql" }] } }),
    ).toThrow(
      "Config `databases.storefront[0].id` must contain only letters, digits and underscores",
    );
  });

  it("rejects a non-numeric port", () => {
    expect(() =>
      parseConfig({
        ...base,
        databases: { storefront: [{ id: "main", engine: "mysql", port: "3306" }] },
      }),
    ).toThrow("Config `databases.storefront[0].port` must be a number");
  });

  it("rejects a project whose value is not an array", () => {
    expect(() => parseConfig({ ...base, databases: { storefront: {} } })).toThrow(
      "Config `databases.storefront` must be an array",
    );
  });

  it("rejects a non-boolean readonly", () => {
    expect(() =>
      parseConfig({
        ...base,
        databases: { storefront: [{ id: "main", engine: "mysql", readonly: "yes" }] },
      }),
    ).toThrow("Config `databases.storefront[0].readonly` must be true or false");
  });
});

describe("voice", () => {
  const base = {
    agents: { a: { command: "a", default: true } },
    brain: { cwd: "/tmp/brain" },
  };

  // Left unset, `say` uses the system default, which is female — the thing
  // this default exists to change.
  it("defaults to the British male voice and the plain greeting", () => {
    const config = parseConfig(base);

    expect(config.voice.englishVoice).toBe("Daniel");
    expect(config.voice.arabicVoice).toBe("Majed");
    expect(config.voice.greeting.en).toBe("Good {timeOfDay} sir, how can I help you today?");
  });

  // The greeting is the one thing the app says without being asked, and
  // someone who works next to other people needs it to stop talking without
  // losing the greeting itself — the text still arrives in the panel.
  it("speaks the greeting unless told not to", () => {
    expect(parseConfig(base).voice.speakGreeting).toBe(true);
    expect(parseConfig({ ...base, voice: { speakGreeting: false } }).voice.speakGreeting).toBe(
      false,
    );
  });

  it("refuses a speakGreeting that is not a boolean", () => {
    expect(() => parseConfig({ ...base, voice: { speakGreeting: "no" } })).toThrow(
      "Config `voice.speakGreeting` must be a boolean",
    );
  });

  // A sign-in or Meet popup that opens as a tab loses its link back to the
  // page that opened it, so real popups are the default; turning them off
  // puts back the tab behaviour.
  it("allows popups unless told not to", () => {
    expect(parseConfig(base).browser.allowPopups).toBe(true);
    expect(parseConfig({ ...base, browser: {} }).browser.allowPopups).toBe(true);
    expect(parseConfig({ ...base, browser: { allowPopups: false } }).browser.allowPopups).toBe(
      false,
    );
  });

  // Terminal links open as Workspace tabs unless the user turns that off,
  // in which case they go to the system browser.
  it("opens terminal links internally unless told not to", () => {
    expect(parseConfig(base).browser.openTerminalLinksInternally).toBe(true);
    expect(parseConfig({ ...base, browser: {} }).browser.openTerminalLinksInternally).toBe(true);
    expect(
      parseConfig({ ...base, browser: { openTerminalLinksInternally: false } }).browser
        .openTerminalLinksInternally,
    ).toBe(false);
  });

  it("refuses an openTerminalLinksInternally that is not a boolean", () => {
    expect(() => parseConfig({ ...base, browser: { openTerminalLinksInternally: "no" } })).toThrow(
      "Config `browser.openTerminalLinksInternally` must be a boolean",
    );
  });

  it("refuses an allowPopups that is not a boolean", () => {
    expect(() => parseConfig({ ...base, browser: { allowPopups: "yes" } })).toThrow(
      "Config `browser.allowPopups` must be a boolean",
    );
    expect(() => parseConfig({ ...base, browser: ["x"] })).toThrow(
      "Config `browser` must be an object",
    );
  });

  // A new Workspace tab has no home page by default (NEW_TAB_URL, the
  // renderer's own constant, takes over) — jarvis.yaml can name one instead.
  it("leaves the home page unset unless jarvis.yaml names one", () => {
    expect(parseConfig(base).browser.homePage).toBeUndefined();
    expect(
      parseConfig({ ...base, browser: { homePage: "https://example.com" } }).browser.homePage,
    ).toBe("https://example.com");
    expect(
      parseConfig({ ...base, browser: { homePage: "http://intranet/" } }).browser.homePage,
    ).toBe("http://intranet/");
  });

  it("refuses a home page that is not http(s), too long, or carries control characters", () => {
    expect(() => parseConfig({ ...base, browser: { homePage: "jarvis://home" } })).toThrow(
      "Config `browser.homePage` must be a valid http(s) URL",
    );
    expect(() => parseConfig({ ...base, browser: { homePage: "not a url" } })).toThrow(
      "Config `browser.homePage` must be a valid http(s) URL",
    );
    expect(() =>
      parseConfig({ ...base, browser: { homePage: `https://example.com/${"a".repeat(2048)}` } }),
    ).toThrow(
      "Config `browser.homePage` must be at most 2048 characters with no control characters",
    );
    expect(() =>
      parseConfig({ ...base, browser: { homePage: "https://example.com/\u0000" } }),
    ).toThrow(
      "Config `browser.homePage` must be at most 2048 characters with no control characters",
    );
  });

  it("lays Workspace tabs out horizontally unless jarvis.yaml says vertical", () => {
    expect(parseConfig(base).workspace.layout).toBe("horizontal");
    expect(parseConfig({ ...base, workspace: {} }).workspace.layout).toBe("horizontal");
    expect(parseConfig({ ...base, workspace: { layout: "vertical" } }).workspace.layout).toBe(
      "vertical",
    );
  });

  it("refuses a workspace layout it does not know", () => {
    expect(() => parseConfig({ ...base, workspace: { layout: "side" } })).toThrow(
      'Config `workspace.layout` must be "horizontal" or "vertical"',
    );
    expect(() => parseConfig({ ...base, workspace: ["vertical"] })).toThrow(
      "Config `workspace` must be an object",
    );
  });

  it("draws the project tree at 100% unless jarvis.yaml says otherwise", () => {
    expect(parseConfig(base).workspace.treeScale).toBe(100);
    expect(parseConfig({ ...base, workspace: { layout: "vertical" } }).workspace).toEqual({
      layout: "vertical",
      treeScale: 100,
    });
    for (const treeScale of [80, 150, 200]) {
      expect(parseConfig({ ...base, workspace: { treeScale } }).workspace).toEqual({
        layout: "horizontal",
        treeScale,
      });
    }
  });

  it.each([70, 210, 105.5, "150", null])("refuses a tree scale of %j", (treeScale) => {
    expect(() => parseConfig({ ...base, workspace: { treeScale } })).toThrow(
      "Config `workspace.treeScale` must be a whole number from 80 to 200",
    );
  });

  it("takes the configured voices and greetings", () => {
    const config = parseConfig({
      ...base,
      voice: {
        englishVoice: "Oliver",
        arabicVoice: "Tarik",
        greeting: { en: "Evening, boss.", ar: "مرحبا" },
      },
    });

    expect(config.voice).toMatchObject({
      englishVoice: "Oliver",
      arabicVoice: "Tarik",
      greeting: { en: "Evening, boss.", ar: "مرحبا" },
    });
  });

  // Preference, not configuration the app cannot run without: a half-filled
  // section keeps the defaults for the rest.
  it("fills a missing field from the defaults", () => {
    const config = parseConfig({ ...base, voice: { englishVoice: "Oliver" } });

    expect(config.voice.englishVoice).toBe("Oliver");
    expect(config.voice.arabicVoice).toBe("Majed");
    expect(config.voice.greeting.en).toContain("{timeOfDay}");
  });

  it("rejects a section that is not an object", () => {
    expect(() => parseConfig({ ...base, voice: "loud" })).toThrow(
      "Config `voice` must be an object",
    );
  });

  it("rejects a voice name that is not a string", () => {
    expect(() => parseConfig({ ...base, voice: { englishVoice: 7 } })).toThrow(
      "Config `voice.englishVoice` must be a string",
    );
  });

  // Piper is the default because macOS ships only compact voices and its
  // Enhanced downloads have no command-line installer.
  it("defaults to the piper engine, with absolute paths", () => {
    const config = parseConfig(base);

    expect(config.voice.engine).toBe("piper");
    // isAbsolute(): "/" is not what an absolute path starts with everywhere.
    expect(isAbsolute(config.voice.piperBinary)).toBe(true);
    expect(config.voice.piperModel.endsWith(".onnx")).toBe(true);
  });

  it("takes say as the engine when asked", () => {
    expect(parseConfig({ ...base, voice: { engine: "say" } }).voice.engine).toBe("say");
  });

  it("rejects an engine it does not have", () => {
    expect(() => parseConfig({ ...base, voice: { engine: "elevenlabs" } })).toThrow(
      "Config `voice.engine` must be piper or say",
    );
  });

  it("rejects a greeting that is not a string", () => {
    expect(() => parseConfig({ ...base, voice: { greeting: { en: 7 } } })).toThrow(
      "Config `voice.greeting.en` must be a string",
    );
  });
});

describe("editors", () => {
  const base = {
    agents: { "claude-main": { command: "claude-main", default: true } },
    brain: { cwd: "/tmp/brain" },
    projects: { acme: "/p/acme" },
  };

  it("defaults to an empty record when the section is absent", () => {
    expect(parseConfig(base).editors).toEqual({});
  });

  // [bite-proof: prototype names are not editor roots] parseEditors
  // building `{}` instead of `Object.create(null)` fails this — a project
  // literally named "constructor" would read back as Object's constructor
  // rather than undefined.
  it("builds `editors` with no prototype, so prototype method names read back as undefined", () => {
    const config = parseConfig({
      ...base,
      editors: { acme: [{ name: "portal-vue", path: "portal-vue" }] },
    });
    expect(Object.getPrototypeOf(config.editors)).toBe(null);
    for (const name of ["constructor", "__proto__", "toString"]) {
      expect(config.editors[name]).toBeUndefined();
    }
  });

  it("parses a project's editor roots", () => {
    const config = parseConfig({
      ...base,
      editors: {
        acme: [
          { name: "portal-vue", path: "portal-vue" },
          { name: "api", path: "services/api" },
        ],
      },
    });

    expect(config.editors["acme"]).toEqual([
      { name: "portal-vue", path: "portal-vue" },
      { name: "api", path: "services/api" },
    ]);
  });

  // The path is kept exactly as written: it is relative to the project, and
  // resolving it here would make Settings write an absolute path back into
  // a file the user still edits by hand.
  it("keeps the path relative rather than resolving it against the project", () => {
    const config = parseConfig({
      ...base,
      editors: { acme: [{ name: "a", path: "./portal-vue/" }] },
    });

    expect(config.editors["acme"]).toEqual([{ name: "a", path: "./portal-vue/" }]);
  });

  it("rejects a key naming no configured project", () => {
    expect(() => parseConfig({ ...base, editors: { nope: [] } })).toThrow(
      'Config `editors` names no configured project: "nope"',
    );
  });

  it("rejects a list that is not an array", () => {
    expect(() => parseConfig({ ...base, editors: { acme: {} } })).toThrow(
      "Config `editors.acme` must be an array",
    );
  });

  it("rejects an entry with no name", () => {
    expect(() => parseConfig({ ...base, editors: { acme: [{ path: "portal-vue" }] } })).toThrow(
      "Config `editors.acme[0].name` must be a non-empty string",
    );
  });

  it("rejects an entry with no path", () => {
    expect(() => parseConfig({ ...base, editors: { acme: [{ name: "a" }] } })).toThrow(
      "Config `editors.acme[0].path` must be a non-empty string",
    );
  });

  it("rejects a duplicate name within one project", () => {
    expect(() =>
      parseConfig({
        ...base,
        editors: {
          acme: [
            { name: "api", path: "services/api" },
            { name: "api", path: "other" },
          ],
        },
      }),
    ).toThrow('Config `editors.acme[1].name` duplicates an earlier root: "api"');
  });

  // A root that escapes its project can never be opened — the code-server
  // manager refuses it — so it is refused here, where the user is looking
  // at the config, rather than as a dead Editor menu entry later.
  it("rejects a path that climbs out of the project", () => {
    expect(() =>
      parseConfig({ ...base, editors: { acme: [{ name: "up", path: "../secrets" }] } }),
    ).toThrow("Config `editors.acme[0].path` must stay inside the project");
  });

  it("rejects a path that climbs out through a subdirectory", () => {
    expect(() =>
      parseConfig({ ...base, editors: { acme: [{ name: "up", path: "services/../../etc" }] } }),
    ).toThrow("Config `editors.acme[0].path` must stay inside the project");
  });

  it("rejects an absolute path", () => {
    expect(() =>
      parseConfig({ ...base, editors: { acme: [{ name: "etc", path: "/etc" }] } }),
    ).toThrow("Config `editors.acme[0].path` must be relative to the project");
  });

  // `~` is expanded everywhere else in this file, and would be a home-
  // relative — that is, absolute — path here. Refused with the message that
  // names the actual rule rather than being silently expanded.
  it("rejects a home-relative path", () => {
    expect(() =>
      parseConfig({ ...base, editors: { acme: [{ name: "home", path: "~/x" }] } }),
    ).toThrow("Config `editors.acme[0].path` must be relative to the project");
  });

  it("accepts the project directory itself, written as .", () => {
    const config = parseConfig({ ...base, editors: { acme: [{ name: "all", path: "." }] } });

    expect(config.editors["acme"]).toEqual([{ name: "all", path: "." }]);
  });
});

describe("clusters", () => {
  const base = {
    agents: { "claude-main": { command: "claude-main", default: true } },
    brain: { cwd: "/tmp/brain" },
    projects: { acme: "/p/acme" },
  };

  it("parses a project's clusters in config order", () => {
    const config = parseConfig({
      ...base,
      clusters: {
        acme: [
          { name: "dev", context: "arn:aws:eks:eu-west-1:123456789012:cluster/app_dev" },
          { name: "chaos", context: "arn:aws:eks:eu-west-1:123456789012:cluster/app_staging" },
        ],
      },
    });
    expect(config.clusters["acme"]).toEqual([
      { name: "dev", context: "arn:aws:eks:eu-west-1:123456789012:cluster/app_dev" },
      { name: "chaos", context: "arn:aws:eks:eu-west-1:123456789012:cluster/app_staging" },
    ]);
  });

  it("parses a project's docker containers in config order", () => {
    const config = parseConfig({
      ...base,
      docker: {
        acme: [
          { name: "app", container: "acme-app-1" },
          { name: "mysql", container: "acme-mysql-1" },
        ],
      },
    });
    expect(config.docker["acme"]).toEqual([
      { name: "app", container: "acme-app-1" },
      { name: "mysql", container: "acme-mysql-1" },
    ]);
  });

  it("parses an absent docker section as an empty map", () => {
    expect(parseConfig(base).docker).toEqual({});
  });

  it("rejects a docker key that names no configured project", () => {
    expect(() =>
      parseConfig({ ...base, docker: { nope: [{ name: "a", container: "c" }] } }),
    ).toThrow(/names no configured project/);
  });

  it("rejects a docker entry with an empty name", () => {
    expect(() =>
      parseConfig({ ...base, docker: { acme: [{ name: "", container: "c" }] } }),
    ).toThrow(/name/);
  });

  it("rejects a docker entry with an empty container", () => {
    expect(() =>
      parseConfig({ ...base, docker: { acme: [{ name: "a", container: "" }] } }),
    ).toThrow(/container/);
  });

  it("rejects two docker entries with the same name in one project", () => {
    expect(() =>
      parseConfig({
        ...base,
        docker: {
          acme: [
            { name: "app", container: "one" },
            { name: "app", container: "two" },
          ],
        },
      }),
    ).toThrow(/duplicates an earlier container/);
  });

  it("parses a project's chat entries in config order", () => {
    const config = parseConfig({
      ...base,
      chat: {
        acme: [
          { name: "Acme", driver: "slack", account: "acme" },
          { name: "Vendors", driver: "teams" },
        ],
      },
    });
    expect(config.chat["acme"]).toEqual([
      { name: "Acme", driver: "slack", account: "acme" },
      { name: "Vendors", driver: "teams" },
    ]);
  });

  it("parses an absent chat section as an empty map", () => {
    expect(parseConfig(base).chat).toEqual({});
  });

  it("rejects a chat key that names no configured project", () => {
    expect(() =>
      parseConfig({ ...base, chat: { nope: [{ name: "a", driver: "slack" }] } }),
    ).toThrow(/names no configured project/);
  });

  it("rejects a chat entry with an empty name", () => {
    expect(() => parseConfig({ ...base, chat: { acme: [{ name: "", driver: "slack" }] } })).toThrow(
      /name/,
    );
  });

  it("rejects a chat entry whose driver is not one this build knows", () => {
    expect(() =>
      parseConfig({ ...base, chat: { acme: [{ name: "a", driver: "discord" }] } }),
    ).toThrow(/driver/);
  });

  // An empty account is not the same as an absent one: absent means "the
  // provider's own picker", while "" would build https://.slack.com/.
  it("rejects a chat entry with an empty account rather than treating it as absent", () => {
    expect(() =>
      parseConfig({
        ...base,
        chat: { acme: [{ name: "a", driver: "slack", account: "" }] },
      }),
    ).toThrow(/account/);
  });

  it("rejects two chat entries with the same name in one project", () => {
    expect(() =>
      parseConfig({
        ...base,
        chat: {
          acme: [
            { name: "Chat", driver: "slack" },
            { name: "Chat", driver: "teams" },
          ],
        },
      }),
    ).toThrow(/duplicates an earlier chat/);
  });

  it("defaults to no clusters when the section is absent", () => {
    expect(parseConfig(base).clusters).toEqual({});
  });

  it("refuses a project it does not know", () => {
    expect(() =>
      parseConfig({ ...base, clusters: { nope: [{ name: "d", context: "c" }] } }),
    ).toThrow(/names no configured project/);
  });

  it("refuses an empty name", () => {
    expect(() =>
      parseConfig({ ...base, clusters: { acme: [{ name: "", context: "c" }] } }),
    ).toThrow(/`clusters.acme\[0\].name` must be a non-empty string/);
  });

  it("refuses an empty context", () => {
    expect(() =>
      parseConfig({ ...base, clusters: { acme: [{ name: "d", context: "" }] } }),
    ).toThrow(/`clusters.acme\[0\].context` must be a non-empty string/);
  });

  it("refuses two clusters of one project sharing a name", () => {
    expect(() =>
      parseConfig({
        ...base,
        clusters: {
          acme: [
            { name: "dev", context: "a" },
            { name: "dev", context: "b" },
          ],
        },
      }),
    ).toThrow(/duplicates an earlier cluster/);
  });

  it("takes headlamp.binary when given, and leaves the default to the caller when not", () => {
    expect(parseConfig({ ...base, headlamp: { binary: "/opt/hl" } }).headlamp.binary).toBe(
      "/opt/hl",
    );
    // Undefined, not a per-OS path: resolving one here would mean reading
    // process.platform during config parsing, and this assertion would then
    // hold only on the OS it happened to run on. main.ts fills it in with
    // defaultHeadlampBinary, which headlamp.test.ts covers for all three.
    expect(parseConfig(base).headlamp.binary).toBeUndefined();
  });

  it("expands a tilde in headlamp.binary", () => {
    expect(parseConfig({ ...base, headlamp: { binary: "~/hl" } }).headlamp.binary).toBe(
      join(homedir(), "hl"),
    );
  });
});

describe("terminal completion", () => {
  const base = {
    agents: { "claude-main": { command: "claude-main", default: true } },
    brain: { cwd: "/tmp/brain" },
    projects: { acme: "/p/acme" },
  };

  // On by default: every jarvis.yaml written before this feature existed
  // gets it, and a user who wants their terminal exactly as zsh gives it
  // has one line to write.
  it("defaults completion on, reading the user's own zsh history", () => {
    const { completion } = parseConfig(base).terminal;

    expect(completion.enabled).toBe(true);
    expect(completion.historyPath).toBe(join(homedir(), ".zsh_history"));
    expect(completion.commandLogPath).toBe(join(homedir(), ".config/jarvis/terminal-commands.log"));
  });

  it("accepts terminal.completion.enabled: false", () => {
    const raw = { ...base, terminal: { completion: { enabled: false } } };

    expect(parseConfig(raw).terminal.completion.enabled).toBe(false);
  });

  it("takes a configured history path, expanding a leading tilde", () => {
    const raw = { ...base, terminal: { completion: { historyPath: "~/.histfile" } } };

    expect(parseConfig(raw).terminal.completion.historyPath).toBe(join(homedir(), ".histfile"));
  });

  it("takes a configured command-log path", () => {
    const raw = { ...base, terminal: { completion: { commandLogPath: "/tmp/cmd.log" } } };

    expect(parseConfig(raw).terminal.completion.commandLogPath).toBe("/tmp/cmd.log");
  });

  it("keeps the defaults for the fields a partial section leaves out", () => {
    const raw = { ...base, terminal: { completion: { enabled: false } } };

    expect(parseConfig(raw).terminal.completion.historyPath).toBe(join(homedir(), ".zsh_history"));
  });

  it("refuses a non-boolean terminal.completion.enabled", () => {
    const raw = { ...base, terminal: { completion: { enabled: "yes" } } };

    expect(() => parseConfig(raw)).toThrow(/terminal\.completion\.enabled/);
  });

  it("refuses a non-string terminal.completion.historyPath", () => {
    const raw = { ...base, terminal: { completion: { historyPath: 7 } } };

    expect(() => parseConfig(raw)).toThrow(/terminal\.completion\.historyPath/);
  });

  it("refuses a terminal section that is not an object", () => {
    expect(() => parseConfig({ ...base, terminal: "on" })).toThrow(/`terminal`/);
  });
});

describe("terminal blocks and notifications", () => {
  const base = {
    agents: { "claude-main": { command: "claude-main", default: true } },
    brain: { cwd: "/tmp/brain" },
    projects: { acme: "/p/acme" },
  };

  it("defaults blocks and the input editor on, and notifications to thirty seconds", () => {
    const config = parseConfig(base);
    expect(config.terminal.blocks).toEqual({ enabled: true, inputEditor: true });
    expect(config.terminal.notifyAfterSeconds).toBe(30);
  });

  it("takes blocks off without touching completion", () => {
    const raw = { ...base, terminal: { blocks: { enabled: false } } };

    const config = parseConfig(raw);
    expect(config.terminal.blocks.enabled).toBe(false);
    expect(config.terminal.completion.enabled).toBe(true);
  });

  it("takes completion off without touching blocks", () => {
    const raw = { ...base, terminal: { completion: { enabled: false } } };

    const config = parseConfig(raw);
    expect(config.terminal.completion.enabled).toBe(false);
    expect(config.terminal.blocks).toEqual({ enabled: true, inputEditor: true });
  });

  it("rejects a non-boolean blocks switch", () => {
    const raw = { ...base, terminal: { blocks: { enabled: "sometimes" } } };

    expect(() => parseConfig(raw)).toThrow(/terminal\.blocks\.enabled/);
  });

  it("rejects a non-boolean input editor switch", () => {
    const raw = { ...base, terminal: { blocks: { inputEditor: "sometimes" } } };

    expect(() => parseConfig(raw)).toThrow(/terminal\.blocks\.inputEditor/);
  });

  it("rejects a negative notification threshold", () => {
    const raw = { ...base, terminal: { notifyAfterSeconds: -1 } };

    expect(() => parseConfig(raw)).toThrow(/terminal\.notifyAfterSeconds/);
  });

  it("accepts 0 to disable notifications", () => {
    const raw = { ...base, terminal: { notifyAfterSeconds: 0 } };

    expect(parseConfig(raw).terminal.notifyAfterSeconds).toBe(0);
  });

  it("rejects a non-number notification threshold", () => {
    const raw = { ...base, terminal: { notifyAfterSeconds: "soon" } };

    expect(() => parseConfig(raw)).toThrow(/terminal\.notifyAfterSeconds/);
  });

  it("defaults the font size to twelve and takes one in range", () => {
    expect(parseConfig(base).terminal.fontSize).toBe(12);
    const raw = { ...base, terminal: { fontSize: 16 } };
    expect(parseConfig(raw).terminal.fontSize).toBe(16);
  });

  it("rejects a font size outside 8 to 32, or one that is not a number", () => {
    for (const fontSize of [7, 33, "big", Number.NaN, 12.5]) {
      const raw = { ...base, terminal: { fontSize } };
      expect(() => parseConfig(raw)).toThrow(/terminal\.fontSize/);
    }
  });
});

// Regression for the bug where saving Settings twice threw "Cannot read
// properties of undefined (reading 'historyPath')": parseTerminal (and its
// completion/blocks sub-parsers) used to hand back the shared DEFAULT_TERMINAL
// object — and its nested completion/blocks objects — by reference whenever
// `terminal:` (or a sub-section of it) was absent. main.ts's writeConfig
// then folds a freshly loaded config into the live one with
// mergeConfigInPlace, which deletes an object's own keys before copying the
// other's in; when both sides were the very same DEFAULT_TERMINAL object,
// that permanently emptied it for the rest of the process, so the next
// save's parseTerminalCompletion read `.historyPath` off `undefined`.
describe("config defaults survive being parsed and merged repeatedly", () => {
  const base = {
    agents: { "claude-main": { command: "claude-main", default: true } },
    brain: { cwd: "/tmp/brain" },
  };

  it("parses terminal twice into non-identical objects, all the way down", () => {
    const first = parseConfig(base).terminal;
    const second = parseConfig(base).terminal;

    expect(first).not.toBe(second);
    expect(first.completion).not.toBe(second.completion);
    expect(first.blocks).not.toBe(second.blocks);
    expect(first).toEqual(second);
  });

  it("does not corrupt DEFAULT_TERMINAL when two saves are folded together with mergeConfigInPlace", () => {
    const before = structuredClone(DEFAULT_TERMINAL);
    const first = parseConfig(base) as unknown as Record<string, unknown>;
    const second = parseConfig(base) as unknown as Record<string, unknown>;

    mergeConfigInPlace(first, second);

    expect(DEFAULT_TERMINAL).toEqual(before);
  });

  it("leaves every other DEFAULT_* section untouched by the same merge", () => {
    const beforePerformance = structuredClone(DEFAULT_PERFORMANCE);
    const beforeBrowser = structuredClone(DEFAULT_BROWSER);
    const beforePrayer = structuredClone(DEFAULT_PRAYER);
    const beforeSessions = structuredClone(DEFAULT_SESSIONS);
    const beforeRemote = structuredClone(DEFAULT_REMOTE);

    const first = parseConfig(base) as unknown as Record<string, unknown>;
    const second = parseConfig(base) as unknown as Record<string, unknown>;
    mergeConfigInPlace(first, second);

    expect(DEFAULT_PERFORMANCE).toEqual(beforePerformance);
    expect(DEFAULT_BROWSER).toEqual(beforeBrowser);
    expect(DEFAULT_PRAYER).toEqual(beforePrayer);
    expect(DEFAULT_SESSIONS).toEqual(beforeSessions);
    expect(DEFAULT_REMOTE).toEqual(beforeRemote);
  });

  it("survives a second save that writes a terminal section, without throwing", () => {
    // Save 1: no `terminal:` in either the currently-running config or the
    // freshly loaded one — both fall back to defaults.
    const current = parseConfig(base);
    const currentRecord = current as unknown as Record<string, unknown>;
    const firstSave = parseConfig(base) as unknown as Record<string, unknown>;
    mergeConfigInPlace(currentRecord, firstSave);

    // Save 2: this time the file being loaded back has a `terminal:` section
    // — this is exactly the load that used to throw.
    const secondSave = parseConfig({
      ...base,
      terminal: { completion: { historyPath: "/tmp/custom_history" } },
    }) as unknown as Record<string, unknown>;

    expect(() => mergeConfigInPlace(currentRecord, secondSave)).not.toThrow();
    expect(current.terminal.completion.historyPath).toBe("/tmp/custom_history");
  });
});

describe("workflows", () => {
  const base = {
    agents: { "claude-main": { command: "claude-main", default: true } },
    brain: { cwd: "/tmp/brain" },
    projects: { acme: "/p/acme" },
  };

  it("defaults to an empty record when the section is absent — a jarvis.yaml written before workflows existed keeps loading", () => {
    expect(parseConfig(base).workflows).toEqual({});
  });

  it("parses a project's workflow directory", () => {
    const config = parseConfig({
      ...base,
      workflows: { acme: "/p/acme/.jarvis/workflows" },
    });

    expect(config.workflows["acme"]).toBe("/p/acme/.jarvis/workflows");
  });

  it("expands a leading ~ the same way other paths in config do", () => {
    const config = parseConfig({ ...base, workflows: { acme: "~/workflows" } });

    expect(config.workflows["acme"]).toBe(join(homedir(), "workflows"));
  });

  it("rejects a key naming no configured project", () => {
    expect(() => parseConfig({ ...base, workflows: { nope: "/x" } })).toThrow(
      'Config `workflows` names no configured project: "nope"',
    );
  });

  it("rejects a non-string directory", () => {
    expect(() => parseConfig({ ...base, workflows: { acme: 7 } })).toThrow(
      "Config `workflows.acme` must be a non-empty string",
    );
  });

  it("rejects a workflows section that is not an object", () => {
    expect(() => parseConfig({ ...base, workflows: ["nope"] })).toThrow(
      "Config `workflows` must be an object",
    );
  });
});

describe("remote", () => {
  const base = { agents: { claude: { command: "claude" } }, brain: { cwd: "/tmp/brain" } };
  const defaults = {
    enabled: false,
    bindAddress: "127.0.0.1",
    port: 7717,
    sidecarProxy: false,
    tls: {},
    push: { enabled: false, includeProjectNames: false },
    web: { enabled: false },
    tailnet: { enabled: false, relay: false },
    idleDisableMinutes: 0,
  };

  // The spec's non-negotiable: a fresh jarvis.yaml has no `remote:` section,
  // and an absent section is the bridge switched off on loopback.
  it("parses an absent section to the bridge switched off, on loopback", () => {
    expect(parseConfig(base).remote).toEqual(defaults);
  });

  it("reads an empty `remote:` line (null) and an empty map as the defaults", () => {
    expect(parseConfig({ ...base, remote: null }).remote).toEqual(defaults);
    expect(parseConfig({ ...base, remote: {} }).remote).toEqual(defaults);
  });

  it("reads every key", () => {
    const remote = {
      enabled: true,
      bindAddress: "100.84.17.203",
      port: 0,
      sidecarProxy: true,
      tls: { certPath: "/certs/m.crt", keyPath: "/certs/m.key" },
      push: { enabled: true, includeProjectNames: true },
      web: { enabled: true, port: 8443 },
      tailnet: { enabled: true, relay: true },
      idleDisableMinutes: 30,
    };
    expect(parseConfig({ ...base, remote }).remote).toEqual(remote);
  });

  it("round-trips remote.push.firebase and rejects a bad field", () => {
    const firebase = {
      projectId: "jarvis-5f4f5",
      senderId: "123456789012",
      appId: "1:123456789012:android:0123456789abcdef",
      apiKey: `AIza${"A".repeat(35)}`,
      clientEmail: "jarvis@jarvis-5f4f5.iam.gserviceaccount.com",
    };
    const push = { enabled: true, includeProjectNames: false, firebase };
    expect(parseConfig({ ...base, remote: { push } }).remote.push).toEqual(push);
    expect(parseConfig(base).remote.push.firebase).toBeUndefined();
    expect(() =>
      parseConfig({ ...base, remote: { push: { firebase: { ...firebase, projectId: "x?y" } } } }),
    ).toThrow("Config `remote.push.firebase.projectId` is invalid");
  });

  it("accepts IPv6 literals and the every-interface addresses", () => {
    for (const bindAddress of ["::1", "fd7a:115c:a1e0::1", "0.0.0.0", "::"]) {
      expect(parseConfig({ ...base, remote: { bindAddress } }).remote.bindAddress).toBe(
        bindAddress,
      );
    }
  });

  it("accepts an IPv4-mapped IPv6 literal", () => {
    expect(
      parseConfig({ ...base, remote: { bindAddress: "::ffff:127.0.0.1" } }).remote.bindAddress,
    ).toBe("::ffff:127.0.0.1");
  });

  it("expands ~ in the certificate paths", () => {
    const tls = { certPath: "~/certs/m.crt", keyPath: "~/certs/m.key" };
    expect(parseConfig({ ...base, remote: { tls } }).remote.tls).toEqual({
      certPath: join(homedir(), "certs/m.crt"),
      keyPath: join(homedir(), "certs/m.key"),
    });
  });

  // The spec's own example writes both paths as `~`, YAML's null.
  it("reads the spec's `certPath: ~` and `keyPath: ~` as absent", () => {
    const raw = parse("remote:\n  enabled: false\n  tls:\n    certPath: ~\n    keyPath: ~\n");
    expect(parseConfig({ ...base, ...raw }).remote.tls).toEqual({});
  });

  // The explicit tuple type matters: inferred, `patch` widens to a union
  // that includes string, and `{ ...base, ...patch }` stops compiling.
  it.each<[Record<string, unknown>, string]>([
    [{ remote: "on" }, "Config `remote` must be an object"],
    [{ remote: ["on"] }, "Config `remote` must be an object"],
    [{ remote: { enabled: "yes" } }, "Config `remote.enabled` must be true or false"],
    [{ remote: { enabled: 1 } }, "Config `remote.enabled` must be true or false"],
    [
      { remote: { bindAddress: "localhost" } },
      "Config `remote.bindAddress` must be an IP address such as 127.0.0.1, not a hostname",
    ],
    [
      { remote: { bindAddress: "my-mac.tailnet.ts.net" } },
      "Config `remote.bindAddress` must be an IP address such as 127.0.0.1, not a hostname",
    ],
    [
      { remote: { bindAddress: 127001 } },
      "Config `remote.bindAddress` must be an IP address such as 127.0.0.1, not a hostname",
    ],
    // Whitespace, the dotted-decimal shorthand (127.1 = 127.0.0.1) and hex
    // notation are all strings `net.isIP` refuses, so they should refuse the
    // same way a hostname does — pinning the parser's strictness against a
    // future swap of `isIP` for a looser regex.
    [
      { remote: { bindAddress: " 127.0.0.1 " } },
      "Config `remote.bindAddress` must be an IP address such as 127.0.0.1, not a hostname",
    ],
    [
      { remote: { bindAddress: "127.1" } },
      "Config `remote.bindAddress` must be an IP address such as 127.0.0.1, not a hostname",
    ],
    [
      { remote: { bindAddress: "0x7f000001" } },
      "Config `remote.bindAddress` must be an IP address such as 127.0.0.1, not a hostname",
    ],
    [{ remote: { port: 70000 } }, "Config `remote.port` must be a whole number from 0 to 65535"],
    [{ remote: { port: -1 } }, "Config `remote.port` must be a whole number from 0 to 65535"],
    [{ remote: { port: 77.5 } }, "Config `remote.port` must be a whole number from 0 to 65535"],
    [{ remote: { port: "7717" } }, "Config `remote.port` must be a whole number from 0 to 65535"],
    [{ remote: { sidecarProxy: 1 } }, "Config `remote.sidecarProxy` must be true or false"],
    [{ remote: { tls: "self-signed" } }, "Config `remote.tls` must be an object"],
    [
      { remote: { tls: { certPath: "", keyPath: "/k" } } },
      "Config `remote.tls.certPath` must be a non-empty string",
    ],
    [
      { remote: { tls: { certPath: "/c" } } },
      "Config `remote.tls.certPath` and `remote.tls.keyPath` must be set together",
    ],
    [{ remote: { push: true } }, "Config `remote.push` must be an object"],
    [
      { remote: { push: { includeProjectNames: "no" } } },
      "Config `remote.push.includeProjectNames` must be true or false",
    ],
    [{ remote: { tailnet: true } }, "Config `remote.tailnet` must be an object"],
    [{ remote: { tailnet: [] } }, "Config `remote.tailnet` must be an object"],
    [
      { remote: { tailnet: { enabled: "yes" } } },
      "Config `remote.tailnet.enabled` must be true or false",
    ],
    [{ remote: { tailnet: { relay: 1 } } }, "Config `remote.tailnet.relay` must be true or false"],
    [{ remote: { web: true } }, "Config `remote.web` must be an object"],
    [{ remote: { web: [] } }, "Config `remote.web` must be an object"],
    [{ remote: { web: { enabled: "yes" } } }, "Config `remote.web.enabled` must be true or false"],
    [
      { remote: { web: { port: 0 } } },
      "Config `remote.web.port` must be a whole number from 1 to 65535",
    ],
    [
      { remote: { web: { port: 65536 } } },
      "Config `remote.web.port` must be a whole number from 1 to 65535",
    ],
    [
      { remote: { web: { port: "7718" } } },
      "Config `remote.web.port` must be a whole number from 1 to 65535",
    ],
    [
      { remote: { web: { port: 1.5 } } },
      "Config `remote.web.port` must be a whole number from 1 to 65535",
    ],
    [
      { remote: { port: 7717, web: { enabled: true, port: 7717 } } },
      "Config `remote.web.port` must differ from `remote.port`",
    ],
    [
      { remote: { port: 65535, web: { enabled: true } } },
      "Config `remote.web.port` must be set when `remote.port` is 0 or 65535",
    ],
    [
      { remote: { port: 0, web: { enabled: true } } },
      "Config `remote.web.port` must be set when `remote.port` is 0 or 65535",
    ],
    [
      { remote: { idleDisableMinutes: -5 } },
      "Config `remote.idleDisableMinutes` must be a whole number of minutes from 0 to 10080",
    ],
    [
      { remote: { idleDisableMinutes: 1.5 } },
      "Config `remote.idleDisableMinutes` must be a whole number of minutes from 0 to 10080",
    ],
    [
      { remote: { idleDisableMinutes: 10081 } },
      "Config `remote.idleDisableMinutes` must be a whole number of minutes from 0 to 10080",
    ],
  ])("rejects %j", (patch, message) => {
    expect(() => parseConfig({ ...base, ...patch })).toThrow(message);
  });

  describe("web (Phase 1)", () => {
    const web = (remote: Record<string, unknown>) => parseConfig({ ...base, remote }).remote.web;

    it("is off with no port when absent, null or empty", () => {
      expect(web({})).toEqual({ enabled: false });
      expect(web({ web: null })).toEqual({ enabled: false });
      expect(web({ web: {} })).toEqual({ enabled: false });
    });

    // Final review D4: YAML's `port: ~` and a bare `port:` are both null,
    // and mean "use the default" the way `tls.certPath: ~` does.
    it("a null port (YAML ~ or empty) is absent: the default port", () => {
      for (const text of ["port: ~", "port:"]) {
        const remote = parse(`port: 9000\nweb:\n  enabled: true\n  ${text}\n`) as Record<
          string,
          unknown
        >;
        expect(web(remote)).toEqual({ enabled: true });
        expect(effectiveWebPort(parseConfig({ ...base, remote }).remote)).toBe(9001);
      }
    });

    it("keeps an explicit port and the flag as written", () => {
      expect(web({ web: { enabled: true, port: 443 } })).toEqual({ enabled: true, port: 443 });
    });

    it("effective port is the bridge port + 1 unless one is set", () => {
      expect(effectiveWebPort(parseConfig({ ...base, remote: { port: 9000 } }).remote)).toBe(9001);
      expect(
        effectiveWebPort(parseConfig({ ...base, remote: { web: { port: 8443 } } }).remote),
      ).toBe(8443);
    });

    it("a disabled web section never refuses the file over its derived port", () => {
      expect(web({ port: 65535, web: { enabled: false } })).toEqual({ enabled: false });
      expect(web({ port: 7717, web: { enabled: false, port: 7717 } })).toEqual({
        enabled: false,
        port: 7717,
      });
    });

    it("bridge port 0 with an explicit web port is fine", () => {
      expect(web({ port: 0, web: { enabled: true, port: 8443 } })).toEqual({
        enabled: true,
        port: 8443,
      });
    });
  });

  describe("tailnet", () => {
    const tailnet = (remote: Record<string, unknown>) =>
      parseConfig({ ...base, remote }).remote.tailnet;

    it("is off when absent, null or empty", () => {
      const off = { enabled: false, relay: false };
      expect(parseConfig(base).remote.tailnet).toEqual(off);
      expect(tailnet({})).toEqual(off);
      expect(tailnet({ tailnet: null })).toEqual(off);
      expect(tailnet({ tailnet: {} })).toEqual(off);
    });

    it("defaults each flag on its own", () => {
      expect(tailnet({ tailnet: { enabled: true } })).toEqual({ enabled: true, relay: false });
      expect(tailnet({ tailnet: { relay: true } })).toEqual({ enabled: false, relay: true });
    });

    it("never hands out DEFAULT_REMOTE's own object", () => {
      expect(parseConfig(base).remote.tailnet).not.toBe(DEFAULT_REMOTE.tailnet);
      expect(tailnet({})).not.toBe(DEFAULT_REMOTE.tailnet);
    });

    describe("bindBeforeEnable", () => {
      const recorded = (bindBeforeEnable: unknown) =>
        tailnet({ tailnet: { enabled: true, bindBeforeEnable } }).bindBeforeEnable;

      it.each(["192.168.1.5", "100.84.17.203", "127.0.0.1", "0.0.0.0", "::1"])(
        "reads %s",
        (bind) => {
          expect(recorded(bind)).toBe(bind);
        },
      );

      it.each([
        ["absent", undefined],
        ["null", null],
        ["a number", 7717],
        ["an object", { address: "127.0.0.1" }],
        ["a hostname", "machine.local"],
        ["empty", ""],
        ["shell text", "127.0.0.1; rm -rf /"],
      ])("%s parses as absent, and never throws", (_name, value) => {
        expect(recorded(value)).toBeUndefined();
        expect(tailnet({ tailnet: { enabled: true, bindBeforeEnable: value } })).not.toHaveProperty(
          "bindBeforeEnable",
        );
      });
    });

    describe("replacedForwards", () => {
      const recorded = (replacedForwards: unknown) =>
        tailnet({ tailnet: { enabled: true, relay: true, replacedForwards } }).replacedForwards;

      it("reads each form an enable records", () => {
        const record = {
          "7717": { target: "127.0.0.1:7717" },
          "7718": { target: "localhost:9000", proxyProtocol: 1, terminateTls: true },
          "7719": { target: "[::1]:7719" },
        };
        expect(recorded(record)).toEqual(record);
      });

      it.each([
        ["absent", undefined],
        ["null", null],
        ["a string", "7717"],
        ["a number", 7717],
        ["an array", [{ target: "127.0.0.1:7717" }]],
        ["empty", {}],
      ])("%s parses as absent", (_name, value) => {
        expect(recorded(value)).toBeUndefined();
        expect(tailnet({ tailnet: { enabled: true, replacedForwards: value } })).not.toHaveProperty(
          "replacedForwards",
        );
      });

      it.each([
        ["a port that is no number", { abc: { target: "127.0.0.1:1" } }],
        ["port 0", { "0": { target: "127.0.0.1:1" } }],
        ["a port too high", { "65536": { target: "127.0.0.1:1" } }],
        ["a null entry", { "7717": null }],
        ["a string entry", { "7717": "127.0.0.1:7717" }],
        ["no target", { "7717": {} }],
        ["a target of the wrong type", { "7717": { target: 7717 } }],
        ["a target with no port", { "7717": { target: "127.0.0.1" } }],
        ["a target with a space", { "7717": { target: "a b:1" } }],
        ["a target with a semicolon", { "7717": { target: "a;rm:1" } }],
        ["a target with a substitution", { "7717": { target: "$(id):1" } }],
        ["a target with a backtick", { "7717": { target: "`id`:1" } }],
        ["a target with a pipe", { "7717": { target: "a|b:1" } }],
        ["a target with a scheme", { "7717": { target: "tcp://a:1" } }],
        ["a target with an option's dash", { "7717": { target: "--help:1" } }],
        ["a host with an underscore", { "7717": { target: "a_b:1" } }],
        ["an IPv4 that is no address", { "7717": { target: "999.1.1.1:1" } }],
        ["an IPv6 with no brackets", { "7717": { target: "::1:7717" } }],
        ["brackets round a non-address", { "7717": { target: "[localhost]:1" } }],
        ["brackets with a shell zone", { "7717": { target: "[fe80::1%a;b]:1" } }],
        ["target port 0", { "7717": { target: "a:0" } }],
        ["target port 65536", { "7717": { target: "a:65536" } }],
        ["a PROXY version in words", { "7717": { target: "a:1", proxyProtocol: "1" } }],
        ["a PROXY version of zero", { "7717": { target: "a:1", proxyProtocol: 0 } }],
        ["a fractional PROXY version", { "7717": { target: "a:1", proxyProtocol: 1.5 } }],
        ["a TLS flag in words", { "7717": { target: "a:1", terminateTls: "yes" } }],
      ])("%s parses as absent, and never throws", (_name, value) => {
        expect(recorded(value)).toBeUndefined();
      });

      it.each([
        "127.0.0.1:7717",
        "localhost:1",
        "machine.tailnet.ts.net:65535",
        "my-host:80",
        "[::1]:7719",
        "[fd7a:115c:a1e0::1]:443",
      ])("keeps the target %s", (target) => {
        expect(recorded({ "7717": { target } })).toEqual({ "7717": { target } });
      });

      it("a malformed entry does not take a good one with it", () => {
        expect(recorded({ "7717": { target: "127.0.0.1:7717" }, "7718": { target: 1 } })).toEqual({
          "7717": { target: "127.0.0.1:7717" },
        });
      });
    });
  });

  it("accepts idleDisableMinutes at its floor (0) and its ceiling (10080)", () => {
    expect(
      parseConfig({ ...base, remote: { idleDisableMinutes: 0 } }).remote.idleDisableMinutes,
    ).toBe(0);
    expect(
      parseConfig({ ...base, remote: { idleDisableMinutes: 10080 } }).remote.idleDisableMinutes,
    ).toBe(10080);
  });
});

// Task 23: `daemon.enabled`, parsed in the style of remote.push.
describe("daemon", () => {
  const base = { agents: { claude: { command: "claude" } }, brain: { cwd: "/tmp/brain" } };

  it("parses an absent, empty or null section to off", () => {
    expect(parseConfig(base).daemon).toEqual({ enabled: false });
    expect(parseConfig({ ...base, daemon: null }).daemon).toEqual({ enabled: false });
    expect(parseConfig({ ...base, daemon: {} }).daemon).toEqual({ enabled: false });
    expect(DEFAULT_DAEMON).toEqual({ enabled: false });
  });

  it("reads enabled true and false", () => {
    expect(parseConfig({ ...base, daemon: { enabled: true } }).daemon).toEqual({ enabled: true });
    expect(parseDaemon({ enabled: false })).toEqual({ enabled: false });
  });

  it.each([
    [true, "Config `daemon` must be an object"],
    [[], "Config `daemon` must be an object"],
    ["on", "Config `daemon` must be an object"],
    [{ enabled: "yes" }, "Config `daemon.enabled` must be true or false"],
    [{ enabled: 1 }, "Config `daemon.enabled` must be true or false"],
  ])("refuses %j", (daemon, message) => {
    expect(() => parseConfig({ ...base, daemon })).toThrow(message);
  });

  it("returns a fresh object, never the shared default", () => {
    expect(parseDaemon(undefined)).not.toBe(DEFAULT_DAEMON);
  });
});

describe("parseConfig collab", () => {
  it("keeps valid test endpoints and ignores invalid ones", () => {
    const ok = parseConfig({
      ...valid,
      collab: {
        githubClientId: "cid",
        githubApiBase: "http://127.0.0.1:1234",
        githubLoginBase: "https://example.test/login",
      },
    });
    expect(ok.collab).toEqual({
      githubClientId: "cid",
      githubApiBase: "http://127.0.0.1:1234",
      githubLoginBase: "https://example.test/login",
    });
    const bad = parseConfig({
      ...valid,
      collab: { githubClientId: "cid", githubApiBase: "ftp://x", githubLoginBase: "nope" },
    });
    expect(bad.collab).toEqual({ githubClientId: "cid" });
  });

  it("parses allowGuardInDefaultClaudeDir only when exactly true", () => {
    expect(
      parseConfig({ ...valid, collab: { allowGuardInDefaultClaudeDir: true } }).collab,
    ).toEqual({ allowGuardInDefaultClaudeDir: true });
    expect(
      parseConfig({ ...valid, collab: { allowGuardInDefaultClaudeDir: "yes" } }).collab,
    ).toBeUndefined();
  });

  it("keeps collab.giphyKey alone in the section, and drops a key that is not one", () => {
    expect(parseConfig({ ...valid, collab: { giphyKey: " Ab12_x " } }).collab).toEqual({
      giphyKey: "Ab12_x",
    });
    for (const giphyKey of ["", "has space", "<script>", 42, "x".repeat(129)]) {
      expect(parseConfig({ ...valid, collab: { giphyKey } }).collab).toBeUndefined();
    }
  });

  it("keeps collab.messagePreviews only when it is false", () => {
    expect(parseConfig({ ...valid, collab: { messagePreviews: false } }).collab).toEqual({
      messagePreviews: false,
    });
    expect(parseConfig({ ...valid, collab: { messagePreviews: true } }).collab).toBeUndefined();
  });

  it("collab.autoAcceptImages: absent means on; false round-trips", () => {
    expect(parseConfig({ ...valid }).collab?.autoAcceptImages).toBeUndefined();
    expect(parseConfig({ ...valid, collab: { autoAcceptImages: true } }).collab).toBeUndefined();
    expect(parseConfig({ ...valid, collab: { autoAcceptImages: false } }).collab).toEqual({
      autoAcceptImages: false,
    });
  });

  it("keeps collab.soundVolume only when it is a whole 0..100 other than 80", () => {
    expect(parseConfig({ ...valid, collab: { soundVolume: 30 } }).collab).toEqual({
      soundVolume: 30,
    });
    expect(parseConfig({ ...valid, collab: { soundVolume: 0 } }).collab).toEqual({
      soundVolume: 0,
    });
    for (const soundVolume of [80, 101, -1, 3.5, "30"]) {
      expect(parseConfig({ ...valid, collab: { soundVolume } }).collab).toBeUndefined();
    }
  });

  it("keeps collab.timeFormat only when it is 12h or 24h", () => {
    expect(parseConfig({ ...valid, collab: { timeFormat: "12h" } }).collab).toEqual({
      timeFormat: "12h",
    });
    expect(parseConfig({ ...valid, collab: { timeFormat: "24h" } }).collab).toEqual({
      timeFormat: "24h",
    });
    for (const timeFormat of ["auto", "13h", 12]) {
      expect(parseConfig({ ...valid, collab: { timeFormat } }).collab).toBeUndefined();
    }
  });

  it("normalizes rendezvousUrl: http(s) becomes ws(s), other text is kept to be reported", () => {
    const cfg = (rendezvousUrl: unknown) =>
      parseConfig({ ...valid, collab: { githubClientId: "cid", rendezvousUrl } }).collab;
    expect(cfg("ws://127.0.0.1:9/v1/mailbox")).toEqual({
      githubClientId: "cid",
      rendezvousUrl: "ws://127.0.0.1:9/v1/mailbox",
    });
    expect(cfg("https://rdv.example.com")?.rendezvousUrl).toBe("wss://rdv.example.com/v1/mailbox");
    expect(cfg("http://localhost:8787")?.rendezvousUrl).toBe("ws://localhost:8787/v1/mailbox");
    // Not a relay URL: kept as written, so the status can say so (never silently dropped).
    expect(cfg("ftp://x")).toEqual({ githubClientId: "cid", rendezvousUrl: "ftp://x" });
    expect(cfg(" not a url ")?.rendezvousUrl).toBe("not a url");
    expect(cfg(42)).toEqual({ githubClientId: "cid" });
    expect(cfg("  ")).toEqual({ githubClientId: "cid" });
  });

  it("parses the connection method, the Cloudflare relay URL and the Tailscale port", () => {
    const cfg = (collab: Record<string, unknown>) => parseConfig({ ...valid, collab }).collab;
    expect(
      cfg({
        githubClientId: "cid",
        network: "cloudflare",
        relayUrl: "https://jarvis-relay.me.workers.dev",
        tailscalePort: 9000,
      }),
    ).toEqual({
      githubClientId: "cid",
      network: "cloudflare",
      relayUrl: "wss://jarvis-relay.me.workers.dev/v1/mailbox",
      tailscalePort: 9000,
    });
    expect(cfg({ network: "tailscale" })).toEqual({ network: "tailscale" });
    expect(cfg({ network: "custom", rendezvousUrl: "wss://r.example.com/v1/mailbox" })).toEqual({
      network: "custom",
      rendezvousUrl: "wss://r.example.com/v1/mailbox",
    });
    // The port is not defaulted into the file's section (8787 is applied where it is used).
    expect(cfg({ network: "tailscale" })?.tailscalePort).toBeUndefined();
    expect(cfg({ network: null })).toBeUndefined();
    expect(cfg({ network: "Tailscale" })).toEqual({ network: "tailscale" });
  });

  it("never fails on a bad connection method or port: kept for the status to report", () => {
    const cfg = (collab: Record<string, unknown>) => parseConfig({ ...valid, collab }).collab;
    expect(cfg({ network: "wifi" })).toEqual({ network: "wifi" });
    expect(cfg({ network: 5 })).toEqual({ network: "5" });
    expect(cfg({ network: "tailscale", tailscalePort: 70000 })).toEqual({
      network: "tailscale",
      tailscalePort: 70000,
    });
    expect(cfg({ network: "tailscale", tailscalePort: "8787" })).toEqual({ network: "tailscale" });
  });
});

// Reviews (spec §5 config): every key optional, defaults from core.
describe("reviews", () => {
  const base = { agents: { claude: { command: "claude" } }, brain: { cwd: "/tmp/brain" } };

  it("parses a missing, null or empty section to the defaults", () => {
    expect(parseConfig(base).reviews).toEqual(DEFAULT_REVIEWS_CONFIG);
    expect(parseConfig({ ...base, reviews: null }).reviews).toEqual(DEFAULT_REVIEWS_CONFIG);
    expect(parseConfig({ ...base, reviews: {} }).reviews).toEqual(DEFAULT_REVIEWS_CONFIG);
  });

  it("returns a fresh object, never the shared default", () => {
    const parsed = parseReviews(undefined);
    expect(parsed).not.toBe(DEFAULT_REVIEWS_CONFIG);
    expect(parsed.notify).not.toBe(DEFAULT_REVIEWS_CONFIG.notify);
    expect(parsed.repos).not.toBe(DEFAULT_REVIEWS_CONFIG.repos);
  });

  it("quietHours parses HH:MM pairs and rejects equal or malformed ones", () => {
    expect(parseReviews({ quietHours: { from: "22:00", to: "08:00" } }).quietHours).toEqual({
      from: "22:00",
      to: "08:00",
    });
    expect(parseReviews({}).quietHours).toBeNull();
    const msg =
      'Config `reviews.quietHours` must be { from: "HH:MM", to: "HH:MM" } with different times';
    expect(() => parseReviews({ quietHours: { from: "8:00", to: "09:00" } })).toThrow(msg);
    expect(() => parseReviews({ quietHours: { from: "09:00", to: "09:00" } })).toThrow(msg);
  });

  it("reads the four new notify switches", () => {
    expect(parseReviews({ notify: { ciFailed: false, stale: false } }).notify).toEqual({
      ...DEFAULT_REVIEWS_CONFIG.notify,
      ciFailed: false,
      stale: false,
    });
  });

  it("reads every key and keeps defaults for the rest", () => {
    const parsed = parseReviews({
      intervalSeconds: 15,
      repos: { "acme/app": true, "acme/old": false },
      authors: ["alice"],
      requireText: "@jarvis",
      notify: { queued: false },
    });
    expect(parsed).toEqual({
      ...DEFAULT_REVIEWS_CONFIG,
      intervalSeconds: 15,
      repos: { "acme/app": true, "acme/old": false },
      authors: ["alice"],
      requireText: "@jarvis",
      notify: { ...DEFAULT_REVIEWS_CONFIG.notify, queued: false },
    });
  });

  it.each([
    ["on", "Config `reviews` must be an object"],
    [{ enabled: "yes" }, "Config `reviews.enabled` must be true or false"],
    [
      { intervalSeconds: 14 },
      "Config `reviews.intervalSeconds` must be a whole number from 15 to 86400",
    ],
    [
      { intervalSeconds: 30.5 },
      "Config `reviews.intervalSeconds` must be a whole number from 15 to 86400",
    ],
    [{ batchSeconds: -1 }, "Config `reviews.batchSeconds` must be a whole number from 0 to 3600"],
    [{ repos: ["acme/app"] }, "Config `reviews.repos` must be an object"],
    [{ repos: { "acme/app": "yes" } }, "Config `reviews.repos.acme/app` must be true or false"],
    [{ repos: { "not a repo": true } }, "Config `reviews.repos` keys must look like owner/name"],
    [{ authors: "alice" }, "Config `reviews.authors` must be an array of strings"],
    [{ requireText: 3 }, "Config `reviews.requireText` must be a string"],
    [{ notify: { comment: 1 } }, "Config `reviews.notify.comment` must be true or false"],
    [{ trust: "x" }, 'Config `reviews.trust` must be "collaborators" or "anyone"'],
  ])("refuses %j", (reviews, message) => {
    expect(() => parseConfig({ ...base, reviews })).toThrow(message);
  });

  it("trust defaults to collaborators and accepts anyone", () => {
    expect(parseConfig({ ...base, reviews: {} }).reviews?.trust).toBe("collaborators");
    expect(parseConfig({ ...base, reviews: { trust: "anyone" } }).reviews?.trust).toBe("anyone");
  });
});

// Keep awake (Task 18): off by default; idleSeconds clamped, never refused
// for being out of range; a wrong type is refused like every other section.
describe("awake", () => {
  const base = { agents: { claude: { command: "claude" } }, brain: { cwd: "/tmp/brain" } };

  it("parses a missing, null or empty section to the defaults", () => {
    expect(DEFAULT_AWAKE).toEqual({ mode: "off", simulateInput: false, idleSeconds: 240 });
    expect(parseConfig(base).awake).toEqual(DEFAULT_AWAKE);
    expect(parseConfig({ ...base, awake: null }).awake).toEqual(DEFAULT_AWAKE);
    expect(parseConfig({ ...base, awake: {} }).awake).toEqual(DEFAULT_AWAKE);
  });

  it("returns a fresh object, never the shared default", () => {
    expect(parseAwake(undefined)).not.toBe(DEFAULT_AWAKE);
  });

  it("reads every key", () => {
    expect(parseAwake({ mode: "agents", simulateInput: true, idleSeconds: 300 })).toEqual({
      mode: "agents",
      simulateInput: true,
      idleSeconds: 300,
    });
    expect(parseAwake({ mode: "on" })).toEqual({ ...DEFAULT_AWAKE, mode: "on" });
  });

  it.each([
    [10, 60],
    [59.4, 60],
    [99_999, 3600],
    [120.6, 121],
  ])("clamps idleSeconds %d to %d", (idleSeconds, expected) => {
    expect(parseAwake({ idleSeconds }).idleSeconds).toBe(expected);
  });

  it.each([
    ["yes", "Config `awake` must be an object"],
    [[], "Config `awake` must be an object"],
    [{ mode: "always" }, "Config `awake.mode` must be off, on or agents"],
    [{ simulateInput: "yes" }, "Config `awake.simulateInput` must be true or false"],
    [{ idleSeconds: "240" }, "Config `awake.idleSeconds` must be a number"],
    [{ idleSeconds: Number.NaN }, "Config `awake.idleSeconds` must be a number"],
  ])("refuses %j", (awake, message) => {
    expect(() => parseConfig({ ...base, awake })).toThrow(message);
  });
});

describe("the GitHub app sign-in uses", () => {
  it("is built in, and jarvis.yaml's own collab.githubClientId overrides it", () => {
    expect(DEFAULT_GITHUB_CLIENT_ID).toBe("Ov23liFmPSuKZKRTes6P");
    expect(collabGithubClientId(undefined)).toBe("Ov23liFmPSuKZKRTes6P");
    expect(collabGithubClientId({ network: "custom" })).toBe("Ov23liFmPSuKZKRTes6P");
    expect(collabGithubClientId({ githubClientId: "Iv1.own" })).toBe("Iv1.own");
  });

  it("a build without a built-in app falls back to the file alone", () => {
    expect(collabGithubClientId(undefined, { builtIn: undefined })).toBeUndefined();
    expect(collabGithubClientId({ githubClientId: "Iv1.own" }, { builtIn: undefined })).toBe(
      "Iv1.own",
    );
  });
});

// The `access:` section: what a phone may keep of each project, and whether its
// jobs may go to a runner. Missing means live only, runner off.
describe("access", () => {
  const base = {
    agents: { claude: { command: "claude" } },
    brain: { cwd: "/tmp/brain" },
    projects: { acme: "/p/acme", constructor: "/p/c" },
  };

  it("parses a missing or empty section to no entries", () => {
    for (const access of [undefined, null, {}]) {
      const config = parseConfig({ ...base, access });
      expect(Object.keys(config.access ?? {})).toEqual([]);
      expect(projectAccess(config, "acme")).toEqual(DEFAULT_PROJECT_ACCESS);
    }
  });

  it("reads each entry and fills what it leaves out", () => {
    const config = parseConfig({
      ...base,
      access: { acme: { phone: "edit" }, constructor: { runner: "jobs" } },
    });
    expect(projectAccess(config, "acme")).toEqual({ phone: "edit", runner: "off" });
    expect(projectAccess(config, "constructor")).toEqual({ phone: "live", runner: "jobs" });
  });

  it("never answers from the prototype, on a parsed or a plain object", () => {
    expect(projectAccess(parseConfig(base), "constructor")).toEqual(DEFAULT_PROJECT_ACCESS);
    expect(projectAccess({ access: {} }, "constructor")).toEqual(DEFAULT_PROJECT_ACCESS);
    expect(projectAccess({}, "toString")).toEqual(DEFAULT_PROJECT_ACCESS);
  });

  it.each([
    [[], "Config `access` must be an object"],
    ["all", "Config `access` must be an object"],
    [{ nope: { phone: "read" } }, 'Config `access` names no configured project: "nope"'],
    [{ toString: {} }, 'Config `access` names no configured project: "toString"'],
    [{ acme: "full" }, "Config `access.acme` must be an object"],
    [{ acme: { phone: "all" } }, "Config `access.acme.phone` must be live, read, edit or full"],
    [{ acme: { runner: true } }, "Config `access.acme.runner` must be off or jobs"],
    [{ acme: { phnoe: "full" } }, "Config `access.acme.phnoe` is not a known setting"],
  ])("refuses %j", (access, message) => {
    expect(() => parseConfig({ ...base, access })).toThrow(message);
  });
});
