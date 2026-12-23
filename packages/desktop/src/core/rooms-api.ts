// A thin client for partyline's MCP tools (create_room, post_message, read_messages, list_tasks,
// add_task) over one stateless JSON-RPC POST per call, with a member token and a base url: the
// local partyline port, or a member proxy that tunnels to a contact's Jarvis. Everything that
// comes back is untrusted text from the room's server: bodies are capped and only strictly
// matched lines are mapped. Tokens are only ever put in the Authorization header. No Electron
// imports.

import { DISPLAY_CONTROLS } from "@jarvis/core";

export type RoomMessage = { seq: number; from: string; text: string; at: number };

/** One room in the list a contact may ask for (ctl room-list → room-rooms). `title` is the title
 *  it was created under through Jarvis: absent for a room an agent made; at most ROOM_TITLE_MAX
 *  characters, DISPLAY_CONTROLS stripped. */
export type ListedRoom = {
  id: string;
  lastSeq: number;
  closed: boolean;
  lastActivity: string;
  title?: string;
};
/** At most this many rooms go to a contact in one room-rooms (fits one ctl frame). */
export const ROOMS_LISTED_MAX = 50;
export const ROOM_TITLE_MAX = 80;
/** C0/C1 controls, bidi marks, zero-width characters and the BOM: never in one line of text a
 *  contact wrote (a name, a title). Message bodies keep newline and tab (see UNSAFE). The pattern
 *  lives in core (room-threads.ts). */
export { DISPLAY_CONTROLS };

export type TaskStatus = "open" | "claimed" | "done" | "confirmed";
export type RoomTask = {
  number: number;
  status: TaskStatus;
  blocked: boolean;
  priority: "low" | "normal" | "high";
  title: string;
  holder?: string;
  createdBy: string;
  due?: string;
  overdue?: true;
  /** The tasks this one waits for that are not confirmed yet (a `blocked` task names them). */
  waitsFor?: number[];
  /** Set by the fix-room api: a task some other task waited for is a human decision. */
  human?: true;
};

/** `refused`: the server answered with a tool error (a closed room, a bad argument). */
export type ApiResult<T> =
  | { kind: "ok"; value: T }
  | { kind: "unauthorized" }
  | { kind: "unreachable" }
  | { kind: "refused" };

export type RoomsApi = {
  call(
    url: string,
    token: string,
    tool: string,
    args: Record<string, unknown>,
  ): Promise<ApiResult<string>>;
  createRoom(url: string, token: string): Promise<ApiResult<string>>;
  /** Throws (before any request) on text that is empty or over MAX_POST_TEXT. */
  post(url: string, token: string, roomId: string, text: string): Promise<ApiResult<number>>;
  read(
    url: string,
    token: string,
    roomId: string,
    since: number,
  ): Promise<ApiResult<RoomMessage[]>>;
  /** The task board. Confirmed tasks are hidden unless `includeConfirmed` is set. */
  tasks(
    url: string,
    token: string,
    roomId: string,
    opts?: { includeConfirmed?: true },
  ): Promise<ApiResult<RoomTask[]>>;
  addTask(url: string, token: string, roomId: string, title: string): Promise<ApiResult<number>>;
};

export const MAX_POST_TEXT = 8000;
export const ROOM_ID = /^[0-9a-f]{32}$/;
/** The guard version reads are tagged with (partyline refuses a read without one). */
export const GUARD_TAG = "0.7.0";
const PAGE = 200;
const MAX_TASKS = 200;
const MAX_TASK_TITLE = 200;
const MAX_BODY = 4 * 1024 * 1024;
const MEMBER = "[a-z0-9][a-z0-9._-]{0,39}";
// Partyline's own notices come from "[board]"; member names cannot contain brackets.
const MESSAGE = new RegExp(`^#(\\d{1,15}) (\\S{1,40}) (\\[board\\]|${MEMBER}): ?(.*)$`);
const TASK =
  /^#(\d{1,9}) \[(open|claimed|done|confirmed)(, blocked)?\] \((low|normal|high)\) (.*)$/;
const MEMBER_ONLY = new RegExp(`^${MEMBER}$`);
// C0/C1 controls (newline and tab stay), bidi marks and zero-width characters.
const UNSAFE =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping them is the point
  /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;
const cleanText = (text: string, max: number): string =>
  Array.from(text.replace(UNSAFE, "")).slice(0, max).join("");

/** The text a person may post: a string with something in it, at most 8000 characters. */
export function checkPostText(text: unknown): string {
  if (typeof text !== "string" || text.trim() === "") throw new Error("Message is empty");
  if (text.length > MAX_POST_TEXT) {
    throw new Error(`Message is longer than ${MAX_POST_TEXT} characters`);
  }
  return text;
}

function checkRoom(roomId: string): void {
  if (!ROOM_ID.test(roomId)) throw new Error("Invalid room id");
}

/** Partyline's read_messages reply (text) through a strict mapper: only `#seq at sender: text`
 *  lines (continuations are indented four spaces) become messages; anything else is dropped. */
export function parseMessages(reply: string, since: number): RoomMessage[] {
  const out: RoomMessage[] = [];
  let open: RoomMessage | undefined;
  let last = since;
  const finish = (): void => {
    if (open !== undefined) out.push(open);
    open = undefined;
  };
  for (const line of reply.split("\n")) {
    const m = MESSAGE.exec(line);
    if (m !== null) {
      finish();
      const seq = Number(m[1]);
      const at = Date.parse(m[2] ?? "");
      if (!Number.isSafeInteger(seq) || seq <= last || Number.isNaN(at)) continue;
      last = seq;
      open = { seq, from: m[3] === "[board]" ? "board" : (m[3] ?? ""), text: m[4] ?? "", at };
    } else if (open !== undefined && line.startsWith("    ")) {
      open.text += `\n${line.slice(4)}`;
    } else {
      // Any other line (the trailer, a blank line, something unindented) ends the message.
      finish();
    }
  }
  finish();
  return out.slice(0, PAGE).map((x) => ({ ...x, text: cleanText(x.text, MAX_POST_TEXT) }));
}

/** Partyline's list_tasks board through a strict mapper. Task text is other agents' writing: a
 *  title holding " | " only cuts its own title short. Continuation lines are never tasks. */
export function parseTasks(reply: string): RoomTask[] {
  const out: RoomTask[] = [];
  for (const line of reply.split("\n")) {
    const m = TASK.exec(line);
    if (m === null) continue;
    const number = Number(m[1]);
    const [title = "", ...fields] = (m[5] ?? "").split(" | ");
    const task: RoomTask = {
      number,
      status: m[2] as TaskStatus,
      blocked: m[3] !== undefined,
      priority: m[4] as RoomTask["priority"],
      title: cleanText(title, MAX_TASK_TITLE),
      createdBy: "",
    };
    for (const field of fields) {
      const holder = /^holder: (.*)$/.exec(field)?.[1];
      const by = /^created by: (.*)$/.exec(field)?.[1];
      const due = /^due: (\d{4}-\d{2}-\d{2})( \(overdue\))?$/.exec(field);
      const waits = /^waits for: (#\d{1,9}(?:, #\d{1,9})*)$/.exec(field)?.[1];
      if (waits !== undefined && task.waitsFor === undefined) {
        task.waitsFor = waits.split(", ").map((n) => Number(n.slice(1)));
        continue;
      }
      if (holder !== undefined && MEMBER_ONLY.test(holder) && task.holder === undefined) {
        task.holder = holder;
      } else if (by !== undefined && MEMBER_ONLY.test(by) && task.createdBy === "") {
        task.createdBy = by;
      } else if (due !== null && task.due === undefined) {
        task.due = due[1] as string;
        if (due[2] !== undefined) task.overdue = true;
      }
    }
    if (task.createdBy === "" || out.some((t) => t.number === number)) continue;
    out.push(task);
    if (out.length >= MAX_TASKS) break;
  }
  return out;
}

async function readCapped(res: Response): Promise<string | undefined> {
  const reader = res.body?.getReader();
  if (reader === undefined) return "";
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_BODY) {
      await reader.cancel().catch(() => undefined);
      return undefined;
    }
    parts.push(value);
  }
  return Buffer.concat(parts).toString("utf8");
}

type RpcResult = { isError?: unknown; content?: { text?: unknown }[] };

/** The JSON-RPC response with id 1, from a plain JSON body or an event stream. */
function rpcResponse(body: string): { result?: RpcResult } | undefined {
  const frames = body
    .split("\n")
    .filter((l) => l.startsWith("data:"))
    .map((l) => l.replace(/^data:\s*/, ""));
  for (const frame of frames.length > 0 ? frames : [body]) {
    try {
      const json = JSON.parse(frame) as { id?: unknown; result?: unknown; error?: unknown };
      if (json.id !== 1) continue;
      if (typeof json.result === "object" && json.result !== null) {
        return { result: json.result as RpcResult };
      }
      if (json.error !== undefined) return {};
    } catch {
      // not a JSON frame
    }
  }
  return undefined;
}

export function createRoomsApi(opts: { fetch?: typeof fetch; timeoutMs?: number } = {}): RoomsApi {
  const doFetch = opts.fetch ?? fetch;

  async function call(
    url: string,
    token: string,
    tool: string,
    args: Record<string, unknown>,
  ): Promise<ApiResult<string>> {
    let res: Response;
    try {
      res = await doFetch(url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          // A kept-alive socket to the member proxy would outlive its tunnel stream and hang.
          connection: "close",
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: tool, arguments: args },
        }),
        signal: AbortSignal.timeout(opts.timeoutMs ?? 5000),
      });
    } catch {
      return { kind: "unreachable" };
    }
    try {
      if (res.status === 401) {
        await res.body?.cancel().catch(() => undefined);
        return { kind: "unauthorized" };
      }
      if (res.status !== 200) {
        await res.body?.cancel().catch(() => undefined);
        return { kind: "unreachable" };
      }
      const body = await readCapped(res);
      if (body === undefined) return { kind: "unreachable" };
      const json = rpcResponse(body);
      if (json === undefined) return { kind: "unreachable" };
      if (json.result === undefined) return { kind: "refused" };
      const first = json.result.content?.[0];
      if (json.result.isError === true) return { kind: "refused" };
      if (typeof first?.text !== "string") return { kind: "unreachable" };
      return { kind: "ok", value: first.text };
    } catch {
      return { kind: "unreachable" };
    }
  }

  function map<T>(r: ApiResult<string>, f: (text: string) => T | undefined): ApiResult<T> {
    if (r.kind !== "ok") return r;
    const value = f(r.value);
    return value === undefined ? { kind: "refused" } : { kind: "ok", value };
  }

  // Through a member proxy every reply text carries the "[partyline] " label (rooms-relabel).
  return {
    call,
    async createRoom(url, token) {
      const r = await call(url, token, "create_room", {});
      return map(r, (text) => /^(?:\[partyline\] )?Room ID: ([0-9a-f]{32})\b/.exec(text)?.[1]);
    },
    async post(url, token, roomId, text) {
      checkRoom(roomId);
      const body = checkPostText(text);
      const r = await call(url, token, "post_message", { room: roomId, text: body });
      return map(r, (reply) => {
        const seq = Number(/^(?:\[partyline\] )?Posted as #(\d{1,15}) /.exec(reply)?.[1]);
        return Number.isSafeInteger(seq) && seq > 0 ? seq : undefined;
      });
    },
    async read(url, token, roomId, since) {
      checkRoom(roomId);
      const r = await call(url, token, "read_messages", {
        room: roomId,
        since,
        limit: PAGE,
        guard: GUARD_TAG,
      });
      return map(r, (text) => parseMessages(text, since));
    },
    async tasks(url, token, roomId, opts) {
      checkRoom(roomId);
      const r = await call(url, token, "list_tasks", {
        room: roomId,
        guard: GUARD_TAG,
        ...(opts?.includeConfirmed === true ? { include_confirmed: true } : {}),
      });
      return map(r, (text) => parseTasks(text));
    },
    async addTask(url, token, roomId, title) {
      checkRoom(roomId);
      const r = await call(url, token, "add_task", { room: roomId, title });
      return map(r, (text) => {
        const n = Number(/^(?:\[partyline\] )?Added task #(\d{1,9})\./.exec(text)?.[1]);
        return Number.isSafeInteger(n) && n > 0 ? n : undefined;
      });
    },
  };
}
