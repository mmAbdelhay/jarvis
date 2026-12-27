// Slice-1 M2: the collab audit trail. Every contact-facing action taken on this Jarvis — from
// the desktop or a paired phone — gets one line in ~/.config/jarvis/collab/audit.log, written
// through @jarvis/remote's append-only audit log. Only the channel, who asked, the outcome, the
// contact login(s) and the action's own bounded id are recorded: never a message, a diff, a
// path, an invite link or a token.

import type { AuditEvent } from "@jarvis/remote";
import type { DispatchTable, Handler, Origin, TableChannel } from "./dispatch.js";

/** Contact add/approve/block, room join, work card decisions (a diff is applied on approve),
 *  call start/accept, file accept and co-edit seats. */
export const COLLAB_AUDITED_CHANNELS = [
  "collab:acceptInvite",
  "collab:githubConnect",
  "collab:approve",
  "collab:decline",
  "collab:block",
  "collab:unblock",
  "collab:removeContact",
  "collab:setRole",
  "rooms:join",
  "rooms:leave",
  "work:approve",
  "work:reject",
  "people:setEnabled",
  "people:replaceIdentity",
  "people:export",
  "people:merge",
  "people:take",
  "people:wipe",
  "call:start",
  "call:accept",
  "call:handoff",
  "files:accept",
  "coedit:invite",
  "coedit:kick",
  "coedit:join",
  // PR fix rooms: who is let in, which agent gets the room, and the author's push decision.
  "fixroom:open",
  "fixroom:setMembers",
  "fixroom:join",
  "fixroom:decline",
  "fixroom:connect",
  "fixroom:disconnect",
  "fixroom:decidePush",
] as const satisfies readonly TableChannel[];

type CollabAuditEvent = Extract<AuditEvent, { kind: "collab" }>;

const LOGIN = /^[A-Za-z0-9-]{1,39}$/;
const ID = /^[A-Za-z0-9_.:-]{1,64}$/;
/** The bounded id fields an audited channel's input may carry (card, coedit session, transfer, call). */
const ID_KEYS = ["id", "sid", "xfer", "call", "team", "sessionId"] as const;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const login = (v: unknown): string | undefined =>
  typeof v === "string" && LOGIN.test(v) ? v.toLowerCase() : undefined;

function loginsOf(input: unknown, result: unknown): string | undefined {
  if (isRecord(input)) {
    const one = login(input["login"]) ?? login(input["host"]);
    if (one) return one;
    const many = input["logins"] ?? input["members"];
    if (Array.isArray(many)) {
      const all = many.map(login).filter((l): l is string => l !== undefined);
      if (all.length > 0) return all.join(",");
    }
  }
  // collab:acceptInvite names the contact only in its result.
  const contact = isRecord(result) ? result["contact"] : undefined;
  return isRecord(contact) ? login(contact["login"]) : undefined;
}

function idOf(input: unknown): string | undefined {
  if (!isRecord(input)) return undefined;
  for (const key of ID_KEYS) {
    const v = input[key];
    if (typeof v === "string" && ID.test(v)) return v;
  }
  return undefined;
}

const originOf = (origin: Origin): string =>
  origin.kind === "remote" ? `remote:${origin.deviceId}` : "desktop";

/** A result of `{ ok: false }` (or `{ error }`, the fix rooms' shape) is a refusal the handler
 *  returned rather than threw. */
const refused = (result: unknown): boolean =>
  isRecord(result) && (result["ok"] === false || typeof result["error"] === "string");

/** Wraps the audited channels of `table` so each call records one line once it settles. */
export function withCollabAudit(
  table: DispatchTable,
  record: (event: CollabAuditEvent) => void,
): DispatchTable {
  const wrapped: Record<string, Handler> = { ...table };
  for (const channel of COLLAB_AUDITED_CHANNELS) {
    const inner = table[channel];
    wrapped[channel] = async (args, origin) => {
      const input = args[0];
      const line = (outcome: CollabAuditEvent["outcome"], result?: unknown): void => {
        const who = loginsOf(input, result);
        const id = idOf(input);
        record({
          kind: "collab",
          channel,
          origin: originOf(origin),
          outcome,
          ...(who ? { login: who } : {}),
          ...(id ? { id } : {}),
        });
      };
      let result: unknown;
      try {
        result = await inner(args, origin);
      } catch (error) {
        line("error");
        throw error;
      }
      line(refused(result) ? "refused" : "ok", result);
      return result;
    };
  }
  return wrapped as DispatchTable;
}
