// Memories, tools and plugins of "Terminal setup", over temporary homes with invented names.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { MemoryList } from "@jarvis/wire";
import { memoryKey } from "@jarvis/wire";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type JarvisConfig, parseConfig } from "./config.js";
import { DESKTOP_ORIGIN, type Origin } from "./dispatch.js";
import { createMemoriesHandlers, isMemoryPath } from "./phone-memories.js";
import { createSecretsSource } from "./phone-secrets-source.js";
import { createSecretsStore } from "./phone-secrets-store.js";
import { createPluginInstaller } from "./phone-setup-plugins.js";
import { claudeProjectFolder } from "./session-copy.js";

const APP: Origin = { kind: "remote", deviceId: "d1", deviceName: "Phone" };
const TOKEN = `ghp_${"madeUp0123456789".repeat(2)}`;

let top: string;
beforeEach(() => {
  top = realpathSync(mkdtempSync(join(tmpdir(), "memories-")));
});
afterEach(() => rmSync(top, { recursive: true, force: true }));

function put(path: string, text: string | Buffer): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}
const b64 = (text: string) => Buffer.from(text).toString("base64");

function world() {
  const lap = join(top, "lap");
  const phone = join(top, "phone");
  const env = { HOME: lap, PATH: "/usr/bin:/bin", SHELL: "/bin/bash", GIT_CONFIG_NOSYSTEM: "1" };
  for (const name of ["shop", "blog", "vault"]) mkdirSync(join(lap, name), { recursive: true });
  mkdirSync(join(phone, "projects/shop"), { recursive: true });
  put(join(phone, ".config/jarvis/jarvis.yaml"), "agents:\n  claude:\n    command: claude\n");
  const account = join(lap, ".claude-acme");
  const memory = (project: string) =>
    join(account, "projects", claudeProjectFolder(join(lap, project)), "memory");
  for (const name of ["shop", "blog", "vault"]) put(join(memory(name), "MEMORY.md"), `- ${name}\n`);
  let config: JarvisConfig = parseConfig({
    agents: {
      claude: { command: "claude", default: true },
      acme: { command: "claude-acme", configDir: account },
    },
    brain: {},
    projects: { shop: join(lap, "shop"), blog: join(lap, "blog"), vault: join(lap, "vault") },
    access: { shop: { phone: "edit" }, blog: { phone: "read" } },
  });
  const source = createSecretsSource({
    isPhone: false,
    config: () => config,
    writeConfig: async (update) => {
      config = update(config);
      return { ok: true };
    },
    devices: () => [
      { id: "d1", name: "Phone" },
      { id: "web", name: "Browser", client: "web" },
    ],
    env: () => env,
    home: lap,
    ledgerPath: join(top, "ledger.json"),
  });
  const phoneProjects = { shop: join(phone, "projects/shop") };
  const store = createSecretsStore({
    home: phone,
    env: () => ({ HOME: phone }),
    projects: () => phoneProjects,
  });
  const onLaptop = createMemoriesHandlers({
    isPhone: false,
    home: lap,
    projects: () => config.projects,
    chosen: () => source.memories(),
    checkPhone: source.checkPhone,
  });
  const onPhone = createMemoriesHandlers({
    isPhone: true,
    home: phone,
    projects: () => phoneProjects,
    checkPhone: () => undefined,
  });
  const choose = (parts: ("memories" | "tools" | "skills")[]) =>
    source.setTerminal(DESKTOP_ORIGIN, { on: true, agents: ["acme"], folders: { acme: parts } });
  const sync = async () => {
    const manifest = await source.manifest(APP);
    for (const { id } of manifest.items) {
      const content = await source.read(APP, id);
      await store.put({ source: "lap", item: content?.item, data: content?.data });
    }
    await store.note("lap", []);
    return manifest;
  };
  return { lap, phone, account, memory, source, store, onLaptop, onPhone, choose, sync };
}

const FOLDER = ".config/claude-accounts/acme";
const ref = (path: string, project = "shop") => ({ project, folder: FOLDER, path });

describe("memories", () => {
  it("gives only ticked accounts and projects above Live only, without secrets", async () => {
    const w = world();
    const list = async () =>
      (await w.onLaptop["memories:list"]([], APP)) as MemoryList & { ok: true };
    expect((await list()).items).toEqual([]);
    await w.choose(["memories"]);
    put(join(w.memory("shop"), "key.md"), `The token is ${TOKEN}\n`);
    put(join(w.memory("shop"), "notes.txt"), "not a memory\n");
    symlinkSync(join(w.memory("vault"), "MEMORY.md"), join(w.memory("shop"), "linked.md"));
    const found = await list();
    expect(found.scope).toEqual([
      { project: "shop", folder: FOLDER, write: true },
      { project: "blog", folder: FOLDER, write: false },
    ]);
    expect(found.items.map((item) => `${item.project}/${item.path}`)).toEqual([
      "shop/MEMORY.md",
      "blog/MEMORY.md",
    ]);
    expect(found.skipped).toEqual(["shop: key.md"]);
    for (const [asked, reason] of [
      [ref("key.md"), "not-found"],
      [ref("linked.md"), "outside"],
      [ref("MEMORY.md", "vault"), "not-found"],
      [ref("../../../settings.md"), "invalid"],
    ] as const) {
      expect(await w.onLaptop["memories:read"]([asked], APP)).toEqual({ ok: false, reason });
    }
  });

  it("answers the paired app only", async () => {
    const w = world();
    const browser: Origin = { kind: "remote", deviceId: "web", deviceName: "Browser" };
    expect(() => w.onLaptop["memories:list"]([], browser)).toThrow();
    expect(() => w.onLaptop["memories:list"]([], DESKTOP_ORIGIN)).toThrow();
    expect(() => w.onLaptop["memories:base"](["lap"], APP)).toThrow();
    expect(() => w.onPhone["memories:list"]([[]], DESKTOP_ORIGIN)).toThrow();
  });

  it("takes the phone's changes at Edit, refuses at Read only, and never deletes here", async () => {
    const w = world();
    await w.choose(["memories"]);
    const write = (...args: unknown[]) => w.onLaptop["memories:write"](args, APP);
    expect(await write(ref("new.md"), b64("from the phone\n"), null)).toEqual({
      ok: true,
      result: "written",
    });
    expect(readFileSync(join(w.memory("shop"), "new.md"), "utf8")).toBe("from the phone\n");
    expect(await write(ref("new.md"), b64("again\n"), null)).toEqual({
      ok: true,
      result: "changed",
    });
    const refusal = { ok: false, reason: "not-allowed" };
    expect(await write(ref("new.md", "blog"), b64("x\n"), null)).toEqual(refusal);
    expect(await write(ref("new.md"), null, "x")).toEqual(refusal);
  });

  it("puts them under the phone's own project path, and removes them with the pairing", async () => {
    const w = world();
    await w.onPhone["memories:write"]([ref("MEMORY.md"), b64("- shop\n"), null], APP);
    const at = join(
      w.phone,
      FOLDER,
      "projects",
      claudeProjectFolder(join(w.phone, "projects/shop")),
      "memory/MEMORY.md",
    );
    expect(readFileSync(at, "utf8")).toBe("- shop\n");
    const base = { [memoryKey(ref("MEMORY.md"))]: "abc" };
    await w.onPhone["memories:saveBase"](["lap", base], APP);
    expect(await w.onPhone["memories:base"](["lap"], APP)).toEqual({ ok: true, base });
    // The wipe runs without a list of projects.
    const wiping = createSecretsStore({ home: w.phone, env: () => ({}), projects: () => ({}) });
    await wiping.wipe("lap");
    expect(existsSync(at)).toBe(false);
    expect(await w.onPhone["memories:base"](["lap"], APP)).toEqual({ ok: true, base: {} });
  });

  // Windows has no folder modes for chmod to set.
  it.skipIf(process.platform === "win32")(
    "gives no list when a folder cannot be read, or the phone would drop its copies",
    async () => {
      const w = world();
      await w.choose(["memories"]);
      const memory = w.memory("shop");
      put(join(memory, "team/rules.md"), "- rules\n");
      chmodSync(join(memory, "team"), 0);
      try {
        expect(await w.onLaptop["memories:list"]([], APP)).toEqual({ ok: false, reason: "failed" });
      } finally {
        chmodSync(join(memory, "team"), 0o700);
      }
    },
  );

  it("knows a memory path", () => {
    expect(isMemoryPath("team/notes.md")).toBe(true);
    for (const path of ["../x.md", "/x.md", ".hidden.md", "x.sh", "a//b.md", "a\\b.md"]) {
      expect(isMemoryPath(path), path).toBe(false);
    }
  });
});

describe("tools", () => {
  const docs = { type: "http", url: "https://docs.example.invalid/mcp" };
  const search = { type: "stdio", command: "/opt/homebrew/bin/npx", args: ["-y", "acme-search"] };

  it("go into the phone's own config, leaving what is the phone's", async () => {
    const w = world();
    put(
      join(w.account, ".claude.json"),
      JSON.stringify({
        oauthAccount: { id: "private" },
        mcpServers: {
          search,
          keyed: { command: "npx", env: { ACME_TOKEN: TOKEN } },
          native: { command: "/usr/local/bin/acme-mcp" },
          here: { type: "http", url: "http://localhost:9000/mcp" },
        },
        projects: {
          [join(w.lap, "shop")]: { mcpServers: { docs } },
          [join(w.lap, "vault")]: { mcpServers: { hidden: docs } },
        },
      }),
    );
    const file = join(w.phone, FOLDER, ".claude.json");
    put(file, JSON.stringify({ userID: "phone", mcpServers: { own: docs } }));
    await w.choose(["tools"]);
    const view = await w.source.view(DESKTOP_ORIGIN);
    expect(view.setup.skipped).toEqual([
      { name: "acme: keyed", why: "secret" },
      { name: "acme: native", why: "program" },
      { name: "acme: here", why: "program" },
    ]);
    const manifest = await w.sync();
    expect(JSON.stringify(manifest)).not.toContain("private");
    const config = () => JSON.parse(readFileSync(file, "utf8"));
    const shop = join(w.phone, "projects/shop");
    expect(config()).toEqual({
      userID: "phone",
      mcpServers: { own: docs, search: { ...search, command: "npx" } },
      projects: { [shop]: { mcpServers: { docs } } },
    });

    // Taken out on the phone: another sync does not bring it back.
    const mine = config();
    delete mine.mcpServers.search;
    put(file, JSON.stringify(mine));
    await w.sync();
    expect(Object.keys(config().mcpServers)).toEqual(["own"]);

    await w.store.drop(
      "lap",
      manifest.items.map((item) => item.id),
      false,
    );
    expect(config().mcpServers).toEqual({ own: docs });
    expect(config().projects[shop].mcpServers).toEqual({});
  });
});

describe("skills", () => {
  it("bring their pictures, and no programs", async () => {
    const w = world();
    const binary = Buffer.from([1, 0, 2, 0, 3]);
    put(join(w.account, "skills/deck/logo.png"), binary);
    put(join(w.account, "skills/deck/tool.so"), binary);
    await w.choose(["skills"]);
    await w.sync();
    const at = join(w.phone, FOLDER, "skills/deck");
    expect(readFileSync(join(at, "logo.png"))).toEqual(binary);
    expect(existsSync(join(at, "tool.so"))).toBe(false);
  });
});

describe("plugins", () => {
  it("are installed once per list, and a failure is tried again later", async () => {
    let clock = 1_000_000;
    let code = 1;
    const ran: string[] = [];
    const list = join(top, ".config/jarvis/terminal-setup/plugins/acme.sh");
    put(list, "#!/bin/sh\n");
    const installer = createPluginInstaller({
      home: top,
      env: () => ({}),
      now: () => clock,
      run: async (_command, args) => {
        ran.push(args[0] as string);
        return { code, stdout: "" };
      },
    });
    expect(await installer.states()).toEqual({ acme: "waiting" });
    await installer.start();
    await installer.start();
    expect(ran).toEqual([list]);
    expect(await installer.states()).toEqual({ acme: "failed" });
    clock += 3_600_000;
    code = 0;
    await installer.start();
    clock += 3_600_000;
    await installer.start();
    expect(ran).toHaveLength(2);
    expect(await installer.states()).toEqual({ acme: "installed" });
    put(list, "#!/bin/sh\n# another\n");
    expect(await installer.states()).toEqual({ acme: "waiting" });
  });
});
