// A todo made from sam's message, shared with him and ticked by him; then a call offered,
// answered and hung up (signalling only: no media in a container).
import assert from "node:assert/strict";
import { until } from "../lib/world.mjs";

export default async function (day) {
  await day.startCore("laptop");
  const chat = await day.contacts();
  const phone = await day.step("the app pairs with the laptop", () => day.app("laptop"));
  const { id: asked } = await chat.say("can you send me the release notes today?");
  await until(
    () => phone.call("chat:messages", { conv: chat.conv, limit: 50 }),
    (m) => m.some((x) => x.id === asked),
    60_000,
  );
  const point = await day.step("make a todo from the message", async () => {
    const made = await phone.must("todos:fromMessage", { conv: chat.conv, messageId: asked });
    assert.match(made.title ?? JSON.stringify(made), /release notes/);
    return made;
  });
  const pointId = point.id ?? point.point?.id;
  await day.step("share it with sam", async () => {
    await phone.must("todos:share", { pointId, conv: chat.conv, assignee: "sam", owner: "me" });
  });
  const theirs = () =>
    until(
      async () =>
        (await chat.sam.invoke("todos:snapshot")).points.find((p) => /release notes/.test(p.title)),
      (p) => p !== undefined,
      60_000,
    );
  await day.step("sam ticks it and the phone sees it done", async () => {
    await chat.sam.invoke("todos:updatePoint", (await theirs()).id, { status: "done" });
    const done = await until(
      async () => (await phone.call("todos:snapshot")).points.find((p) => p.id === pointId),
      (p) => p?.status === "done",
      60_000,
    );
    assert.equal(done.status, "done");
  });
  await day.check("the tick tells me once", async () => {
    const { entries } = await phone.call("collab:activity", { limit: 100 });
    const loud = entries.filter((e) => e.kind === "task" && !e.read);
    assert.equal(loud.length, 1, JSON.stringify(loud).slice(0, 300));
  });

  await phone.subscribe(["call:event"]);
  const call = await day.step("sam rings and the phone sees it ringing", async () => {
    const rang = await chat.sam.invoke("call:start", { logins: ["alex"], kind: "audio" });
    assert.equal(rang.ok, true, JSON.stringify(rang));
    const status = await until(
      () => phone.call("call:status"),
      (s) => s.calls.some((c) => c.call === rang.call && c.phase === "ringing"),
      30_000,
    );
    assert.ok(
      status.calls.some((c) => c.call === rang.call),
      JSON.stringify(status),
    );
    return rang.call;
  });
  await day.step("the phone answers and both sides are in the call", async () => {
    const answered = await phone.call("call:accept", { call });
    assert.equal(answered.ok, true, JSON.stringify(answered));
    const sam = await until(
      () => chat.sam.invoke("call:status"),
      (s) => s.calls.some((c) => c.call === call && c.phase !== "ringing"),
      30_000,
    );
    assert.ok(
      sam.calls.some((c) => c.call === call && c.phase !== "ringing"),
      JSON.stringify(sam),
    );
  });
  await day.step("hang up", async () => {
    await phone.must("call:hangup", { call });
    const sam = await until(
      () => chat.sam.invoke("call:status"),
      (s) => s.calls.length === 0,
      30_000,
    );
    assert.equal(sam.calls.length, 0);
  });
  day.skip(
    "sound and picture",
    "a container has no microphone or camera; the device run and a person check them",
  );
}
