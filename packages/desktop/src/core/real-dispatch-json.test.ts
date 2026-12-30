import { appendFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { parse } from "yaml";
import type { JarvisConfig } from "../config.js";
import type { Core } from "./compose.js";
import { type CoreClient, inProcessCoreClient } from "./core-client.js";

// Task 19's JSON round-trip mode, against the REAL dispatch table: a core
// built by createCore under a scratch HOME (never the user's
// ~/.config/jarvis), wrapped with { roundTrip: true }, so every result below
// is checked against the JSON-only contract — what jarvisd's control socket
// will carry — and fails here, with the offending path, if it isn't.

// os.homedir() reads HOME on Unix and USERPROFILE on Windows: swap both.
const HOME_VARS = ["HOME", "USERPROFILE"] as const;
const originalHome = Object.fromEntries(HOME_VARS.map((name) => [name, process.env[name]]));
let home: string;
let configPath: string;
let core: Core;
let client: CoreClient;

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), "jarvis-json-"));
  // Before compose.ts (and config.ts's module-level homedir() paths) load.
  for (const name of HOME_VARS) process.env[name] = home;
  // The default config, plus one project for the terminal to open in.
  const { DEFAULT_CONFIG_PATH, ensureConfigFile } = await import("../config.js");
  // Never the user's own config: config.ts must have loaded after the swap.
  if (!DEFAULT_CONFIG_PATH.startsWith(home))
    throw new Error("config.ts loaded before HOME was set");
  configPath = DEFAULT_CONFIG_PATH;
  await ensureConfigFile(DEFAULT_CONFIG_PATH);
  await appendFile(DEFAULT_CONFIG_PATH, `\nprojects:\n  scratch: ${JSON.stringify(home)}\n`);
  const { createCore } = await import("./compose.js");
  // The core's own start-up lines (no Piper, no transcripts under a scratch
  // HOME) are expected here and not the test's output.
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  core = await createCore({ platform: process.platform, webExportDir: () => join(home, "web") });
  client = inProcessCoreClient(core, { roundTrip: true });
}, 60_000);

afterAll(async () => {
  // Closes and awaits every handle the core opened under the scratch HOME.
  await core?.shutdown();
  vi.restoreAllMocks();
  for (const name of HOME_VARS) {
    const value = originalHome[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  // shutdown() has awaited the shells' exits and closed the session store,
  // the handles that kept this directory locked on Windows; the retries
  // cover what Windows releases a moment after (antivirus, the indexer).
  await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe("the real dispatch table's results are JSON values", () => {
  it.each([
    ["settings:read", []],
    ["sessions:list", []],
    ["history:list", []],
    ["workspace:snapshot", []],
    ["remote:status", []],
    ["remote:ownerStatus", []],
    ["remote:bindChoices", []],
    ["bookmarks:list", []],
    ["terminal:settings", []],
    ["claude:names", []],
    // The fix rooms are composed in the real core: nothing is waiting on a fresh install.
    ["fixroom:pending", []],
  ] as const)("%s", async (channel, args) => {
    await expect(client.invoke(channel, [...args])).resolves.toBeDefined();
  });

  it("a fix room that does not exist reads and posts nothing", async () => {
    await expect(client.invoke("rooms:messages", [{ fix: "j-0123456789ab" }])).rejects.toThrow(
      "Unknown fix room",
    );
    await expect(client.invoke("fixroom:pending", [])).resolves.toEqual([]);
  });

  // The Tracker's store opens under the scratch HOME (~/.config/jarvis/tracker); no repo, so no
  // sync, gh or network. Every answer is a TrackerResult, and these all succeed.
  it.each([
    ["tracker:getSettings", []],
    ["tracker:listAccountProfiles", []],
    ["tracker:listRepositories", []],
    ["tracker:listWorkspaces", []],
    ["tracker:getDefaultWorkspaceId", []],
    ["tracker:listEnvironments", []],
    // JSON turns a left-out optional slot into null; the handler reads it as not given.
    ["tracker:listEnvironments", [null]],
    ["tracker:getAllSyncStatus", []],
    ["tracker:refresh", []],
    ["tracker:findRepository", ["acme/nowhere"]],
  ] as const)("%s", async (channel, args) => {
    const result = (await client.invoke(channel, [...args])) as { ok: boolean };
    expect(typeof result.ok).toBe("boolean");
    if (channel !== "tracker:findRepository") expect(result).toMatchObject({ ok: true });
    else expect(result).toMatchObject({ ok: false, error: { kind: "not-found" } });
  });

  // P2: a feature with no members, then the screens' reads of it: the feature detail, the matrix
  // (a status run, and the snapshot it saves), the attention list, the feature lookups, the
  // unassigned list and the environment compare, all JSON values.
  it("tracker:createFeature, then the feature detail, matrix and attention reads", async () => {
    const created = (await client.invoke("tracker:createFeature", [
      { title: "Wallet", kind: "feature" },
    ])) as { ok: boolean; value: { id: string } };
    expect(created).toMatchObject({ ok: true });
    const { id } = created.value;
    const environments = (await client.invoke("tracker:listEnvironments", [])) as {
      value: Array<{ name: string }>;
    };
    const [first, second] = environments.value;
    if (first === undefined || second === undefined) throw new Error("expected two environments");

    for (const [channel, args] of [
      ["tracker:getFeature", [id]],
      ["tracker:listFeatures", [null]],
      ["tracker:getMatrix", [null]],
      ["tracker:getMatrixSnapshot", []],
      ["tracker:getFeatureStatus", [id]],
      ["tracker:listNeedsAttention", [null]],
      ["tracker:countNeedsAttention", []],
      ["tracker:listCleanup", []],
      ["tracker:listSuggestions", []],
      ["tracker:findFeature", [id, null]],
      ["tracker:getFeatureWorkspace", [id]],
      ["tracker:listUnassigned", [null]],
      ["tracker:compareEnvironments", [first.name, second.name, null]],
    ] as const) {
      await expect(client.invoke(channel, [...args]), channel).resolves.toMatchObject({ ok: true });
    }
    // No repo is added here, so the tracked-branch list answers not-found: a JSON value all the same.
    expect(
      await client.invoke("tracker:listTrackedBranches", ["repo-nowhere", null]),
    ).toMatchObject({ ok: false, error: { kind: "not-found" } });
    expect(await client.invoke("tracker:getFeature", [id])).toMatchObject({
      ok: true,
      value: { id, title: "Wallet" },
    });
  });

  it("terminal:open, then terminal:panes and terminal:snapshot for the live pane", async () => {
    const opened = await client.invoke("terminal:open", ["scratch"]);
    const snapshot = (await client.invoke("workspace:snapshot", [])) as {
      tabs: Array<{ id: string; kind: string }>;
    };
    const terminal = snapshot.tabs.find((tab) => tab.kind === "terminal");
    expect(terminal, JSON.stringify(opened)).toBeDefined();
    const panes = (await client.invoke("terminal:panes", [terminal?.id])) as Array<{
      paneKey: string;
    }>;
    expect(panes.length).toBeGreaterThan(0);
    await expect(client.invoke("terminal:snapshot", [panes[0]?.paneKey])).resolves.toMatchObject({
      end: expect.any(Number),
    });
    // hostConfig and the tab state cross the same way.
    expect(client.hostConfig()).toEqual(core.hostConfig());
    expect(client.workspace.state().tabs.length).toBe(snapshot.tabs.length);
  });
});

// Through the real write queue and the real file. Relay stays off and
// `remote.enabled` false, so no `tailscale` command and no bridge are involved.
describe("only the switch writes remote.tailnet", () => {
  const tailnetInFile = async (): Promise<unknown> => {
    const root = parse(await readFile(configPath, "utf8")) as {
      remote?: { tailnet?: { enabled?: boolean } };
    };
    return root.remote?.tailnet?.enabled ?? false;
  };
  const draftSaying = async (enabled: boolean): Promise<JarvisConfig> => {
    const read = (await client.invoke("settings:read", [])) as JarvisConfig;
    return { ...read, remote: { ...read.remote, tailnet: { enabled, relay: false } } };
  };

  it("a save keeps the file's value, a disable changes it, and a stale save cannot undo it", async () => {
    await appendFile(configPath, "\nremote:\n  tailnet:\n    enabled: true\n");
    // The disable waits for the apply, which waits for this. Nothing listens:
    // `remote.enabled` is false.
    core.startRemote();

    const staleOff = await draftSaying(false);
    expect(await client.invoke("settings:save", [staleOff])).toMatchObject({ ok: true });
    expect(await tailnetInFile()).toBe(true);

    // Sent together: the disable is still in flight when the save goes in.
    const staleOn = await draftSaying(true);
    const [disabled, saved] = await Promise.all([
      client.invoke("remote:tailnetDisable", []),
      client.invoke("settings:save", [staleOn]),
    ]);
    expect(disabled).toEqual({ ok: true, commands: [] });
    expect(saved).toMatchObject({ ok: true });
    expect(await tailnetInFile()).toBe(false);

    expect(await client.invoke("settings:save", [staleOn])).toMatchObject({ ok: true });
    expect(await tailnetInFile()).toBe(false);
  });
});
