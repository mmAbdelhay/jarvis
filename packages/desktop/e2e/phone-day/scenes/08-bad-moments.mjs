// Bad moments: the network drops for 30 seconds, the app goes to the background, the phone's
// Linux restarts, a sign-in expires.
import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { branchWithPr } from "../lib/dev.mjs";
import { HOMES, sh, sleep, until } from "../lib/world.mjs";

export default async function (day) {
  await day.startCore("laptop");
  branchWithPr(day);
  const chat = await day.contacts();
  const laptop = await day.step("the app pairs with the laptop", () => day.app("laptop"));
  const count = async (read, text) => (await read()).filter((m) => m.text === text).length;
  const mine = () => laptop.call("chat:messages", { conv: chat.conv, limit: 100 });
  const sams = () => chat.sam.invoke("chat:messages", { conv: chat.conv, limit: 100 });
  const terminal = await day.openTerminal(laptop, "shop");
  await terminal.type("claude-acme");
  await terminal.waitFor(/account: acme/);

  await day.step("the network drops for 30 seconds in the middle of things", async () => {
    await terminal.type("fix the total");
    await laptop.call("chat:send", { conv: chat.conv, text: "sent just before the tunnel" });
    await laptop.disconnect();
    process.kill(-day.cores.sam.child.pid, "SIGSTOP");
    await sleep(30_000);
    process.kill(-day.cores.sam.child.pid, "SIGCONT");
    await chat.say("sent while you were away");
  });
  await day.step("after it, everything arrives exactly once", async () => {
    await laptop.connect();
    await until(
      () => count(mine, "sent while you were away"),
      (n) => n > 0,
      90_000,
    );
    await until(
      () => count(sams, "sent just before the tunnel"),
      (n) => n > 0,
      90_000,
    );
    await sleep(3000);
    assert.equal(await count(mine, "sent while you were away"), 1);
    assert.equal(await count(sams, "sent just before the tunnel"), 1);
  });
  await day.step("back from the background, the question is still there to answer", async () => {
    await laptop.disconnect();
    await sleep(2000);
    await laptop.connect();
    const view = await until(
      () => laptop.call("terminal:claudeView", terminal.key),
      (v) => v.prompt,
      30_000,
    );
    assert.ok(view.prompt, JSON.stringify(view).slice(0, 300));
    assert.deepEqual(
      await laptop.call("terminal:answer", terminal.key, 0, view.prompt.options[0].label),
      { ok: true },
    );
    await terminal.waitFor(/Changed total\.js|Baked/);
    await terminal.quit();
  });

  await day.step("an expired Claude sign-in is said in the chat view", async () => {
    rmSync(`${HOMES.laptop}/.config/claude-accounts/acme/.credentials.json`);
    await terminal.type("claude-acme");
    await terminal.waitFor(/Not logged in/);
    const view = await until(
      () => laptop.call("terminal:claudeView", terminal.key),
      (v) => v.problem === "signin",
      20_000,
    );
    assert.equal(view.problem, "signin", JSON.stringify(view).slice(0, 300));
  });
  await day.step("signing in again from the phone clears it", async () => {
    await terminal.type("/login");
    await terminal.waitFor(/Login successful/);
    await terminal.quit();
  });
  await day.step("an expired GitHub sign-in is said when opening a pull request", async () => {
    await terminal.type("echo more >> src/total.js && git commit -qam more && echo DONE-$?");
    await terminal.waitFor(/DONE-0/);
    writeFileSync(`${HOMES.laptop}/.gh-expired`, "");
    // No Claude running: the project itself names the repository.
    const result = await laptop.call("git:pullRequest", "project:shop");
    rmSync(`${HOMES.laptop}/.gh-expired`);
    assert.equal(result.ok, false, JSON.stringify(result));
    // The phone offers its Sign in button on these words.
    assert.match(result.text, /gh auth login/, JSON.stringify(result));
    assert.match(sh(`git --git-dir=/root/remotes/acme/shop.git log --oneline fix/total`), /more/);
  });

  await day.startPhone();
  const phone = await day.step("the app pairs with This phone", () => day.app("phone"));
  sh(
    "cd /root/projects; git clone -q https://github.com/acme/billing.git billing 2>/dev/null || true",
    HOMES.phone,
  );
  const local = await day.step("a Claude conversation on This phone", async () => {
    const t = await day.openTerminal(phone, "phone");
    await t.type("claude-acme");
    await t.waitFor(/account: acme/);
    await t.type("remember the word lighthouse");
    await t.waitFor(/acme answered/);
    return t;
  });
  await day.step("the phone's Linux restarts and the app gets back in", async () => {
    await phone.disconnect().catch(() => {});
    await day.cores.phone.stop();
    await day.startPhone();
    await until(
      () =>
        phone.connect().then(
          () => true,
          () => false,
        ),
      (ok) => ok,
      30_000,
    );
    await phone.call("workspace:snapshot");
  });
  await day.check("the conversation is still in History after the restart", async () => {
    await phone.call("sessions:refresh");
    const history = await until(
      async () => JSON.stringify(await phone.call("history:list", { limit: 20 })),
      (text) => text.includes("lighthouse"),
      20_000,
    );
    assert.match(history, /lighthouse/);
  });
  await day.check("the terminal tab is still there after the restart", async () => {
    const { tabs } = await phone.call("workspace:snapshot");
    assert.ok(
      tabs.some((t) => t.id === local.tab.id),
      "the terminal tab is gone and has to be opened again",
    );
  });
}
