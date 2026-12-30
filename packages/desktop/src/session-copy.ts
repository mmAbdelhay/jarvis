// sessionCopy:* — moving one finished Claude conversation between the laptop's
// core and the phone's: its transcript and the folder of the same name, packed
// into one file, unpacked under the receiver's own project path.
import { createHash, randomUUID } from "node:crypto";
import {
  appendFile,
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import type { AgentConfig } from "@jarvis/core";
import {
  claudeSessionPaths,
  createFsImportDeps,
  isWithin,
  parseClaudePidRecord,
  sessionFromTranscript,
} from "@jarvis/platform";
import {
  COPY_CHUNK_BYTES,
  MAX_SESSION_BYTES,
  MAX_SESSION_FILES,
  type CopyChunk,
  type CopyResult,
  type SessionCopyOffer,
  type SessionCopyReceived,
  type SessionCopyReceiveStart,
  type SessionCopyRow,
} from "@jarvis/wire";
import {
  answer,
  byteCount,
  checkAccess,
  chunk,
  type CopyContext,
  isSha256,
  ownerOf,
  projectName,
  projectPath,
  record,
  refuse,
  text,
} from "./copy-common.js";
import type { Transfers } from "./copy-transfers.js";
import type { Origin } from "./dispatch.js";
import { MESSAGES } from "./messages.js";

const MAX_LISTED = 100;
const MAX_HEADER_BYTES = 1_048_576;

export type SessionCopyDeps = CopyContext & {
  transfers: Transfers;
  agents(): readonly AgentConfig[];
  home: string;
  /** Session ids the process scan and the session state call running. */
  running(): Promise<ReadonlySet<string>>;
  /** Whether a running one waits for its next message: "Move work" may then take it. */
  idle?(sessionId: string): Promise<boolean>;
  /** Puts a received transcript in the history, so it can be resumed. */
  imported(): Promise<unknown>;
};

export type SessionCopy = ReturnType<typeof createSessionCopy>;

type Packed = { path: string; data: Buffer };
type Meta = { project: string; sessionId: string; agentId: string };

/** How Claude Code names a directory's transcript folder. It shortens very long
 *  ones with a hash of its own, which is not reproduced here. */
export function claudeProjectFolder(cwd: string): string {
  return cwd.replace(/[^A-Za-z0-9]/g, "-");
}

function sessionId(value: unknown): string {
  const id = text(value, 128);
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(id)) refuse("invalid");
  return id;
}

const isThere = (path: string) =>
  lstat(path).then(
    (info) => info,
    () => undefined,
  );

const entries = (dir: string) => readdir(dir, { withFileTypes: true }).catch(() => []);

/** `cwd` under `from` moved under `to`, whichever separator it uses. */
function moved(cwd: string, from: string, to: string): string | undefined {
  if (cwd === from) return to;
  if (!cwd.startsWith(from) || !/[/\\]/.test(cwd.charAt(from.length))) return undefined;
  return join(to, ...cwd.slice(from.length + 1).split(/[/\\]/));
}

/** A JSONL transcript with the top-level fields of each record changed. A line
 *  that needs no change keeps its bytes, so a copy of a copy stays a prefix. */
function rewrite(data: Buffer, change: (fields: Record<string, unknown>) => boolean): Buffer {
  const lines = data.toString("utf8").split("\n");
  return Buffer.from(
    lines
      .map((line) => {
        let fields: unknown;
        try {
          fields = JSON.parse(line);
        } catch {
          return line;
        }
        if (typeof fields !== "object" || fields === null) return line;
        return change(fields as Record<string, unknown>) ? JSON.stringify(fields) : line;
      })
      .join("\n"),
  );
}

function firstCwd(data: Buffer): string | undefined {
  for (const line of data.toString("utf8").split("\n")) {
    try {
      const { cwd } = JSON.parse(line) as { cwd?: unknown };
      if (typeof cwd === "string") return cwd;
    } catch {
      // A blank or half-written line says nothing.
    }
  }
  return undefined;
}

/** Paths a packed conversation may hold: its transcript and its own folder. */
function safeFile(path: unknown, id: string): path is string {
  if (typeof path !== "string" || path.length > 500 || /[\\\p{Cc}]/u.test(path)) return false;
  if (path === `${id}.jsonl`) return true;
  const parts = path.split("/");
  return (
    parts[0] === id && parts.length > 1 && parts.every((part) => !["", ".", ".."].includes(part))
  );
}

function unpack(packed: Buffer, id: string): { root: string; files: Packed[] } {
  const end = packed.indexOf(10);
  if (end < 0 || end > MAX_HEADER_BYTES) refuse("invalid");
  const header = record(JSON.parse(packed.subarray(0, end).toString("utf8")));
  const listed = header["files"];
  if (!Array.isArray(listed) || listed.length > MAX_SESSION_FILES) refuse("invalid");
  let at = end + 1;
  const files = listed.map((entry) => {
    const { path, size } = record(entry);
    const length = byteCount(size, MAX_SESSION_BYTES);
    if (!safeFile(path, id) || at + length > packed.length) refuse("invalid");
    const data = packed.subarray(at, at + length);
    at += length;
    return { path, data };
  });
  if (!files.some((file) => file.path === `${id}.jsonl`)) refuse("invalid");
  return { root: text(header["root"], 4_096), files };
}

/** True when `next` holds all of `current` and may replace it. */
const holds = (next: Buffer, current: Buffer) =>
  next.length >= current.length && next.subarray(0, current.length).equals(current);

/** The id of a second copy: the same for the same conversation as received, so
 *  sending it again adds nothing. In a UUID's shape, which Claude asks for. */
function copyId(id: string, transcript: Buffer): string {
  const received = createHash("sha256").update(transcript).digest("hex");
  const hex = createHash("sha256").update(`${id}\n${received}`).digest("hex");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `4${hex.slice(13, 16)}`,
    `8${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ].join("-");
}

async function writePrivate(path: string, data: Buffer): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temp = `${path}.${randomUUID()}.tmp`;
  await writeFile(temp, data, { mode: 0o600 });
  await rename(temp, path);
}

export function createSessionCopy(deps: SessionCopyDeps) {
  const { readHead } = createFsImportDeps();
  /** Every Claude account that keeps its own transcripts, by agent id. */
  function accounts() {
    return deps.agents().flatMap((agent) => {
      const paths = claudeSessionPaths(deps.agents(), deps.home, agent.id);
      return paths === null ? [] : [{ agentId: agent.id, ...paths }];
    });
  }

  async function root(project: string): Promise<string> {
    const path = projectPath(deps, project) ?? refuse("no-project");
    return realpath(path).catch(() => refuse("no-project"));
  }

  /** Claude's own pid files catch a process no scan has seen yet. */
  async function running(): Promise<Set<string>> {
    const ids = new Set(await deps.running());
    for (const { sessionsDir } of accounts()) {
      for (const entry of await entries(sessionsDir)) {
        const pid = Number(/^(\d+)\.json$/.exec(entry.name)?.[1]);
        if (!Number.isSafeInteger(pid) || pid <= 0) continue;
        try {
          process.kill(pid, 0);
          const found = parseClaudePidRecord(
            await readFile(join(sessionsDir, entry.name), "utf8"),
            pid,
          );
          if (found !== null) ids.add(found.sessionId);
        } catch {
          // Not running any more, or a file Claude is rewriting.
        }
      }
    }
    return ids;
  }

  /** The transcripts of conversations held inside `projectRoot`. */
  async function transcripts(projectRoot: string) {
    const folder = claudeProjectFolder(projectRoot);
    const found: { sessionId: string; agentId: string; path: string }[] = [];
    const seen = new Set<string>();
    for (const account of accounts()) {
      for (const dir of await entries(account.transcriptsDir)) {
        if (dir.name !== folder && !dir.name.startsWith(`${folder}-`)) continue;
        for (const file of await entries(join(account.transcriptsDir, dir.name))) {
          const path = join(account.transcriptsDir, dir.name, file.name);
          if (!file.isFile() || !file.name.endsWith(".jsonl") || seen.has(path)) continue;
          seen.add(path);
          found.push({ sessionId: file.name.slice(0, -6), agentId: account.agentId, path });
        }
      }
    }
    return found;
  }

  /** The row for one transcript; undefined when it was held elsewhere (the
   *  folder name alone cannot tell `app` from `app-web`). */
  async function describe(path: string, projectRoot: string) {
    const info = await isThere(path);
    if (info === undefined) return undefined;
    const head = await readHead(path);
    const session = sessionFromTranscript(head, path, info.mtimeMs);
    if (session === null || !isWithin(session.cwd, projectRoot)) return undefined;
    return { summary: session.summary, updatedAt: session.lastActivityAt };
  }

  /** The conversation's folder, links left out. */
  async function sideFiles(dir: string, prefix: string): Promise<{ path: string; from: string }[]> {
    const files: { path: string; from: string }[] = [];
    for (const entry of await entries(dir)) {
      const from = join(dir, entry.name);
      const path = `${prefix}/${entry.name}`;
      if (entry.isDirectory()) files.push(...(await sideFiles(from, path)));
      else if (entry.isFile()) files.push({ path, from });
      if (files.length > MAX_SESSION_FILES) refuse("too-large");
    }
    return files;
  }

  async function pack(
    projectRoot: string,
    id: string,
    transcript: string,
    target: string,
  ): Promise<void> {
    const wanted = [
      { path: `${id}.jsonl`, from: transcript },
      ...(await sideFiles(join(dirname(transcript), id), id)),
    ];
    let total = 0;
    const files: Packed[] = [];
    for (const file of wanted) {
      const data = await readFile(file.from);
      total += data.length;
      if (total > MAX_SESSION_BYTES) refuse("too-large");
      files.push({ path: file.path, data });
    }
    const header = JSON.stringify({
      root: projectRoot,
      files: files.map((file) => ({ path: file.path, size: file.data.length })),
    });
    await writeFile(target, `${header}\n`, { mode: 0o600 });
    for (const file of files) await appendFile(target, file.data);
  }

  async function install(meta: Meta, packed: Buffer): Promise<SessionCopyReceived> {
    const account = accounts().find((entry) => entry.agentId === meta.agentId);
    if (account === undefined) refuse("choose-agent", { agents: accounts().map((a) => a.agentId) });
    const local = await root(meta.project);
    const { root: theirs, files } = unpack(packed, meta.sessionId);
    const main = files.find((file) => file.path === `${meta.sessionId}.jsonl`) as Packed;

    // The folder the conversation ran in, or the project itself when this
    // machine does not have that subfolder: resuming needs a real directory.
    let cwd = moved(firstCwd(main.data) ?? theirs, theirs, local) ?? local;
    const missing = !(await isThere(cwd))?.isDirectory();
    if (missing) cwd = local;
    const folder = claudeProjectFolder(cwd);
    if (folder.length > 200) refuse("failed", { detail: "project path too long" });
    const dir = join(account.transcriptsDir, folder);

    const localised = files.map((file) => ({
      path: file.path,
      data: file.path.endsWith(".jsonl")
        ? rewrite(file.data, (fields) => {
            const at = fields["cwd"];
            if (typeof at !== "string") return false;
            const to = moved(at, theirs, local);
            if (to === undefined) return false;
            fields["cwd"] = missing ? local : to;
            return true;
          })
        : file.data,
    }));

    const transcript = localised.find((file) => file.path === `${meta.sessionId}.jsonl`) as Packed;
    const current = await readFile(join(dir, transcript.path)).catch(() => undefined);
    let id = meta.sessionId;
    let result: SessionCopyReceived["result"] = current === undefined ? "written" : "updated";
    if (current?.equals(transcript.data)) {
      result = "identical";
    } else if (current !== undefined && !holds(transcript.data, current)) {
      // Never over a newer, longer or different conversation: keep both.
      id = copyId(meta.sessionId, main.data);
      const there = await isThere(join(dir, `${id}.jsonl`));
      result = there === undefined ? "kept-both" : "identical";
    }

    // The transcript last: its presence is what says the conversation is here.
    for (const file of [...localised.filter((entry) => entry !== transcript), transcript]) {
      const renamed =
        id === meta.sessionId ? file.path : `${id}${file.path.slice(meta.sessionId.length)}`;
      const data =
        id !== meta.sessionId && renamed.endsWith(".jsonl")
          ? rewrite(file.data, (fields) => {
              if (fields["sessionId"] !== meta.sessionId) return false;
              fields["sessionId"] = id;
              return true;
            })
          : file.data;
      const path = join(dir, renamed);
      const info = await isThere(path);
      if (info !== undefined) {
        if (!info.isFile() || !holds(data, await readFile(path))) continue;
      }
      await writePrivate(path, data);
    }
    await deps.imported();
    return {
      sessionId: id,
      agentId: account.agentId,
      result,
      ...(result === "kept-both" ? { text: MESSAGES.copyKeptBoth(deps.language) } : {}),
    };
  }

  return {
    list: (
      origin: Origin,
      projectArg: unknown,
    ): Promise<CopyResult<{ sessions: SessionCopyRow[] }>> =>
      answer(deps.language, async () => {
        const project = projectName(projectArg);
        checkAccess(deps, origin, project, "read");
        const projectRoot = await root(project);
        const dated = [];
        for (const found of await transcripts(projectRoot)) {
          const info = await isThere(found.path);
          if (info !== undefined) dated.push({ ...found, mtime: info.mtimeMs });
        }
        dated.sort((a, b) => b.mtime - a.mtime);
        const live = await running();
        const sessions: SessionCopyRow[] = [];
        for (const { path, mtime: _mtime, ...found } of dated) {
          const row = await describe(path, projectRoot);
          if (row !== undefined) {
            sessions.push({ ...found, ...row, running: live.has(found.sessionId) });
          }
          if (sessions.length >= MAX_LISTED) break;
        }
        return { sessions };
      }),

    offer: (
      origin: Origin,
      projectArg: unknown,
      idArg: unknown,
      optionsArg?: unknown,
    ): Promise<CopyResult<SessionCopyOffer>> =>
      answer(deps.language, async () => {
        const mayBeOpen = optionsArg !== undefined && record(optionsArg)["idle"] === true;
        const project = projectName(projectArg);
        checkAccess(deps, origin, project, "read");
        const id = sessionId(idArg);
        const projectRoot = await root(project);
        const found = (await transcripts(projectRoot)).find((entry) => entry.sessionId === id);
        if (found === undefined || (await describe(found.path, projectRoot)) === undefined) {
          refuse("not-found");
        }
        const idle = mayBeOpen && (await deps.idle?.(id)) === true;
        if (!idle && (await running()).has(id)) {
          refuse("running");
        }
        const file = deps.transfers.newPath();
        await pack(projectRoot, id, found.path, file);
        const published = await deps.transfers.publish(
          ownerOf(origin),
          "session",
          file,
          MAX_SESSION_BYTES + MAX_HEADER_BYTES,
        );
        if (published === undefined) refuse("too-large");
        return {
          ...published,
          project,
          sessionId: id,
          agentId: found.agentId,
          chunkSize: COPY_CHUNK_BYTES,
        };
      }),

    read: (origin: Origin, offerId: unknown, offset: unknown): Promise<CopyResult<CopyChunk>> =>
      answer(deps.language, async () => {
        const at = byteCount(offset, MAX_SESSION_BYTES + MAX_HEADER_BYTES);
        const part = await deps.transfers.read(ownerOf(origin), "session", offerId, at);
        return part ?? refuse("not-found");
      }),

    close: (origin: Origin, offerId: unknown): Promise<CopyResult<object>> =>
      answer(deps.language, async () => {
        deps.transfers.close(ownerOf(origin), "session", offerId);
        return {};
      }),

    receiveBegin: (
      origin: Origin,
      inputArg: unknown,
    ): Promise<CopyResult<SessionCopyReceiveStart>> =>
      answer(deps.language, async () => {
        const input = record(inputArg);
        const project = projectName(input["project"]);
        checkAccess(deps, origin, project, "edit");
        await root(project);
        const id = sessionId(input["sessionId"]);
        const size = byteCount(input["size"], MAX_SESSION_BYTES + MAX_HEADER_BYTES);
        const sha256 = input["sha256"];
        if (size === 0 || !isSha256(sha256)) refuse("invalid");
        const here = accounts().map((account) => account.agentId);
        const theirs = text(input["agentId"], 128);
        const chosen = input["targetAgentId"];
        const agentId = here.includes(theirs)
          ? theirs
          : typeof chosen === "string" && here.includes(chosen)
            ? chosen
            : refuse("choose-agent", { agents: here });
        if ((await running()).has(id)) refuse("running");
        const started = await deps.transfers.begin<Meta>(
          ownerOf(origin),
          "session",
          { size, sha256 },
          { project, sessionId: id, agentId },
          (other) => other.project === project && other.sessionId === id,
        );
        return { ...started, chunkSize: COPY_CHUNK_BYTES, agentId };
      }),

    receiveAppend: (
      origin: Origin,
      receiveId: unknown,
      offset: unknown,
      data: unknown,
    ): Promise<CopyResult<{ received: number }>> =>
      answer(deps.language, async () => {
        const result = await deps.transfers.append(
          ownerOf(origin),
          "session",
          receiveId,
          byteCount(offset, MAX_SESSION_BYTES + MAX_HEADER_BYTES),
          chunk(data),
        );
        if (result === "too-large") refuse("too-large");
        return result ?? refuse("not-found");
      }),

    receiveFinish: (origin: Origin, receiveId: unknown): Promise<CopyResult<SessionCopyReceived>> =>
      answer(deps.language, async () => {
        const owner = ownerOf(origin);
        const done = await deps.transfers.finish<Meta, SessionCopyReceived>(
          owner,
          "session",
          receiveId,
          (meta) => checkAccess(deps, origin, meta.project, "edit"),
          async ({ meta, path }) => {
            if ((await running()).has(meta.sessionId)) refuse("running");
            return install(meta, await readFile(path));
          },
        );
        if (done === undefined) refuse("not-found");
        if (done === "incomplete") refuse("invalid", { detail: "incomplete" });
        if (done === "bad-hash") refuse("bad-hash");
        return done;
      }),

    receiveCancel: (origin: Origin, receiveId: unknown): Promise<CopyResult<object>> =>
      answer(deps.language, async () => {
        deps.transfers.cancel(ownerOf(origin), "session", receiveId);
        return {};
      }),
  };
}
