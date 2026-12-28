// One tracker:* call. Every channel answers a TrackerResult, so a refusal is
// data; a bridge failure reads the same way.
import type { TrackerResult } from "@jarvis/core/tracker";
import { type Language, type MessageKey, t } from "./i18n";
import type { RpcClient, RpcResult } from "./rpc-client";

export type TrackerFailureKind = "old" | "other";

export type Answer<T> =
  | { ok: true; value: T }
  | { ok: false; kind: TrackerFailureKind; message: string; key?: MessageKey };

export function readAnswer<T>(value: unknown): Answer<T> {
  const result = value as TrackerResult<T> | null | undefined;
  if (typeof result === "object" && result !== null) {
    if (result.ok === true) return { ok: true, value: result.value };
    if (result.ok === false && typeof result.error?.message === "string") {
      return { ok: false, kind: "other", message: result.error.message };
    }
  }
  return { ok: false, kind: "other", message: "" };
}

export async function askTracker<T>(
  client: Pick<RpcClient, "call">,
  method: string,
  args: unknown[] = [],
): Promise<Answer<T>> {
  return answerOf<T>(await client.call(`tracker:${method}`, args));
}

function answerOf<T>(reply: RpcResult & { key?: MessageKey }): Answer<T> {
  if (reply.ok) return readAnswer<T>(reply.value);
  const { error } = reply;
  if (error.kind !== "remote") {
    const { key } = reply;
    return { ok: false, kind: "other", message: "", ...(key === undefined ? {} : { key }) };
  }
  // An older Jarvis refuses the channel outright.
  const old = error.code === "forbidden" || error.code === "unknown-channel";
  return { ok: false, kind: old ? "old" : "other", message: error.text };
}

type Sender = Pick<RpcClient, "call" | "state">;

/** Something the user does, not reads: it goes out now or never. The client would otherwise keep
 *  it for the next connection, after the user has given up on it. `key` says what became of it
 *  when the connection was the problem. */
export async function sendNow(
  client: Sender,
  channel: string,
  args: unknown[],
): Promise<RpcResult & { key?: MessageKey }> {
  if (client.state() !== "open") {
    return { ok: false, error: { kind: "offline" }, key: "action.offline" };
  }
  const reply = await client.call(channel, args, { whenNotOpen: "reject" });
  const cut = !reply.ok && (reply.error.kind === "offline" || reply.error.kind === "timeout");
  return cut ? { ...reply, key: "action.unsure" } : reply;
}

/** askTracker for an action: see sendNow. */
export async function actTracker<T>(
  client: Sender,
  method: string,
  args: unknown[] = [],
): Promise<Answer<T>> {
  return answerOf<T>(await sendNow(client, `tracker:${method}`, args));
}

export function failureText(
  language: Language,
  failure: Extract<Answer<unknown>, { ok: false }>,
): string {
  if (failure.key !== undefined) return t(language, failure.key);
  if (failure.kind === "old") return t(language, "tracker.tooOld");
  return failure.message || t(language, "tracker.loadFailed");
}
