import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";
import { parseConfig } from "./config.js";
import { PERSONAL_PROJECT } from "./personal.js";
import {
  connectionsForEnvironment,
  contextList,
  contextPath,
  newContextKey,
  parseProjectContexts,
  projectContexts,
  safeEnvironment,
  type ProjectContexts,
} from "./project-context.js";
import { writeSettingsFile } from "./settings-io.js";

const legacy = {
  agents: { local: { command: "local", default: true } },
  brain: { cwd: "/p/brain" },
  projects: { Shop: "/p/shop", Office: "/p/office" },
  databases: {
    Shop: [{ id: "reports", engine: "postgres", passwordEnv: "REPORTS", readonly: true }],
  },
};

describe("project environments", () => {
  it("projects legacy keys without rewriting them or absorbing the personal browser", () => {
    const config = parseConfig(legacy);
    const tree = projectContexts(config);
    expect(config.contexts).toBeUndefined();
    expect(contextList(tree).map(contextPath)).toEqual([
      "Default / Shop / Default",
      "Default / Office / Default",
    ]);
    const [first] = contextList(tree);
    if (!first) throw Error("Missing shop");
    first.project.name = "Storefront";
    const next = projectContexts({
      contexts: tree,
      projects: { ...config.projects, Storefront: "/other" },
    });
    expect(contextList(next).map((c) => c.environment.key)).toEqual([
      "Shop",
      "Office",
      "Storefront",
    ]);
    expect(contextList(next).at(-1)?.project.name).toBe("Storefront (2)");
    expect(projectContexts({ contexts: tree, projects: config.projects })).toEqual(tree);
    expect(newContextKey(config.projects, "Shop")).not.toBe("Shop");
    expect(newContextKey(config.projects, PERSONAL_PROJECT)).not.toBe(PERSONAL_PROJECT);
  });

  it("accepts repeated names across organizations and rejects ambiguous or invalid owners", () => {
    const projects = legacy.projects;
    const tree: ProjectContexts = {
      version: 1,
      organizations: Object.keys(projects).map((key) => ({
        id: key,
        name: key,
        projects: [{ name: "App", environments: [{ key, name: "Local", production: false }] }],
      })),
    };
    expect(parseProjectContexts(tree, projects)).toEqual(tree);
    expect(() => parseProjectContexts({ ...tree, version: 2 }, projects)).toThrow(/version/);
    const [shop, office] = contextList(tree);
    if (!shop || !office) throw Error("Missing projects");
    office.organization.name = " shop ";
    expect(() => parseProjectContexts(tree, projects)).toThrow(/Duplicate name/);
    office.organization.name = "Office";
    office.environment.key = "Shop";
    expect(() => parseProjectContexts(tree, projects)).toThrow(/Duplicate environment/);
    office.environment.key = "missing";
    expect(() => parseProjectContexts(tree, projects)).toThrow(/Unknown environment/);
    office.organization.projects = [];
    shop.project.environments.push({ key: "Office", name: "Live", production: true });
    expect(() => parseProjectContexts(tree, projects)).toThrow(/checkout/);
    expect(() =>
      parseProjectContexts(
        JSON.parse(JSON.stringify(tree, (key, v) => (key === "production" ? undefined : v))),
        projects,
      ),
    ).toThrow(/production flag/);
  });

  it("never infers production, even with a remembered production key or no safe alternative", () => {
    const live = { key: "live", name: "Default", production: true };
    const test = { key: "test", name: "QA", production: false };
    const local = { key: "local", name: "Local", production: false };
    const project = { name: "Shop", environments: [live, local, test] };
    expect(safeEnvironment(project, "test")).toEqual(test);
    expect(safeEnvironment(project, "live")).toEqual(local);
    expect(safeEnvironment({ ...project, environments: [live] })).toBeUndefined();
  });

  it("preserves a restorable original, connections and permissions and rejects a stale save", async () => {
    const dir = await mkdtemp(join(tmpdir(), "jarvis-context-"));
    const path = join(dir, "jarvis.yaml");
    try {
      const original = stringify(legacy);
      await writeFile(path, original, { mode: 0o600 });
      const config = parseConfig(legacy);
      const contexts = projectContexts(config);
      expect((await writeSettingsFile(path, { ...config, contexts })).ok).toBe(true);
      const saved = await readFile(path, "utf8");
      const next = parseConfig(parse(saved));
      expect(next.databases).toEqual(config.databases);
      expect(next.contexts).toEqual(contexts);
      expect((await writeSettingsFile(path, config)).ok).toBe(false);
      expect(await readFile(path, "utf8")).toEqual(saved);
      const backups = (await readdir(dir)).filter((x) => x.includes(".bak-"));
      expect(backups).toHaveLength(1);
      const backup = join(dir, backups[0] ?? "");
      expect(await readFile(backup, "utf8")).toBe(original);
      // Windows does not expose owner-only permissions through POSIX mode bits.
      if (process.platform !== "win32") {
        for (const file of [path, backup]) expect((await stat(file)).mode & 0o777).toBe(0o600);
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("assigned databases", () => {
  function fixture() {
    const config = parseConfig(legacy);
    const contexts = projectContexts(config);
    const [shop, office] = contextList(contexts);
    if (!shop || !office) throw Error("Missing environment");
    const link = { source: "Shop", id: "reports", names: ["orders", "orders_archive"] };
    return { contexts, shop, office, link };
  }

  it("keeps the legacy ID and secret reference and resolves additional names only in their own environment", () => {
    const { contexts, shop, link } = fixture();
    shop.environment.databaseLinks = [link];
    const config = parseConfig({ ...legacy, contexts });
    const entries = connectionsForEnvironment(config, "Shop");
    expect(entries?.map((c) => c.database)).toEqual([undefined, "orders", "orders_archive"]);
    expect(entries?.[0]?.id).toEqual("reports");
    for (const c of entries ?? []) {
      expect(c).toMatchObject({ readonly: true, passwordEnv: "REPORTS", engine: "postgres" });
      expect(c.id).toMatch(/^[a-zA-Z0-9_]+$/);
    }
    expect(new Set(entries?.map((c) => c.id)).size).toBe(3);
    expect(connectionsForEnvironment(config, "Office")).toBeUndefined();
    expect(config.databases.Shop).toHaveLength(1);
  });

  it("requires opt-in sharing between projects and never resolves links across organizations or production boundaries", () => {
    const { contexts, shop, office, link } = fixture();
    office.environment.databaseLinks = [link];
    const read = () => parseConfig({ ...legacy, contexts });
    expect(read).toThrow(/unavailable/);
    shop.environment.sharedConnections = ["reports"];
    const selected = connectionsForEnvironment(read(), "Office");
    expect(selected?.map((c) => c.database)).toEqual(link.names);
    expect(connectionsForEnvironment(read(), "Shop")).toHaveLength(1);
    office.environment.production = true;
    expect(read).toThrow(/unavailable/);
    office.environment.production = false;
    shop.organization.projects = [shop.project];
    contexts.organizations.push({ id: "other", name: "Other", projects: [office.project] });
    expect(read).toThrow(/unavailable/);
  });

  it("accepts a private connection in another environment of the same project, without copying the original database", () => {
    const { contexts, shop, link } = fixture();
    shop.project.environments.push({
      key: "test",
      name: "Test",
      production: false,
      databaseLinks: [link],
    });
    const read = () =>
      parseConfig({
        ...legacy,
        contexts,
        projects: { ...legacy.projects, test: legacy.projects.Shop },
      });
    expect(connectionsForEnvironment(read(), "test")?.map((c) => c.database)).toEqual(link.names);
    link.names = [];
    expect(read).toThrow(/selection/);
    link.names = ["same", "same"];
    expect(read).toThrow(/Duplicate/);
  });
});
