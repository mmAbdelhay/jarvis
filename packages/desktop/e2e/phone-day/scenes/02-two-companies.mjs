// acme and globex at the same time, from the phone: three terminals, two Claude accounts and
// Copilot, a question from one noticed while looking at another, then review, commit, push and
// open the pull request.
import assert from "node:assert/strict";
import { HOMES, sh, sleep, until } from "../lib/world.mjs";

export default async function (day) {
  await day.startCore("laptop");
  // A commit that landed on acme overnight, so there is something to pull.
  sh(
    `cd /tmp; git clone -q /root/remotes/acme/shop.git night; cd night; echo notes > NOTES.md; git add -A; git commit -qm 'night notes'; git push -q`,
  );
  const phone = await day.step("the app pairs with the laptop", () => day.app("laptop"));

  const acme = await day.step("open a terminal in the acme project", () =>
    day.openTerminal(phone, "shop"),
  );
  await day.step("git pull brings the night's commit", async () => {
    await acme.type("git pull && git checkout -b fix/total && echo PULLED-$?");
    await acme.waitFor(/PULLED-0/);
    assert.equal(sh(`cat ${HOMES.laptop}/work/shop/NOTES.md`), "notes");
  });
  await day.step("start Claude in the acme account", async () => {
    await acme.type("claude-acme");
    await acme.waitFor(/account: acme/);
  });
  const globex = await day.step("open a second terminal, in the globex project", () =>
    day.openTerminal(phone, "billing"),
  );
  await day.step("start Claude in the globex account", async () => {
    await globex.type("claude-globex");
    await globex.waitFor(/account: globex/);
  });
  const third = await day.step("open a third terminal for Copilot", () =>
    day.openTerminal(phone, "billing"),
  );
  await day.step("Copilot answers in its own terminal", async () => {
    assert.notEqual(third.key, globex.key);
    await third.type("copilot");
    await third.waitFor(/account: copilot/);
    await third.type("list the endpoints");
    await third.waitFor(/copilot answered: list the endpoints/);
  });

  await day.step("ask each Claude, then look at acme", async () => {
    await sleep(1500);
    await globex.type("summarise the billing module");
    await acme.type("fix the total, it subtracts");
  });
  await day.step("acme's question shows in the phone's chat view", async () => {
    const view = await until(
      () => phone.call("terminal:claudeView", acme.key),
      (v) => v.prompt !== undefined,
      30_000,
    );
    assert.equal(view.kind, "claude", JSON.stringify(view).slice(0, 300));
    assert.match(view.prompt.question, /total\.js/);
  });
  await day.step("each terminal keeps its own account and conversation", async () => {
    const other = await until(
      () => phone.call("terminal:claudeView", globex.key),
      (v) => JSON.stringify(v).includes("globex answered"),
      30_000,
    );
    assert.match(JSON.stringify(other), /globex answered: summarise/);
    assert.doesNotMatch(JSON.stringify(other), /fix the total/);
  });
  await day.step("answer the question from the phone and the file changes", async () => {
    const view = await phone.call("terminal:claudeView", acme.key);
    const answered = await phone.call("terminal:answer", acme.key, 0, view.prompt.options[0].label);
    assert.deepEqual(answered, { ok: true });
    await acme.waitFor(/Changed total\.js/);
    assert.match(sh(`cat ${HOMES.laptop}/work/shop/src/total.js`), /a \+ b/);
  });
  await day.step("a question in globex is noticed while looking at acme", async () => {
    await phone.subscribe([{ ch: "terminal:claudeViewChanged", key: globex.key }]);
    await globex.type("change the total too");
    await until(
      () => phone.call("terminal:claudeView", globex.key),
      (v) => v.prompt !== undefined,
      30_000,
    );
    const view = await phone.call("terminal:claudeView", globex.key);
    await phone.call("terminal:answer", globex.key, 1, view.prompt.options[1].label);
    await globex.waitFor(/Left the file as it was/);
  });

  await day.step(
    "Home's NEEDS YOU shows a question from a Claude started in a terminal",
    async () => {
      await acme.type("change it once more");
      const [asked] = await until(
        () => phone.call("terminal:attention"),
        (list) => list.some((item) => item.paneKey === acme.key),
        30_000,
      ).then((list) => list.filter((item) => item.paneKey === acme.key));
      assert.equal(asked.project, "shop", JSON.stringify(asked));
      assert.equal(asked.agent, "claude-acme");
      assert.match(asked.question, /total\.js/);
      await phone.call("terminal:answer", acme.key, 1, asked.options[1]);
      await until(
        () => phone.call("terminal:attention"),
        (list) => !list.some((item) => item.paneKey === acme.key),
        30_000,
      );
    },
  );
  await day.step("a finished conversation stays in the saved ones", async () => {
    await acme.quit();
    await phone.call("sessions:refresh");
    const saved = await until(
      () => phone.call("history:list", { limit: 30 }),
      (page) => (page.sessions ?? page).some((s) => s.project === "shop"),
      30_000,
    );
    const found = (saved.sessions ?? saved).find((s) => s.project === "shop");
    assert.ok(Date.now() - (found.endedAt ?? found.lastActivityAt) < 24 * 60 * 60 * 1000);
  });

  // Claude has exited: the project itself names the changes.
  const session = { id: "project:shop" };
  await day.step("review the diff on the phone", async () => {
    const changes = await phone.must("git:changes", session.id);
    assert.match(JSON.stringify(changes), /total\.js/);
    const diff = await phone.must("git:diff", session.id, "src/total.js");
    assert.match(JSON.stringify(diff), /return a \+ b/);
  });
  await day.step("stage, commit and push", async () => {
    await phone.must("git:setStaged", session.id, "src/total.js", true);
    await phone.must("git:commit", session.id, "fix: add, not subtract");
    await phone.must("git:push", session.id);
    assert.match(
      sh("git --git-dir=/root/remotes/acme/shop.git log --oneline fix/total"),
      /add, not subtract/,
    );
  });
  await day.step("open the pull request", async () => {
    const made = await phone.must("git:pullRequest", session.id);
    assert.match(JSON.stringify(made), /github\.com\/acme\/shop\/pull\/1/);
    assert.equal(day.prApi.pulls[0].head, "fix/total");
  });
  await day.step("globex's files were not touched by acme's work", async () => {
    assert.equal(sh(`cd ${HOMES.laptop}/work/billing; git status --porcelain`), "");
  });
  await day.step("a question from Copilot gets answer buttons on the phone", async () => {
    await third.type("run the tests");
    const [asked] = await until(
      () => phone.call("terminal:attention"),
      (list) => list.some((item) => item.paneKey === third.key),
      30_000,
    ).then((list) => list.filter((item) => item.paneKey === third.key));
    assert.equal(asked.agent, "copilot", JSON.stringify(asked));
    assert.deepEqual(asked.options, ["Yes", "No"]);
    const answered = await phone.call("terminal:answer", third.key, 1, "No");
    assert.deepEqual(answered, { ok: true });
    await third.waitFor(/copilot did not run it/);
  });
}
