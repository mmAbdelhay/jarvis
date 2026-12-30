import { mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import { describe, expect, it } from "vitest";
import { DEFAULT_REVIEWS_CONFIG } from "@jarvis/core";
import { parseConfig, type JarvisConfig } from "./config.js";
import { toRawConfig, validateDraft, writeSettingsFile } from "./settings-io.js";

async function tempDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), "jarvis-settings-"));
}

const draft: JarvisConfig = {
  registry: {
    agents: { "claude-main": { command: "claude-main", model: "opus", default: true } },
    routing: [{ match: { project: "acme" }, agent: "claude-main" }],
  },
  projects: { acme: "/Users/x/projects/acme" },
  databases: {},
  editors: {},
  clusters: {},
  docker: {},
  chat: {},
  workflows: {},
  headlamp: { binary: "/some/path" },
  prayer: { enabled: true, location: { latitude: 31.2, longitude: 29.9, name: "Alexandria" } },
  terminal: {
    completion: { enabled: true, historyPath: "/h", commandLogPath: "/l" },
    blocks: { enabled: true, inputEditor: true },
    notifyAfterSeconds: 30,
    fontSize: 12,
  },
  voice: {
    engine: "say" as const,
    piperBinary: "/opt/piper",
    piperModel: "/voices/alan.onnx",
    piperArabicModel: "/voices/ar.onnx",
    englishVoice: "Daniel",
    speakGreeting: true,
    arabicVoice: "Majed",
    greeting: { en: "Good {timeOfDay} sir, how can I help you today?", ar: "{timeOfDay} يا سيدي" },
  },
  brain: { systemPrompt: "You are Jarvis.", cwd: "/Users/x/.config/jarvis/brain" },
  whisper: { binaryPath: "/opt/whisper/bin/whisper-cli", modelPath: "/opt/whisper/model.bin" },
  performance: {
    suspendTabsAfterMinutes: 15,
    stopSidecarsAfterMinutes: 10,
    terminalScrollback: 5000,
  },
  browser: { allowPopups: true, openTerminalLinksInternally: true },
  workspace: { layout: "horizontal", treeScale: 100 },
  sessions: { importWindowDays: 30 },
  remote: {
    enabled: false,
    bindAddress: "127.0.0.1",
    port: 7717,
    sidecarProxy: false,
    tls: {},
    push: { enabled: false, includeProjectNames: false },
    web: { enabled: false },
    tailnet: { enabled: false, relay: false },
    idleDisableMinutes: 0,
  },
  daemon: { enabled: false },
  sessionsDbPath: "/Users/x/.config/jarvis/sessions.db",
};

/**
 * Every section that is *not* the default, so that every "written only when
 * there is something to write" rule in toRawConfig actually fires. A draft
 * sitting on the defaults would let a missing section pass unnoticed —
 * which is exactly how `terminal:`, `workflows:` and `sessions:` came to be
 * dropped on save without anyone seeing it.
 */
const fullDraft: JarvisConfig = {
  ...draft,
  contexts: {
    version: 1,
    organizations: [
      {
        id: "org",
        name: "Example",
        projects: [
          { name: "Acme", environments: [{ key: "acme", name: "Staging", production: false }] },
        ],
      },
    ],
  },
  databases: { acme: [{ id: "db1", engine: "mysql" }] },
  editors: { acme: [{ name: "web", path: "packages/web" }] },
  clusters: { acme: [{ name: "dev", context: "ctx-a" }] },
  docker: { acme: [{ name: "api", container: "api-1" }] },
  chat: { acme: [{ name: "Team", driver: "slack" as const }] },
  secrets: {
    projects: {},
    signins: { github: ["me"], npm: true, composer: false, env: [] },
  },
  access: { acme: { phone: "read", runner: "jobs" } },
  workflows: { acme: "/Users/x/projects/acme/.jarvis/workflows" },
  terminal: {
    completion: { enabled: false, historyPath: "/h", commandLogPath: "/l" },
    blocks: { enabled: false, inputEditor: false },
    notifyAfterSeconds: 90,
    fontSize: 15,
  },
  performance: {
    suspendTabsAfterMinutes: 0,
    stopSidecarsAfterMinutes: 45,
    terminalScrollback: 20000,
  },
  browser: { allowPopups: false, openTerminalLinksInternally: false },
  workspace: { layout: "vertical", treeScale: 150 },
  sessions: { importWindowDays: 90 },
  remote: {
    enabled: true,
    bindAddress: "100.84.17.203",
    port: 0,
    sidecarProxy: true,
    tls: { certPath: "/certs/m.crt", keyPath: "/certs/m.key" },
    push: { enabled: true, includeProjectNames: true },
    web: { enabled: false },
    tailnet: { enabled: true, relay: true },
    idleDisableMinutes: 30,
  },
  daemon: { enabled: true },
  collab: { githubClientId: "Iv1.test", rendezvousUrl: "wss://rdv.example.com/v1/mailbox" },
  reviews: {
    enabled: true,
    intervalSeconds: 120,
    repos: { "acme/app": true },
    authors: ["alice"],
    requireText: "",
    ignoreBots: false,
    autoLink: true,
    batchSeconds: 10,
    trust: "anyone",
    notify: {
      comment: true,
      queued: false,
      requested: true,
      ciFailed: true,
      approved: false,
      conflicts: true,
      stale: true,
    },
    quietHours: { from: "22:00", to: "08:00" },
  },
  awake: { mode: "agents", simulateInput: true, idleSeconds: 300 },
};

/**
 * What each JarvisConfig key must become in jarvis.yaml, or null for one the
 * file deliberately has no key for.
 *
 * Typed as `Record<keyof JarvisConfig, ...>` on purpose: TypeScript refuses
 * to compile this file until a newly added section appears here, and the
 * test below then refuses to pass until toRawConfig actually writes it.
 * toRawConfig is the sole allowlist of keys that reach the file, so a
 * section missing from it is *deleted from the user's config on the next
 * save* — silently, and with only a timestamped backup to recover from.
 * That had already happened to three sections when this table was written.
 */
const FILE_KEYS: Record<keyof JarvisConfig, readonly string[] | null> = {
  // The file has never had a `registry:` key; it holds these two instead.
  registry: ["agents", "routing"],
  projects: ["projects"],
  contexts: ["contexts"],
  databases: ["databases"],
  editors: ["editors"],
  clusters: ["clusters"],
  docker: ["docker"],
  chat: ["chat"],
  workflows: ["workflows"],
  headlamp: ["headlamp"],
  terminal: ["terminal"],
  performance: ["performance"],
  browser: ["browser"],
  workspace: ["workspace"],
  prayer: ["prayer"],
  brain: ["brain"],
  voice: ["voice"],
  whisper: ["whisper"],
  sessions: ["sessions"],
  remote: ["remote"],
  daemon: ["daemon"],
  collab: ["collab"],
  reviews: ["reviews"],
  awake: ["awake"],
  access: ["access"],
  secrets: ["secrets"],
  // Computed by parseConfig from the config directory, never a source of
  // truth. See toRawConfig's own note.
  sessionsDbPath: null,
};

describe("the workspace section", () => {
  it("is not written at its default", () => {
    expect(toRawConfig(draft)).not.toHaveProperty("workspace");
  });

  it.each([
    { layout: "horizontal", treeScale: 150 },
    { layout: "vertical", treeScale: 100 },
  ] as const)("keeps both values when only one differs: %j", (workspace) => {
    const raw = toRawConfig({ ...draft, workspace });
    expect(raw).toMatchObject({ workspace });
    expect(parseConfig(raw).workspace).toEqual(workspace);
  });
});

describe("toRawConfig covers every section", () => {
  const raw = toRawConfig(fullDraft) as Record<string, unknown>;

  for (const [field, fileKeys] of Object.entries(FILE_KEYS)) {
    if (fileKeys === null) {
      it(`deliberately never writes ${field}`, () => {
        expect(raw).not.toHaveProperty(field);
      });
      continue;
    }
    it(`writes ${field} as ${fileKeys.join(" + ")}`, () => {
      for (const key of fileKeys) expect(raw[key]).toBeDefined();
    });
  }

  // The round trip is the claim that actually matters to a user: open
  // Settings, save, and the file still says what it said.
  it("survives a full round trip through parseConfig", () => {
    const reparsed = parseConfig(raw);
    expect(reparsed.contexts).toEqual(fullDraft.contexts);

    expect(reparsed.terminal).toEqual(fullDraft.terminal);
    expect(reparsed.workflows).toEqual(fullDraft.workflows);
    expect(reparsed.sessions).toEqual(fullDraft.sessions);
    expect(reparsed.performance).toEqual(fullDraft.performance);
    expect(reparsed.browser).toEqual(fullDraft.browser);
    expect(reparsed.workspace).toEqual(fullDraft.workspace);
    expect(reparsed.databases).toEqual(fullDraft.databases);
    expect(reparsed.editors).toEqual(fullDraft.editors);
    expect(reparsed.clusters).toEqual(fullDraft.clusters);
    expect(reparsed.docker).toEqual(fullDraft.docker);
    expect(reparsed.chat).toEqual(fullDraft.chat);
    expect(reparsed.remote).toEqual(fullDraft.remote);
    expect(reparsed.prayer).toEqual(fullDraft.prayer);
    expect(reparsed.daemon).toEqual(fullDraft.daemon);
    expect(reparsed.collab).toEqual(fullDraft.collab);
    expect(reparsed.reviews).toEqual(fullDraft.reviews);
    expect(reparsed.awake).toEqual(fullDraft.awake);
  });

  it("omits awake from the file at its defaults", () => {
    const raw = toRawConfig({
      ...draft,
      awake: { mode: "off", simulateInput: false, idleSeconds: 240 },
    });
    expect(raw).not.toHaveProperty("awake");
  });

  it("omits reviews from the file at its defaults", () => {
    const raw = toRawConfig({ ...draft, reviews: { ...DEFAULT_REVIEWS_CONFIG } });
    expect(raw).not.toHaveProperty("reviews");
  });

  it("writes trust only when it differs from the default", () => {
    const raw = toRawConfig({ ...draft, reviews: { ...DEFAULT_REVIEWS_CONFIG } });
    expect(raw).not.toHaveProperty("reviews");
    const anyone = toRawConfig({
      ...draft,
      reviews: { ...DEFAULT_REVIEWS_CONFIG, trust: "anyone" },
    }) as { reviews: { trust: string } };
    expect(anyone.reviews.trust).toBe("anyone");
  });

  it("round-trips prayer.notify, and omits it from the file when unset (defaults apply)", () => {
    const withNotify: JarvisConfig = {
      ...draft,
      prayer: {
        enabled: true,
        location: { latitude: 31.2, longitude: 29.9, name: "Alexandria" },
        notify: { before: false, beforeMinutes: 25, atTime: true },
      },
    };
    const rawWithNotify = toRawConfig(withNotify) as { prayer: Record<string, unknown> };
    expect(rawWithNotify.prayer["notify"]).toEqual({
      before: false,
      beforeMinutes: 25,
      atTime: true,
    });
    expect(parseConfig(rawWithNotify).prayer).toEqual(withNotify.prayer);

    // draft.prayer above has no `notify` key at all — the file must not
    // grow one just because prayer itself is on.
    const rawWithoutNotify = toRawConfig(draft) as { prayer: Record<string, unknown> };
    expect(rawWithoutNotify.prayer).not.toHaveProperty("notify");
  });
});

describe("validateDraft", () => {
  it("accepts a draft that already matches JarvisConfig's own shape", () => {
    const result = validateDraft(draft);

    expect(result.ok).toBe(true);
    expect(result.ok && result.value.projects).toEqual({ acme: "/Users/x/projects/acme" });
  });

  it("reports parseConfig's own message on an invalid draft", () => {
    // An agent with no command — genuinely invalid, unlike an empty agents
    // map (which is a valid, if pointless, config).
    const invalid = {
      registry: { agents: { "claude-main": {} }, routing: [] },
      projects: {},
      brain: { cwd: "/tmp" },
      whisper: draft.whisper,
      sessionsDbPath: "x",
    };

    const result = validateDraft(invalid);

    expect(result).toEqual({
      ok: false,
      detail: "Config `agents.claude-main.command` must be a string",
    });
  });

  // Extra fields parseConfig never reads (sessionsDbPath, brain.configDir,
  // brain.query) must not cause a rejection — they are exactly the fields
  // JarvisConfig itself adds beyond the file's own shape.
  it("ignores fields the raw file format has no place for", () => {
    const result = validateDraft({ ...draft, sessionsDbPath: "/anything" });

    expect(result.ok).toBe(true);
  });

  it("catches a non-Error throw without crashing", () => {
    // parseConfig only ever throws Error, but validateDraft's own contract
    // (never throw) must hold regardless of what it's handed.
    const result = validateDraft(null);

    expect(result.ok).toBe(false);
  });
});

describe("toRawConfig", () => {
  it("flattens registry.agents/routing to top-level agents/routing", () => {
    const raw = toRawConfig(draft) as Record<string, unknown>;

    expect(raw["agents"]).toEqual(draft.registry.agents);
    expect(raw["routing"]).toEqual(draft.registry.routing);
    expect(raw).not.toHaveProperty("registry");
  });

  // toRawConfig is the sole allowlist of keys that reach the file, so a
  // section left out of it is deleted on the next save.
  it("writes performance only when it differs from the defaults", () => {
    expect(toRawConfig(draft)).not.toHaveProperty("performance");

    const raw = toRawConfig({
      ...draft,
      performance: {
        suspendTabsAfterMinutes: 0,
        stopSidecarsAfterMinutes: 10,
        terminalScrollback: 5000,
      },
    }) as Record<string, unknown>;
    expect(raw["performance"]).toEqual({
      suspendTabsAfterMinutes: 0,
      stopSidecarsAfterMinutes: 10,
      terminalScrollback: 5000,
    });
  });

  it("drops sessionsDbPath — the file has no key for it", () => {
    const raw = toRawConfig(draft) as Record<string, unknown>;

    expect(raw).not.toHaveProperty("sessionsDbPath");
  });

  it("writes only accountId/cwd/systemPrompt under brain, not the computed configDir", () => {
    const withAccount: JarvisConfig = {
      ...draft,
      brain: { ...draft.brain, accountId: "claude-main", configDir: "/Users/x/.claude-main" },
    };

    const raw = toRawConfig(withAccount) as { brain: Record<string, unknown> };

    expect(raw.brain).toEqual({
      accountId: "claude-main",
      cwd: "/Users/x/.config/jarvis/brain",
      systemPrompt: "You are Jarvis.",
    });
  });

  it("omits accountId entirely when the draft has none", () => {
    const raw = toRawConfig(draft) as { brain: Record<string, unknown> };

    expect(raw.brain).not.toHaveProperty("accountId");
  });

  it("keeps projects and whisper as-is", () => {
    const raw = toRawConfig(draft) as Record<string, unknown>;

    expect(raw["projects"]).toEqual(draft.projects);
    expect(raw["whisper"]).toEqual(draft.whisper);
  });
});

describe("writeSettingsFile", () => {
  // Task 23: `daemon:` is the Settings toggle's alone (daemon/config-file.ts).
  // A save keeps what the file says, whatever the draft carries.
  it("keeps the file's daemon section, whatever the draft says", async () => {
    const dir = await tempDir();
    const path = join(dir, "jarvis.yaml");
    await writeFile(path, "placeholder: true\ndaemon:\n  enabled: true\n");

    await writeSettingsFile(path, { ...draft, daemon: { enabled: false } });
    expect(parse(await readFile(path, "utf8")).daemon).toEqual({ enabled: true });

    // A draft from a phone or an older renderer that never carried the key.
    const { daemon: _dropped, ...withoutDaemon } = draft;
    await writeSettingsFile(path, withoutDaemon as JarvisConfig);
    expect(parse(await readFile(path, "utf8")).daemon).toEqual({ enabled: true });
  });

  it("does not turn the daemon on from a draft when the file has it off", async () => {
    const dir = await tempDir();
    const path = join(dir, "jarvis.yaml");
    await writeFile(path, "placeholder: true");

    await writeSettingsFile(path, { ...draft, daemon: { enabled: true } });
    expect(parse(await readFile(path, "utf8"))).not.toHaveProperty("daemon");
  });

  // Settings → Collaboration's alone: a draft read before relay setup must not put the old
  // relay back, nor drop the section setup wrote.
  describe("collab", () => {
    it("keeps the file's collab section, whatever a draft says", async () => {
      const dir = await tempDir();
      const path = join(dir, "jarvis.yaml");
      await writeFile(
        path,
        "placeholder: true\ncollab:\n  network: cloudflare\n  relayUrl: wss://jarvis-relay.a.workers.dev/v1/mailbox\n",
      );
      await writeSettingsFile(path, {
        ...draft,
        collab: { rendezvousUrl: "wss://old.example.com/v1/mailbox" },
      });
      expect(parse(await readFile(path, "utf8")).collab).toEqual({
        network: "cloudflare",
        relayUrl: "wss://jarvis-relay.a.workers.dev/v1/mailbox",
      });
      const { collab: _dropped, ...withoutCollab } = draft;
      await writeSettingsFile(path, withoutCollab as JarvisConfig);
      expect(parse(await readFile(path, "utf8")).collab.network).toBe("cloudflare");
    });

    it("writes no collab section from a draft when the file has none", async () => {
      const dir = await tempDir();
      const path = join(dir, "jarvis.yaml");
      await writeFile(path, "placeholder: true");
      await writeSettingsFile(path, { ...draft, collab: { githubClientId: "Iv1.x" } });
      expect(parse(await readFile(path, "utf8"))).not.toHaveProperty("collab");
    });

    it("no file, or one that doesn't parse: the draft's collab is written, not dropped", async () => {
      const dir = await tempDir();
      const path = join(dir, "jarvis.yaml");
      await writeSettingsFile(path, { ...draft, collab: { githubClientId: "Iv1.x" } });
      expect(parse(await readFile(path, "utf8")).collab).toEqual({ githubClientId: "Iv1.x" });

      const broken = join(dir, "broken.yaml");
      await writeFile(broken, "collab: [unclosed\n  : :");
      await writeSettingsFile(broken, { ...draft, collab: { network: "tailscale" } });
      expect(parse(await readFile(broken, "utf8")).collab).toEqual({ network: "tailscale" });
    });

    it("an updater write (writesCollab) sets it", async () => {
      const dir = await tempDir();
      const path = join(dir, "jarvis.yaml");
      await writeFile(path, "placeholder: true");
      await writeSettingsFile(
        path,
        { ...draft, collab: { network: "tailscale" } },
        { writesCollab: true },
      );
      expect(parse(await readFile(path, "utf8")).collab).toEqual({ network: "tailscale" });
    });
  });

  // The Firebase store's alone (core/push-firebase.ts): a Settings draft read
  // before Save/Remove must not put the old summary back, or lose the new one.
  describe("remote.push.firebase", () => {
    const FIREBASE = {
      projectId: "jarvis-5f4f5",
      senderId: "123456789012",
      appId: "1:123456789012:android:0123456789abcdef",
      apiKey: `AIza${"A".repeat(35)}`,
      clientEmail: "jarvis@jarvis-5f4f5.iam.gserviceaccount.com",
    };
    const yaml = (extra: string) =>
      `remote:\n  push:\n    enabled: true\n    includeProjectNames: false\n${extra}`;
    const FILE_WITH = yaml(
      `    firebase:\n${Object.entries(FIREBASE)
        .map(([k, v]) => `      ${k}: ${JSON.stringify(v)}\n`)
        .join("")}`,
    );
    const withPush = (firebase: typeof FIREBASE | undefined): JarvisConfig => ({
      ...draft,
      remote: {
        ...draft.remote,
        push: { enabled: true, includeProjectNames: true, ...(firebase ? { firebase } : {}) },
      },
    });
    const inFile = async (path: string) =>
      parseConfig(parse(await readFile(path, "utf8"))).remote.push;

    it("a stale draft without the summary leaves the one on disk, and still saves the push switches", async () => {
      const path = join(await tempDir(), "jarvis.yaml");
      await writeFile(path, FILE_WITH);

      await writeSettingsFile(path, withPush(undefined));

      expect(await inFile(path)).toEqual({
        enabled: true,
        includeProjectNames: true,
        firebase: FIREBASE,
      });
    });

    it("a stale draft carrying an old summary does not overwrite the one on disk", async () => {
      const path = join(await tempDir(), "jarvis.yaml");
      await writeFile(path, FILE_WITH);

      await writeSettingsFile(path, withPush({ ...FIREBASE, projectId: "stale-project-1" }));

      expect((await inFile(path)).firebase).toEqual(FIREBASE);
    });

    it("a stale draft carrying a summary adds none to a file without one", async () => {
      const path = join(await tempDir(), "jarvis.yaml");
      await writeFile(path, yaml(""));

      await writeSettingsFile(path, withPush(FIREBASE));

      expect((await inFile(path)).firebase).toBeUndefined();
    });

    it("an updater read inside the queue may set and clear it", async () => {
      const path = join(await tempDir(), "jarvis.yaml");
      await writeFile(path, yaml(""));

      await writeSettingsFile(path, withPush(FIREBASE), { writesFirebase: true });
      expect((await inFile(path)).firebase).toEqual(FIREBASE);

      await writeSettingsFile(path, withPush(undefined), { writesFirebase: true });
      expect((await inFile(path)).firebase).toBeUndefined();
    });
  });

  // The Tailscale access switch's alone (tailnet-switch.ts): a Settings draft
  // read before the switch moved must not move it back.
  describe("remote.tailnet", () => {
    const withTailnet = (enabled: boolean, relay = false): JarvisConfig => ({
      ...draft,
      remote: { ...draft.remote, tailnet: { enabled, relay } },
    });
    const inFile = async (path: string): Promise<JarvisConfig["remote"]["tailnet"]> =>
      parseConfig(parse(await readFile(path, "utf8"))).remote.tailnet;

    it("a stale draft saying on leaves the file off", async () => {
      const path = join(await tempDir(), "jarvis.yaml");
      await writeFile(path, "remote:\n  tailnet:\n    enabled: false\n    relay: true\n");

      await writeSettingsFile(path, withTailnet(true));

      expect(await inFile(path)).toEqual({ enabled: false, relay: true });
    });

    it("a stale draft saying off leaves the file on", async () => {
      const path = join(await tempDir(), "jarvis.yaml");
      await writeFile(path, "remote:\n  tailnet:\n    enabled: true\n    relay: true\n");

      await writeSettingsFile(path, withTailnet(false));

      expect(await inFile(path)).toEqual({ enabled: true, relay: true });
    });

    it.each([
      ["no file", undefined],
      ["no such key", "placeholder: true\n"],
      ["a value it cannot read", 'remote:\n  tailnet: "yes"\n'],
      ["text that does not parse", "remote: [\n"],
    ])("%s reads as off, never the draft's on", async (_name, text) => {
      const path = join(await tempDir(), "jarvis.yaml");
      if (text !== undefined) await writeFile(path, text);

      await writeSettingsFile(path, withTailnet(true));

      expect(await inFile(path)).toEqual({ enabled: false, relay: false });
    });

    it("the rest of a draft's remote section is still saved", async () => {
      const path = join(await tempDir(), "jarvis.yaml");
      await writeFile(path, "remote:\n  tailnet:\n    enabled: true\n");

      await writeSettingsFile(path, {
        ...withTailnet(false),
        remote: { ...withTailnet(false).remote, port: 7801 },
      });

      const saved = parseConfig(parse(await readFile(path, "utf8"))).remote;
      expect(saved.port).toBe(7801);
      expect(saved.tailnet.enabled).toBe(true);
    });

    it("a save keeps the record of replaced forwards, whatever the draft says", async () => {
      const path = join(await tempDir(), "jarvis.yaml");
      await writeFile(
        path,
        [
          "remote:",
          "  tailnet:",
          "    enabled: true",
          "    relay: true",
          "    replacedForwards:",
          "      7717:",
          "        target: 127.0.0.1:7717",
          "        proxyProtocol: 1",
          "",
        ].join("\n"),
      );
      const whole = {
        enabled: true,
        relay: true,
        replacedForwards: { "7717": { target: "127.0.0.1:7717", proxyProtocol: 1 } },
      };

      await writeSettingsFile(path, withTailnet(true, true));
      expect(await inFile(path)).toEqual(whole);

      await writeSettingsFile(path, {
        ...draft,
        remote: {
          ...draft.remote,
          tailnet: {
            enabled: true,
            relay: true,
            replacedForwards: { "7718": { target: "127.0.0.1:7718" } },
          },
        },
      });
      expect(await inFile(path)).toEqual(whole);
    });

    it("a save keeps the bind recorded before the enable, whatever the draft says", async () => {
      const path = join(await tempDir(), "jarvis.yaml");
      await writeFile(
        path,
        [
          "remote:",
          "  tailnet:",
          "    enabled: true",
          "    bindBeforeEnable: 192.168.1.5",
          "",
        ].join("\n"),
      );
      const whole = { enabled: true, relay: false, bindBeforeEnable: "192.168.1.5" };

      await writeSettingsFile(path, withTailnet(true));
      expect(await inFile(path)).toEqual(whole);

      await writeSettingsFile(path, {
        ...draft,
        remote: {
          ...draft.remote,
          tailnet: { enabled: true, relay: false, bindBeforeEnable: "10.0.0.1" },
        },
      });
      expect(await inFile(path)).toEqual(whole);
    });

    it("the switch's write of the bind record survives the file", async () => {
      const path = join(await tempDir(), "jarvis.yaml");
      const tailnet = { enabled: true, relay: true, bindBeforeEnable: "100.84.17.203" };

      await writeSettingsFile(
        path,
        { ...draft, remote: { ...draft.remote, tailnet } },
        { writesTailnet: true },
      );

      expect(await inFile(path)).toEqual(tailnet);
    });

    it("the switch's write of the record survives the file", async () => {
      const path = join(await tempDir(), "jarvis.yaml");
      const tailnet = {
        enabled: true,
        relay: true,
        replacedForwards: {
          "7717": { target: "127.0.0.1:7717" },
          "7718": { target: "localhost:9000", terminateTls: true },
        },
      };

      await writeSettingsFile(
        path,
        { ...draft, remote: { ...draft.remote, tailnet } },
        { writesTailnet: true },
      );

      expect(await inFile(path)).toEqual(tailnet);
    });

    it("a write that read the file itself may change it", async () => {
      const path = join(await tempDir(), "jarvis.yaml");
      await writeFile(path, "remote:\n  tailnet:\n    enabled: true\n");

      await writeSettingsFile(path, withTailnet(false, true), { writesTailnet: true });

      expect(await inFile(path)).toEqual({ enabled: false, relay: true });
    });
  });

  it("writes a file parseConfig can load back", async () => {
    const dir = await tempDir();
    const path = join(dir, "jarvis.yaml");
    await writeFile(path, "placeholder: true");

    const result = await writeSettingsFile(path, draft);

    expect(result).toEqual({ ok: true });
    const written = parse(await readFile(path, "utf8"));
    expect(written.agents["claude-main"].command).toBe("claude-main");
    expect(written.routing[0].agent).toBe("claude-main");
  });

  // The bug this exists to prevent, spelled out end to end: open Settings,
  // change one thing, save — and the sections you never touched are still
  // in the file. Three of them were not, for months.
  it("keeps every section a save did not touch", async () => {
    const dir = await tempDir();
    const path = join(dir, "jarvis.yaml");
    await writeFile(path, "placeholder: true");

    const result = await writeSettingsFile(path, fullDraft);
    expect(result).toEqual({ ok: true });

    const written = parse(await readFile(path, "utf8"));
    expect(written.terminal.notifyAfterSeconds).toBe(90);
    expect(written.terminal.fontSize).toBe(15);
    expect(written.terminal.blocks).toEqual({ enabled: false, inputEditor: false });
    expect(written.workflows).toEqual(fullDraft.workflows);
    expect(written.sessions).toEqual({ importWindowDays: 90 });
    expect(written.performance.terminalScrollback).toBe(20000);

    // And the file loads back as the same config, which is the only claim
    // that really matters.
    const reloaded = parseConfig(written);
    expect(reloaded.terminal).toEqual(fullDraft.terminal);
    expect(reloaded.workflows).toEqual(fullDraft.workflows);
    expect(reloaded.sessions).toEqual(fullDraft.sessions);
  });

  // The other half of the rule: a section the user never wrote does not
  // appear just because they opened Settings once. jarvis.yaml is still
  // hand-edited, and an empty `sessions: {importWindowDays: 30}` growing out
  // of nowhere is noise.
  it("does not grow a section that is sitting on its defaults", async () => {
    const dir = await tempDir();
    const path = join(dir, "jarvis.yaml");
    await writeFile(path, "placeholder: true");

    await writeSettingsFile(path, draft);

    const written = parse(await readFile(path, "utf8"));
    expect(written).not.toHaveProperty("sessions");
    expect(written).not.toHaveProperty("performance");
    expect(written).not.toHaveProperty("workflows");
    expect(written).not.toHaveProperty("remote");
  });

  it("backs up the previous file before overwriting it", async () => {
    const dir = await tempDir();
    const path = join(dir, "jarvis.yaml");
    await writeFile(path, "agents:\n  old: {command: old}\n# a hand-written comment\n");

    await writeSettingsFile(path, draft);

    const entries = await readdir(dir);
    const backup = entries.find((name) => name.startsWith("jarvis.yaml.bak-"));
    expect(backup).toBeDefined();
    const backupContent = await readFile(join(dir, backup as string), "utf8");
    expect(backupContent).toContain("a hand-written comment");
  });

  it("refuses to write an invalid draft and reports why, leaving the file untouched", async () => {
    const dir = await tempDir();
    const path = join(dir, "jarvis.yaml");
    await writeFile(path, "original: true");

    const invalid = {
      ...draft,
      registry: { agents: { "claude-main": {} }, routing: [] },
    } as unknown as JarvisConfig;
    const result = await writeSettingsFile(path, invalid);

    expect(result).toEqual({
      ok: false,
      detail: "Config `agents.claude-main.command` must be a string",
    });
    expect(await readFile(path, "utf8")).toBe("original: true");
  });

  it("writes a first version with no prior file to back up", async () => {
    const dir = await tempDir();
    const path = join(dir, "jarvis.yaml");

    const result = await writeSettingsFile(path, draft);

    expect(result).toEqual({ ok: true });
    const entries = await readdir(dir);
    expect(entries.some((name) => name.startsWith("jarvis.yaml.bak-"))).toBe(false);
  });
});

describe("databases round-trip", () => {
  it("keeps a project's connections through validateDraft", () => {
    const withDatabases: JarvisConfig = {
      ...draft,
      databases: {
        acme: [{ id: "main", engine: "mysql", host: "127.0.0.1", port: 3306 }],
      },
    };

    const validated = validateDraft(withDatabases);

    expect(validated.ok).toBe(true);
    expect(validated.ok && validated.value.databases["acme"]).toEqual([
      { id: "main", engine: "mysql", host: "127.0.0.1", port: 3306 },
    ]);
  });

  it("omits the databases key entirely when there are no connections", () => {
    const raw = toRawConfig(draft) as Record<string, unknown>;

    expect("databases" in raw).toBe(false);
  });

  it("writes the section to the file when there is one", async () => {
    const dir = await tempDir();
    const path = join(dir, "jarvis.yaml");

    await writeSettingsFile(path, {
      ...draft,
      databases: { acme: [{ id: "main", engine: "mysql" }] },
    });

    expect(await readFile(path, "utf8")).toContain("databases:");
  });
});

describe("editor roots round-trip", () => {
  it("keeps a project's roots through validateDraft", () => {
    const withEditors: JarvisConfig = {
      ...draft,
      editors: { acme: [{ name: "portal-vue", path: "portal-vue" }] },
    };

    const validated = validateDraft(withEditors);

    expect(validated.ok).toBe(true);
    expect(validated.ok && validated.value.editors["acme"]).toEqual([
      { name: "portal-vue", path: "portal-vue" },
    ]);
  });

  it("omits the editors key entirely when no project has a root", () => {
    const raw = toRawConfig(draft) as Record<string, unknown>;

    expect("editors" in raw).toBe(false);
  });

  it("writes the section to the file when there is one", async () => {
    const dir = await tempDir();
    const path = join(dir, "jarvis.yaml");

    await writeSettingsFile(path, {
      ...draft,
      editors: { acme: [{ name: "portal-vue", path: "portal-vue" }] },
    });

    expect(await readFile(path, "utf8")).toContain("editors:");
  });

  // A draft the UI could not produce but a hand-edited file could: the write
  // must be refused whole, not written and rejected at the next startup.
  it("refuses a draft whose root escapes the project", async () => {
    const dir = await tempDir();
    const path = join(dir, "jarvis.yaml");

    const result = await writeSettingsFile(path, {
      ...draft,
      editors: { acme: [{ name: "up", path: "../secrets" }] },
    });

    expect(result.ok).toBe(false);
    await expect(readFile(path, "utf8")).rejects.toThrow();
  });
});

describe("clusters and headlamp round-trip", () => {
  it("preserves clusters and headlamp through a save it cannot edit", () => {
    const raw = toRawConfig({
      ...draft,
      clusters: { acme: [{ name: "dev", context: "arn:…:cluster/app_dev" }] },
      headlamp: { binary: "/opt/hl" },
    }) as Record<string, unknown>;

    expect(raw["clusters"]).toEqual({ acme: [{ name: "dev", context: "arn:…:cluster/app_dev" }] });
    expect(raw["headlamp"]).toEqual({ binary: "/opt/hl" });
  });

  it("omits the clusters key entirely when no project has one", () => {
    const raw = toRawConfig(draft) as Record<string, unknown>;

    expect("clusters" in raw).toBe(false);
  });

  it("still writes headlamp when the binary is the platform default", () => {
    const raw = toRawConfig(draft) as Record<string, unknown>;

    expect(raw["headlamp"]).toEqual({ binary: draft.headlamp.binary });
  });
});

describe("docker round-trip", () => {
  const withDocker: JarvisConfig = {
    ...draft,
    docker: { acme: [{ name: "app", container: "acme-app-1" }] },
  };

  it("writes the docker section", () => {
    const raw = toRawConfig(withDocker) as Record<string, unknown>;

    expect(raw["docker"]).toEqual({ acme: [{ name: "app", container: "acme-app-1" }] });
  });

  it("omits the docker key entirely when no project declares a container", () => {
    const raw = toRawConfig(draft) as Record<string, unknown>;

    expect("docker" in raw).toBe(false);
  });

  // The whole renderer→settings-io→file→parseConfig path, in one test: this
  // is the boundary a missing `docker` key in toRawConfig silently deleted,
  // and no test on either side of it could have caught that alone.
  it("survives writeSettingsFile → parseConfig unchanged", async () => {
    const dir = await tempDir();
    const path = join(dir, "jarvis.yaml");

    const result = await writeSettingsFile(path, withDocker);
    expect(result).toEqual({ ok: true });

    const written = parse(await readFile(path, "utf8")) as Record<string, unknown>;
    expect(written["docker"]).toEqual({ acme: [{ name: "app", container: "acme-app-1" }] });
    expect(parseConfig(written).docker).toEqual({
      acme: [{ name: "app", container: "acme-app-1" }],
    });
  });

  // A user who hand-wrote `docker:` and then edits something unrelated in
  // Settings must not lose it — the second half of the same bug.
  it("keeps a hand-written docker section across an unrelated Settings save", async () => {
    const dir = await tempDir();
    const path = join(dir, "jarvis.yaml");
    await writeSettingsFile(path, withDocker);

    // What Settings would hand back after a read/edit cycle that never
    // touched the Docker page at all.
    const reread = parseConfig(parse(await readFile(path, "utf8")));
    await writeSettingsFile(path, {
      ...reread,
      brain: { ...reread.brain, systemPrompt: "Changed." },
    });

    const after = parseConfig(parse(await readFile(path, "utf8")));
    expect(after.docker).toEqual({ acme: [{ name: "app", container: "acme-app-1" }] });
    expect(after.brain.systemPrompt).toBe("Changed.");
  });
});

describe("chat round-trip", () => {
  const withChat: JarvisConfig = {
    ...draft,
    chat: { acme: [{ name: "Acme", driver: "slack", account: "acme" }] },
  };

  it("writes the chat section", () => {
    const raw = toRawConfig(withChat) as Record<string, unknown>;

    expect(raw["chat"]).toEqual({
      acme: [{ name: "Acme", driver: "slack", account: "acme" }],
    });
  });

  it("omits the chat key entirely when no project declares a chat", () => {
    const raw = toRawConfig(draft) as Record<string, unknown>;

    expect("chat" in raw).toBe(false);
  });

  // The same boundary the docker section lost a whole section to. A new
  // per-project section is not wired until this passes.
  it("survives writeSettingsFile → parseConfig unchanged", async () => {
    const dir = await tempDir();
    const path = join(dir, "jarvis.yaml");

    const result = await writeSettingsFile(path, withChat);
    expect(result).toEqual({ ok: true });

    const written = parse(await readFile(path, "utf8")) as Record<string, unknown>;
    expect(parseConfig(written).chat).toEqual({
      acme: [{ name: "Acme", driver: "slack", account: "acme" }],
    });
  });

  it("keeps a hand-written chat section across an unrelated Settings save", async () => {
    const dir = await tempDir();
    const path = join(dir, "jarvis.yaml");
    await writeSettingsFile(path, withChat);

    const reread = parseConfig(parse(await readFile(path, "utf8")));
    await writeSettingsFile(path, {
      ...reread,
      brain: { ...reread.brain, systemPrompt: "Changed." },
    });

    const after = parseConfig(parse(await readFile(path, "utf8")));
    expect(after.chat).toEqual({
      acme: [{ name: "Acme", driver: "slack", account: "acme" }],
    });
  });

  // An entry with no account is the common case for a one-tenant Teams, and
  // an `account: undefined` key must not reach the YAML as a null.
  it("writes an entry with no account without an empty account key", async () => {
    const dir = await tempDir();
    const path = join(dir, "jarvis.yaml");
    await writeSettingsFile(path, {
      ...draft,
      chat: { acme: [{ name: "Globex", driver: "teams" }] },
    });

    const text = await readFile(path, "utf8");
    expect(text).not.toContain("account");
    expect(parseConfig(parse(text)).chat).toEqual({ acme: [{ name: "Globex", driver: "teams" }] });
  });
});

describe("remote round-trip", () => {
  // An upgrade must never grow a `remote:` section, let alone an open port:
  // a draft sitting on the defaults writes nothing.
  it("omits the remote key entirely while every value is the default", () => {
    expect(toRawConfig(draft)).not.toHaveProperty("remote");
  });

  it("writes the whole section once any value differs", () => {
    const raw = toRawConfig({ ...draft, remote: { ...draft.remote, port: 8443 } }) as Record<
      string,
      unknown
    >;
    expect(raw["remote"]).toEqual({
      enabled: false,
      bindAddress: "127.0.0.1",
      port: 8443,
      sidecarProxy: false,
      push: { enabled: false, includeProjectNames: false },
      web: { enabled: false },
      tailnet: { enabled: false, relay: false },
      idleDisableMinutes: 0,
    });
  });

  it("writes remote.web (Phase 1) and parses it back unchanged", () => {
    const web = { enabled: true, port: 8443 };
    const raw = toRawConfig({ ...draft, remote: { ...draft.remote, web } }) as {
      remote: Record<string, unknown>;
    };
    expect(raw.remote["web"]).toEqual(web);
    expect(parseConfig(raw).remote.web).toEqual(web);
  });

  // `tls: {}` is the self-signed default spelled as noise.
  it("writes no empty tls key", () => {
    const raw = toRawConfig({ ...draft, remote: { ...draft.remote, enabled: true } }) as {
      remote: Record<string, unknown>;
    };
    expect(raw.remote).not.toHaveProperty("tls");
  });

  it("keeps a hand-written remote section across an unrelated Settings save", async () => {
    const dir = await tempDir();
    const path = join(dir, "jarvis.yaml");
    const text = [
      "agents:",
      "  claude: {command: claude}",
      "brain:",
      "  cwd: /tmp/brain",
      "remote:",
      "  enabled: true",
      "  bindAddress: 100.84.17.203",
      "  tls:",
      "    certPath: /certs/m.crt",
      "    keyPath: /certs/m.key",
      "",
    ].join("\n");
    await writeFile(path, text);
    const loaded = parseConfig(parse(text));

    const result = await writeSettingsFile(path, {
      ...loaded,
      brain: { ...loaded.brain, systemPrompt: "Changed." },
    });

    expect(result).toEqual({ ok: true });
    const reloaded = parseConfig(parse(await readFile(path, "utf8")));
    expect(reloaded.remote).toEqual(loaded.remote);
    expect(reloaded.remote.tls).toEqual({ certPath: "/certs/m.crt", keyPath: "/certs/m.key" });
  });

  it("refuses a hostname and leaves the file untouched", async () => {
    const dir = await tempDir();
    const path = join(dir, "jarvis.yaml");
    await writeFile(path, "original: true");

    const result = await writeSettingsFile(path, {
      ...draft,
      remote: { ...draft.remote, bindAddress: "localhost" },
    });

    expect(result).toEqual({
      ok: false,
      detail: "Config `remote.bindAddress` must be an IP address such as 127.0.0.1, not a hostname",
    });
    expect(await readFile(path, "utf8")).toBe("original: true");
  });
});

// Only access:set changes `access:`; every other save keeps the file's.
describe("the access section", () => {
  const FILE = "placeholder: true\nprojects:\n  acme: /p/acme\naccess:\n  acme:\n    phone: read\n";

  async function fileWith(text: string): Promise<string> {
    const path = join(await tempDir(), "jarvis.yaml");
    await writeFile(path, text);
    return path;
  }
  const accessIn = async (path: string): Promise<unknown> =>
    parse(await readFile(path, "utf8")).access;

  it("survives an unrelated save, whatever the draft says of it", async () => {
    const path = await fileWith(FILE);
    await writeSettingsFile(path, { ...draft, sessions: { importWindowDays: 3 } });
    expect(await accessIn(path)).toEqual({ acme: { phone: "read" } });
    await writeSettingsFile(path, { ...draft, access: { acme: { phone: "full" } } });
    expect(await accessIn(path)).toEqual({ acme: { phone: "read" } });
  });

  it("is written from a draft by a writer that read the file itself", async () => {
    const path = await fileWith(FILE);
    await writeSettingsFile(
      path,
      { ...draft, access: { acme: { phone: "edit" } } },
      { writesAccess: true },
    );
    expect(await accessIn(path)).toEqual({ acme: { phone: "edit" } });
    await writeSettingsFile(path, { ...draft, access: {} }, { writesAccess: true });
    expect(await accessIn(path)).toBeUndefined();
  });

  // A removed or renamed project must not leave an entry that stops the config loading.
  it("drops the entry of a project the draft no longer has", async () => {
    const path = await fileWith(FILE);
    const result = await writeSettingsFile(path, {
      ...draft,
      projects: { renamed: "/p/acme" },
      registry: { ...draft.registry, routing: [] },
      access: { acme: { phone: "read" } },
    } as JarvisConfig);
    expect(result).toEqual({ ok: true });
    expect(await accessIn(path)).toBeUndefined();
  });

  it("is not written when there is none", async () => {
    expect(toRawConfig(draft)).not.toHaveProperty("access");
    expect(toRawConfig({ ...draft, access: {} })).not.toHaveProperty("access");
  });
});
