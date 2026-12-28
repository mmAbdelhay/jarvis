// The phone app's own people and project sync, run over the two connections the test holds.
import { runMove } from "../app/move-work.mjs";
import { syncOwnTodos } from "../app/own-todos-sync.mjs";
import { syncPeople } from "../app/people-sync.mjs";
import { runTransfer } from "../app/transfer.mjs";
import { sleep } from "./world.mjs";

export function sides(laptop, phone) {
  const core = (session) => ({
    async call(channel, args) {
      try {
        return { ok: true, value: await session.call(channel, ...args) };
      } catch (error) {
        return { ok: false, error: { kind: "remote", code: error.message } };
      }
    },
  });
  const connections = { laptop: core(laptop), phone: core(phone) };
  return { core: async (side) => connections[side], sleep, progress() {}, cancelled: () => false };
}

export const syncPeopleBetween = (laptop, phone) => syncPeople(sides(laptop, phone), "laptop-1");

export const syncTodosBetween = (laptop, phone) => syncOwnTodos(sides(laptop, phone), "laptop-1");

export const copyProject = (laptop, phone, project, from) =>
  runTransfer(
    { kind: "project", project, from, deviceName: from === "laptop" ? "laptop" : "phone" },
    sides(laptop, phone),
  );

export const moveWork = (laptop, phone, project, from, patch = {}) =>
  runMove(
    {
      kind: "move",
      project,
      from,
      deviceName: from === "laptop" ? "laptop" : "phone",
      chats: [],
      ...patch,
    },
    sides(laptop, phone),
  );
