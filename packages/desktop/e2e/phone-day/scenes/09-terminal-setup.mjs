// The laptop's terminal setup and a project's secret file, chosen on the laptop and carried to
// This phone by the app's own sync. Tokens never travel with the shell.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { syncMemoriesBetween, syncSecretsBetween } from "../lib/app-secrets.mjs";
import { copyProject } from "../lib/app-sync.mjs";
import { HOMES, sh } from "../lib/world.mjs";

export default async function (day) {
  // Here the accounts exist only as the laptop's own shell makes them.
  for (const name of ["claude-acme", "claude-personal", "claude-globex"])
    rmSync(`/usr/local/bin/${name}`);
  const lap = HOMES.laptop;
  const account = (name) =>
    `alias claude-${name}='CLAUDE_CONFIG_DIR=$HOME/.config/claude-accounts/${name} claude'`;
  const secret = ["made", "up", "value", "000111222333"].join("");
  writeFileSync(
    `${lap}/.bashrc`,
    `${account("acme")}\n${account("globex")}\nalias gs='git status --short'\nexport API_TOKEN=${secret}\n`,
  );
  writeFileSync(`${lap}/.config/claude-accounts/acme/CLAUDE.md`, "Answer in short sentences.\n");
  const acme = "claude-accounts/acme";
  const lapMemory = `${lap}/.config/${acme}/projects/${`${lap}/work/shop`.replace(/[^A-Za-z0-9]/g, "-")}/memory`;
  mkdirSync(lapMemory, { recursive: true });
  writeFileSync(`${lapMemory}/MEMORY.md`, "- [Totals](totals.md)\n");
  writeFileSync(`${lapMemory}/totals.md`, "Totals are in cents.\n");
  writeFileSync(
    `${lap}/.config/${acme}/.claude.json`,
    JSON.stringify({ mcpServers: { docs: { command: "npx", args: ["-y", "acme-docs"] } } }),
  );

  await day.startCore("laptop");
  await day.startPhone({ bare: true });
  const laptop = await day.step("the app pairs with the laptop", () => day.app("laptop"));
  const phone = await day.step("and with This phone", () => day.app("phone"));
  await day.step("the project is copied without its .env, and says so", async () => {
    const offered = await laptop.call("copy:offer", "shop", { have: [] });
    assert.ok(
      JSON.stringify(offered.ignoredFiles).length > 0,
      JSON.stringify(offered).slice(0, 300),
    );
    await laptop.call("copy:close", offered.offerId);
    await copyProject(laptop, phone, "shop", "laptop");
    assert.equal(existsSync(`${HOMES.phone}/projects/shop/.env`), false);
  });

  const view = await day.step(
    "the laptop's settings offer the accounts and shortcuts",
    async () => {
      const seen = await day.cores.laptop.invoke("secrets:view");
      const names = seen.setup.available.shell.map((s) => s.name);
      assert.ok(names.includes("claude-acme") && names.includes("gs"), JSON.stringify(names));
      return seen;
    },
  );
  await day.step("tick accounts, shortcuts, instructions, git and the .env", async () => {
    await day.cores.laptop.invoke("secrets:setTerminal", {
      on: true,
      agents: view.setup.available.agents.map((a) => a.id),
      shell: view.setup.available.shell.map((s) => s.name),
      folders: Object.fromEntries(view.setup.available.folders.map((f) => [f.id, f.parts])),
      git: true,
    });
    await day.cores.laptop.invoke("secrets:setProject", "shop", { on: true, files: [".env"] });
  });
  const summary = await day.step("the app carries them to This phone", () =>
    syncSecretsBetween(laptop, phone),
  );
  await day.step("the .env is there", () => {
    assert.equal(readFileSync(`${HOMES.phone}/projects/shop/.env`, "utf8"), "APP_NAME=shop\n");
  });
  await day.step("no token travelled with the shell", () => {
    assert.equal(
      sh(
        `grep -rl '${secret}' /root --exclude-dir=lap --exclude-dir=remotes | head -5 || true`,
        HOMES.phone,
      ),
      "",
    );
  });
  await day.step("the phone lists which accounts still need a sign-in", async () => {
    const { accounts } = await phone.call("secrets:accounts");
    assert.ok(accounts.length >= 2, JSON.stringify({ accounts, summary }).slice(0, 500));
  });
  for (const name of ["acme", "globex"]) {
    await day.step(
      `claude-${name} works in a terminal on This phone, with its own folder`,
      async () => {
        const terminal = await day.openTerminal(phone, "shop");
        await terminal.type(`claude-${name}`);
        // Its own folder, and its own sign-in: nothing of the laptop's sign-in came over.
        await terminal.waitFor(new RegExp(`account: claude-${name}[\\s\\S]*Not logged in`), 10_000);
        await terminal.type("/login");
        await terminal.waitFor(/Login successful/);
        await terminal.quit();
      },
    );
  }
  const phoneAccount = `${HOMES.phone}/.config/claude-accounts/claude-acme`;
  await day.step("the account's tools came with it", () => {
    const { mcpServers } = JSON.parse(readFileSync(`${phoneAccount}/.claude.json`, "utf8"));
    assert.equal(mcpServers.docs.command, "npx");
  });
  await day.step("its memories are here, and one made here goes back", async () => {
    assert.equal(await syncMemoriesBetween(laptop, phone), 2);
    const folder = `${HOMES.phone}/projects/shop`.replace(/[^A-Za-z0-9]/g, "-");
    const memory = `${phoneAccount}/projects/${folder}/memory`;
    assert.match(readFileSync(`${memory}/totals.md`, "utf8"), /cents/);
    writeFileSync(`${memory}/tax.md`, "Tax is added last.\n");
    await syncMemoriesBetween(laptop, phone);
    assert.match(readFileSync(`${lapMemory}/tax.md`, "utf8"), /added last/);
  });
  await day.step("the account's instructions came with it", () => {
    assert.match(
      readFileSync(`${HOMES.phone}/.config/claude-accounts/claude-acme/CLAUDE.md`, "utf8"),
      /short sentences/,
    );
  });
}
