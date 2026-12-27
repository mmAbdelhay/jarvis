// Morning: open the app, see what needs me, read what my colleague wrote while I was away.
import assert from "node:assert/strict";
import { until } from "../lib/world.mjs";

export default async function (day) {
  await day.startCore("laptop");
  const chat = await day.contacts();
  const phone = await day.step("the app pairs with the laptop and signs in", () =>
    day.app("laptop"),
  );
  await chat.say("morning! can you look at the total in the shop?");
  await chat.say("the checkout shows a wrong sum");

  await day.step("people shows both new messages as unread", async () => {
    const summary = await until(
      async () => (await phone.call("chat:list")).find((c) => c.id === chat.conv),
      (c) => /wrong sum/.test(c?.last?.text ?? ""),
      60_000,
    );
    assert.ok(summary.unread >= 2, `unread is ${summary.unread}`);
    assert.match(summary.last.text, /wrong sum/);
  });
  await day.step("activity lists the message as unread", async () => {
    const { entries } = await phone.call("collab:activity", { limit: 50 });
    assert.ok(
      entries.some((e) => !e.read && e.login === "sam"),
      JSON.stringify(entries).slice(0, 400),
    );
  });
  await day.step("the home screen's reads answer", async () => {
    for (const channel of [
      "sessions:list",
      "todos:snapshot",
      "workspace:snapshot",
      "collab:status",
      "call:status",
    ]) {
      await phone.call(channel);
    }
    const projects = await phone.call("projects:list");
    assert.match(JSON.stringify(projects), /shop/);
    assert.match(JSON.stringify(projects), /billing/);
  });
  await day.step("reading the conversation clears it", async () => {
    const messages = await phone.call("chat:messages", { conv: chat.conv, limit: 50 });
    assert.equal(messages.filter((m) => m.from === "sam").length, 3);
    await phone.call("chat:markRead", { conv: chat.conv, scope: "main" });
    const after = (await phone.call("chat:list")).find((c) => c.id === chat.conv);
    assert.equal(after.unread, 0);
  });
  await day.step("a reply reaches sam once", async () => {
    await phone.call("chat:send", { conv: chat.conv, text: "morning, looking now" });
    const seen = await until(
      async () =>
        (await chat.sam.invoke("chat:messages", { conv: chat.conv, limit: 50 })).filter(
          (m) => m.text === "morning, looking now",
        ),
      (l) => l.length > 0,
      60_000,
    );
    assert.equal(seen.length, 1);
  });
}
