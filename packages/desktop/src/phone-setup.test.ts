// "Terminal setup", laptop side and phone side together, over temporary homes with invented
// accounts, rc files and config folders. Every secret is made up.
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
import { MAX_SETUP_FILE_BYTES } from "@jarvis/wire";
import type { SecretContent, SecretsManifest, SetupChoices } from "@jarvis/wire";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type JarvisConfig, parseConfig } from "./config.js";
import { DESKTOP_ORIGIN, type Origin } from "./dispatch.js";
import { parseSecrets, secretsForFile } from "./phone-secrets-config.js";
import { runQuietly } from "./phone-secrets-run.js";
import { createSecretsSource } from "./phone-secrets-source.js";
import { createSecretsStore } from "./phone-secrets-store.js";
import { phoneAccounts } from "./phone-setup-accounts.js";
import { guardCommand } from "./phone-setup-content.js";
import { isSetupTarget } from "./phone-setup-paths.js";
import { looksSecret } from "./phone-setup-screen.js";
import { parseShell } from "./phone-setup-shell.js";
import { isRemoteAllowed } from "./remote-policy.js";

// The `claude` here is a shell script.
const onWindows = process.platform === "win32";

const PHONE: Origin = { kind: "remote", deviceId: "d1", deviceName: "Phone" };
const TOKEN = `ghp_${"madeUp0123456789".repeat(2)}`;

let top: string;
beforeAll(() => {
  top = realpathSync(mkdtempSync(join(tmpdir(), "setup-")));
});
afterAll(() => rmSync(top, { recursive: true, force: true }));

function put(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

const read = (path: string) => readFileSync(path, "utf8");

function laptop(name: string) {
  const home = join(top, name);
  put(join(home, ".claude/CLAUDE.md"), "Default notes.\n");
  put(join(home, ".claude-acme/CLAUDE.md"), `Notes in ${home}/.claude-acme/notes.\n`);
  put(join(home, ".claude-acme/.credentials.json"), `{"token":"${TOKEN}"}`);
  put(join(home, ".claude-acme/history.jsonl"), "history\n");
  put(
    join(home, ".claude-acme/settings.json"),
    JSON.stringify({
      model: "opus",
      env: { API_KEY: TOKEN },
      apiKeyHelper: "/opt/helper",
      permissions: { allow: ["Bash(ls)", `Bash(curl -H "Authorization: Bearer ${TOKEN}")`] },
      hooks: {
        Stop: [{ hooks: [{ type: "command", command: "acme-notify done" }] }],
        PreToolUse: [{ hooks: [{ type: "command", command: "osascript -e beep" }] }],
      },
    }),
  );
  put(join(home, ".claude-acme/skills/review/SKILL.md"), "Review the change.\n");
  put(join(home, ".claude-acme/skills/leak/SKILL.md"), `Use ${TOKEN} here.\n`);
  put(join(home, "elsewhere.md"), "outside the folder\n");
  symlinkSync(join(home, "elsewhere.md"), join(home, ".claude-acme/skills/review/more.md"));
  put(join(home, ".claude-globex/CLAUDE.md"), `Globex notes are in ${home}/.claude-globex.\n`);
  put(
    join(home, ".claude-globex/plugins/installed_plugins.json"),
    JSON.stringify({ plugins: { "tidy@market": [], "local@here": [] } }),
  );
  put(
    join(home, ".claude-globex/plugins/known_marketplaces.json"),
    JSON.stringify({
      market: { source: { source: "github", repo: "example/market" } },
      here: { source: { source: "directory", path: "/somewhere" } },
    }),
  );
  put(join(home, ".aliases"), "alias gs='git status'\n");
  put(
    join(home, ".bashrc"),
    [
      "source ~/.aliases",
      `alias claude-acme='CLAUDE_CONFIG_DIR=${home}/.claude-acme claude'`,
      `alias claude-globex='CLAUDE_CONFIG_DIR=~/.claude-globex claude'`,
      "alias copy='pbcopy'",
      `alias deploy='TOKEN=${TOKEN} ./deploy'`,
      `export API_TOKEN="${TOKEN}"`,
      'export PATH="$HOME/bin:$PATH"',
      "mkcd() {",
      '  mkdir -p "$1" && cd "$1" # a } in a comment',
      "}",
      "if [ -d /nowhere ]; then",
      "  alias hidden='true'",
      "fi",
      "",
    ].join("\n"),
  );
  put(
    join(home, ".gitconfig"),
    `[user]\n\tname = Alex Example\n\temail = alex@example.invalid\n\tsigningkey = ABC\n[credential]\n\thelper = store\n[url "https://u:${TOKEN}@example.invalid/"]\n\tinsteadOf = x:\n[alias]\n\tst = status -sb\n`,
  );
  return home;
}

function setup(name: string) {
  const from = laptop(`${name}-laptop`);
  const phone = join(top, `${name}-phone`);
  mkdirSync(phone, { recursive: true });
  put(join(phone, ".bashrc"), "# mine\n");
  const env: NodeJS.ProcessEnv = {
    HOME: from,
    PATH: onWindows ? (process.env["PATH"] ?? "") : "/usr/bin:/bin",
    SHELL: "/bin/bash",
    GIT_CONFIG_NOSYSTEM: "1",
  };
  let config: JarvisConfig = parseConfig({
    agents: {
      claude: { command: "claude", default: true },
      acme: { command: "claude-acme", configDir: `${from}/.claude-acme` },
      // Its folder is only in the alias of its name.
      globex: { command: "claude-globex" },
    },
    brain: {},
    projects: {},
  });
  const source = createSecretsSource({
    isPhone: false,
    config: () => config,
    writeConfig: async (update) => {
      config = update(config);
      return { ok: true };
    },
    devices: () => [{ id: "d1", name: "Phone" }],
    env: () => env,
    home: from,
    ledgerPath: join(top, `${name}-ledger.json`),
  });
  put(
    join(phone, ".config/jarvis/jarvis.yaml"),
    "agents:\n  claude:\n    command: claude\n    default: true\nbrain: {}\nprojects: {}\n",
  );
  const store = createSecretsStore({
    home: phone,
    env: () => ({ HOME: phone }),
    projects: () => ({}),
  });
  const sync = async () => {
    const manifest = await source.manifest(PHONE);
    const results: Record<string, string> = {};
    for (const item of manifest.items) {
      const content = (await source.read(PHONE, item.id)) as SecretContent;
      results[item.target] = (
        await store.put({ source: "lap", item: content.item, data: content.data })
      ).result;
    }
    const before = await store.state("lap");
    const allowed = new Set(manifest.items.map((item) => item.id));
    await store.drop(
      "lap",
      before.held.filter((h) => !allowed.has(h.id)).map((h) => h.id),
      false,
    );
    return { manifest, results };
  };
  const choose = (patch: Partial<SetupChoices>) => source.setTerminal(DESKTOP_ORIGIN, patch);
  const everything: SetupChoices = {
    on: true,
    agents: ["acme", "globex"],
    shell: ["gs", "claude-acme", "claude-globex", "mkcd", "PATH", "deploy", "API_TOKEN"],
    folders: {
      acme: ["instructions", "settings", "skills"],
      globex: ["instructions", "plugins"],
    },
    git: true,
  };
  return { from, phone, source, store, sync, choose, everything, config: () => config };
}

const sent = (manifest: SecretsManifest) => manifest.items.map((item) => item.target).sort();

describe("terminal setup: screening and parsing", () => {
  it("matches credentials and not stand-ins", () => {
    for (const text of [
      TOKEN,
      "password=hunter2hunter2",
      "https://user:pass123@example.invalid/x",
      "curl -u alex:s3cretpass https://example.invalid",
      "mysql -uroot -ps3cretpass",
      "Authorization: Bearer abcdefghij0123456789",
      "-----BEGIN OPENSSH PRIVATE KEY-----",
    ]) {
      expect(looksSecret(text), text).toBe(true);
    }
    for (const text of [
      "alias gs='git status'",
      "export TOKEN=$OTHER_TOKEN",
      "password: <your password>",
      "Set the API key: your-key-here",
      "see https://example.invalid/a/very/long/path/to/a/page",
    ]) {
      expect(looksSecret(text), text).toBe(false);
    }
  });

  it("reads definitions at the top level only, without running anything", () => {
    const { items, sources } = parseShell(
      "function up { cd ..; }\nx() {\n cat <<EOF\n}\nEOF\n}\nif true; then alias a=b; fi\nalias z='one\ntwo'\nexport NOW=$(date)\n. \"$HOME/.more\"\n",
    );
    expect(items.map((item) => [item.name, item.kind])).toEqual([
      ["up", "function"],
      ["x", "function"],
      ["z", "alias"],
    ]);
    expect(sources).toEqual(["$HOME/.more"]);
  });

  it("guards a hook's program and script", () => {
    expect(guardCommand("node /root/x.js --a")?.command).toBe(
      "command -v node >/dev/null 2>&1 || exit 0\n[ -e /root/x.js ] || exit 0\nnode /root/x.js --a",
    );
    expect(guardCommand("if true; then x; fi")).toBeUndefined();
  });

  it("writes only under the setup and account folders", () => {
    for (const target of [
      ".bashrc",
      ".ssh/config",
      ".claude/.credentials.json",
      ".claude/skills/../x",
      ".config/claude-accounts/a/history.jsonl",
      ".config/claude-accounts/a/projects/x/memory/MEMORY.md",
      ".config/claude-accounts/a/plugins/x/README.md",
      ".config/claude-accounts/a/rules/run.sh",
      ".config/claude-accounts/a/.hidden/x.md",
    ]) {
      expect(isSetupTarget(target), target).toBe(false);
    }
    expect(isSetupTarget(".config/claude-accounts/a/skills/x/SKILL.md")).toBe(true);
    expect(isSetupTarget(".claude/rules/web/css.md")).toBe(true);
    expect(isSetupTarget(".claude/extra.md")).toBe(true);
  });

  it("keeps the choices in the config and answers only its own window", async () => {
    const { source, choose, everything } = setup("policy");
    await choose(everything);
    await expect(source.setTerminal(PHONE, { on: true })).rejects.toThrow(/only on this computer/);
    expect(isRemoteAllowed("secrets:setTerminal")).toBe(false);
    expect(isRemoteAllowed("secrets:accounts")).toBe(true);
    const written = secretsForFile(parseSecrets({ terminal: everything }, {}), {});
    expect(written?.terminal?.agents).toEqual(["acme", "globex"]);
    expect(parseSecrets({}, {}).terminal).toBeUndefined();
  });
});

describe("terminal setup: laptop to phone", () => {
  it("is off until chosen, and names what can be chosen", async () => {
    const { source } = setup("off");
    expect((await source.manifest(PHONE)).items).toEqual([]);
    const { setup: view } = await source.view(DESKTOP_ORIGIN);
    expect(view.on).toBe(false);
    expect(view.available.agents.map((a) => [a.id, a.folder])).toEqual([
      ["claude", "~/.claude"],
      ["acme", "~/.claude-acme"],
      ["globex", "~/.claude-globex"],
    ]);
    const problems = Object.fromEntries(view.available.shell.map((s) => [s.name, s.problem]));
    expect(problems).toMatchObject({ copy: "mac", deploy: "secret", API_TOKEN: "secret" });
    expect(problems["gs"]).toBeUndefined();
    expect(problems).not.toHaveProperty("hidden");
  });

  it("carries the chosen setup without a single secret, and reports what it left", async () => {
    const { phone, sync, choose, everything } = setup("full");
    const view = (await choose(everything)).setup;
    const { manifest, results } = await sync();
    expect(Object.values(results).every((r) => r === "written")).toBe(true);
    expect(sent(manifest)).toEqual([
      ".config/claude-accounts/acme/CLAUDE.md",
      ".config/claude-accounts/acme/settings.json",
      ".config/claude-accounts/acme/skills/review/SKILL.md",
      ".config/claude-accounts/globex/CLAUDE.md",
      ".config/jarvis/terminal-setup/agents/acme.json",
      ".config/jarvis/terminal-setup/agents/globex.json",
      ".config/jarvis/terminal-setup/gitconfig",
      ".config/jarvis/terminal-setup/plugins/globex.sh",
      ".config/jarvis/terminal-setup/shell.sh",
    ]);
    for (const target of sent(manifest)) expect(read(join(phone, target))).not.toContain(TOKEN);
    expect(view.skipped).toEqual(
      expect.arrayContaining([
        { name: "deploy", why: "secret" },
        { name: "API_TOKEN", why: "secret" },
        { name: "acme: skills/leak/SKILL.md", why: "secret" },
        { name: "acme: skills/review/more.md", why: "outside" },
        { name: "globex: local@here", why: "outside" },
      ]),
    );
    expect(view.hooks).toEqual(
      expect.arrayContaining([
        { name: "acme: PreToolUse", why: "removed" },
        { name: "acme: Stop: acme-notify", why: "guarded" },
      ]),
    );
    const settings = JSON.parse(read(join(phone, ".config/claude-accounts/acme/settings.json")));
    expect(settings.env).toBeUndefined();
    expect(settings.apiKeyHelper).toBeUndefined();
    expect(settings.permissions.allow).toEqual(["Bash(ls)"]);
    expect(settings.hooks.PreToolUse).toEqual([]);
    expect(read(join(phone, ".config/claude-accounts/acme/CLAUDE.md"))).toBe(
      "Notes in /root/.config/claude-accounts/acme/notes.\n",
    );
    expect(read(join(phone, ".config/claude-accounts/globex/CLAUDE.md"))).toBe(
      "Globex notes are in /root/.config/claude-accounts/globex.\n",
    );
    const rc = read(join(phone, ".config/jarvis/terminal-setup/shell.sh"));
    expect(rc).toContain(
      "alias claude-acme='CLAUDE_CONFIG_DIR=/root/.config/claude-accounts/acme claude'",
    );
    expect(rc).toContain("alias gs='git status'");
    expect(rc).toContain("mkcd() {");
    expect(read(join(phone, ".bashrc"))).toMatch(/terminal-setup\/shell\.sh[\s\S]*# mine\n$/);
    const git = read(join(phone, ".config/jarvis/terminal-setup/gitconfig"));
    expect(git).toContain('name = "Alex Example"');
    expect(git).not.toMatch(/helper|signingkey|insteadOf/);
    expect(read(join(phone, ".config/jarvis/jarvis.yaml"))).toContain("claude-account-acme");
    expect(read(join(phone, ".local/bin/claude-account-globex"))).toContain(
      `CLAUDE_CONFIG_DIR='${join(phone, ".config/claude-accounts/globex")}'`,
    );
    expect(read(join(phone, ".config/jarvis/terminal-setup/plugins/globex.sh"))).toContain(
      "claude plugin install 'tidy@market'",
    );
  });

  it("carries the rules folder and what the instructions import, and nothing else", async () => {
    const { from, phone, sync, choose, everything } = setup("rules");
    const acme = join(from, ".claude-acme");
    put(
      join(acme, "CLAUDE.md"),
      [
        "@extra.md and @~/.claude-acme/style/tabs.md",
        "See @../elsewhere.md, @missing.md, @history.jsonl",
        "`@quoted.md`",
        "```",
        "@fenced.md",
        "```",
        "Mail alex@example.md",
        "",
      ].join("\n"),
    );
    put(join(acme, "extra.md"), "More in @style/deep.md and @CLAUDE.md\n");
    put(join(acme, "style/tabs.md"), `Tabs, see ${from}/.claude-acme/extra.md\n`);
    put(join(acme, "style/deep.md"), "Deep.\n");
    put(join(acme, "style/unused.md"), "Not imported.\n");
    for (const name of ["quoted", "fenced"]) put(join(acme, `${name}.md`), "Only an example.\n");
    put(join(acme, "rules/tests.md"), "Name every test.\n");
    put(join(acme, "rules/web/css.md"), "No important.\n");
    put(join(acme, "rules/leak.md"), `Use ${TOKEN}\n`);
    put(join(acme, "rules/run.sh"), "echo no\n");
    const chosen = {
      ...everything,
      agents: ["acme"],
      folders: { acme: ["instructions" as const] },
    };
    const view = (await choose(chosen)).setup;
    const { manifest, results } = await sync();
    expect(Object.values(results).every((r) => r === "written")).toBe(true);
    const own = ".config/claude-accounts/acme/";
    expect(sent(manifest).filter((target) => target.startsWith(own))).toEqual(
      [
        "CLAUDE.md",
        "extra.md",
        "rules/tests.md",
        "rules/web/css.md",
        "style/deep.md",
        "style/tabs.md",
      ].map((path) => own + path),
    );
    expect(read(join(phone, own, "style/tabs.md"))).toBe(
      "Tabs, see /root/.config/claude-accounts/acme/extra.md\n",
    );
    expect(view.skipped).toEqual(
      expect.arrayContaining([
        { name: "acme: rules/leak.md", why: "secret" },
        { name: "acme: @../elsewhere.md", why: "outside" },
      ]),
    );
  });

  it("offers the instructions of an account that has only a rules folder", async () => {
    const { from, source } = setup("only-rules");
    rmSync(join(from, ".claude/CLAUDE.md"));
    put(join(from, ".claude/rules/tests.md"), "Name every test.\n");
    const { setup: view } = await source.view(DESKTOP_ORIGIN);
    expect(view.available.folders.find((folder) => folder.id === "claude")?.parts).toContain(
      "instructions",
    );
  });

  it("does not ask about settings that installing a plugin wrote, only about the person's", async () => {
    const w = setup("plugins");
    await w.choose(w.everything);
    await w.sync();
    const file = join(w.phone, ".config/claude-accounts/acme/settings.json");
    const asked = async () =>
      (await w.store.state("lap")).held
        .filter((h) => h.conflict !== undefined)
        .map((h) => h.target);
    const add = (more: object) =>
      put(file, JSON.stringify({ ...JSON.parse(read(file)), ...more }, null, 2));
    await w.store.duringPlugins(async () => add({ extraKnownMarketplaces: { market: {} } }));
    expect(await asked()).toEqual([]);
    expect(Object.values((await w.sync()).results)).not.toContain("conflict");
    expect(await asked()).toEqual([]);
    // Claude writes the keys back in an order of its own.
    await w.store.duringPlugins(async () => {
      const keys = Object.entries(JSON.parse(read(file)) as object).reverse();
      expect(keys.length).toBeGreaterThan(2);
      put(file, JSON.stringify({ ...Object.fromEntries(keys), enabledPlugins: { a: true } }));
    });
    expect(await asked()).toEqual([]);
    await w.store.duringPlugins(async () => add({ enabledPlugins: {}, model: "mine" }));
    expect(await asked()).toEqual([".config/claude-accounts/acme/settings.json"]);
  });

  it("carries a skill's file of several megabytes, and leaves out a larger one", async () => {
    const w = setup("large");
    const large = `// ${"é".repeat(3_000_000)}\n`;
    put(join(w.from, ".claude-acme/skills/review/layout.mjs"), large);
    put(join(w.from, ".claude-acme/skills/review/huge.mjs"), "x".repeat(MAX_SETUP_FILE_BYTES + 1));
    await w.choose(w.everything);
    const { manifest, results } = await w.sync();
    const target = ".config/claude-accounts/acme/skills/review/layout.mjs";
    expect(results[target]).toBe("written");
    expect(read(join(w.phone, target)) === large).toBe(true);
    expect((await w.store.state("lap")).held.find((h) => h.target === target)?.state).toBe("same");
    expect(sent(manifest).filter((name) => name.endsWith("huge.mjs"))).toEqual([]);
  });

  it("brings the laptop's newer settings after a plugin was installed", async () => {
    const w = setup("plugins-newer");
    await w.choose(w.everything);
    await w.sync();
    const target = ".config/claude-accounts/acme/settings.json";
    const file = join(w.phone, target);
    await w.store.duringPlugins(async () =>
      put(file, JSON.stringify({ ...JSON.parse(read(file)), enabledPlugins: { a: true } })),
    );
    const mine = join(w.from, ".claude-acme/settings.json");
    put(mine, JSON.stringify({ ...JSON.parse(read(mine)), model: "newer" }));
    expect((await w.sync()).results[target]).toBe("written");
    expect(JSON.parse(read(file)).model).toBe("newer");
  });

  it("keeps an edit made on the phone, removes what is unticked, and wipes", async () => {
    const { from, phone, store, sync, choose, everything } = setup("edit");
    await choose(everything);
    await sync();
    const notes = join(phone, ".config/claude-accounts/acme/CLAUDE.md");
    writeFileSync(notes, "mine\n");
    put(join(from, ".claude-acme/CLAUDE.md"), "newer\n");
    expect((await sync()).results[".config/claude-accounts/acme/CLAUDE.md"]).toBe("conflict");
    expect(read(notes)).toBe("mine\n");

    await choose({
      agents: ["globex"],
      shell: ["gs"],
      git: false,
      folders: { acme: ["settings"] },
    });
    await sync();
    expect(read(notes)).toBe("mine\n");
    expect(existsSync(join(phone, ".config/claude-accounts/acme/skills"))).toBe(false);
    expect(existsSync(join(phone, ".local/bin/claude-account-acme"))).toBe(false);
    expect(read(join(phone, ".config/jarvis/jarvis.yaml"))).not.toContain("claude-account-acme");
    expect(existsSync(join(phone, ".gitconfig"))).toBe(false);
    expect(read(join(phone, ".config/jarvis/terminal-setup/shell.sh"))).not.toContain("mkcd");

    await store.wipe("lap");
    expect(existsSync(notes)).toBe(false);
    expect(existsSync(join(phone, ".config/jarvis/terminal-setup/shell.sh"))).toBe(false);
    expect(read(join(phone, ".bashrc"))).toBe("# mine\n");
    expect(read(join(phone, ".config/jarvis/jarvis.yaml"))).not.toContain("globex");
  });

  it.skipIf(onWindows)("asks each CLI's own status command and no file", async () => {
    const home = join(top, "accounts");
    put(
      join(home, "bin/claude"),
      `#!/bin/sh\ncase "$CLAUDE_CONFIG_DIR" in *acme) echo '{"loggedIn":true}';; *) echo '{"loggedIn":false}'; exit 1;; esac\n`,
    );
    chmodSync(join(home, "bin/claude"), 0o755);
    const accounts = await phoneAccounts({
      home,
      env: () => ({ PATH: `${join(home, "bin")}:/bin:/usr/bin` }),
      agents: () => ({
        claude: { command: "claude" },
        acme: { command: "claude-account-acme", configDir: "/x/acme" },
      }),
      run: runQuietly,
    });
    expect(accounts.map((a) => [a.id, a.signedIn, a.signInCommand])).toEqual([
      ["claude", false, "claude auth login"],
      ["acme", true, "CLAUDE_CONFIG_DIR='/x/acme' claude auth login"],
    ]);
  });
});
