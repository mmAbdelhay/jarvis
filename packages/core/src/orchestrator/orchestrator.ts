import type { AgentConfig } from "../registry/types.js";
import type { AgentRegistry } from "../registry/registry.js";
import type { SessionManager } from "../session/manager.js";
import { sessionLabel } from "../session/label.js";
import type { GitProvider } from "../git/types.js";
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

const TOOLS = [
  {
    name: "session.start",
    description: "Start an agent session in a project, and give the agent its first instruction",
    inputSchema: {
      project: "Name of the project to open, from the list of known projects",
      agent: "(optional) explicit agent id to use instead of routing",
      task: "(optional) what the user asked that session to do, in their own words and their own language — typed into the agent once it is ready. Pass it whenever the user asked for work, not just for a session; leave it out only when they asked for nothing more than an open session",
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

type ToolContext = Partial<Pick<Turn, "sessionId" | "agentId" | "model" | "view" | "path">>;

type ToolResult = { context: ToolContext; error?: string };
type ToolHandler = (call: ToolCall, language: "ar" | "en") => Promise<ToolResult>;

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

// `@login` is wrapped in Unicode isolates in Arabic so it keeps its direction inside RTL text.
const at = (login: string, language: "ar" | "en"): string =>
  language === "ar" ? `\u2066@${login}\u2069` : `@${login}`;

const ROOM_MESSAGES = {
  unavailable: (language: "ar" | "en"): string =>
    language === "ar" ? "الغرف غير متاحة الآن." : "Rooms aren't available right now.",
  noKey: (project: string, language: "ar" | "en"): string =>
    language === "ar"
      ? `المشروع ${project} ليس له مستودع git بعنوان بعيد، لذا لا يمكن أن تكون له غرف.`
      : `${project} has no git remote, so it can't have rooms.`,
  created: (title: string, project: string, language: "ar" | "en"): string =>
    language === "ar"
      ? `أنشأت الغرفة "${title}" للمشروع ${project}.`
      : `Created the room "${title}" for ${project}.`,
  createFailed: (message: string, language: "ar" | "en"): string =>
    language === "ar" ? `تعذر إنشاء الغرفة: ${message}` : `I couldn't create that room: ${message}`,
  notContact: (login: string, language: "ar" | "en"): string =>
    language === "ar"
      ? `${at(login, language)} ليس من جهات اتصالك، لذا لم أدعُه.`
      : `${at(login, language)} isn't one of your contacts, so I didn't invite them.`,
  notActive: (login: string, language: "ar" | "en"): string =>
    language === "ar"
      ? `${at(login, language)} ليس جهة اتصال نشطة بعد، لذا لم أدعُه.`
      : `${at(login, language)} isn't an active contact yet, so I didn't invite them.`,
  invited: (login: string, project: string, language: "ar" | "en"): string =>
    language === "ar"
      ? `أصبح بإمكان ${at(login, language)} الانضمام إلى غرف ${project} مع وكيله (دور: محادثة الوكيل).`
      : `${at(login, language)} can now join ${project}'s rooms with their agent (role: agent-chat).`,
  alreadyInvited: (login: string, project: string, language: "ar" | "en"): string =>
    language === "ar"
      ? `${at(login, language)} يستطيع بالفعل الانضمام إلى غرف ${project}؛ لم أغيّر شيئًا.`
      : `${at(login, language)} can already join ${project}'s rooms; I changed nothing.`,
  inviteFailed: (message: string, language: "ar" | "en"): string =>
    language === "ar" ? `تعذرت الدعوة: ${message}` : `I couldn't invite them: ${message}`,
  noRooms: (project: string, language: "ar" | "en"): string =>
    language === "ar"
      ? `لا توجد غرف مفتوحة في ${project} بعد. اطلب مني إنشاء غرفة، أو اطلب من جهة اتصال أن تدعوك إلى غرفها.`
      : `${project} has no open rooms yet. Ask me to create one, or ask a contact to invite you to theirs.`,
  noSuchRoom: (room: string, names: string, language: "ar" | "en"): string =>
    language === "ar"
      ? `لا أجد غرفة باسم "${room}". الغرف المفتوحة: ${names}.`
      : `I can't find a room called "${room}". Open rooms: ${names}.`,
  whichRoom: (names: string, language: "ar" | "en"): string =>
    language === "ar" ? `أي غرفة؟ الغرف المفتوحة: ${names}.` : `Which room? Open rooms: ${names}.`,
  emptyPost: (language: "ar" | "en"): string =>
    language === "ar" ? "ماذا أكتب في الغرفة؟" : "What should I post?",
  posted: (title: string, language: "ar" | "en"): string =>
    language === "ar" ? `نشرت الرسالة في "${title}".` : `Posted to "${title}".`,
  postFailed: (message: string, language: "ar" | "en"): string =>
    language === "ar" ? `تعذر النشر: ${message}` : `I couldn't post that: ${message}`,
  none: (language: "ar" | "en"): string =>
    language === "ar"
      ? "لا توجد غرف بعد. اطلب مني إنشاء واحدة لأحد مشاريعك."
      : "No rooms yet. Ask me to create one for a project.",
  hosted: (project: string, open: number, members: number, language: "ar" | "en"): string =>
    language === "ar"
      ? `${project}: غرف مفتوحة تستضيفها: ${open} (الأعضاء: ${members}).`
      : open === 0
        ? `${project}: you host no open rooms (${members} members).`
        : `${project}: you host ${open} open room${open === 1 ? "" : "s"} (${members} members).`,
  remote: (
    host: string,
    open: number,
    status: "ready" | "host-offline" | "not-allowed",
    language: "ar" | "en",
  ): string => {
    const state =
      status === "ready"
        ? ""
        : language === "ar"
          ? status === "host-offline"
            ? "، المضيف غير متصل"
            : "، لم يعد مسموحًا لك"
          : status === "host-offline"
            ? ", host offline"
            : ", no longer allowed";
    return language === "ar"
      ? `غرف ${at(host, language)}: المفتوحة ${open}${state}.`
      : `${at(host, language)}'s rooms: ${open} open${state}.`;
  },
  projectNone: (project: string, language: "ar" | "en"): string =>
    language === "ar" ? `${project}: لا توجد غرف.` : `${project}: no rooms.`,
};

const LOGIN = /^[a-z0-9](?:[a-z0-9-]{0,38})$/;
const MAX_ROOM_NAMES = 5;

function stringInput(input: Record<string, unknown>, key: string): string {
  const value = input[key];
  return typeof value === "string" ? value : "";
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
};

// Per-turn options (ruling 5): a flag set around a remote turn and cleared
// in a finally would mute (or un-mute) an overlapping desktop hotkey turn,
// because the brain call takes seconds. An option on the call itself has
// no such race. `replyTo` carries a phone-minted turnId through to both
// the user and assistant turns it produces, so a `turn:new` push can be
// correlated back to the upload that asked for it (ruling 10).
export type HandleOptions = { speakAloud?: boolean; replyTo?: string };

export class Orchestrator {
  readonly #options: OrchestratorOptions;
  readonly #turns: Turn[] = [];
  readonly #listeners = new Set<(turn: Turn) => void>();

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

    let reply: BrainReply;
    try {
      reply = await this.#options.brain.ask({ text, tools: TOOLS, context: this.#context() });
    } catch (error) {
      const message = MESSAGES.brainFailed(errorMessage(error), language);
      return this.#answer(message, language, {}, options);
    }

    let context: ToolContext = {};
    const notes: string[] = [];

    for (const call of reply.toolCalls ?? []) {
      const outcome = await this.#runTool(call, language);
      if (outcome.error !== undefined) notes.push(outcome.error);
      if (Object.keys(outcome.context).length > 0) context = outcome.context;
    }

    const note = notes.join(" ");
    const spoken = note === "" ? reply.text : `${reply.text} ${note}`.trim();
    return this.#answer(spoken, language, context, options);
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
      sessions: this.#options.sessions.list().map((session) => ({
        id: session.id,
        project: sessionLabel(session),
        agentId: session.agentId,
        state: session.state,
        summary: session.summary,
      })),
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
      "session.start": async (call, language) => this.#startSession(call, language),
      "session.send": async (call, language) => this.#sendToSession(call, language),
      "session.kill": async (call, language) => this.#killSession(call, language),
      "git.status": (call, language) => this.#gitStatus(call, language),
      "git.diff": (call, language) => this.#gitDiff(call, language),
      "git.commit": (call, language) => this.#gitCommit(call, language),
      "providers.status": (call, language) => this.#providerStatus(call, language),
      "room.create": (call, language) => this.#roomCreate(call, language),
      "room.invite": (call, language) => this.#roomInvite(call, language),
      "room.post": (call, language) => this.#roomPost(call, language),
      "room.status": (call, language) => this.#roomStatus(call, language),
    };
  }

  #isToolName(name: string): name is ToolName {
    return TOOL_NAMES.some((known) => known === name);
  }

  async #runTool(call: ToolCall, language: "ar" | "en"): Promise<ToolResult> {
    if (!this.#isToolName(call.name)) {
      return { context: {}, error: MESSAGES.unknownTool(call.name, language) };
    }
    return this.#handlers()[call.name](call, language);
  }

  #startSession(call: ToolCall, language: "ar" | "en"): { context: ToolContext; error?: string } {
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

    let session: ReturnType<SessionManager["start"]>;
    try {
      session = this.#options.sessions.start({ project, projectPath, agent });
    } catch (error) {
      return { context: {}, error: MESSAGES.sessionStartFailed(errorMessage(error), language) };
    }

    // "Open acme and fetch my bugs" is one turn, and the id this task
    // needs did not exist when the brain chose its tool calls — so the brain
    // cannot chain session.send itself, and without this the request loses
    // everything after "open acme". Delivery waits for the agent's
    // prompt (see SessionManager.sendWhenReady); an absent or empty task is
    // dropped there rather than checked twice.
    this.#options.sessions.sendWhenReady(session.id, stringInput(call.input, "task"));

    return {
      context: {
        sessionId: session.id,
        agentId: agent.id,
        ...(agent.model === undefined ? {} : { model: agent.model }),
      },
    };
  }

  #sendToSession(call: ToolCall, language: "ar" | "en"): { context: ToolContext; error?: string } {
    const sessionId = stringInput(call.input, "sessionId");
    const text = stringInput(call.input, "text");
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

  async #gitCommit(call: ToolCall, language: "ar" | "en"): Promise<ToolResult> {
    const target = this.#repoFor(call, language);
    if ("error" in target) return { context: {}, error: target.error };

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

    const message = stringInput(call.input, "message");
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
    if (rooms === undefined) return { error: ROOM_MESSAGES.unavailable(language) };
    const project = stringInput(call.input, "project");
    if (!Object.hasOwn(this.#options.projects, project)) {
      return { error: MESSAGES.unknownProject(project, language) };
    }
    const key = await rooms.projectKey(project).catch(() => undefined);
    if (key === undefined) return { error: ROOM_MESSAGES.noKey(project, language) };
    return { rooms, project, key };
  }

  async #roomCreate(call: ToolCall, language: "ar" | "en"): Promise<ToolResult> {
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
  // them join is left alone (neither lowered nor raised). A refusal writes nothing.
  async #roomInvite(call: ToolCall, language: "ar" | "en"): Promise<ToolResult> {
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
    try {
      await target.rooms.grantAgentChat({ login, projectKey: target.key });
    } catch (error) {
      return { context: {}, error: ROOM_MESSAGES.inviteFailed(errorMessage(error), language) };
    }
    return { context: {}, error: ROOM_MESSAGES.invited(name, target.project, language) };
  }

  async #roomPost(call: ToolCall, language: "ar" | "en"): Promise<ToolResult> {
    const target = await this.#roomProject(call, language);
    if ("error" in target) return { context: {}, error: target.error };
    const text = stringInput(call.input, "text");
    if (text.trim() === "") return { context: {}, error: ROOM_MESSAGES.emptyPost(language) };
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
    let pick: { room: BrainRoom; host?: string } | undefined;
    if (wanted === "") {
      if (open.length > 1) return { context: {}, error: ROOM_MESSAGES.whichRoom(names, language) };
      pick = open[0];
    } else {
      const matches = open.filter((o) => o.room.title.toLowerCase() === wanted);
      if (matches.length > 1)
        return { context: {}, error: ROOM_MESSAGES.whichRoom(names, language) };
      pick = matches[0];
      if (pick === undefined) {
        return {
          context: {},
          error: ROOM_MESSAGES.noSuchRoom(asked.slice(0, 80), names, language),
        };
      }
    }
    if (pick === undefined)
      return { context: {}, error: ROOM_MESSAGES.noRooms(target.project, language) };
    try {
      await target.rooms.post({
        projectKey: target.key,
        ...(pick.host === undefined ? {} : { host: pick.host }),
        roomId: pick.room.id,
        text,
      });
    } catch (error) {
      return { context: {}, error: ROOM_MESSAGES.postFailed(errorMessage(error), language) };
    }
    return { context: {}, error: ROOM_MESSAGES.posted(pick.room.title, language) };
  }

  async #roomStatus(call: ToolCall, language: "ar" | "en"): Promise<ToolResult> {
    const rooms = this.#options.rooms;
    if (rooms === undefined) return { context: {}, error: ROOM_MESSAGES.unavailable(language) };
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
