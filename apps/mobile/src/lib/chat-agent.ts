// @x-agent in the phone's chat (beta 6), as on the laptop: who a message asks, which projects
// that contact granted, the agent's reply line, and the status chip's words. Pure, so it is
// unit tested; app/chat.tsx draws it.
import { type Language, t } from "./i18n";
import type { WorkGrant, WorkSent } from "./work-store";

const ASK_ROLES = new Set(["agent-chat", "propose-edits", "live-edit"]);
/** The same line as @jarvis/core's work.ts (chat-agent.test.ts keeps them equal). */
const AGENT_REPLY_LINE_RE = /^\[Agent reply ([A-Za-z0-9_-]{8,64})\]\n/;

/** The members whose agent `text` mentions (@login-agent, not @login-agentx). */
export function agentMentions(text: string, members: readonly string[], self?: string): string[] {
  const out: string[] = [];
  for (const raw of members) {
    const login = raw.toLowerCase();
    if (login === "" || login === self?.toLowerCase()) continue;
    if (!/^[a-z0-9-]{1,39}$/.test(login)) continue;
    if (new RegExp(`@${login}-agent(?![A-Za-z0-9-])`, "i").test(text)) out.push(login);
  }
  return out;
}

/** What may be asked of that contact's agent, or why not. */
export type AgentAsk =
  | { kind: "ready"; grants: WorkGrant[] }
  | { kind: "older" }
  | { kind: "no-access"; anyGrant: boolean }
  | { kind: "offline" };

export function agentAsk(
  grants: Record<string, WorkGrant[]>,
  login: string,
  online: boolean,
): AgentAsk {
  if (!online) return { kind: "offline" };
  const all = grants[login.toLowerCase()];
  if (all === undefined) return { kind: "older" };
  const usable = all.filter((g) => ASK_ROLES.has(g.role));
  if (usable.length === 0) return { kind: "no-access", anyGrant: all.length > 0 };
  return { kind: "ready", grants: usable };
}

/** `[Agent reply <message id>]` + newline + the reply. */
export function parseAgentReply(text: string): { msg: string; reply: string } | undefined {
  const m = AGENT_REPLY_LINE_RE.exec(text);
  if (m === null) return undefined;
  return { msg: m[1] as string, reply: text.slice(m[0].length) };
}

/** The mention token being typed at the end of the draft ("@bo" → "bo"), if any. */
export function mentionQuery(draft: string): string | undefined {
  const m = /(?:^|\s)@([A-Za-z0-9-]{0,45})$/.exec(draft);
  return m === null ? undefined : (m[1] ?? "");
}

/** The suggestions for a mention query: each member, then their agent. */
export function mentionOptions(query: string, members: readonly string[], self?: string): string[] {
  const q = query.toLowerCase();
  const people = members
    .map((m) => m.toLowerCase())
    .filter((m) => m !== self?.toLowerCase() && /^[a-z0-9-]{1,39}$/.test(m));
  return [...people, ...people.map((m) => `${m}-agent`)].filter((o) => o.startsWith(q)).slice(0, 8);
}

/** The draft with the typed mention replaced by `@option `. */
export function applyMention(draft: string, option: string): string {
  return draft.replace(/@([A-Za-z0-9-]{0,45})$/, `@${option} `);
}

/** The chip under my message that asked an agent. */
export function agentChipText(sent: WorkSent, answered: boolean, language: Language): string {
  const who = t(language, "chat.agentOf", { login: sent.login });
  const state =
    answered || sent.state === "replied"
      ? t(language, "chat.agentAnswered")
      : sent.state === "refused"
        ? t(language, "chat.agentRefused", { reason: refusalWords(sent.detail, language) })
        : sent.state === "in-chat"
          ? t(language, "chat.agentInChat")
          : sent.state === "no-answer"
            ? t(language, "chat.agentNoAnswer")
            : sent.state === "declined" || sent.state === "rejected"
              ? t(language, "chat.agentDeclined")
              : sent.state === "sent" && sent.acked
                ? t(language, "chat.agentWaiting")
                : t(language, "chat.agentSent");
  return `→ ${who} · ${state}`;
}

function refusalWords(detail: string | undefined, language: Language): string {
  switch (detail) {
    case "no-access":
      return t(language, "chat.agentWhy.noAccess");
    case "no-project":
      return t(language, "chat.agentWhy.noProject");
    case "empty":
      return t(language, "chat.agentWhy.empty");
    case "expired":
      return t(language, "chat.agentWhy.expired");
    default:
      return t(language, "chat.agentWhy.other");
  }
}

/**
 * "Ask my agent about this": the typed turn sent to the person's own Jarvis (input:send), with the
 * message and who wrote it, so the answer comes back in the Talk tab. Capped; the text of a
 * contact is quoted as data after a fixed line, never as instructions of its own.
 */
export function askMyAgentText(from: string, text: string): string {
  const quoted = [...text.replace(/\s+/g, " ").trim()].slice(0, 1500).join("");
  return `Explain this chat message from @${from} and suggest a reply. The message, quoted: "${quoted}"`;
}
