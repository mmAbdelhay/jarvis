// The laptop is shut for the afternoon. The phone carries on with its own Jarvis: sam's
// messages, a todo, the pull request, a fix pushed from the phone. Then the laptop comes back.
import assert from "node:assert/strict";
import { copyProject, syncPeopleBetween, syncTodosBetween } from "../lib/app-sync.mjs";
import { HOMES, sh, until } from "../lib/world.mjs";

export default async function (day) {
  await day.startCore("laptop");
  const chat = await day.contacts();
  await day.startPhone();
  const laptop = await day.step("the app pairs with the laptop", () => day.app("laptop"));
  const phone = await day.step("and with This phone", () => day.app("phone"));
  const samSees = async (text) =>
    (await chat.sam.invoke("chat:messages", { conv: chat.conv, limit: 200 })).filter(
      (m) => m.text === text,
    ).length;
  const count = async (session, text) =>
    (await session.call("chat:messages", { conv: chat.conv, limit: 200 })).filter(
      (m) => m.text === text,
    ).length;

  await day.step("switch on People on phone at the laptop, naming the phone", async () => {
    const { devices } = await day.cores.laptop.invoke("remote:status");
    const app = devices.find((d) => d.client !== "web");
    await day.cores.laptop.invoke("people:setEnabled", true, app.id);
  });
  await day.step("the app copies people and chats to This phone", async () => {
    const outcome = await syncPeopleBetween(laptop, phone);
    assert.deepEqual(outcome, { done: "synced" });
  });
  await day.step("the app copies the acme project", async () => {
    await copyProject(laptop, phone, "shop", "laptop");
    assert.match(sh(`cat ${HOMES.phone}/projects/shop/src/total.js`), /total/);
  });
  await day.step("a todo from the laptop is on This phone before it goes off", async () => {
    const { lists } = await day.cores.laptop.invoke("todos:snapshot");
    const listId = lists.find((l) => l.project === "shop").id;
    await day.cores.laptop.invoke("todos:addPoint", { listId, title: "check the totals" });
    await syncTodosBetween(laptop, phone);
    const mine = (await phone.call("todos:snapshot")).points;
    assert.equal(mine.filter((p) => p.title === "check the totals").length, 1);
  });
  // Work left half done on the laptop: nothing may touch it.
  sh("cd ~/work/shop; echo '// half done' >> src/total.js; echo scratch > scratch.txt");
  const before = sh(
    "cd ~/work/shop; git status --porcelain; cat src/total.js scratch.txt .env; git rev-parse HEAD",
  );

  await day.step("the laptop goes off", async () => {
    await laptop.disconnect();
    await day.cores.laptop.stop();
  });
  await day.step("This phone takes over on its own", async () => {
    const state = await until(
      () => phone.call("people:state"),
      (s) => s.active,
      90_000,
    );
    assert.equal(state.active, true, JSON.stringify(state));
    await until(
      () => phone.call("collab:status"),
      (s) => s.rendezvous === "ready",
      30_000,
    );
  });
  await day.step("sam's message arrives on the phone", async () => {
    await chat.say("are you still around?");
    const n = await until(
      () => count(phone, "are you still around?"),
      (v) => v > 0,
      90_000,
    );
    assert.equal(n, 1);
  });
  await day.step("the reply reaches sam", async () => {
    await phone.call("chat:send", { conv: chat.conv, text: "yes, from the phone" });
    assert.equal(
      await until(
        () => samSees("yes, from the phone"),
        (n) => n > 0,
        90_000,
      ),
      1,
    );
  });
  await day.step("a todo made and shared from the phone is ticked by sam", async () => {
    const message = (await phone.call("chat:messages", { conv: chat.conv, limit: 50 })).find(
      (m) => m.text === "are you still around?",
    );
    const point = await phone.must("todos:fromMessage", { conv: chat.conv, messageId: message.id });
    const pointId = point.id ?? point.point?.id;
    await phone.must("todos:share", { pointId, conv: chat.conv, assignee: "sam", owner: "me" });
    const theirs = await until(
      async () =>
        (await chat.sam.invoke("todos:snapshot")).points.find((p) => /still around/.test(p.title)),
      (p) => p !== undefined,
      90_000,
    );
    await chat.sam.invoke("todos:updatePoint", theirs.id, { status: "done" });
    const done = await until(
      async () => (await phone.call("todos:snapshot")).points.find((p) => p.id === pointId),
      (p) => p?.status === "done",
      90_000,
    );
    assert.equal(done.status, "done");
  });
  await day.step("own todos on the phone: one ticked, one new, both waiting", async () => {
    const { lists, points } = await phone.call("todos:snapshot");
    const old = points.find((p) => p.title === "check the totals");
    await phone.must("todos:updatePoint", old.id, { status: "done" });
    const listId = lists.find((l) => l.project === "shop").id;
    await phone.must("todos:addPoint", { listId, title: "call the bank" });
    const { count } = await phone.must("ownTodos:waiting");
    assert.equal(count, 2);
  });
  await day.step("work in a terminal on This phone and push it to GitHub", async () => {
    const terminal = await day.openTerminal(phone, "shop");
    await terminal.type(
      "git checkout -q -b feat/phone && sed -i 's/a - b/a + b/' src/total.js && git commit -qam 'fixed on the phone' && git push -q -u origin feat/phone && echo PUSHED-$?",
    );
    await terminal.waitFor(/PUSHED-0/);
    await terminal.type("gh pr create --fill");
    await terminal.waitFor(/acme\/shop\/pull\/1/);
  });
  await day.step("review a project's changes on This phone without a Claude running", async () => {
    sh("cd /root/projects/shop && echo note > NOTE.txt", HOMES.phone);
    const changes = await phone.must("git:changes", "project:shop");
    assert.match(JSON.stringify(changes), /NOTE\.txt/);
    sh("rm /root/projects/shop/NOTE.txt", HOMES.phone);
  });
  await day.check("This phone has the project's own Claude account ready", async () => {
    const terminal = await day.openTerminal(phone, "shop");
    await terminal.type("claude-acme");
    await terminal.waitFor(/account: acme/, 10_000);
    await terminal.quit();
  });

  await day.step("the laptop comes back", async () => {
    await day.startCore("laptop");
    await laptop.connect();
  });
  await day.step("the app hands back what happened on the phone", async () => {
    const outcome = await until(
      () => syncPeopleBetween(laptop, phone),
      (o) => o.done === "synced",
      60_000,
    );
    assert.equal(outcome.done, "synced", JSON.stringify(outcome));
  });
  await day.step("every message is on both sides exactly once", async () => {
    for (const text of ["are you still around?", "yes, from the phone"]) {
      assert.equal(
        await until(
          () => count(laptop, text),
          (n) => n > 0,
          60_000,
        ),
        1,
        `laptop: ${text}`,
      );
      assert.equal(await samSees(text), 1, `sam: ${text}`);
    }
  });
  await day.step("the laptop has the todo, done, once", async () => {
    const points = (await laptop.call("todos:snapshot")).points.filter((p) =>
      /still around/.test(p.title),
    );
    assert.deepEqual(
      points.map((p) => p.status),
      ["done"],
    );
  });
  await day.step("the phone's own todos are on the laptop, once", async () => {
    assert.equal(await syncTodosBetween(laptop, phone), 0);
    await syncTodosBetween(laptop, phone);
    const points = (await laptop.call("todos:snapshot")).points;
    const status = (title) => points.filter((p) => p.title === title).map((p) => p.status);
    assert.deepEqual(status("check the totals"), ["done"]);
    assert.deepEqual(status("call the bank"), ["todo"]);
    assert.equal((await phone.must("ownTodos:waiting")).count, 0);
  });
  await day.step("the phone goes quiet and the laptop is on the relay again", async () => {
    const state = await until(
      () => phone.call("people:state"),
      (s) => !s.active,
      60_000,
    );
    assert.equal(state.active, false);
    await chat.say("welcome back");
    assert.equal(
      await until(
        () => count(laptop, "welcome back"),
        (n) => n > 0,
        90_000,
      ),
      1,
    );
  });
  await day.step("the phone's commit arrives for review", async () => {
    await copyProject(laptop, phone, "shop", "phone");
    const arrived = await laptop.call("copy:arrived", "shop");
    assert.ok(
      arrived.items.some((i) => i.branch === "feat/phone"),
      JSON.stringify(arrived).slice(0, 400),
    );
  });
  await day.step("the laptop's uncommitted work is untouched", async () => {
    assert.equal(
      sh(
        "cd ~/work/shop; git status --porcelain; cat src/total.js scratch.txt .env; git rev-parse HEAD",
      ),
      before,
    );
  });
}
