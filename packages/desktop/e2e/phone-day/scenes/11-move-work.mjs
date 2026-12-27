// "Move work": a branch, half-finished files and a Claude chat go to the phone and come back, with
// Claude still at work when the button is pressed, a move cut halfway, and changes on both sides.
import assert from "node:assert/strict";
import { moveWork } from "../lib/app-sync.mjs";
import { HOMES, sh, sleep, until } from "../lib/world.mjs";

const status = (home, dir) => sh(`cd ${dir}; git status --porcelain -uall`, home);

export default async function (day) {
  await day.startCore("laptop");
  await day.startPhone();
  const laptop = await day.step("the app pairs with the laptop", () => day.app("laptop"));
  const phone = await day.step("and with This phone", () => day.app("phone"));
  const LAPTOP = `${HOMES.laptop}/work/shop`;
  const PHONE = "/root/projects/shop";
  const terminal = await day.openTerminal(laptop, "shop");
  let chat;

  await day.step("work half done on the laptop, Claude in the middle of a step", async () => {
    sh(
      "cd ~/work/shop; git checkout -q -b feat/rounding; echo '- totals' >> NOTES.md; git add NOTES.md",
    );
    sh("cd ~/work/shop; echo 'try cents' > ideas.txt");
    await terminal.type("claude-acme");
    await terminal.waitFor(/account: acme/);
    await terminal.type("fix the total");
    await until(
      () => laptop.call("terminal:claudeView", terminal.key),
      (view) => view.prompt,
      30_000,
    );
  });
  await day.step("the move waits while Claude asks something", async () => {
    await assert.rejects(moveWork(laptop, phone, "shop", "laptop"), { reason: "question" });
  });
  await day.step("the button on the laptop asks for it", async () => {
    const view = await laptop.call("terminal:claudeView", terminal.key);
    await laptop.call("terminal:answer", terminal.key, 0, view.prompt.options[0].label);
    await terminal.waitFor(/Changed total\.js|Baked/);
    const shown = await until(
      () => day.cores.laptop.invoke("move:preview", "shop"),
      (p) => p.ok && p.agent === "idle" && p.chats.length > 0,
      30_000,
    );
    assert.equal(shown.branch, "feat/rounding");
    assert.deepEqual([...shown.files].sort(), ["NOTES.md", "ideas.txt", "src/total.js"]);
    assert.ok(shown.ignoredFiles.includes(".env"), JSON.stringify(shown.ignoredFiles));
    chat = shown.chats[0].sessionId;
    const asked = await day.cores.laptop.invoke("move:ask", [
      { project: "shop", to: "phone", chats: [chat] },
    ]);
    assert.equal(asked.ok, true, JSON.stringify(asked));
  });
  const before = status(HOMES.laptop, LAPTOP);

  await day.step("the app carries it, though the laptop drops halfway", async () => {
    const { asks } = await laptop.must("move:asked");
    assert.deepEqual(asks[0].chats, [chat]);
    await laptop.must("move:take", asks[0].id);
    const cut = {
      call: (channel, ...args) => {
        if (channel === "move:settle") throw new Error("cut");
        return laptop.call(channel, ...args);
      },
    };
    await assert.rejects(moveWork(cut, phone, "shop", "laptop", { chats: [chat] }));
    assert.equal(status(HOMES.laptop, LAPTOP), before);
    const moved = await moveWork(laptop, phone, "shop", "laptop", { chats: [chat] });
    assert.equal(moved.branch, "feat/rounding");
    assert.equal(moved.cleared, true, JSON.stringify(moved));
    assert.deepEqual(moved.open, []);
    await laptop.must("move:finish", asks[0].id, { state: "done" });
    chat = moved.chat;
  });
  await day.step("the phone has the branch, the same changes, and not the .env", async () => {
    assert.equal(status(HOMES.phone, PHONE), before);
    assert.equal(sh(`cd ${PHONE}; git branch --show-current`, HOMES.phone).trim(), "feat/rounding");
    assert.equal(sh(`ls ${PHONE}/.env 2>/dev/null || echo none`, HOMES.phone).trim(), "none");
  });
  await day.step(
    "the laptop is clean, its Claude closed and its terminal still there",
    async () => {
      assert.equal(status(HOMES.laptop, LAPTOP), "");
      await terminal.type("echo STILL-$((40 + 2))");
      await terminal.waitFor(/STILL-42/);
      const { projects } = await day.cores.laptop.invoke("move:overview");
      const row = projects.find((p) => p.project === "shop");
      assert.equal(row.place.here, false);
      assert.equal(row.ask, null);
      assert.equal(row.kept[0].kind, "moved");
    },
  );

  await day.step("the chat goes on on the phone", async () => {
    const opened = await phone.must("session:resume", chat, "shop");
    const view = await until(
      () => phone.call("terminal:claudeView", opened.tabId),
      (v) => v.kind !== "none" && JSON.stringify(v).includes("fix the total"),
      30_000,
    );
    assert.match(JSON.stringify(view), /fix the total/);
    sh(
      `cd ${PHONE}; git add -A; git commit -qm 'round the total'; echo later >> ideas.txt`,
      HOMES.phone,
    );
  });
  await day.step("back to the laptop with one press, the chat too", async () => {
    await sleep(1000);
    const shown = await phone.must("move:preview", "shop");
    assert.ok(shown.chats.some((c) => c.sessionId === chat));
    const moved = await moveWork(laptop, phone, "shop", "phone", { chats: [chat] });
    assert.equal(moved.cleared, true, JSON.stringify(moved));
    assert.deepEqual(moved.open, []);
    assert.equal(sh("cd ~/work/shop; git log -1 --format=%s").trim(), "round the total");
    assert.equal(status(HOMES.laptop, LAPTOP), "M ideas.txt");
    assert.equal(status(HOMES.phone, PHONE), "");
  });

  await day.step("changes on both sides: it asks, then keeps both", async () => {
    sh(`cd ${PHONE}; echo phone > ideas.txt`, HOMES.phone);
    await assert.rejects(moveWork(laptop, phone, "shop", "phone"), {
      reason: "both",
      text: "dirty",
    });
    assert.equal(status(HOMES.laptop, LAPTOP), "M ideas.txt");
    const moved = await moveWork(laptop, phone, "shop", "phone", { beside: true });
    assert.equal(moved.saved, true, JSON.stringify(moved));
    assert.equal(sh("cat ~/work/shop/ideas.txt").trim(), "phone");
    sh("cd ~/work/shop; git commit -qam 'from the phone'");
    const { projects } = await day.cores.laptop.invoke("move:overview");
    const kept = projects.find((p) => p.project === "shop").kept.find((k) => k.kind === "saved");
    const back = await day.cores.laptop.invoke("move:restore", "shop", kept.id);
    assert.equal(back.ok, true, JSON.stringify(back));
    assert.match(sh("cat ~/work/shop/ideas.txt"), /later/);
  });
}
