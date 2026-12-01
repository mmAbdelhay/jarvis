import type { SessionChanges } from "../git/tracker.js";
import type { ContactState, Role } from "../collab/types.js";

export type Turn = {
  role: "user" | "assistant";
  text: string;
  language: "ar" | "en";
  sessionId?: string;
  agentId?: string;
  model?: string;
  // Set when a turn's tool call means "and show me this": the renderer
  // switches to the Changes view for `sessionId`, selecting `path` when
  // present. This is what makes the git view reachable by voice — without
  // it, a spoken "وريني التغييرات" would answer in words only.
  view?: "changes";
  path?: string;
  at: number;
  // The phone-minted turnId this turn answers, when it was started by a
  // remote voice upload. Correlates a `turn:new` push back to the upload
  // that asked for it (ruling 10); absent for every desktop-originated
  // turn, including a desktop reply to a remote-origin input:send.
  replyTo?: string;
  // Set on an assistant turn that asks the person to confirm an action (I2): the id the
  // desktop's confirm button sends back. Only the latest one is ever live, for 60 seconds.
  confirm?: string;
};

// `inputSchema` maps each input field name to a one-line description the
// brain can use to fill it in correctly (e.g. that `project` must come
// from the known-projects list, or that `sessionId` must come from the
// running-sessions list) — without it the model has no way to know a
// tool's input shape beyond guessing from its name.
export type ToolSpec = {
  name: string;
  description: string;
  inputSchema: Record<string, string>;
};

// A live snapshot of what the brain is allowed to reference by name: the
// project names it may resolve "project" input to, and the sessions it may
// resolve "sessionId" input to. Without this the model has never seen
// these strings and must guess them, which is exactly how "افتح متجر
// سيل" fails to match a project keyed as "acme".
export type BrainSessionSummary = {
  id: string;
  project: string;
  agentId: string;
  state: string;
  summary: string;
  /** The prompt the session is sitting at, when it is at one — the
   *  agent's own question and option labels, numbered from 1 in order. */
  prompt?: { question: string; options: string[] };
};

export type BrainContext = {
  projects: string[];
  sessions: BrainSessionSummary[];
  // Uncommitted work per session. Without this the model cannot answer
  // "which project has changes?" without calling git.status on every session
  // in turn, and cannot pick the right session when the user says
  // "احفظ التغييرات" with two sessions running.
  changes: SessionChanges[];
};

export type BrainReply = {
  text: string;
  toolCalls: { name: string; input: Record<string, unknown> }[];
};

export type Brain = {
  ask(input: {
    text: string;
    tools: readonly ToolSpec[];
    context: BrainContext;
  }): Promise<BrainReply>;
};

// The rooms the brain may act on (A2 Task 4). The desktop wires this to its rooms service and
// contact store; core only decides. `grantAgentChat` is the one role write the brain has, so a
// voice "invite" can never grant more than `agent-chat` (R-A2-3).
export type BrainRoom = { id: string; title: string; closed: boolean };
export type BrainRoomsProject = {
  project: string;
  key: string;
  hosted?: { members: number; rooms: BrainRoom[] };
  remote: {
    host: string;
    status: "ready" | "host-offline" | "not-allowed";
    rooms: BrainRoom[];
  }[];
};
export type BrainRooms = {
  list(): Promise<BrainRoomsProject[]>;
  /** The collab key (git origin) of a known project, undefined when it has none. */
  projectKey(project: string): Promise<string | undefined>;
  create(input: { projectKey: string; title: string }): Promise<{ roomId: string }>;
  contact(
    login: string,
  ): { displayLogin: string; state: ContactState; roles: Record<string, Role> } | undefined;
  /** False while the rooms service is not bound yet (rooms then say they're unavailable). */
  available?(): boolean;
  /**
   * Grants `agent-chat`, reading the contact's role at the moment of writing (I3): never lowers
   * a role, never writes for a contact that is gone or not active.
   */
  grantAgentChat(input: {
    login: string;
    projectKey: string;
  }): Promise<"granted" | "already" | "not-contact" | "not-active">;
  /** Posts as the person; throws when the message was not taken (nothing is queued). */
  post(input: { projectKey: string; host?: string; roomId: string; text: string }): Promise<void>;
};
