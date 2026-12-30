// move:* — "Move work": a project's branch and unfinished changes from one of the person's
// machines to the other, the same service in the laptop's core and the phone's. The app drives it
// (apps/mobile/src/lib/move-work.ts): hold here, copy:* and sessionCopy:* across, land there,
// settle here. Every step can be asked again. Nothing is taken out of a working tree before the
// other side has it and git here keeps a copy, and nothing is written over.
import { randomBytes } from "node:crypto";
import { realpath } from "node:fs/promises";
import {
  arrivedRefs,
  clearWork,
  currentBranch,
  headSha,
  ignoredSettingsFiles,
  isAncestor,
  isComplete,
  isRefName,
  isSavedWork,
  isSha,
  isWithin,
  landWork,
  localBranches,
  openSafeGit,
  planLanding,
  type SafeGit,
  type SaveRefusal,
  type SavedWork,
  saveWork,
  workFiles,
  workingChanges,
  worktrees,
} from "@jarvis/platform";
import type {
  CopyResult,
  SessionCopyRow,
  WorkAgentState,
  WorkAsk,
  WorkHeld,
  WorkKept,
  WorkLanded,
  WorkOverview,
  WorkPreview,
  WorkSettled,
  WorkThere,
  WorkThereSession,
} from "@jarvis/wire";
import {
  answer,
  checkAccess,
  type CopyContext,
  type Exclusive,
  projectName,
  projectPath,
  record,
  refuse,
  text,
} from "./copy-common.js";
import type { Handler, Origin } from "./dispatch.js";
import { projectAccess } from "./project-access.js";
import { isWorkId, WORK_REFS } from "./project-copy.js";
import type { KeptWork, WorkState, WorkStore } from "./work-store.js";

/** How long what was moved away stays recoverable here. */
export const MOVED_KEPT_MS = 14 * 24 * 3_600_000;
/** An app that took an ask and went away: any app may take it again after this. */
export const ASK_STALE_MS = 5 * 60_000;
const MAX_LANDED = 200;
const MAX_CHATS = 50;
const MAX_PREVIEW_FILES = 500;
const MAX_WORKTREES = 20;
const MAX_REPORTED = 50;

export type WorkChannel =
  | "move:preview"
  | "move:hold"
  | "move:land"
  | "move:settle"
  | "move:overview"
  | "move:restore"
  | "move:drop"
  | "move:ask"
  | "move:cancelAsk"
  | "move:asked"
  | "move:take"
  | "move:finish"
  | "move:report";

export type WorkAgent = {
  /** Absent for one running outside Jarvis, which it cannot close. */
  paneKey?: string;
  sessionId?: string;
  cwd: string | null;
  state: WorkAgentState;
};

export type WorkMoveDeps = CopyContext & {
  store: WorkStore;
  env(): NodeJS.ProcessEnv;
  exclusive: Exclusive;
  chats(origin: Origin, project: string): Promise<CopyResult<{ sessions: SessionCopyRow[] }>>;
  /** Every coding agent running in the project. */
  agents(project: string): Promise<WorkAgent[]>;
  /** Ends an idle agent, leaving its terminal open. False when it could not. */
  exit(agent: WorkAgent): Promise<boolean>;
  /** What this machine is called. */
  name(): string;
  /** Something the screens show is different. */
  changed(): void;
  now?(): number;
};

const own = <T>(map: Record<string, T>, key: string): T | undefined =>
  Object.hasOwn(map, key) ? map[key] : undefined;

export function createWorkHandlers(deps: WorkMoveDeps): Record<WorkChannel, Handler> {
  const now = deps.now ?? Date.now;
  const { store, exclusive } = deps;
  /** The phone's last word on what runs there. Not kept: a restart waits for the next one. */
  let there: WorkThere | undefined;

  async function open(project: string): Promise<SafeGit> {
    const path = projectPath(deps, project) ?? refuse("no-project");
    return (await openSafeGit(path, deps.env())) ?? refuse("not-a-repo");
  }

  /** Putting back and dropping what is kept is for whoever is at the machine. */
  function ownerOnly(origin: Origin): void {
    if (deps.isPhone ? origin.kind !== "remote" : origin.kind === "remote") refuse("not-allowed");
  }
  function laptopOnly(origin: Origin, who: "owner" | "app"): void {
    if (deps.isPhone || (origin.kind === "remote") !== (who === "app")) refuse("not-allowed");
  }

  const saved = (work: SavedWork | SaveRefusal): SavedWork =>
    typeof work === "string" ? refuse(work) : work;

  const ref = (kind: string, id: string) => `${WORK_REFS}${kind}/${id}`;
  const dropRef = (git: SafeGit, name: string) => git.run(["update-ref", "-d", name]);

  /** The agents in the folder that moves: one in another worktree changes other files. */
  async function agentsIn(project: string, git: SafeGit): Promise<WorkAgent[]> {
    const others = (await worktrees(git)).map((tree) => tree.path).filter((p) => p !== git.root);
    const here: WorkAgent[] = [];
    for (const agent of await deps.agents(project)) {
      const cwd =
        agent.cwd === null ? null : await realpath(agent.cwd).catch(() => agent.cwd as string);
      if (cwd !== null && others.some((path) => isWithin(cwd, path))) continue;
      here.push(agent);
    }
    return here;
  }

  const stateOf = (agents: readonly WorkAgent[]): WorkAgentState =>
    (["question", "busy"] as const).find((state) => agents.some((a) => a.state === state)) ??
    "idle";

  const listed = (kept: readonly KeptWork[], project: string): WorkKept[] =>
    kept
      .filter((entry) => entry.project === project)
      .map(({ id, branch, kind, files, at }) => ({ id, branch, kind, files, at }))
      .sort((a, b) => b.at - a.at);

  /** `git` keeps the commit, the store what it is. The ref first: a note alone is worth nothing. */
  async function keep(git: SafeGit, entry: KeptWork): Promise<void> {
    await git.out(["update-ref", ref(entry.kind, entry.id), entry.work]);
    await store.update((draft) => {
      draft.kept = [...draft.kept.filter((other) => other.id !== entry.id), entry];
    });
  }

  async function prune(git: SafeGit, project: string): Promise<void> {
    const old = (await store.read()).kept.filter(
      (entry) =>
        entry.project === project && entry.kind === "moved" && now() - entry.at > MOVED_KEPT_MS,
    );
    if (old.length === 0) return;
    for (const entry of old) await dropRef(git, ref("moved", entry.id));
    const gone = new Set(old.map((entry) => entry.id));
    await store.update((draft) => {
      draft.kept = draft.kept.filter((entry) => !gone.has(entry.id));
    });
  }

  /** The other branches that came along: made, moved forward, or left for review. */
  async function otherBranches(git: SafeGit, from: string, landed: string): Promise<string[]> {
    const review: string[] = [];
    const local = new Map((await localBranches(git)).map((entry) => [entry.name, entry.sha]));
    const inUse = new Set((await worktrees(git)).map((tree) => tree.branch));
    for (const { name, sha } of await arrivedRefs(git)) {
      if (!name.startsWith(`${from}/`)) continue;
      const branch = name.slice(from.length + 1);
      const at = local.get(branch);
      let here = at !== undefined && (at === sha || (await isAncestor(git, sha, at)));
      if (!here && branch !== landed) {
        if (at === undefined) {
          here = (await git.run(["branch", "--no-track", "--", branch, sha])).code === 0;
        } else if (!inUse.has(branch) && (await isAncestor(git, at, sha))) {
          here = (await git.run(["branch", "-f", "--no-track", "--", branch, sha])).code === 0;
        }
      }
      // On the laptop what arrived waits for review; what a branch has needs none.
      if (here && !deps.isPhone) await git.run(["update-ref", "-d", `refs/jarvis/${name}`, sha]);
      else if (!here && branch !== landed) review.push(branch);
    }
    return review;
  }

  async function freeName(git: SafeGit, branch: string): Promise<string> {
    const base = `${branch}-from-${deps.isPhone ? "laptop" : "phone"}`;
    const taken = new Set((await localBranches(git)).map((entry) => entry.name));
    for (let count = 1; ; count += 1) {
      const name = count === 1 ? base : `${base}-${count}`;
      if (!taken.has(name)) return name;
    }
  }

  /** A checkout must not leave commits that no branch has. */
  async function onABranch(git: SafeGit): Promise<void> {
    if ((await currentBranch(git)) !== null) return;
    const holding = await git.out(["for-each-ref", "--contains=HEAD", "refs/heads/"]);
    if (holding.trim() === "") refuse("detached");
  }

  async function put(git: SafeGit, branch: string, head: string, work: string | null) {
    const { blocked } = await landWork(git, branch, head, work);
    if (blocked.length > 0) refuse("in-the-way", { detail: blocked.slice(0, 20).join("\n") });
  }

  /** The saved copies this project's working tree was emptied into. */
  const asideOf = async (project: string) =>
    (await store.read()).kept.flatMap((entry) => (entry.project === project ? [entry.work] : []));

  /** A move that failed after this side's own changes were set aside leaves them as they were.
   *  When even that cannot be done, the saved copy stays in the list. */
  async function putBack(git: SafeGit, project: string, id: string): Promise<void> {
    const entry = (await store.read()).kept.find((k) => k.id === id && k.project === project);
    if (entry === undefined) return;
    try {
      const { blocked } = await landWork(git, entry.branch, entry.head, entry.work);
      if (blocked.length > 0) return;
      await store.update((draft) => {
        draft.kept = draft.kept.filter((other) => other.id !== id);
      });
      await dropRef(git, ref(entry.kind, id));
    } catch {
      // Still in the list.
    }
  }

  /** A handler's answer is data, whoever asks (copy-common.ts). */
  const handler =
    <T extends object>(work: (origin: Origin, args: readonly unknown[]) => Promise<T>): Handler =>
    (args, origin) =>
      answer(deps.language, () => work(origin, args));

  const update = async (change: (draft: WorkState) => void) => {
    await store.update(change);
    deps.changed();
  };

  const askOf = (state: WorkState, id: unknown, origin: Origin) => {
    const ask = state.asks.find((entry) => entry.id === id);
    if (ask === undefined || origin.kind !== "remote") refuse("not-found");
    if (ask.device !== undefined && ask.device !== origin.deviceId) refuse("not-found");
    return ask;
  };

  return {
    "move:preview": handler(async (origin, [projectArg]): Promise<WorkPreview> => {
      const project = projectName(projectArg);
      checkAccess(deps, origin, project, "read");
      const state = await store.read();
      const base = {
        project,
        place: own(state.places, project) ?? null,
        kept: listed(state.kept, project),
      };
      if (projectPath(deps, project) === undefined && deps.isPhone) {
        return {
          ...base,
          exists: false,
          branch: null,
          files: [],
          left: [],
          ignoredFiles: [],
          chats: [],
          agent: "idle",
          elsewhere: 0,
        };
      }
      const git = await open(project);
      const elsewhere = async () => {
        const others = (await worktrees(git)).filter((tree) => tree.path !== git.root);
        const counts = await Promise.all(
          others.slice(0, MAX_WORKTREES).map(async (tree) => {
            const at = await openSafeGit(tree.path, deps.env());
            if (at === undefined) return 0;
            const { uncommitted, untracked } = await workingChanges(at);
            return uncommitted + untracked;
          }),
        );
        return counts.reduce((sum, count) => sum + count, 0);
      };
      // Together: each reads only, and on a phone each takes seconds.
      const [found, chats, ignoredFiles, agents, others] = await Promise.all([
        asideOf(project).then((aside) => saveWork(git, aside)),
        deps.chats(origin, project),
        ignoredSettingsFiles(git),
        agentsIn(project, git),
        elsewhere(),
      ]);
      const work = saved(found);
      return {
        ...base,
        exists: true,
        branch: work.branch,
        files: work.files.slice(0, MAX_PREVIEW_FILES),
        left: work.left.slice(0, MAX_PREVIEW_FILES),
        ignoredFiles,
        chats: chats.ok ? chats.sessions : [],
        agent: stateOf(agents),
        elsewhere: others,
      };
    }),

    /** Saves the unfinished changes in git, touching nothing. The same work gives the same id
     *  until it is settled, so a move that was cut carries on. */
    "move:hold": handler(async (origin, [projectArg]): Promise<WorkHeld> => {
      const project = projectName(projectArg);
      checkAccess(deps, origin, project, "read");
      return exclusive(project, async () => {
        const git = await open(project);
        const agent = stateOf(await agentsIn(project, git));
        if (agent !== "idle") refuse(agent);
        const { branch, head, work, files, left } = saved(
          await saveWork(git, await asideOf(project)),
        );
        await prune(git, project);
        const state = await store.read();
        const before = own(state.held, project);
        const last = own(state.settled, project);
        if (last?.branch === branch && last.head === head && work === null) {
          // Nothing was done here since that move: it is the same one, asked for again.
          if (last.work !== null) await git.out(["update-ref", ref("out", last.id), last.work]);
          return { ...last, files: 0, left };
        }
        const same =
          before !== undefined &&
          before.branch === branch &&
          before.head === head &&
          before.work === work;
        const id = same ? before.id : randomBytes(8).toString("hex");
        if (work !== null) await git.out(["update-ref", ref("out", id), work]);
        if (before !== undefined && !same) await dropRef(git, ref("out", before.id));
        if (!same) {
          await store.update((draft) => {
            draft.held[project] = { id, branch, head, work };
          });
        }
        return { id, branch, head, work, files: files.length, left };
      });
    }),

    "move:land": handler(async (origin, [projectArg, inputArg]): Promise<WorkLanded> => {
      const project = projectName(projectArg);
      if (origin.kind !== "remote") refuse("not-allowed");
      checkAccess(deps, origin, project, "edit");
      const input = record(inputArg);
      const { id, head } = input;
      const work = input["work"] ?? null;
      const from = text(input["from"], 80);
      if (!isWorkId(id) || !isSha(head) || (work !== null && !isSha(work))) refuse("invalid");
      if (!/^[A-Za-z0-9._-]+$/.test(from)) refuse("invalid");
      return exclusive(project, async (): Promise<WorkLanded> => {
        const git = await open(project);
        if (!(await isRefName(git, input["branch"]))) refuse("invalid");
        const branch = input["branch"] as string;
        const incoming = `${WORK_REFS}in/${from}/${id}`;
        const finish = async (landedOn: string, own?: string): Promise<WorkLanded> => {
          const review = await otherBranches(git, from, branch);
          await dropRef(git, incoming);
          await update((draft) => {
            if (!draft.landed.includes(id)) {
              draft.landed = [...draft.landed, id].slice(-MAX_LANDED);
            }
            const device = deps.isPhone ? from : origin.deviceName;
            draft.places[project] = { here: true, device, at: now() };
            delete draft.settled[project];
          });
          return {
            result: "landed",
            branch: landedOn,
            review,
            ...(own === undefined ? {} : { saved: own }),
          };
        };
        // Asked again after an answer that was lost: the person may be working on it by now.
        if ((await store.read()).landed.includes(id)) {
          return { result: "landed", branch: (await currentBranch(git)) ?? branch, review: [] };
        }
        if (stateOf(await agentsIn(project, git)) !== "idle") refuse("busy");
        if (!(await isComplete(git, head))) refuse("not-found");
        if (work !== null) {
          const arrived = await git.run(["rev-parse", "-q", "--verify", incoming]);
          if (arrived.code !== 0 || arrived.stdout.trim() !== work) refuse("not-found");
          if (!(await isSavedWork(git, work, head))) refuse("bad-bundle");
        }
        // Killed after the files were put down and before that was noted: they are here.
        const here = await saveWork(git, await asideOf(project));
        if (
          typeof here !== "string" &&
          here.branch === branch &&
          here.head === head &&
          here.work === work
        ) {
          return finish(branch);
        }
        await onABranch(git);
        const plans = async () => planLanding(git, branch, head, work, await asideOf(project));
        let plan = await plans();
        if (plan.kind === "both" && plan.why === "mid-merge") refuse("mid-merge");
        if (plan.kind === "both" && input["beside"] !== true) {
          return { result: "both", why: plan.why as "dirty" | "newer" | "in-use" };
        }
        let mine: string | undefined;
        if (plan.kind === "both" && plan.why === "dirty") {
          const own = saved(here);
          if (own.work !== null) {
            mine = randomBytes(8).toString("hex");
            await keep(git, {
              id: mine,
              project,
              branch: own.branch,
              head: own.head,
              work: own.work,
              kind: "saved",
              files: own.files.length,
              at: now(),
            });
            if (!(await clearWork(git, own.work, await asideOf(project)))) refuse("dirty");
          }
        }
        try {
          if (mine !== undefined) plan = await plans();
          if (plan.kind === "both" && plan.why === "dirty") refuse("dirty");
          const name = plan.kind === "both" ? await freeName(git, branch) : branch;
          await put(git, name, head, work);
          return await finish(name, mine);
        } catch (error) {
          if (mine !== undefined) await putBack(git, project, mine);
          throw error;
        }
      });
    }),

    /** The other side has it: what moved leaves this working tree, and git keeps a copy. */
    "move:settle": handler(async (origin, [projectArg, inputArg]): Promise<WorkSettled> => {
      const project = projectName(projectArg);
      if (origin.kind !== "remote") refuse("not-allowed");
      checkAccess(deps, origin, project, "read");
      const input = record(inputArg);
      const { id, chats } = input;
      const device = deps.isPhone ? text(input["to"], 80) : origin.deviceName;
      if (!isWorkId(id)) refuse("invalid");
      if (!Array.isArray(chats) || chats.length > MAX_CHATS) refuse("invalid");
      const readOnly = !deps.isPhone && projectAccess(deps.config(), project).phone === "read";
      return exclusive(project, async (): Promise<WorkSettled> => {
        const git = await open(project);
        const held = own((await store.read()).held, project);
        const agents = await agentsIn(project, git);
        const openChats = new Set<string>();
        for (const agent of agents) {
          if (agent.sessionId === undefined || !chats.includes(agent.sessionId)) continue;
          const ended = !readOnly && agent.state === "idle" && (await deps.exit(agent));
          if (!ended) openChats.add(agent.sessionId);
        }
        const done = async (settled: Omit<WorkSettled, "open">): Promise<WorkSettled> => {
          await update((draft) => {
            const ended = draft.held[project];
            if (ended?.id === id) {
              delete draft.held[project];
              if (settled.cleared) draft.settled[project] = ended;
            }
            draft.places[project] = { here: false, device, at: now() };
          });
          return { ...settled, open: [...openChats] };
        };
        // Settled before, and the answer was lost.
        const out = ref("out", id);
        if (held === undefined || held.id !== id) {
          await dropRef(git, out);
          return { cleared: true, open: [...openChats] };
        }
        if (readOnly) {
          await dropRef(git, out);
          return done({ cleared: false, why: "read-only" });
        }
        let cleared = true;
        if (held.work !== null) {
          const files = (await workFiles(git, held.work)).length;
          await keep(git, {
            id,
            project,
            branch: held.branch,
            head: held.head,
            work: held.work,
            kind: "moved",
            files,
            at: now(),
          });
          const current = await saveWork(git, await asideOf(project));
          // Cleared before a kill: nothing is left to take out.
          const already =
            typeof current !== "string" && current.work === null && current.head === held.head;
          cleared = already || (await clearWork(git, held.work, await asideOf(project)));
          await dropRef(git, out);
        } else if ((await headSha(git)) !== held.head) {
          cleared = false;
        }
        return done(cleared ? { cleared } : { cleared, why: "changed" });
      });
    }),

    "move:overview": handler(async (origin): Promise<WorkOverview> => {
      const state = await store.read();
      const projects = Object.keys(deps.config().projects).filter(
        (project) =>
          deps.isPhone ||
          origin.kind !== "remote" ||
          projectAccess(deps.config(), project).phone !== "live",
      );
      return {
        name: deps.name(),
        there: !deps.isPhone && origin.kind !== "remote" ? (there ?? null) : null,
        projects: projects.map((project) => {
          const ask = state.asks.find((entry) => entry.project === project);
          const { device: _device, ...shown } = ask ?? { device: undefined };
          return {
            project,
            place: own(state.places, project) ?? null,
            kept: listed(state.kept, project),
            ask: ask === undefined ? null : (shown as WorkAsk),
          };
        }),
      };
    }),

    /** Puts back what is kept, on its own branch, or beside it when that went on since. */
    "move:restore": handler(async (origin, [projectArg, id]): Promise<{ branch: string }> => {
      ownerOnly(origin);
      const project = projectName(projectArg);
      return exclusive(project, async () => {
        const git = await open(project);
        const entry = (await store.read()).kept.find((k) => k.id === id && k.project === project);
        if (entry === undefined || !(await isSavedWork(git, entry.work, entry.head))) {
          refuse("not-found");
        }
        if (stateOf(await agentsIn(project, git)) !== "idle") refuse("busy");
        await onABranch(git);
        const plan = await planLanding(
          git,
          entry.branch,
          entry.head,
          entry.work,
          await asideOf(project),
        );
        if (plan.kind === "both" && plan.why === "mid-merge") refuse("mid-merge");
        if (plan.kind === "both" && plan.why === "dirty") refuse("dirty");
        const taken = new Set((await localBranches(git)).map((b) => b.name));
        const beside = `${entry.branch}-${entry.id.slice(0, 6)}`;
        const name = plan.kind === "both" ? beside : entry.branch;
        if (name === beside && taken.has(beside)) refuse("branch-exists");
        await put(git, name, entry.head, entry.work);
        await update((draft) => {
          draft.kept = draft.kept.filter((other) => other.id !== entry.id);
        });
        await dropRef(git, ref(entry.kind, entry.id));
        return { branch: name };
      });
    }),

    "move:drop": handler(async (origin, [projectArg, id]): Promise<object> => {
      ownerOnly(origin);
      const project = projectName(projectArg);
      return exclusive(project, async () => {
        const git = await open(project);
        const entry = (await store.read()).kept.find((k) => k.id === id && k.project === project);
        if (entry === undefined) refuse("not-found");
        await dropRef(git, ref(entry.kind, entry.id));
        await update((draft) => {
          draft.kept = draft.kept.filter((other) => other.id !== entry.id);
        });
        return {};
      });
    }),

    /** The laptop's own button: noted here until the phone app comes for it. */
    "move:ask": handler(async (origin, [itemsArg]): Promise<object> => {
      laptopOnly(origin, "owner");
      if (!Array.isArray(itemsArg) || itemsArg.length === 0 || itemsArg.length > 500) {
        refuse("invalid");
      }
      const asks = itemsArg.map((value): WorkAsk => {
        const { project: name, to, chats, beside } = record(value);
        const project = projectName(name);
        if (projectPath(deps, project) === undefined) refuse("no-project");
        if (to !== "phone" && to !== "laptop") refuse("invalid");
        const level = projectAccess(deps.config(), project).phone;
        if (level === "live" || (to === "laptop" && level === "read")) refuse("no-access");
        if (
          chats !== undefined &&
          (!Array.isArray(chats) ||
            chats.length > MAX_CHATS ||
            !chats.every((chat) => typeof chat === "string" && chat.length <= 128))
        ) {
          refuse("invalid");
        }
        return {
          id: randomBytes(8).toString("hex"),
          project,
          to,
          at: now(),
          state: "waiting",
          ...(chats === undefined ? {} : { chats: chats as string[] }),
          ...(beside === true ? { beside } : {}),
        };
      });
      const names = new Set(asks.map((ask) => ask.project));
      await update((draft) => {
        draft.asks = [...draft.asks.filter((ask) => !names.has(ask.project)), ...asks];
      });
      return {};
    }),

    "move:cancelAsk": handler(async (origin, [projectArg]): Promise<object> => {
      laptopOnly(origin, "owner");
      const project = projectName(projectArg);
      await update((draft) => {
        draft.asks = draft.asks.filter((ask) => ask.project !== project);
      });
      return {};
    }),

    "move:asked": handler(async (origin): Promise<{ asks: WorkAsk[] }> => {
      laptopOnly(origin, "app");
      const asks = (await store.read()).asks.filter(
        (ask) =>
          projectAccess(deps.config(), ask.project).phone !== "live" &&
          (ask.state === "waiting" || (ask.state === "moving" && now() - ask.at > ASK_STALE_MS)),
      );
      return { asks: asks.map(({ device: _device, ...ask }) => ask) };
    }),

    /** One app carries it. Asked again while it does, this says that it still is. */
    "move:take": handler(async (origin, [id]): Promise<object> => {
      laptopOnly(origin, "app");
      const device = origin.kind === "remote" ? origin.deviceId : refuse("not-allowed");
      const state = await store.read();
      const ask = state.asks.find((entry) => entry.id === id) ?? refuse("not-found");
      const stale = ask.state === "moving" && now() - ask.at > ASK_STALE_MS;
      if (ask.state !== "waiting" && ask.device !== device && !stale) refuse("not-found");
      await update((draft) => {
        const found = draft.asks.find((entry) => entry.id === id);
        if (found !== undefined) Object.assign(found, { state: "moving", device, at: now() });
      });
      return {};
    }),

    "move:finish": handler(async (origin, [id, resultArg]): Promise<object> => {
      laptopOnly(origin, "app");
      const result = record(resultArg);
      askOf(await store.read(), id, origin);
      const state = result["state"];
      if (state !== "done" && state !== "both" && state !== "failed") refuse("invalid");
      const words = typeof result["text"] === "string" ? result["text"].slice(0, 500) : "";
      await update((draft) => {
        if (state === "done") {
          draft.asks = draft.asks.filter((ask) => ask.id !== id);
          return;
        }
        const found = draft.asks.find((ask) => ask.id === id);
        if (found !== undefined) Object.assign(found, { state, text: words, at: now() });
      });
      return {};
    }),

    /** What runs on the phone, for the laptop's own screens. */
    "move:report": handler(async (origin, [reportArg]): Promise<object> => {
      laptopOnly(origin, "app");
      if (origin.kind !== "remote") refuse("not-allowed");
      const { sessions, projects } = record(reportArg);
      if (!Array.isArray(sessions) || !Array.isArray(projects)) refuse("invalid");
      const next: WorkThere = {
        device: origin.deviceName,
        at: now(),
        sessions: sessions.slice(0, MAX_REPORTED).map(reported),
        projects: projects.slice(0, 500).map(projectName),
      };
      const shown = (report: WorkThere | undefined) =>
        JSON.stringify(report === undefined ? null : { ...report, at: 0 });
      const same = shown(there) === shown(next);
      there = next;
      if (!same) deps.changed();
      return {};
    }),
  };
}

function reported(value: unknown): WorkThereSession {
  const raw = record(value);
  const { project, state, startedAt } = raw;
  if (state !== "running" && state !== "waiting") refuse("invalid");
  const words = (input: unknown, max: number) =>
    typeof input === "string" ? input.slice(0, max) : "";
  return {
    project: project === null ? null : projectName(project),
    title: words(raw["title"], 200),
    agent: words(raw["agent"], 80),
    state,
    startedAt: typeof startedAt === "number" && Number.isFinite(startedAt) ? startedAt : 0,
  };
}
