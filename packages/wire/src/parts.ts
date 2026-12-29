// Requests and answers in parts. One frame holds at most MAX_TEXT_FRAME_BYTES, and a longer one
// costs the whole connection; a long answer also has to arrive within one request's time. So what
// is copied between two Jarvis cores is cut here, confirmed part by part, and put together on the
// other side before anything acts on it: `rpc:part` carries a request, `rpc:rest` fetches the
// remainder of an answer. The bridge names PART_CHANNEL in its welcome when it understands both.
import { MAX_TEXT_FRAME_BYTES } from "./protocol.js";

export const PART_CHANNEL = "rpc:part";
export const REST_CHANNEL = "rpc:rest";

/** One part. Even at three bytes a character, or with every one escaped, it fits a frame. */
export const PART_CHARS = 262_144;
/** Up to here nothing is cut: a project's own chunks (COPY_CHUNK_BASE64) go as they are. */
export const WHOLE_CHARS = 393_216;
export const MAX_PARTED_CHARS = 16_777_216;
/** What one connection may have half sent or half read. */
const MAX_OPEN = 8;
const MAX_OPEN_CHARS = 2 * MAX_PARTED_CHARS;
const IDLE_MS = 60_000;
/** Room for a frame's own fields around the arguments. */
const FRAME_MARGIN = 1_024;

export type RequestPart = { id: number; ch: string; i: number; n: number; d: string };
export type PartedAnswer = { v: unknown } | { rest: number; n: number };

/** The length in UTF-8, without encoding it. */
export function utf8Length(text: string): number {
  let bytes = text.length;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) continue;
    if (code < 0x800) bytes += 1;
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      // A pair: four bytes for two units.
      bytes += 2;
      i += 1;
    } else bytes += 2;
  }
  return bytes;
}

export const fitsFrame = (text: string, margin = 0): boolean =>
  text.length * 3 + margin <= MAX_TEXT_FRAME_BYTES ||
  utf8Length(text) + margin <= MAX_TEXT_FRAME_BYTES;

/** Never between the two halves of a character: half of one does not survive UTF-8. */
export function cutParts(text: string, size = PART_CHARS): string[] {
  const parts: string[] = [];
  for (let at = 0; at < text.length; ) {
    let end = Math.min(text.length, at + size);
    const last = text.charCodeAt(end - 1);
    if (end < text.length && end - at > 1 && last >= 0xd800 && last <= 0xdbff) end -= 1;
    parts.push(text.slice(at, end));
    at = end;
  }
  return parts;
}

export type PartsResult<E> = { ok: true; value: unknown } | { ok: false; error: E };
export type PartsCall<E, O> = (
  channel: string,
  args: unknown[],
  options?: O,
) => Promise<PartsResult<E>>;

/** `offline`: the connection changed on the way, so ask again. `unsupported`: too long for a
 *  bridge that takes no parts; it was not sent. */
export type PartsError = { kind: "offline" } | { kind: "unsupported" };

let lastId = 0;

/** One call, cut when it has to be. `supported`: the bridge named PART_CHANNEL. */
export async function callInParts<E, O>(
  call: PartsCall<E, O>,
  channel: string,
  args: unknown[],
  options: O | undefined,
  supported: boolean,
): Promise<PartsResult<E | PartsError>> {
  const text = JSON.stringify(args);
  if (!supported) {
    if (!fitsFrame(text, FRAME_MARGIN)) return { ok: false, error: { kind: "unsupported" } };
    return call(channel, args, options);
  }
  if (text.length > MAX_PARTED_CHARS) return { ok: false, error: { kind: "unsupported" } };
  const whole = text.length <= WHOLE_CHARS && fitsFrame(JSON.stringify(text), FRAME_MARGIN);
  const parts = whole ? [text] : cutParts(text);
  lastId += 1;
  const id = lastId;
  let answer: PartedAnswer | undefined;
  for (const [i, d] of parts.entries()) {
    const part: RequestPart = { id, ch: channel, i, n: parts.length, d };
    const sent = await call(PART_CHANNEL, [part], options);
    if (!sent.ok) return i > 0 && isStale(sent.error) ? OFFLINE : sent;
    if (i === parts.length - 1) answer = sent.value as PartedAnswer;
  }
  if (typeof answer !== "object" || answer === null) return OFFLINE;
  if (!("rest" in answer)) return { ok: true, value: answer.v };
  let got = "";
  for (let i = 0; i < answer.n; i += 1) {
    const next = await call(REST_CHANNEL, [answer.rest, i], options);
    if (!next.ok) return isStale(next.error) ? OFFLINE : next;
    if (typeof next.value !== "string") return OFFLINE;
    got += next.value;
  }
  try {
    return { ok: true, value: JSON.parse(got) };
  } catch {
    return OFFLINE;
  }
}

const OFFLINE = { ok: false, error: { kind: "offline" } } as const;

/** The bridge does not know the earlier parts: they went over a connection that has ended. */
const isStale = (error: unknown): boolean =>
  (error as { code?: unknown } | undefined)?.code === "bad-request";

export type Taken =
  | { kind: "more"; got: number }
  | { kind: "call"; ch: string; a: unknown[] }
  | { kind: "refused"; code: "bad-request" | "rate-limited" };

/** One connection's half-sent requests and half-read answers. */
export function createParts(now: () => number, maxArgs: number) {
  const requests = new Map<
    number,
    { ch: string; n: number; parts: string[]; chars: number; at: number }
  >();
  const answers = new Map<number, { parts: string[]; chars: number; at: number }>();
  let lastRest = 0;

  function roomFor(chars: number): boolean {
    let open = 0;
    let held = 0;
    for (const kept of [requests, answers]) {
      for (const [id, entry] of kept) {
        if (now() - entry.at > IDLE_MS) kept.delete(id);
        else {
          open += 1;
          held += entry.chars;
        }
      }
    }
    return open <= MAX_OPEN && held + chars <= MAX_OPEN_CHARS;
  }

  const bad: Taken = { kind: "refused", code: "bad-request" };

  return {
    take(value: unknown, isChannel: (ch: unknown) => ch is string): Taken {
      const { id, ch, i, n, d } = (value ?? {}) as Record<string, unknown>;
      if (!isCount(id) || !isCount(i) || !isCount(n) || n < 1 || i >= n) return bad;
      if (typeof d !== "string" || !isChannel(ch)) return bad;
      if (i === 0) {
        requests.delete(id);
        if (!roomFor(d.length)) return { kind: "refused", code: "rate-limited" };
        requests.set(id, { ch, n, parts: [], chars: 0, at: now() });
      }
      const open = requests.get(id);
      if (open === undefined) return bad;
      if (open.ch !== ch || open.n !== n || open.parts.length !== i) {
        requests.delete(id);
        return bad;
      }
      if (open.chars + d.length > MAX_PARTED_CHARS || !roomFor(d.length)) {
        requests.delete(id);
        return open.chars + d.length > MAX_PARTED_CHARS
          ? bad
          : { kind: "refused", code: "rate-limited" };
      }
      open.parts.push(d);
      open.chars += d.length;
      open.at = now();
      if (open.parts.length < n) return { kind: "more", got: i };
      requests.delete(id);
      try {
        const a: unknown = JSON.parse(open.parts.join(""));
        return Array.isArray(a) && a.length <= maxArgs ? { kind: "call", ch, a } : bad;
      } catch {
        return bad;
      }
    },

    /** Throws when the value cannot be written as JSON. */
    answer(value: unknown): PartedAnswer {
      const text = JSON.stringify(value ?? null);
      // Past the limit it goes in one frame, as it always did.
      if (text.length <= WHOLE_CHARS || !roomFor(text.length)) return { v: value ?? null };
      lastRest += 1;
      const parts = cutParts(text);
      answers.set(lastRest, { parts, chars: text.length, at: now() });
      return { rest: lastRest, n: parts.length };
    },

    rest(id: unknown, i: unknown): string | undefined {
      const open = typeof id === "number" ? answers.get(id) : undefined;
      const part = open !== undefined && isCount(i) ? open.parts[i] : undefined;
      if (open === undefined || part === undefined) return undefined;
      open.at = now();
      if (i === open.parts.length - 1) answers.delete(id as number);
      return part;
    },

    clear(): void {
      requests.clear();
      answers.clear();
    },
  };
}

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
