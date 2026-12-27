// The pull request in the chat with sam: changes asked, Claude fixes, push, whose turn it is,
// approval, then CI and state.
import assert from "node:assert/strict";
import { branchWithPr } from "../lib/dev.mjs";
import { sh, until } from "../lib/world.mjs";

export default async function (day) {
  await day.startCore("laptop");
  const repo = branchWithPr(day);
  const chat = await day.contacts();
  const phone = await day.step("the app pairs with the laptop", () => day.app("laptop"));
  const url = "https://github.com/acme/shop/pull/1";
  let root;
  const mine = async () =>
    (await phone.call("chat:prThreads", {})).find((t) => t.root === root)?.pr;
  const his = async () =>
    (await chat.sam.invoke("chat:prThreads", {})).find((t) => t.root === root)?.pr;
  const turn = (status, who) =>
    until(mine, (p) => p?.status === status && p?.turn === who, 60_000).then((p) => {
      assert.deepEqual([p?.status, p?.turn], [status, who]);
      return p;
    });

  await day.step("share the pull request into the chat and track it", async () => {
    ({ id: root } = await phone.call("chat:send", { conv: chat.conv, text: url }));
    await phone.call("chat:prTrack", { conv: chat.conv, root, on: true });
    assert.equal((await mine())?.mode, "tracking");
  });
  await day.step("sam sees it, tracks it and asks for changes", async () => {
    await until(
      async () =>
        (await chat.sam.invoke("chat:messages", { conv: chat.conv, limit: 50 })).find(
          (m) => m.id === root,
        )?.pr,
      (pr) => pr !== undefined,
      60_000,
    );
    await chat.sam.invoke("chat:prTrack", { conv: chat.conv, root, on: true });
    await chat.say("please round the total to two places", root);
    await chat.sam.invoke("chat:prSetState", { conv: chat.conv, root, state: "changes-requested" });
    day.prApi.review(1, "sam", "CHANGES_REQUESTED");
  });
  await day.step("the thread says it is my turn", () => turn("changes-requested", "me"));
  await day.step("read what sam asked in the thread", async () => {
    const thread = await until(
      () => phone.call("chat:messages", { conv: chat.conv, thread: root, limit: 50 }),
      (m) => m.some((x) => /two places/.test(x.text)),
      60_000,
    );
    assert.ok(thread.some((x) => /two places/.test(x.text)));
  });
  const terminal = await day.step("Claude fixes it in a terminal", async () => {
    const t = await day.openTerminal(phone, "shop");
    await t.type("claude-acme");
    await t.waitFor(/account: acme/);
    await t.type("address the review: round the total");
    const view = await until(
      () => phone.call("terminal:claudeView", t.key),
      (v) => v.prompt,
      30_000,
    );
    await phone.call("terminal:answer", t.key, 0, view.prompt.options[0].label);
    await t.waitFor(/Changed total\.js/);
    await t.quit();
    return t;
  });
  await day.step("commit and push from the terminal", async () => {
    await terminal.type("git commit -qam 'round the total' && git push -q && echo PUSHED-$?");
    await terminal.waitFor(/PUSHED-0/);
    assert.match(sh(`cd ${repo}; git log origin/fix/total --oneline`), /round the total/);
  });
  await day.step("mark it fixed: it is sam's turn", async () => {
    await phone.call("chat:prSetState", { conv: chat.conv, root, state: "fixed" });
    await turn("re-review", "them");
    await until(his, (p) => p?.turn === "me", 60_000).then((p) => assert.equal(p?.turn, "me"));
  });
  await day.step("sam approves and the thread shows it", async () => {
    day.prApi.review(1, "sam", "APPROVED");
    await chat.sam.invoke("chat:prSetState", { conv: chat.conv, root, state: "approved" });
    await turn("approved", "me");
  });
  await day.step("check CI and state from the terminal", async () => {
    await terminal.type("gh pr checks 1");
    const text = await terminal.waitFor(/state: OPEN/);
    assert.match(text, /tests\s+success/);
    assert.match(text, /APPROVED/);
  });
  await day.check("the thread itself shows the CI result", async () => {
    const pr = await mine();
    assert.equal(pr.github, "ok", `the thread could not read GitHub: ${pr.github}`);
    assert.ok(
      Object.keys(pr).some((k) => /checks|rollup|^ci/i.test(k)),
      `no CI field in the thread (${Object.keys(pr).join(", ")}): the phone user has to open a terminal or GitHub`,
    );
  });
}
