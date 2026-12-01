import type { AgentConfig } from "../registry/types.js";
import type { AgentRegistry } from "../registry/registry.js";
import type { SessionManager } from "../session/manager.js";
import { sessionLabel } from "../session/label.js";
import { readPrompt } from "../session/awaiting-input.js";
import type { GitProvider, GitWorktrees } from "../git/types.js";
import type { SessionChanges } from "../git/tracker.js";
import {
  gitChangesText,
  gitCommitText,
  gitDiffOpenedText,
  gitFailureText,
} from "../git/messages.js";
import type { ProviderStatus } from "../providers/types.js";
import { providerReportText } from "../providers/messages.js";
import { decide } from "../collab/roles.js";
import type {
  Brain,
  BrainContext,
  BrainReply,
  BrainRoom,
  BrainRooms,
  BrainRoomsProject,
  ToolSpec,
  Turn,
} from "./types.js";
import { at, cleanPost, POST_QUOTE_MAX, ROOM_MESSAGES } from "./room-messages.js";

const TOOLS = [
  {
    name: "session.start",
    description: "Start an agent session in a project, and give the agent its first instruction",
    inputSchema: {
      project: "Name of the project to open, from the list of known projects",
      agent: "(optional) explicit agent id to use instead of routing",
      task: "(optional) what the user asked that session to do, in their own words and their own language — typed into the agent once it is ready. Pass it whenever the user asked for work, not just for a session; leave it out only when they asked for nothing more than an open session",
      isolated:
        '(optional) "yes" to give this session its own git worktree and branch, so it cannot collide with other sessions in the same project. Pass it when the user asks for a separate, parallel or isolated copy',
    },
  },
  {
    name: "session.send",
    description: "Send text to a running session",
    inputSchema: {
      sessionId: "id of a running session, from the list of running sessions",
      text: "text to send to that session",
    },
  },
  {
    name: "session.answer",
    description:
      "Answer the prompt a session is waiting at, by choosing one of the options that session's prompt lists",
    inputSchema: {
      sessionId: "id of a session that is waiting at a prompt, from the list of running sessions",
      option:
        "the number of the option to choose, as listed in that session's prompt, starting at 1",
    },
  },
  {
    name: "session.kill",
    description: "Stop a running session",
    inputSchema: {
      sessionId: "id of a running session, from the list of running sessions",
    },
  },
  {
    name: "git.status",
    description: "Show what files a session has changed in its project, and on which branch",
    inputSchema: {
      sessionId: "id of a session, from the list of running sessions",
    },
  },
  {
    name: "git.diff",
    description: "Open the diff of one changed file in a session's project",
    inputSchema: {
      sessionId: "id of a session, from the list of running sessions",
      path: "path of the file relative to the project root, as shown in the changed-file list",
    },
  },
  {
    name: "git.commit",
    description:
      "Commit the files already staged in a session's project; if none are staged, stage and commit its tracked modified files (never untracked ones)",
    inputSchema: {
      sessionId: "id of a session, from the list of running sessions",
      message: "the commit message, in the language the user used",
    },
  },
  {
    name: "providers.status",
    description:
      "Report each configured account's provider health and how much of its own capacity is left, so the user can pick which account to use",
    inputSchema: {
      refresh:
        '(optional) "yes" to take a fresh reading first — this costs a real API query per account, so only pass it when the user explicitly asks for an up-to-date number',
    },
  },
  {
    name: "room.create",
    description: "Create a new collaboration room on one of the user's projects",
    inputSchema: {
      project: "Name of the project, from the list of known projects",
      title: "a short title for the room, in the user's language",
    },
  },
  {
    name: "room.invite",
    description:
      "Let one of the user's contacts join a project's rooms with their agent (grants the agent-chat role, never more)",
    inputSchema: {
      project: "Name of the project, from the list of known projects",
      login: "the contact's GitHub login",
    },
  },
  {
    name: "room.post",
    description: "Post a message, as the user, into one of a project's rooms",
    inputSchema: {
      project: "Name of the project, from the list of known projects",
      room: "(optional) the room's title; leave it out when the project has only one open room",
      host: "(optional) the contact's GitHub login whose room it is; leave it out for the user's own rooms",
      text: "the message to post, in the user's own words",
    },
  },
  {
    name: "room.status",
    description:
      "Summarise the user's rooms: the ones they host and their contacts' rooms they joined",
    inputSchema: {
      project: "(optional) Name of one project to narrow the summary to",
    },
  },
] as const satisfies readonly ToolSpec[];

export type ToolName = (typeof TOOLS)[number]["name"];

export const TOOL_NAMES: readonly ToolName[] = TOOLS.map((tool) => tool.name);

type ToolContext = Partial<
  Pick<Turn, "sessionId" | "agentId" | "model" | "view" | "path" | "confirm">
>;

/** A confirmable action a tool asks for: `prompt` is the question, `run` the action. */
type Ask = {
  kind: "invite" | "post" | "send" | "task" | "commit";
  prompt: string;
  run: Pending["run"];
};
type ToolResult = { context: ToolContext; error?: string; ask?: Ask };
type Origin = "local" | "remote";
/** What a tool may know about the turn it runs in. `untrusted`: the brain's context carried text
 *  other people (or agents) wrote — running-session summaries — so a request may not be the
 *  person's own. */
type TurnInfo = { origin: Origin; untrusted: boolean };
type ToolHandler = (call: ToolCall, language: "ar" | "en", turn: TurnInfo) => Promise<ToolResult>;

/**
 * An action the brain asked for that needs the person's own yes (I2): letting a contact in, or
 * posting as the person to a contact's room. Only a fresh local turn that is an explicit yes, or
 * the desktop's confirm button, runs it, so text the brain read (a session summary, a room
 * message) can never complete it in the same turn.
 */
type Pending = {
  id: string;
  kind: Ask["kind"];
  expiresAt: number;
  run: (language: "ar" | "en") => Promise<string>;
};

const CONFIRM_TTL_MS = 60_000;
const YES = new Set([
  "yes",
  "yes please",
  "yes confirm",
  "yes, confirm",
  "confirm",
  "نعم",
  "نعم أكد",
  "أجل",
  "اجل",
  "أكد",
  "اكد",
  "تأكيد",
  "ايوه",
  "أيوه",
  "ايوة",
  "أيوة",
]);

/** An explicit yes, in English or Arabic, and nothing else (trailing punctuation aside). */
export function isExplicitYes(text: string): boolean {
  const said = text
    .trim()
    .toLowerCase()
    .replace(/[\s.!?،؟]+$/u, "")
    .replace(/\s+/g, " ");
  return YES.has(said);
}

type ToolCall = { name: string; input: Record<string, unknown> };

const MESSAGES = {
  unknownProject: (project: string, language: "ar" | "en"): string =>
    language === "ar"
      ? `لا أعرف مشروعًا باسم "${project}".`
      : `I don't know a project called "${project}".`,
  agentResolveFailed: (message: string, language: "ar" | "en"): string =>
    language === "ar"
      ? `تعذر العثور على الوكيل: ${message}`
      : `I couldn't find that agent: ${message}`,
  worktreeFallback: (message: string, language: "ar" | "en"): string =>
    language === "ar"
      ? `تعذر إنشاء worktree منفصلة، فبدأت الجلسة في النسخة المشتركة: ${message}`
      : `I couldn't make a separate worktree, so the session started in the shared checkout: ${message}`,
  sessionStartFailed: (message: string, language: "ar" | "en"): string =>
    language === "ar" ? `تعذر بدء الجلسة: ${message}` : `I couldn't start that session: ${message}`,
  unknownSession: (sessionId: string, language: "ar" | "en"): string =>
    language === "ar"
      ? `لا أعرف جلسة باسم "${sessionId}".`
      : `I don't know a session called "${sessionId}".`,
  sendFailed: (message: string, language: "ar" | "en"): string =>
    language === "ar"
      ? `تعذر إرسال الرسالة: ${message}`
      : `I couldn't send that message: ${message}`,
  noPrompt: (language: "ar" | "en"): string =>
    language === "ar"
      ? "هذه الجلسة لا تنتظر إجابة الآن."
      : "That session isn't waiting at a prompt right now.",
  noSuchOption: (option: string, language: "ar" | "en"): string =>
    language === "ar"
      ? `لا يوجد خيار رقمه ${option} في سؤال هذه الجلسة.`
      : `That session's prompt has no option ${option}.`,
  killFailed: (message: string, language: "ar" | "en"): string =>
    language === "ar"
      ? `تعذر إيقاف الجلسة: ${message}`
      : `I couldn't stop that session: ${message}`,
  unknownTool: (name: string, language: "ar" | "en"): string =>
    language === "ar"
      ? `لا أعرف كيف أفعل ذلك ("${name}").`
      : `I don't know how to do that ("${name}").`,
  brainFailed: (message: string, language: "ar" | "en"): string =>
    language === "ar" ? `حدث خطأ: ${message}` : `Something went wrong: ${message}`,
};

const LOGIN = /^[a-z0-9](?:[a-z0-9-]{0,38})$/;
const MAX_ROOM_NAMES = 5;

function stringInput(input: Record<string, unknown>, key: string): string {
  const value = input[key];
  return typeof value === "string" ? value : "";
}

function isLive(state: string): boolean {
  return state === "starting" || state === "running" || state === "waiting";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export type OrchestratorOptions = {
  brain: Brain;
  registry: AgentRegistry;
  sessions: SessionManager;
  git: GitProvider;
  changes: () => SessionChanges[];
  speak(text: string, language: "ar" | "en"): Promise<void>;
  projects: Record<string, string>;
  /**
   * Worktrees for sessions that share a project. `parallel` gives a new
   * session its own worktree when another session is already live in the
   * same project — the one case where two agents would otherwise write over
   * each other; `always` gives every session one. Absent (or no `ops`) is
   * off: every session runs in the project's own checkout, as before. A
   * session asked for with `isolated` gets one either way when `ops` is
   * there.
   */
  worktrees?: { mode: "off" | "parallel" | "always"; ops: GitWorktrees };
  /**
   * Read-only view of the provider cache, plus the one call that spends
   * money. `snapshot()` is free; `refresh()` bills one API query per
   * readable account and is only ever called when the user explicitly asks.
   */
  providers: {
    snapshot(): ProviderStatus[];
    refresh(): Promise<void>;
  };
  /** Rooms (A2): absent when collaboration is off; every room tool then says so. */
  rooms?: BrainRooms;
  /** Clock for confirmation expiry; Date.now by default. */
  now?: () => number;
};

// Per-turn options (ruling 5): a flag set around a remote turn and cleared
// in a finally would mute (or un-mute) an overlapping desktop hotkey turn,
// because the brain call takes seconds. An option on the call itself has
// no such race. `replyTo` carries a phone-minted turnId through to both
// the user and assistant turns it produces, so a `turn:new` push can be
// correlated back to the upload that asked for it (ruling 10).
// `origin` (C1): "remote" for a turn that came from a paired phone (typed or spoken). Room tools
// that change who may reach this laptop refuse remote turns, and only a local turn can confirm a
// pending action. Absent means local: every remote path sets it.
// `device` names the paired phone a remote turn came from: pending confirmations are kept per
// origin (the laptop, each phone), so one origin's turn never replaces or answers another's.
export type HandleOptions = {
  speakAloud?: boolean;
  replyTo?: string;
  origin?: Origin;
  device?: string;
};

const originKey = (options?: HandleOptions): string =>
  (options?.origin ?? "local") === "local" ? "local" : `remote:${options?.device ?? ""}`;

export class Orchestrator {
  readonly #options: OrchestratorOptions;
  readonly #turns: Turn[] = [];
  readonly #listeners = new Set<(turn: Turn) => void>();
  readonly #pending = new Map<string, Pending>();
  /** Confirmable actions of the same reply, asked one by one after the pending one (per origin). */
  readonly #queued = new Map<string, Ask[]>();
  #pendingSeq = 0;

  constructor(options: OrchestratorOptions) {
    this.#options = options;
  }

  async handle(text: string, language: "ar" | "en", options?: HandleOptions): Promise<Turn> {
    this.#record({
      role: "user",
      text,
      language,
      at: Date.now(),
      ...(options?.replyTo === undefined ? {} : { replyTo: options.replyTo }),
    });

    const origin: Origin = options?.origin ?? "local";
    const key = originKey(options);
    // Any turn ends its own origin's pending confirmation; an explicit yes also runs it. A phone
    // can only ever confirm what it asked for itself (invites are laptop-only).
    // Anything but that yes also drops the questions queued behind it.
    const pending = this.#pending.get(key);
    this.#pending.delete(key);
    const queued = this.#queued.get(key) ?? [];
    this.#queued.delete(key);
    if (
      pending !== undefined &&
      isExplicitYes(text) &&
      (origin === "local" || pending.kind !== "invite")
    ) {
      const next = await this.#runPending(key, pending, queued, language);
      return this.#answer(next.text, language, next.context, options);
    }

    const brainContext = this.#context();
    let reply: BrainReply;
    try {
      reply = await this.#options.brain.ask({ text, tools: TOOLS, context: brainContext });
    } catch (error) {
      const message = MESSAGES.brainFailed(errorMessage(error), language);
      return this.#answer(message, language, {}, options);
    }

    const turnInfo: TurnInfo = { origin, untrusted: brainContext.sessions.length > 0 };
    let context: ToolContext = {};
    const notes: (string | Ask)[] = [];

    for (const call of reply.toolCalls ?? []) {
      const outcome = await this.#runTool(call, language, turnInfo);
      if (outcome.error !== undefined) notes.push(outcome.error);
      if (outcome.ask !== undefined) notes.push(outcome.ask);
      if (Object.keys(outcome.context).length > 0) context = outcome.context;
    }

    // One question at a time: two confirmable calls in one reply could hide an injected action
    // behind the one asked for, so only the first waits for a yes; each of the others is asked,
    // with its own exact text, once the one before it was answered yes.
    const asks = notes.filter((n): n is Ask => typeof n !== "string");
    const [first, ...rest] = asks;
    const said = notes.filter((n): n is string => typeof n === "string");
    if (first !== undefined) {
      context = { ...context, confirm: this.#ask(key, first) };
      if (rest.length > 0) this.#queued.set(key, rest);
      said.push(first.prompt);
      if (rest.length > 0) said.push(ROOM_MESSAGES.thenNext(rest.length, language));
    }
    const note = said.join(" ");
    const spoken = note === "" ? reply.text : `${reply.text} ${note}`.trim();
    return this.#answer(spoken, language, context, options);
  }

  /**
   * The desktop's confirm button (I2): runs the pending action `id` when it is still the one
   * waiting and has not expired. Local only: the channel behind it is desktop-only.
   */
  async confirm(id: string, language: "ar" | "en"): Promise<Turn | undefined> {
    const found = [...this.#pending].find(([, p]) => p.id === id);
    if (found === undefined) return undefined;
    const [key, pending] = found;
    this.#pending.delete(key);
    const queued = this.#queued.get(key) ?? [];
    this.#queued.delete(key);
    const next = await this.#runPending(key, pending, queued, language);
    return this.#answer(next.text, language, next.context, { speakAloud: false });
  }

  /** Runs a confirmed action, then asks the next queued one (an expired one drops them all). */
  async #runPending(
    key: string,
    pending: Pending,
    queued: readonly Ask[],
    language: "ar" | "en",
  ): Promise<{ text: string; context: ToolContext }> {
    if (this.#now() > pending.expiresAt) {
      return { text: ROOM_MESSAGES.confirmExpired(language), context: {} };
    }
    const answer = await pending.run(language);
    const [next, ...rest] = queued;
    if (next === undefined) return { text: answer, context: {} };
    const id = this.#ask(key, next);
    if (rest.length > 0) this.#queued.set(key, rest);
    return { text: `${answer} ${next.prompt}`.trim(), context: { confirm: id } };
  }

  #now(): number {
    return (this.#options.now ?? Date.now)();
  }

  #ask(key: string, ask: Ask): string {
    this.#pendingSeq += 1;
    const id = `confirm-${this.#pendingSeq}`;
    const now = this.#now();
    for (const [k, p] of this.#pending) {
      if (now <= p.expiresAt) continue;
      this.#pending.delete(k);
      this.#queued.delete(k);
    }
    this.#pending.set(key, { id, kind: ask.kind, expiresAt: now + CONFIRM_TTL_MS, run: ask.run });
    return id;
  }

  transcript(): Turn[] {
    return [...this.#turns];
  }

  onTurn(listener: (turn: Turn) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  // Rebuilt on every turn (not cached): projects are static per config, but
  // sessions change as they start, finish, and die, so a stale snapshot
  // would let the brain reference a session id that's already gone.
  #context(): BrainContext {
    return {
      projects: Object.keys(this.#options.projects),
      sessions: this.#options.sessions.list().map((session) => {
        // Read fresh each turn, like everything else here: "answer yes"
        // has to mean the prompt on screen now, not one from an earlier
        // turn.
        const prompt = isLive(session.state)
          ? readPrompt(this.#options.sessions.log(session.id))
          : undefined;
        return {
          id: session.id,
          project: sessionLabel(session),
          agentId: session.agentId,
          state: session.state,
          summary: session.summary,
          ...(prompt === undefined
            ? {}
            : {
                prompt: {
                  question: prompt.question,
                  options: prompt.options.map((option) => option.label),
                },
              }),
        };
      }),
      // Read through the injected getter, not stored: the tracker refreshes
      // asynchronously and a cached copy here would go stale between turns —
      // the same reasoning the sessions list above already documents.
      changes: this.#options.changes(),
    };
  }

  // TOOLS and the dispatch table are tied together by `Record<ToolName, …>`:
  // declaring a tool with no handler, or a handler for a tool nobody
  // declared, is now a typecheck failure rather than a silent runtime
  // fall-through to unknownTool.
  #handlers(): Record<ToolName, ToolHandler> {
    return {
      "session.start": async (call, language, turn) => this.#startSession(call, language, turn),
      "session.answer": async (call, language, turn) => this.#answerSession(call, language, turn),
      "session.send": async (call, language, turn) => this.#sendToSession(call, language, turn),
      "session.kill": async (call, language) => this.#killSession(call, language),
      "git.status": (call, language) => this.#gitStatus(call, language),
      "git.diff": (call, language) => this.#gitDiff(call, language),
      "git.commit": (call, language, turn) => this.#gitCommit(call, language, turn),
      "providers.status": (call, language) => this.#providerStatus(call, language),
      "room.create": (call, language, turn) => this.#roomCreate(call, language, turn.origin),
      "room.invite": (call, language, turn) => this.#roomInvite(call, language, turn.origin),
      "room.post": (call, language, turn) => this.#roomPost(call, language, turn),
      "room.status": (call, language) => this.#roomStatus(call, language),
    };
  }

  #isToolName(name: string): name is ToolName {
    return TOOL_NAMES.some((known) => known === name);
  }

  async #runTool(call: ToolCall, language: "ar" | "en", turn: TurnInfo): Promise<ToolResult> {
    if (!this.#isToolName(call.name)) {
      return { context: {}, error: MESSAGES.unknownTool(call.name, language) };
    }
    return this.#handlers()[call.name](call, language, turn);
  }

  /**
   * I3: text the brain will type into a session (or commit with) on an untrusted turn: one clean
   * line no longer than POST_QUOTE_MAX, exactly what the question shows; undefined when too long.
   */
  #quotable(text: string): string | undefined {
    const clean = cleanPost(text);
    return [...clean].length > POST_QUOTE_MAX ? undefined : clean;
  }

  async #startSession(call: ToolCall, language: "ar" | "en", turn: TurnInfo): Promise<ToolResult> {
    const project = stringInput(call.input, "project");
    const projectPath = this.#options.projects[project];
    if (projectPath === undefined) {
      return { context: {}, error: MESSAGES.unknownProject(project, language) };
    }

    const explicit = call.input["agent"];
    let agent: AgentConfig;
    try {
      agent = this.#options.registry.resolve({
        project,
        ...(typeof explicit === "string" ? { explicitAgent: explicit } : {}),
      });
    } catch (error) {
      return { context: {}, error: MESSAGES.agentResolveFailed(errorMessage(error), language) };
    }

    // Where the agent runs: the project's checkout, or a worktree of its
    // own. A worktree that cannot be made (not a git repository, a git too
    // old for worktrees) is not a reason to start no session at all — the
    // session starts in the shared checkout and the reply says why.
    let cwd = projectPath;
    let worktreeNote: string | undefined;
    if (this.#wantsWorktree(projectPath, stringInput(call.input, "isolated") === "yes")) {
      const ops = this.#options.worktrees?.ops;
      const label = `${agent.id}-${Date.now().toString(36)}`;
      const made = ops === undefined ? undefined : await ops.create(projectPath, label);
      if (made?.ok === true) cwd = made.value.path;
      else if (made !== undefined)
        worktreeNote = MESSAGES.worktreeFallback(made.error.detail || made.error.code, language);
    }

    let session: ReturnType<SessionManager["start"]>;
    try {
      session = this.#options.sessions.start({ project, projectPath: cwd, agent });
    } catch (error) {
      return { context: {}, error: MESSAGES.sessionStartFailed(errorMessage(error), language) };
    }

    // "Open acme and fetch my bugs" is one turn, and the id this task
    // needs did not exist when the brain chose its tool calls — so the brain
    // cannot chain session.send itself, and without this the request loses
    // everything after "open acme". Delivery waits for the agent's
    // prompt (see SessionManager.sendWhenReady); an absent or empty task is
    // dropped there rather than checked twice.
    const context: ToolContext = {
      sessionId: session.id,
      agentId: agent.id,
      ...(agent.model === undefined ? {} : { model: agent.model }),
    };
    // A worktree that could not be made: the session runs in the shared checkout, and the reply says why.
    const note = worktreeNote === undefined ? {} : { error: worktreeNote };
    const task = stringInput(call.input, "task");
    // I3: on an untrusted turn the session opens, but its task waits for the person's yes.
    if (turn.untrusted && task.trim() !== "") {
      const quoted = this.#quotable(task);
      if (quoted === undefined) return { context, error: ROOM_MESSAGES.taskTooLong(language) };
      const id = session.id;
      return {
        context,
        ...note,
        ask: {
          kind: "task",
          prompt: ROOM_MESSAGES.confirmTask(quoted, project, language),
          run: async (lang) => {
            try {
              this.#options.sessions.sendWhenReady(id, quoted);
            } catch (error) {
              return MESSAGES.sendFailed(errorMessage(error), lang);
            }
            return ROOM_MESSAGES.sent(project, lang);
          },
        },
      };
    }
    this.#options.sessions.sendWhenReady(session.id, task);
    return { context, ...note };
  }

  /** Types the chosen option's keys into a session waiting at a prompt.
   *  The prompt is read again here, not taken from the context the brain
   *  saw: if it has moved on since, there is nothing to answer. On an
   *  untrusted turn (I3) the keys wait for the person's own yes, like
   *  session.send. */
  #answerSession(call: ToolCall, language: "ar" | "en", turn: TurnInfo): ToolResult {
    const sessionId = stringInput(call.input, "sessionId");
    const session = this.#options.sessions.get(sessionId);
    if (session === undefined) {
      return { context: {}, error: MESSAGES.unknownSession(sessionId, language) };
    }
    const prompt = readPrompt(this.#options.sessions.log(sessionId));
    if (prompt === undefined) return { context: {}, error: MESSAGES.noPrompt(language) };
    const raw = call.input["option"];
    const option = String(raw ?? "").trim();
    const chosen = /^\d+$/.test(option) ? prompt.options[Number(option) - 1] : undefined;
    if (chosen === undefined)
      return { context: {}, error: MESSAGES.noSuchOption(option, language) };
    if (turn.untrusted) {
      // Only the question shows the label; the keys do not depend on it, so a long one is cut.
      const quoted =
        this.#quotable(chosen.label) ??
        `${[...cleanPost(chosen.label)].slice(0, POST_QUOTE_MAX - 1).join("")}…`;
      const label = sessionLabel(session);
      const index = Number(option) - 1;
      return {
        context: { sessionId },
        ask: {
          kind: "send",
          prompt: ROOM_MESSAGES.confirmSend(quoted, label, language),
          run: async (lang) => {
            // Read again at the yes: the prompt may have moved on while the question waited.
            const now = readPrompt(this.#options.sessions.log(sessionId));
            const still = now?.options[index];
            if (now === undefined || still === undefined || still.label !== chosen.label) {
              return MESSAGES.noPrompt(lang);
            }
            try {
              this.#options.sessions.write(sessionId, still.keys);
            } catch (error) {
              return this.#isUnknownSession(error, sessionId)
                ? MESSAGES.unknownSession(sessionId, lang)
                : MESSAGES.sendFailed(errorMessage(error), lang);
            }
            return ROOM_MESSAGES.sent(label, lang);
          },
        },
      };
    }
    this.#options.sessions.write(sessionId, chosen.keys);
    return { context: { sessionId } };
  }

  /** Whether a session about to start in `projectPath` gets its own
   *  worktree. Only ever when worktree ops are wired. */
  #wantsWorktree(projectPath: string, asked: boolean): boolean {
    const worktrees = this.#options.worktrees;
    if (worktrees === undefined) return false;
    if (asked || worktrees.mode === "always") return true;
    if (worktrees.mode !== "parallel") return false;
    // A session still live in the very same checkout — not one in a
    // worktree of it, whose projectPath differs: those already have their
    // own, and are no reason to leave this one in the shared checkout.
    return this.#options.sessions
      .list()
      .some(
        (session) =>
          session.projectPath === projectPath &&
          (session.state === "starting" ||
            session.state === "running" ||
            session.state === "waiting"),
      );
  }

  #sendToSession(call: ToolCall, language: "ar" | "en", turn: TurnInfo): ToolResult {
    const sessionId = stringInput(call.input, "sessionId");
    const text = stringInput(call.input, "text");
    // I3: text typed into a session on an untrusted turn waits for the person's own yes.
    if (turn.untrusted) {
      const session = this.#options.sessions.get(sessionId);
      if (session === undefined) {
        return { context: {}, error: MESSAGES.unknownSession(sessionId, language) };
      }
      const quoted = this.#quotable(text);
      if (quoted === undefined) return { context: {}, error: ROOM_MESSAGES.taskTooLong(language) };
      const label = sessionLabel(session);
      return {
        context: { sessionId },
        ask: {
          kind: "send",
          prompt: ROOM_MESSAGES.confirmSend(quoted, label, language),
          run: async (lang) => {
            try {
              this.#options.sessions.send(sessionId, quoted);
            } catch (error) {
              return this.#isUnknownSession(error, sessionId)
                ? MESSAGES.unknownSession(sessionId, lang)
                : MESSAGES.sendFailed(errorMessage(error), lang);
            }
            return ROOM_MESSAGES.sent(label, lang);
          },
        },
      };
    }
    try {
      this.#options.sessions.send(sessionId, text);
    } catch (error) {
      const message = this.#isUnknownSession(error, sessionId)
        ? MESSAGES.unknownSession(sessionId, language)
        : MESSAGES.sendFailed(errorMessage(error), language);
      return { context: {}, error: message };
    }
    return { context: { sessionId } };
  }

  #killSession(call: ToolCall, language: "ar" | "en"): { context: ToolContext; error?: string } {
    const sessionId = stringInput(call.input, "sessionId");
    try {
      this.#options.sessions.kill(sessionId);
    } catch (error) {
      const message = this.#isUnknownSession(error, sessionId)
        ? MESSAGES.unknownSession(sessionId, language)
        : MESSAGES.killFailed(errorMessage(error), language);
      return { context: {}, error: message };
    }
    return { context: { sessionId } };
  }

  #isUnknownSession(error: unknown, sessionId: string): boolean {
    return error instanceof Error && error.message === `No session ${sessionId}`;
  }

  // Resolving the repository from the session id (never from model-supplied
  // free text) is what stops a hallucinated path from reaching git.
  #repoFor(
    call: ToolCall,
    language: "ar" | "en",
  ): { sessionId: string; repoPath: string; project: string } | { error: string } {
    const sessionId = stringInput(call.input, "sessionId");
    const session = this.#options.sessions.get(sessionId);
    if (session === undefined) {
      return { error: MESSAGES.unknownSession(sessionId, language) };
    }
    return { sessionId, repoPath: session.projectPath, project: sessionLabel(session) };
  }

  async #gitStatus(call: ToolCall, language: "ar" | "en"): Promise<ToolResult> {
    const target = this.#repoFor(call, language);
    if ("error" in target) return { context: {}, error: target.error };

    const outcome = await this.#options.git.changes(target.repoPath);
    if (!outcome.ok) {
      return { context: {}, error: gitFailureText(outcome.error, language) };
    }
    return {
      context: { sessionId: target.sessionId, view: "changes" },
      error: gitChangesText(outcome.value, outcome.value.files.length, language),
    };
  }

  async #gitDiff(call: ToolCall, language: "ar" | "en"): Promise<ToolResult> {
    const target = this.#repoFor(call, language);
    if ("error" in target) return { context: {}, error: target.error };

    const path = stringInput(call.input, "path");
    const outcome = await this.#options.git.diff(target.repoPath, path);
    if (!outcome.ok) {
      return { context: {}, error: gitFailureText(outcome.error, language) };
    }
    // Pass the whole diff, not just the path: a binary or too-large diff is
    // `ok: true` with `hunks: []`, so the text must branch on those flags
    // rather than always claiming a diff was opened (ruling P12).
    return {
      context: { sessionId: target.sessionId, view: "changes", path },
      error: gitDiffOpenedText(outcome.value, language),
    };
  }

  async #gitCommit(call: ToolCall, language: "ar" | "en", turn: TurnInfo): Promise<ToolResult> {
    const target = this.#repoFor(call, language);
    if ("error" in target) return { context: {}, error: target.error };
    // I3: a commit on an untrusted turn waits for the person's own yes; nothing is staged first.
    if (turn.untrusted) {
      const message = this.#quotable(stringInput(call.input, "message"));
      if (message === undefined) return { context: {}, error: ROOM_MESSAGES.taskTooLong(language) };
      return {
        context: { sessionId: target.sessionId, view: "changes" },
        ask: {
          kind: "commit",
          prompt: ROOM_MESSAGES.confirmCommit(message, target.project, language),
          run: async (lang) => {
            const done = await this.#commit(target, message, lang);
            return done.error ?? "";
          },
        },
      };
    }
    return this.#commit(target, stringInput(call.input, "message"), language);
  }

  async #commit(
    target: { sessionId: string; repoPath: string; project: string },
    message: string,
    language: "ar" | "en",
  ): Promise<ToolResult> {
    const changes = await this.#options.git.changes(target.repoPath);
    if (!changes.ok) {
      return { context: {}, error: gitFailureText(changes.error, language) };
    }

    // Controller ruling P27 (reversing the earlier "stage every changed
    // file" reading): the click lane and the voice lane must agree on what
    // "commit" means. If the user already staged files by hand in the
    // Changes view, voice commits exactly those — never a wider set the
    // model happened to see in `git status`. Only when nothing is staged
    // does this fall back to tracked-modified files, so a plain "save my
    // work" with no manual staging still does something. Either way,
    // untracked files (`status === "?"`) are never auto-staged: a scratch
    // file or `.env.local` sitting untracked in the tree must never ride
    // along on a voice commit neither lane asked for.
    const alreadyStaged = changes.value.files.filter((file) => file.staged);
    const toStage =
      alreadyStaged.length > 0 ? [] : changes.value.files.filter((file) => file.status !== "?");

    if (toStage.length > 0) {
      const staged = await this.#options.git.stage(
        target.repoPath,
        toStage.map((file) => file.path),
      );
      if (!staged.ok) {
        return { context: {}, error: gitFailureText(staged.error, language) };
      }
    }

    const outcome = await this.#options.git.commit(target.repoPath, message);
    if (!outcome.ok) {
      return { context: {}, error: gitFailureText(outcome.error, language) };
    }

    const included = new Set(
      (alreadyStaged.length > 0 ? alreadyStaged : toStage).map((file) => file.path),
    );
    const excludedUntracked = changes.value.files.filter(
      (file) => file.status === "?" && !included.has(file.path),
    ).length;

    return {
      context: { sessionId: target.sessionId, view: "changes" },
      error: gitCommitText(outcome.value, target.project, language, excludedUntracked),
    };
  }

  async #providerStatus(call: ToolCall, language: "ar" | "en"): Promise<ToolResult> {
    if (stringInput(call.input, "refresh").toLowerCase() === "yes") {
      try {
        await this.#options.providers.refresh();
      } catch {
        // A failed refresh is not a failed answer: the cached readings are
        // still true statements about the windows they describe (resets_at
        // is absolute), and each carries its own "as of" time.
      }
    }
    return {
      context: {},
      error: providerReportText(this.#options.providers.snapshot(), language),
    };
  }

  // The project name comes from the model, so it is resolved against the configured projects
  // (never used as a path or key directly), then to its collab key by the desktop.
  async #roomProject(
    call: ToolCall,
    language: "ar" | "en",
  ): Promise<{ rooms: BrainRooms; project: string; key: string } | { error: string }> {
    const rooms = this.#options.rooms;
    if (rooms === undefined || rooms.available?.() === false) {
      return { error: ROOM_MESSAGES.unavailable(language) };
    }
    const project = stringInput(call.input, "project");
    if (!Object.hasOwn(this.#options.projects, project)) {
      return { error: MESSAGES.unknownProject(project, language) };
    }
    const key = await rooms.projectKey(project).catch(() => undefined);
    if (key === undefined) return { error: ROOM_MESSAGES.noKey(project, language) };
    return { rooms, project, key };
  }

  async #roomCreate(call: ToolCall, language: "ar" | "en", origin: Origin): Promise<ToolResult> {
    if (origin === "remote") return { context: {}, error: ROOM_MESSAGES.remoteRefused(language) };
    const target = await this.#roomProject(call, language);
    if ("error" in target) return { context: {}, error: target.error };
    const title = stringInput(call.input, "title").trim();
    try {
      await target.rooms.create({ projectKey: target.key, title });
    } catch (error) {
      return { context: {}, error: ROOM_MESSAGES.createFailed(errorMessage(error), language) };
    }
    return { context: {}, error: ROOM_MESSAGES.created(title, target.project, language) };
  }

  // R-A2-3: only an existing, active contact; only ever `agent-chat`; a role that already lets
  // them join is left alone (neither lowered nor raised). A refusal writes nothing. Never from a
  // phone (C1), and never in the brain's own turn (I2): the person confirms first, and the grant
  // re-reads the role when it runs (I3).
  async #roomInvite(call: ToolCall, language: "ar" | "en", origin: Origin): Promise<ToolResult> {
    if (origin === "remote") return { context: {}, error: ROOM_MESSAGES.remoteRefused(language) };
    const target = await this.#roomProject(call, language);
    if ("error" in target) return { context: {}, error: target.error };
    const raw = stringInput(call.input, "login").trim().replace(/^@/, "");
    const login = raw.toLowerCase();
    const shown = raw.slice(0, 39);
    const contact = LOGIN.test(login) ? target.rooms.contact(login) : undefined;
    if (contact === undefined) {
      return { context: {}, error: ROOM_MESSAGES.notContact(shown, language) };
    }
    const name = contact.displayLogin;
    if (contact.state !== "active") {
      return { context: {}, error: ROOM_MESSAGES.notActive(name, language) };
    }
    const current = Object.hasOwn(contact.roles, target.key)
      ? contact.roles[target.key]
      : undefined;
    if (decide(current, "join-room") === "allow") {
      return { context: {}, error: ROOM_MESSAGES.alreadyInvited(name, target.project, language) };
    }
    const { rooms, key, project } = target;
    const run = async (lang: "ar" | "en"): Promise<string> => {
      try {
        const done = await rooms.grantAgentChat({ login, projectKey: key });
        if (done === "not-contact") return ROOM_MESSAGES.notContact(name, lang);
        if (done === "not-active") return ROOM_MESSAGES.notActive(name, lang);
        return done === "already"
          ? ROOM_MESSAGES.alreadyInvited(name, project, lang)
          : ROOM_MESSAGES.invited(name, project, lang);
      } catch (error) {
        return ROOM_MESSAGES.inviteFailed(errorMessage(error), lang);
      }
    };
    return {
      context: {},
      ask: { kind: "invite", prompt: ROOM_MESSAGES.confirmInvite(name, project, language), run },
    };
  }

  async #roomPost(call: ToolCall, language: "ar" | "en", turn: TurnInfo): Promise<ToolResult> {
    const target = await this.#roomProject(call, language);
    if ("error" in target) return { context: {}, error: target.error };
    // What is posted is exactly what the question shows (and so what the user said yes to).
    const text = cleanPost(stringInput(call.input, "text"));
    if (text === "") return { context: {}, error: ROOM_MESSAGES.emptyPost(language) };
    if (Array.from(text).length > POST_QUOTE_MAX)
      return { context: {}, error: ROOM_MESSAGES.postTooLong(language) };
    let list: BrainRoomsProject[];
    try {
      list = await target.rooms.list();
    } catch (error) {
      return { context: {}, error: ROOM_MESSAGES.postFailed(errorMessage(error), language) };
    }
    const entry = list.find((p) => p.key === target.key);
    const open: { room: BrainRoom; host?: string }[] = [
      ...(entry?.hosted?.rooms ?? []).filter((r) => !r.closed).map((room) => ({ room })),
      ...(entry?.remote ?? []).flatMap((g) =>
        g.status === "not-allowed"
          ? []
          : g.rooms.filter((r) => !r.closed).map((room) => ({ room, host: g.host })),
      ),
    ];
    if (open.length === 0)
      return { context: {}, error: ROOM_MESSAGES.noRooms(target.project, language) };
    const names = open
      .slice(0, MAX_ROOM_NAMES)
      .map((o) =>
        o.host === undefined ? `"${o.room.title}"` : `"${o.room.title}" (${at(o.host, language)})`,
      )
      .join(", ");
    const asked = stringInput(call.input, "room").trim();
    const wanted = asked.toLowerCase();
    const host = stringInput(call.input, "host").trim().replace(/^@/, "").toLowerCase();
    const candidates =
      host === ""
        ? open
        : open.filter((o) => o.host !== undefined && o.host.toLowerCase() === host);
    let pick: { room: BrainRoom; host?: string } | undefined;
    if (wanted === "") {
      if (candidates.length > 1)
        return { context: {}, error: ROOM_MESSAGES.whichRoom(names, language) };
      pick = candidates[0];
    } else {
      const matches = candidates.filter((o) => o.room.title.toLowerCase() === wanted);
      // A title the user's own room shares with a contact's room means the user's own.
      const own = matches.filter((o) => o.host === undefined);
      const chosen = own.length > 0 ? own : matches;
      if (chosen.length > 1)
        return { context: {}, error: ROOM_MESSAGES.whichRoom(names, language) };
      pick = chosen[0];
      if (pick === undefined) {
        return {
          context: {},
          error: ROOM_MESSAGES.noSuchRoom(asked.slice(0, 80), names, language),
        };
      }
    }
    if (pick === undefined)
      return { context: {}, error: ROOM_MESSAGES.noRooms(target.project, language) };
    const { rooms, key } = target;
    const { room, host: roomHost } = pick;
    const send = async (lang: "ar" | "en"): Promise<string> => {
      try {
        await rooms.post({
          projectKey: key,
          ...(roomHost === undefined ? {} : { host: roomHost }),
          roomId: room.id,
          text,
        });
      } catch (error) {
        return ROOM_MESSAGES.postFailed(errorMessage(error), lang);
      }
      return ROOM_MESSAGES.posted(room.title, lang);
    };
    // A contact's room speaks for the person on someone else's laptop, so it waits for their
    // yes (I2); so does the user's own room when the brain read untrusted text this turn. A
    // plain request with nothing else in the prompt posts at once.
    if (roomHost === undefined && !turn.untrusted) {
      return { context: {}, error: await send(language) };
    }
    return {
      context: {},
      ask: {
        kind: "post",
        prompt: ROOM_MESSAGES.confirmPost(text, room.title, roomHost, language),
        run: send,
      },
    };
  }

  async #roomStatus(call: ToolCall, language: "ar" | "en"): Promise<ToolResult> {
    const rooms = this.#options.rooms;
    if (rooms === undefined || rooms.available?.() === false)
      return { context: {}, error: ROOM_MESSAGES.unavailable(language) };
    const only = stringInput(call.input, "project");
    let list: BrainRoomsProject[];
    try {
      list = await rooms.list();
    } catch {
      return { context: {}, error: ROOM_MESSAGES.unavailable(language) };
    }
    const shown = list.filter(
      (p) => (only === "" || p.project === only) && (p.hosted !== undefined || p.remote.length > 0),
    );
    if (shown.length === 0) {
      return {
        context: {},
        error:
          only === "" ? ROOM_MESSAGES.none(language) : ROOM_MESSAGES.projectNone(only, language),
      };
    }
    const lines: string[] = [];
    for (const p of shown) {
      if (p.hosted !== undefined) {
        const open = p.hosted.rooms.filter((r) => !r.closed).length;
        lines.push(ROOM_MESSAGES.hosted(p.project, open, p.hosted.members, language));
      } else {
        lines.push(`${p.project}:`);
      }
      for (const g of p.remote) {
        const open = g.rooms.filter((r) => !r.closed).length;
        lines.push(ROOM_MESSAGES.remote(g.host, open, g.status, language));
      }
    }
    return { context: {}, error: lines.join(" ") };
  }

  async #answer(
    text: string,
    language: "ar" | "en",
    context: ToolContext,
    options?: HandleOptions,
  ): Promise<Turn> {
    const turn: Turn = {
      role: "assistant",
      text,
      language,
      at: Date.now(),
      ...context,
      ...(options?.replyTo === undefined ? {} : { replyTo: options.replyTo }),
    };
    this.#record(turn);
    if (options?.speakAloud !== false) {
      try {
        await this.#options.speak(text, language);
      } catch {
        // A TTS failure must not fail a turn the transcript already recorded as succeeded.
      }
    }
    return turn;
  }

  #record(turn: Turn): void {
    this.#turns.push(turn);
    for (const listener of [...this.#listeners]) {
      try {
        listener(turn);
      } catch {
        // Isolate subscribers: one throwing listener must not starve the others
        // or abort the turn, the way SessionManager already isolates its listeners.
      }
    }
  }
}
