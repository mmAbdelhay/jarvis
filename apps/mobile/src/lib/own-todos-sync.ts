// The person's own todos, kept the same on the laptop and This phone. The app compares both with
// what they had after the last sync: a change on one side goes to the other, and when both
// changed the two are joined. The laptop refuses to remove anything for a phone.
import type { OwnTodo, OwnTodoList, OwnTodosWaiting, OwnTodoWriteResult } from "@jarvis/wire";
import type { Read } from "./copy-replies";
import { type Side, type TransferDeps, TransferFailed, askCore } from "./transfer";

export type OwnTodosDeps = Pick<TransferDeps, "core" | "sleep">;

/** Of one request; the bridge takes no longer frames. */
const MAX_BATCH_CHARS = 200_000;
const MAX_BATCH = 100;

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
const list = <T>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : []);

function reply<T>(shape: (raw: Record<string, unknown>) => T): Read<T> {
  return (value) => {
    const raw = record(value);
    if (raw.ok !== true) return { ok: false, reason: String(raw.reason ?? "failed"), text: "" };
    return { ok: true, ...shape(raw) };
  };
}

const readList = reply(
  (raw): OwnTodoList => ({
    items: list(raw.items),
    kept: list(raw.kept),
    projects: list(raw.projects),
  }),
);
const readTodos = reply((raw) => ({ todos: list<OwnTodo>(raw.todos) }));
const readResults = reply((raw) => ({ results: list<OwnTodoWriteResult>(raw.results) }));
const readBase = reply((raw) => ({ base: record(raw.base) as Record<string, string> }));
const readWaiting = reply(
  (raw): OwnTodosWaiting => ({
    count: Number(raw.count) || 0,
    titles: list(raw.titles),
    syncedAt: typeof raw.syncedAt === "number" ? raw.syncedAt : null,
  }),
);
const readDone = reply(() => ({}));

/** Both changed it: each part as it was last edited, and everything either side added. */
export function joinTodos(laptop: OwnTodo, phone: OwnTodo): OwnTodo {
  const points = new Map(laptop.points.map((point) => [point.id, point]));
  for (const point of phone.points) {
    const other = points.get(point.id);
    if (other === undefined || point.updatedAt > other.updatedAt) points.set(point.id, point);
  }
  // Each after its parent; one whose parent is on neither side any more has nowhere to go.
  const ordered = [...points.values()].filter((point) => point.id === laptop.id);
  for (let at = 0; at < ordered.length; at += 1) {
    ordered.push(...[...points.values()].filter((p) => p.parentId === ordered[at]?.id));
  }
  const there = new Set(ordered.map((point) => point.id));
  const comments = new Map([...phone.comments, ...laptop.comments].map((c) => [c.id, c]));
  return {
    ...laptop,
    points: ordered,
    comments: [...comments.values()].filter((comment) => there.has(comment.pointId)),
  };
}

type Write = { id: string; todo: OwnTodo | null; expected: string | null };

/** How many todos the laptop did not take: their project is not open to this phone's changes. */
export async function syncOwnTodos(deps: OwnTodosDeps, source: string): Promise<number> {
  const laptop = await askCore(deps, "laptop", "ownTodos:list", [], readList);
  const { base } = await askCore(deps, "phone", "ownTodos:base", [source], readBase);
  const phone = await askCore(deps, "phone", "ownTodos:list", [], readList);
  const there = new Map(laptop.items.map((item) => [item.id, item]));
  const mine = new Map(phone.items.map((item) => [item.id, item]));
  const stays = new Set([...laptop.kept, ...phone.kept]);
  const next = new Map(Object.entries(base));

  const read = async (side: Side, ids: string[]): Promise<Map<string, OwnTodo>> => {
    const found = new Map<string, OwnTodo>();
    let left = ids;
    while (left.length > 0) {
      const { todos } = await askCore(deps, side, "ownTodos:read", [left], readTodos);
      if (todos.length === 0) break;
      for (const todo of todos) found.set(todo.id, todo);
      // Answered in the order asked: what comes after the last one did not fit.
      left = left.slice(left.indexOf((todos.at(-1) as OwnTodo).id) + 1);
    }
    return found;
  };
  const write = async (side: Side, writes: Write[]): Promise<OwnTodoWriteResult[]> => {
    const results: OwnTodoWriteResult[] = [];
    let batch: Write[] = [];
    let size = 0;
    const send = async () => {
      if (batch.length === 0) return;
      const sent = batch;
      batch = [];
      size = 0;
      results.push(...(await askCore(deps, side, "ownTodos:write", [sent], readResults)).results);
    };
    for (const entry of writes) {
      const chars = JSON.stringify(entry).length;
      if (batch.length >= MAX_BATCH || size + chars > MAX_BATCH_CHARS) await send();
      batch.push(entry);
      size += chars;
    }
    await send();
    return results;
  };

  const toLaptop: string[] = [];
  const toPhone: string[] = [];
  const both: string[] = [];
  const gone: Write[] = [];
  for (const id of new Set([...next.keys(), ...there.keys(), ...mine.keys()])) {
    const [l, p, b] = [there.get(id)?.sha256, mine.get(id)?.sha256, next.get(id)];
    if (stays.has(id)) next.delete(id);
    else if (l === p) {
      if (l === undefined) next.delete(id);
      else next.set(id, l);
    } else if (p === undefined) {
      const project = there.get(id)?.project ?? null;
      // Removed here and unchanged there: the laptop keeps it, and it does not come back.
      const removed = b !== undefined && b === l;
      if (!removed && (project === null || phone.projects.includes(project))) toPhone.push(id);
    } else if (l === undefined) {
      if (b === p) gone.push({ id, todo: null, expected: p });
      else toLaptop.push(id);
    } else if (b === l) toLaptop.push(id);
    else if (b === p) toPhone.push(id);
    else both.push(id);
  }

  let refused = 0;
  let done = false;
  try {
    for (const { id, result } of await write("phone", gone)) {
      if (result === "written") next.delete(id);
    }
    const fromPhone = await read("phone", [...toLaptop, ...both]);
    const fromLaptop = await read("laptop", both);
    const out: Write[] = [];
    for (const [id, todo] of fromPhone) {
      const other = fromLaptop.get(id);
      if (both.includes(id) && other === undefined) continue;
      out.push({
        id,
        todo: other === undefined ? todo : joinTodos(other, todo),
        expected: there.get(id)?.sha256 ?? null,
      });
    }
    const back = [...toPhone];
    for (const { id, result, sha256 } of await write("laptop", out)) {
      if (result === "refused") refused += 1;
      if (result !== "written" || sha256 === null) continue;
      if (sha256 === mine.get(id)?.sha256) next.set(id, sha256);
      // Joined, or the laptop kept something the phone had removed.
      else back.push(id);
    }
    const bring = [...(await read("laptop", back))].map(([id, todo]) => ({
      id,
      todo,
      expected: mine.get(id)?.sha256 ?? null,
    }));
    for (const { id, result, sha256 } of await write("phone", bring)) {
      if (result === "written" && sha256 !== null) next.set(id, sha256);
    }
    done = true;
  } finally {
    await askCore(
      deps,
      "phone",
      "ownTodos:saveBase",
      [source, Object.fromEntries(next), done],
      readDone,
    );
  }
  return refused;
}

/** What This phone holds that no laptop has; undefined when it cannot be asked. */
export async function waitingOwnTodos(deps: OwnTodosDeps): Promise<OwnTodosWaiting | undefined> {
  try {
    const answer = await askCore(deps, "phone", "ownTodos:waiting", [], readWaiting);
    return { count: answer.count, titles: answer.titles, syncedAt: answer.syncedAt };
  } catch (error) {
    if (error instanceof TransferFailed) return undefined;
    throw error;
  }
}
