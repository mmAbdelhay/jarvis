// "Secrets on phone", laptop side and phone side together, over real git repositories, temporary
// homes, a stand-in `gh` and made-up values.
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { SecretContent, SecretsManifest } from "@jarvis/wire";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type JarvisConfig, parseConfig } from "./config.js";
import { DESKTOP_ORIGIN, type Origin } from "./dispatch.js";
import { createSecretsHandlers } from "./phone-secrets-channels.js";
import { isProductionName, isSecretEnvName, parseSecrets } from "./phone-secrets-config.js";
import { readPhoneEnv } from "./phone-secrets-env.js";
import { createSecretsSource, type SecretsSource } from "./phone-secrets-source.js";
import { createSecretsStore, type SecretsStore } from "./phone-secrets-store.js";
import { auditPolicyFor, isRemoteAllowed } from "./remote-policy.js";
import { writeSettingsFile } from "./settings-io.js";

// The `gh` here is a shell script, and Windows has no file modes. The phone is Linux.
const onWindows = process.platform === "win32";

const PHONE: Origin = { kind: "remote", deviceId: "d1", deviceName: "Phone" };
const BROWSER: Origin = { kind: "remote", deviceId: "w1", deviceName: "Browser" };
const APP: Origin = { kind: "remote", deviceId: "app", deviceName: "Jarvis app" };
const LAPTOP = "laptop-1";

const FILE_VALUE = "DB_PASSWORD=made-up-file-value";
const TOKEN = "gho_alice_madeupTOKENvalue";
const VAR_VALUE = "made-up-variable-value";
const NPM_VALUE = "made-up-npm-value";
const COMPOSER_VALUE = "made-up-composer-value";
const VALUES = [FILE_VALUE, TOKEN, VAR_VALUE, NPM_VALUE, COMPOSER_VALUE];

const GH = `#!/bin/sh
echo "$@" >> "$HOME/gh-args"
case "$1 $2" in
  "auth status") cat "$HOME/gh-status.json" ;;
  "auth token") for last; do :; done; cat "$HOME/tokens/$last" 2>/dev/null || exit 1 ;;
  "auth login") read token; login=\${token#gho_}; mkdir -p "$HOME/tokens"; printf %s "$token" > "$HOME/tokens/\${login%%_*}" ;;
  "auth logout") for last; do :; done; rm "$HOME/tokens/$last" ;;
esac
`;

let top: string;
let n = 0;

beforeAll(() => {
  top = mkdtempSync(join(tmpdir(), "secrets-"));
});
afterAll(() => rmSync(top, { recursive: true, force: true }));

function put(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

function home(name: string) {
  const dir = join(top, `${n}-${name}`);
  mkdirSync(join(dir, "bin"), { recursive: true });
  put(join(dir, "bin/gh"), GH);
  chmodSync(join(dir, "bin/gh"), 0o755);
  const env: NodeJS.ProcessEnv = {
    HOME: dir,
    PATH: onWindows ? (process.env["PATH"] ?? "") : `${join(dir, "bin")}:/usr/bin:/bin`,
    SHELL: "/bin/sh",
    GIT_CONFIG_NOSYSTEM: "1",
  };
  return { dir, env };
}

function repo(path: string, ignore: string): void {
  mkdirSync(path, { recursive: true });
  execFileSync("git", ["init", "-q", "-b", "main", path]);
  put(join(path, ".gitignore"), ignore);
}

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", [
    "-C",
    cwd,
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@example.invalid",
    ...args,
  ])
    .toString()
    .trim();

type World = ReturnType<typeof world>;

function world() {
  n += 1;
  const lap = home("laptop");
  const phone = home("phone");
  const lapShop = join(lap.dir, "work/shop");
  const phoneShop = join(phone.dir, "projects/shop");
  repo(lapShop, ".env*\n*.local.*\nlinked\nbig.local.txt\n");
  repo(phoneShop, "node_modules/\n");
  put(join(lapShop, ".env"), FILE_VALUE);
  put(join(lapShop, ".env.production"), "PROD=1");
  put(join(lapShop, "tracked.txt"), "in git");
  git(lapShop, "add", "tracked.txt", ".gitignore");
  git(lapShop, "commit", "-qm", "start");
  put(join(lap.dir, "outside.env"), "outside");

  put(join(lap.dir, "tokens/alice"), TOKEN);
  put(join(lap.dir, "tokens/renew"), "ghu_renew_madeup");
  const account = (login: string, more = {}) => ({ login, state: "success", ...more });
  put(
    join(lap.dir, "gh-status.json"),
    JSON.stringify({
      hosts: {
        "github.com": [
          account("alice"),
          account("renew", { refreshable: true }),
          // Company-managed: GitHub adds `_` and the company's short code.
          account("alice_acme"),
        ],
      },
    }),
  );
  put(join(phone.dir, "gh-status.json"), "{}");
  put(
    join(lap.dir, ".npmrc"),
    `color=true\nregistry=https://example.invalid/\n//example.invalid/:_authToken=${NPM_VALUE}\n`,
  );
  put(
    join(lap.dir, ".composer/auth.json"),
    JSON.stringify({
      "http-basic": { "example.invalid": { username: "u", password: COMPOSER_VALUE } },
      "gitlab-oauth": { "gitlab.example.invalid": "renews" },
    }),
  );
  lap.env["MY_TOKEN"] = VAR_VALUE;

  const state = {
    config: {
      projects: { shop: lapShop },
      access: { shop: { phone: "read" } },
      secrets: undefined,
    } as unknown as JarvisConfig,
    devices: [
      { id: "d1", name: "Phone" },
      { id: "w1", name: "Browser", client: "web" as const },
    ],
  };
  const source: SecretsSource = createSecretsSource({
    isPhone: false,
    config: () => state.config,
    writeConfig: async (update) => {
      state.config = update(state.config);
      return { ok: true };
    },
    devices: () => state.devices,
    env: () => lap.env,
    home: lap.dir,
    ledgerPath: join(lap.dir, ".config/jarvis/secrets-sent.json"),
  });
  const store: SecretsStore = createSecretsStore({
    home: phone.dir,
    env: () => phone.env,
    projects: () => ({ shop: phoneShop }),
  });
  return { lap, phone, lapShop, phoneShop, state, source, store };
}

const chooseAll = async (w: World) => {
  await w.source.setProject(DESKTOP_ORIGIN, "shop", { on: true, files: [".env"] });
  await w.source.setSignins(DESKTOP_ORIGIN, {
    github: ["alice", "renew"],
    npm: true,
    composer: true,
    env: ["MY_TOKEN"],
  });
};

/** What the app does with one item. */
async function send(w: World, id: string, replace = false) {
  const content = (await w.source.read(PHONE, id)) as SecretContent;
  return (await w.store.put({ source: LAPTOP, item: content.item, data: content.data, replace }))
    .result;
}

async function sendAll(w: World): Promise<SecretsManifest> {
  const manifest = await w.source.manifest(PHONE);
  for (const item of manifest.items) await send(w, item.id);
  return manifest;
}

const held = async (w: World) => (await w.store.state(LAPTOP)).held;
const heldOne = async (w: World, id: string) => (await held(w)).find((entry) => entry.id === id);

describe("choices", () => {
  it("are all off until chosen, and a damaged section reads as off", () => {
    expect(parseSecrets(undefined, { shop: "/p" })).toEqual({
      projects: {},
      signins: { github: [], npm: false, composer: false, env: [] },
    });
    expect(
      parseSecrets(
        {
          projects: {
            shop: { on: "yes", root: "/p", files: ["../x", "/etc/passwd", ".git/config"] },
          },
          signins: { npm: "true", env: ["PATH", "AWS_SECRET_ACCESS_KEY", "OK_NAME"] },
        },
        { shop: "/p" },
      ),
    ).toEqual({
      projects: { shop: { on: false, root: "/p", files: [] } },
      signins: { github: [], npm: false, composer: false, env: ["OK_NAME"] },
    });
  });

  it("never offers cloud, cluster or Claude sign-ins", () => {
    for (const name of [
      "AWS_PROFILE",
      "GOOGLE_APPLICATION_CREDENTIALS",
      "AZURE_CLIENT_SECRET",
      "KUBECONFIG",
      "ANTHROPIC_API_KEY",
      "CLAUDE_CODE_OAUTH_TOKEN",
      "NODE_OPTIONS",
      "LD_PRELOAD",
    ]) {
      expect(isSecretEnvName(name), name).toBe(false);
    }
    expect(isProductionName(".env.production")).toBe(true);
    expect(isProductionName("STRIPE_LIVE_KEY")).toBe(true);
    expect(isProductionName(".env.products")).toBe(false);
  });

  it("cannot be seen or changed by any remote client", async () => {
    const w = world();
    for (const channel of [
      "secrets:view",
      "secrets:setProject",
      "secrets:setSignins",
      "secrets:forget",
    ]) {
      expect(isRemoteAllowed(channel), channel).toBe(false);
    }
    for (const origin of [PHONE, BROWSER]) {
      await expect(w.source.view(origin)).rejects.toThrow("only on this computer");
      await expect(w.source.setProject(origin, "shop", { on: true })).rejects.toThrow(
        "only on this computer",
      );
      await expect(w.source.setSignins(origin, { npm: true })).rejects.toThrow(
        "only on this computer",
      );
      await expect(w.source.forget(origin, "d1")).rejects.toThrow("only on this computer");
    }
    expect(w.state.config.secrets).toBeUndefined();
  });

  it("ask twice for a production name", async () => {
    const w = world();
    await expect(
      w.source.setProject(DESKTOP_ORIGIN, "shop", { files: [".env.production"] }),
    ).rejects.toThrow("confirm");
    await w.source.setProject(DESKTOP_ORIGIN, "shop", {
      files: [".env.production"],
      confirmed: [".env.production"],
    });
    await expect(w.source.setSignins(DESKTOP_ORIGIN, { env: ["PROD_TOKEN"] })).rejects.toThrow(
      "confirm",
    );
  });

  it.skipIf(onWindows)("show ignored candidate files with names only", async () => {
    const w = world();
    put(join(w.lapShop, "app.local.json"), "{}");
    put(join(w.lapShop, ".env.example"), "X=");
    const view = await w.source.view(DESKTOP_ORIGIN);
    expect(view.projects[0]?.files.map((f) => f.path)).toEqual([
      ".env",
      ".env.production",
      "app.local.json",
    ]);
    expect(view.accounts).toEqual([
      { login: "alice", sendable: true },
      { login: "renew", sendable: false },
      { login: "alice_acme", sendable: true },
    ]);
    expect(JSON.stringify(view)).not.toContain("made-up");
  });
});

describe("what a phone may fetch", () => {
  it("is nothing before anything is chosen", async () => {
    const w = world();
    expect(await w.source.manifest(PHONE)).toEqual({
      items: [],
      unavailable: [],
      signInOnPhone: [],
    });
    expect(await w.source.read(PHONE, "file/shop/.env")).toBeNull();
  });

  it.skipIf(onWindows)("is what was ticked, with the sign-in that renews left out", async () => {
    const w = world();
    await chooseAll(w);
    const manifest = await w.source.manifest(PHONE);
    expect(manifest.items.map((item) => item.id).sort()).toEqual([
      "composer",
      "env/MY_TOKEN",
      "file/shop/.env",
      "github/alice",
      "npm",
    ]);
    expect(manifest.signInOnPhone).toEqual(["renew"]);
    expect(manifest.unavailable).toEqual(["github/renew"]);
    expect(await w.source.read(PHONE, "github/renew")).toBeNull();
    expect(JSON.stringify(manifest)).not.toContain("made-up");
  });

  it("refuses an unticked file, an edited path and an unknown id", async () => {
    const w = world();
    await chooseAll(w);
    for (const id of [
      "file/shop/.env.production",
      "file/shop/../outside.env",
      "file/shop/./.env",
      "file/other/.env",
      "env/HOME",
      "github/bob",
    ]) {
      expect(await w.source.read(PHONE, id), id).toBeNull();
    }
    await w.source.setProject(DESKTOP_ORIGIN, "shop", { files: [] });
    expect(await w.source.read(PHONE, "file/shop/.env")).toBeNull();
  });

  it("is turned away for a browser, this window, an unknown device and the phone's core", async () => {
    const w = world();
    await chooseAll(w);
    for (const origin of [BROWSER, DESKTOP_ORIGIN, APP]) {
      await expect(w.source.manifest(origin)).rejects.toThrow("not allowed");
      await expect(w.source.read(origin, "npm")).rejects.toThrow("not allowed");
      await expect(w.source.ack(origin, { held: [], kept: [] })).rejects.toThrow("not allowed");
    }
  });

  it("is no project file at Live only, when switched off, or when the folder changed", async () => {
    const w = world();
    await chooseAll(w);
    const file = () => w.source.read(PHONE, "file/shop/.env");
    w.state.config = { ...w.state.config, access: {} };
    expect(await file()).toBeNull();
    w.state.config = { ...w.state.config, access: { shop: { phone: "read" } } };
    await w.source.setProject(DESKTOP_ORIGIN, "shop", { on: false });
    expect(await file()).toBeNull();
    await w.source.setProject(DESKTOP_ORIGIN, "shop", { on: true });
    expect(await file()).not.toBeNull();
    // A phone may save settings, and could point the project somewhere else.
    const other = join(w.lap.dir, "other");
    repo(other, ".env\n");
    put(join(other, ".env"), "other");
    w.state.config = { ...w.state.config, projects: { shop: other } };
    expect(await file()).toBeNull();
  });

  it("refuses links out of the project, hard links, tracked, unignored and large files", async () => {
    const w = world();
    const wanted = ["linked", "tracked.txt", "notes.txt", "big.local.txt", "a.local.hard"];
    symlinkSync(join(w.lap.dir, "outside.env"), join(w.lapShop, "linked"));
    put(join(w.lapShop, "notes.txt"), "not ignored");
    put(join(w.lapShop, "big.local.txt"), "x".repeat(1_048_577));
    linkSync(join(w.lap.dir, "outside.env"), join(w.lapShop, "a.local.hard"));
    await w.source.setProject(DESKTOP_ORIGIN, "shop", { on: true, files: wanted });
    for (const path of wanted) {
      expect(await w.source.read(PHONE, `file/shop/${path}`), path).toBeNull();
    }
    const view = await w.source.view(DESKTOP_ORIGIN);
    const problems = Object.fromEntries(
      (view.projects[0]?.files ?? []).map((f) => [f.path, f.problem]),
    );
    expect(problems).toMatchObject({
      linked: "outside",
      "tracked.txt": "tracked",
      "notes.txt": "not-ignored",
      "big.local.txt": "too-large",
      "a.local.hard": "outside",
    });
  });

  it("is checked again at read time", async () => {
    const w = world();
    await chooseAll(w);
    const { items } = await w.source.manifest(PHONE);
    expect(items.some((item) => item.id === "file/shop/.env")).toBe(true);
    git(w.lapShop, "add", "-f", ".env");
    expect(await w.source.read(PHONE, "file/shop/.env")).toBeNull();
    git(w.lapShop, "rm", "-q", "--cached", ".env");
    rmSync(join(w.lapShop, ".env"));
    symlinkSync(join(w.lap.dir, "outside.env"), join(w.lapShop, ".env"));
    expect(await w.source.read(PHONE, "file/shop/.env")).toBeNull();
  });
});

describe.skipIf(onWindows)("on the phone", () => {
  let w: World;
  beforeEach(async () => {
    w = world();
    await chooseAll(w);
    await sendAll(w);
  });

  const mode = (path: string) => statSync(path).mode & 0o777;

  it("arrives private, ignored by git, and only the sign-in lines", async () => {
    const env = join(w.phoneShop, ".env");
    expect(readFileSync(env, "utf8")).toBe(FILE_VALUE);
    expect(mode(env)).toBe(0o600);
    expect(git(w.phoneShop, "status", "--porcelain")).toBe("?? .gitignore");
    expect(readFileSync(join(w.phoneShop, ".git/info/exclude"), "utf8")).toContain("/.env");
    expect(readdirSync(join(w.phoneShop, ".git")).filter((f) => f.endsWith(".tmp"))).toEqual([]);
    expect(readFileSync(join(w.phone.dir, ".npmrc"), "utf8")).toBe(
      `//example.invalid/:_authToken=${NPM_VALUE}\n`,
    );
    expect(mode(join(w.phone.dir, ".npmrc"))).toBe(0o600);
    const composer = readFileSync(join(w.phone.dir, ".config/composer/auth.json"), "utf8");
    expect(composer).toContain(COMPOSER_VALUE);
    expect(composer).not.toContain("gitlab");
    expect(readFileSync(join(w.phone.dir, "tokens/alice"), "utf8")).toBe(TOKEN);
    expect(readFileSync(join(w.phone.dir, "gh-args"), "utf8")).not.toContain("madeup");
    expect(readPhoneEnv(w.phone.dir)).toEqual({ MY_TOKEN: VAR_VALUE });
    expect(mode(join(w.phone.dir, ".config/jarvis/phone-env.json"))).toBe(0o600);
    expect((await held(w)).every((e) => e.state === "same" && e.conflict === undefined)).toBe(true);
  });

  it("leaves the phone's default GitHub account the default", async () => {
    const other = world();
    const status = { hosts: { "github.com": [{ login: "bob", active: true }] } };
    put(join(other.phone.dir, "gh-status.json"), JSON.stringify(status));
    await chooseAll(other);
    await sendAll(other);
    expect(readFileSync(join(other.phone.dir, "gh-args"), "utf8")).toContain(
      "auth switch --hostname github.com --user bob",
    );
    expect(readFileSync(join(w.phone.dir, "gh-args"), "utf8")).not.toContain("switch");
  });

  it("keeps no value in either record", () => {
    for (const path of [
      join(w.phone.dir, ".config/jarvis/phone-secrets.json"),
      join(w.lap.dir, ".config/jarvis/secrets-sent.json"),
    ]) {
      const text = readFileSync(path, "utf8");
      for (const value of VALUES) expect(text).not.toContain(value);
    }
    expect(JSON.stringify(w.state.config)).not.toContain("made-up");
  });

  it("updates when the laptop's changes", async () => {
    put(join(w.lapShop, ".env"), "DB_PASSWORD=made-up-second");
    expect(await send(w, "file/shop/.env")).toBe("written");
    expect(readFileSync(join(w.phoneShop, ".env"), "utf8")).toBe("DB_PASSWORD=made-up-second");
  });

  it("keeps a file changed here, and lets the user choose", async () => {
    const env = join(w.phoneShop, ".env");
    const id = "file/shop/.env";
    put(env, "edited on the phone");
    expect(await heldOne(w, id)).toMatchObject({ state: "edited", conflict: "edited" });
    put(join(w.lapShop, ".env"), "DB_PASSWORD=made-up-second");
    expect(await send(w, id)).toBe("conflict");
    expect(readFileSync(env, "utf8")).toBe("edited on the phone");
    expect(await heldOne(w, id)).toMatchObject({ conflict: "changed" });
    await w.store.keep(LAPTOP, id);
    const kept = await heldOne(w, id);
    expect(kept?.conflict).toBeUndefined();
    expect(kept?.declined).toBeDefined();
    put(join(w.lapShop, ".env"), "DB_PASSWORD=made-up-third");
    expect(await send(w, id)).toBe("conflict");
    expect(await send(w, id, true)).toBe("written");
    expect(readFileSync(env, "utf8")).toBe("DB_PASSWORD=made-up-third");
  });

  it("does not replace a file that was here before anything was sent", async () => {
    await w.source.setProject(DESKTOP_ORIGIN, "shop", { files: [".env", ".env.local"] });
    put(join(w.lapShop, ".env.local"), "laptop's");
    put(join(w.phoneShop, ".env.local"), "phone's own");
    expect(await send(w, "file/shop/.env.local")).toBe("conflict");
    expect((await w.store.drop(LAPTOP, ["file/shop/.env.local"], false)).removed).toEqual([]);
    expect(readFileSync(join(w.phoneShop, ".env.local"), "utf8")).toBe("phone's own");
  });

  it("deletes what was unticked, but not what was changed here", async () => {
    const all = (await held(w)).map((entry) => entry.id);
    put(join(w.phone.dir, ".npmrc"), `//example.invalid/:_authToken=changed\nsave-exact=true\n`);
    const { removed } = await w.store.drop(LAPTOP, all, false);
    expect(removed.sort()).toEqual(["composer", "env/MY_TOKEN", "file/shop/.env", "github/alice"]);
    expect(existsSync(join(w.phoneShop, ".env"))).toBe(false);
    expect(existsSync(join(w.phone.dir, "tokens/alice"))).toBe(false);
    expect(readPhoneEnv(w.phone.dir)).toEqual({});
    expect(await heldOne(w, "npm")).toMatchObject({ conflict: "removed" });
    await w.store.drop(LAPTOP, ["npm"], true);
    expect(readFileSync(join(w.phone.dir, ".npmrc"), "utf8")).toBe("save-exact=true\n");
    expect(await held(w)).toEqual([]);
  });

  it("deletes everything from that laptop when the pairing is gone, changed or not", async () => {
    put(join(w.phoneShop, ".env"), "edited on the phone");
    expect(await w.store.wipe(LAPTOP)).toEqual({ removed: 5, failed: 0 });
    expect(existsSync(join(w.phoneShop, ".env"))).toBe(false);
    expect(existsSync(join(w.phone.dir, ".npmrc"))).toBe(false);
    expect(existsSync(join(w.phone.dir, ".config/composer/auth.json"))).toBe(false);
    expect(existsSync(join(w.phone.dir, "tokens/alice"))).toBe(false);
    expect(readPhoneEnv(w.phone.dir)).toEqual({});
  });

  it("tells the laptop what is waiting to be deleted until it is", async () => {
    const report = async () => {
      const now = await held(w);
      await w.source.ack(PHONE, {
        held: now.map(({ id, kind, target, project }) => ({ id, kind, target, project })),
        kept: now.filter((e) => e.kept).map((e) => e.id),
      });
      return (await w.source.view(DESKTOP_ORIGIN)).phones;
    };
    expect(await report()).toEqual([]);
    await w.source.setProject(DESKTOP_ORIGIN, "shop", { files: [] });
    expect((await report())[0]?.waiting.map((item) => item.id)).toEqual(["file/shop/.env"]);
    await w.store.drop(LAPTOP, ["file/shop/.env"], false);
    expect(await report()).toEqual([]);
    w.state.devices = [];
    const gone = (await w.source.view(DESKTOP_ORIGIN)).phones[0];
    expect(gone).toMatchObject({ removed: true, deviceId: "d1" });
    expect((await w.source.forget(DESKTOP_ORIGIN, "d1")).phones).toEqual([]);
  });

  it("refuses a tracked file, a link out, a path out and a wrong hash", async () => {
    const content = (await w.source.read(PHONE, "file/shop/.env")) as SecretContent;
    const as = (target: string) => ({
      source: LAPTOP,
      data: content.data,
      item: { ...content.item, id: `file/shop/${target}`, target },
    });
    put(join(w.phoneShop, "in-git"), "x");
    git(w.phoneShop, "add", "in-git");
    expect(await w.store.put(as("in-git"))).toEqual({ result: "conflict" });
    await expect(w.store.put({ ...as("in-git"), replace: true })).rejects.toThrow("tracked");
    symlinkSync(w.phone.dir, join(w.phoneShop, "out"));
    await expect(w.store.put(as("out/.env"))).rejects.toThrow("outside");
    await expect(w.store.put(as("../.env"))).rejects.toThrow("invalid");
    await expect(w.store.put(as(".git/hooks/pre-commit"))).rejects.toThrow("invalid");
    await expect(w.store.put({ ...as("x.env"), data: "YWJj" })).rejects.toThrow("bad-hash");
  });
});

describe("channels and logs", () => {
  it("answers the phone channels only to the app of the phone's own core", () => {
    const w = world();
    const handlers = (isPhone: boolean) =>
      createSecretsHandlers({
        isPhone,
        source: w.source,
        store: w.store,
        home: w.phone.dir,
        env: () => w.phone.env,
      });
    for (const channel of [
      "secrets:state",
      "secrets:put",
      "secrets:drop",
      "secrets:sshKey",
    ] as const) {
      expect(() => handlers(false)[channel]([LAPTOP], PHONE)).toThrow("not allowed");
      expect(() => handlers(true)[channel]([LAPTOP], DESKTOP_ORIGIN)).toThrow("not allowed");
    }
  });

  it("puts no value in a log, an error, a refusal or an audit line", async () => {
    const w = world();
    const lines: unknown[] = [];
    const spies = (["log", "warn", "error", "info", "debug"] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation((...args) => void lines.push(args)),
    );
    await chooseAll(w);
    await sendAll(w);
    const handlers = createSecretsHandlers({
      isPhone: true,
      source: w.source,
      store: w.store,
      home: w.phone.dir,
      env: () => w.phone.env,
    });
    // A damaged file full of values: the parse error would quote it.
    put(join(w.phone.dir, ".config/jarvis/phone-secrets.json"), `{ ${TOKEN} ${FILE_VALUE}`);
    const answer = await handlers["secrets:state"]([LAPTOP], APP);
    expect(answer).toEqual({ ok: false, reason: "record-unreadable" });
    put(join(w.lap.dir, ".composer/auth.json"), `{ ${COMPOSER_VALUE}`);
    lines.push(await w.source.manifest(PHONE));
    for (const spy of spies) spy.mockRestore();
    const text = JSON.stringify([lines, answer]);
    for (const value of VALUES) expect(text).not.toContain(value);
    // The bridge's audit writes a channel and an outcome; never an argument for these.
    const none = () => false;
    for (const channel of ["secrets:read", "secrets:put", "secrets:drop", "secrets:keep"]) {
      expect(auditPolicyFor(channel, none)).toBe("always");
    }
  });
});

describe("saving settings", () => {
  it("never changes the choices: the file's own stay", async () => {
    n += 1;
    const { dir } = home("settings");
    const path = join(dir, "jarvis.yaml");
    const chosen = { projects: {}, signins: { github: [], npm: true, composer: false, env: [] } };
    const base = parseConfig({
      agents: { claude: { command: "claude" } },
      projects: { shop: dir },
      brain: { cwd: dir, systemPrompt: "x" },
    });
    await writeSettingsFile(path, { ...base, secrets: chosen }, { writesSecrets: true });
    // A draft, from this window or a phone, that would widen it.
    const wider = { ...chosen, signins: { ...chosen.signins, composer: true } };
    await writeSettingsFile(path, { ...base, secrets: wider });
    await writeSettingsFile(path, { ...base, secrets: {} as never });
    expect(readFileSync(path, "utf8")).toContain("composer: false");
    expect(readFileSync(path, "utf8")).toContain("npm: true");
  });
});
