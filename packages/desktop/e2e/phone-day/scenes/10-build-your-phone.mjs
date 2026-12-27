// "Build your phone": the laptop finds what two accounts' skills need, the person sends it, and
// the phone installs it after a yes. Each account gets only its own guide.
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { syncSecretsBetween } from "../lib/app-secrets.mjs";
import { HOMES } from "../lib/world.mjs";

const put = (path, text) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};

export default async function (day) {
  const accounts = `${HOMES.laptop}/.config/claude-accounts`;
  put(
    `${accounts}/acme/skills/start-shop/SKILL.md`,
    "---\nname: start-shop\n---\n```bash\ndocker compose up -d mysql\nphp artisan serve\n```\n",
  );
  put(
    `${accounts}/globex/skills/totals/SKILL.md`,
    "---\nname: totals\n---\nRead them with `jq .total data.json`.\n",
  );
  // No network in here: a Debian that says what it was asked for.
  const asked = "/tmp/asked-of-apt";
  put("/usr/local/bin/apt-get", `#!/bin/sh\necho "$@" >> ${asked}\n`);
  chmodSync("/usr/local/bin/apt-get", 0o755);

  await day.startCore("laptop");
  await day.startPhone({ bare: true });
  const laptop = await day.app("laptop");
  const phone = await day.app("phone");
  const core = day.cores.laptop;
  const ids = ["claude-acme", "claude-globex"];

  const found = await day.step("the laptop finds what the skills need", async () => {
    const found = await core.invoke("parts:find", { accounts: ids, projects: [] });
    const parts = found.parts.map((part) => part.id);
    for (const id of ["apt:jq", "pack:php"]) assert.ok(parts.includes(id), parts.join(" "));
    return found;
  });
  await day.step("the person sends it, without PHP", async () => {
    const ticked = ["apt:jq"];
    const again = await core.invoke("parts:find", { accounts: ids, projects: [], ticked });
    const guides = Object.fromEntries(
      Object.entries(again.guides).map(([id, { guide }]) => [id, guide]),
    );
    const choices = { accounts: ids, projects: [], parts: found.parts, ticked, guides };
    assert.deepEqual(await core.invoke("parts:save", choices), { ok: true });
    const { setup } = await core.invoke("secrets:view");
    const folders = setup.available.folders.map((f) => [f.id, f.parts]);
    await core.invoke("secrets:setTerminal", {
      on: true,
      agents: ids,
      shell: setup.available.shell.map((s) => s.name),
      folders: Object.fromEntries(folders),
      git: true,
    });
  });
  const list = await day.step("the phone holds the list, and waits for a yes", async () => {
    await syncSecretsBetween(laptop, phone);
    const state = await phone.call("parts:state");
    assert.equal(state.accepted, false);
    assert.deepEqual(state.own, [{ package: { from: "apt", name: "jq" }, state: "waiting" }]);
    assert.throws(() => readFileSync(asked));
    return state;
  });
  await day.step("after the yes it is installed, by its plain name", async () => {
    assert.deepEqual(await phone.call("parts:accept", list.key), { ok: true });
    for (let i = 0; i < 40; i += 1) {
      if ((await phone.call("parts:state")).own[0].state === "installed") break;
      await new Promise((done) => setTimeout(done, 250));
    }
    assert.equal((await phone.call("parts:state")).own[0].state, "installed");
    assert.match(readFileSync(asked, "utf8"), /^install .* -- jq$/m);
  });
  await day.step("each account has only its own guide, and the laptop has none", () => {
    const read = (home, name) => {
      try {
        return readFileSync(`${home}/.config/claude-accounts/${name}/CLAUDE.md`, "utf8");
      } catch {
        return "";
      }
    };
    const { phone: there, laptop: here } = HOMES;
    assert.match(read(there, "claude-acme"), /start-shop/);
    assert.doesNotMatch(read(there, "claude-globex"), /start-shop/);
    for (const name of ["acme", "globex"]) assert.doesNotMatch(read(here, name), /Android/);
  });
}
