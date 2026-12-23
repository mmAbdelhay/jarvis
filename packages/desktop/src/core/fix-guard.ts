// Jarvis's own guard for fix-room sessions. A Claude Code hook (fix-guard-hook.ts) is passed per
// session through --settings and asks this loopback gate what to do with each Bash / MCP call. The
// gate never trusts the hook's claims beyond its secret: the secret maps to the one session id it
// was issued for. Partyline's room-guard is not involved.
import { randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, realpath, rename, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir } from "node:os";
import { dirname, join, resolve, sep, win32 } from "node:path";
import { isPushTool, type PlainPush, parsePlainPush, pushKind } from "@jarvis/core";
import { quoteShellArg } from "@jarvis/platform";
import { FIX_GUARD_HOOK_SCRIPT } from "./fix-guard-hook.js";
import { GUARD_TAG, ROOM_ID } from "./rooms-api.js";

export type GateDecision = { allow: true } | { allow: false; reason: string } | { pass: true };

/** `plain` is set for a Bash command Jarvis can perform itself (a plain branch push). */
export type PushCall = {
  sessionId: string;
  command: string;
  tool: string;
  cwd: string;
  plain?: PlainPush;
};

const PLAIN_ONLY_REASON =
  "Jarvis only pushes plain branch pushes (git push, git push <remote> <branch>). Use that form, or ask the user to publish this another way.";

export type FixGuard = {
  port(): number | undefined;
  /** Writes <dir>/settings.json (hooks), <dir>/secret (0600); returns the args for this session. */
  prepare(input: {
    sessionId: string;
    dir: string;
    secret: string;
    platform: "darwin" | "linux" | "win32";
  }): Promise<string[]>;
  onCheckIn(listener: (sessionId: string) => void): () => void;
  /** Push decisions come from Task 15; until then every push is denied. */
  setPushPolicy(p: (call: PushCall) => Promise<GateDecision>): void;
  onPushResult(listener: (r: { sessionId: string; ok: boolean; cwd: string }) => void): () => void;
  /** Later calls with its secret answer pass (the session goes on as a plain session). */
  retire(sessionId: string): void;
  close(): Promise<void>;
};

const BODY_MAX = 256 * 1024;
const HOOK_TIMEOUT_S = 30;
const PENDING_MAX = 256;
const WRAPPER_FILE = "run-fix-guard.cmd";
const ENV_ASSIGNMENT = /^[A-Z_]+=/;
// Backstop in the per-session settings: if the hook never answers (cannot spawn, crashes, times
// out) Claude Code proceeds, so push forms also need a permission rule. Spike (claude 2.1.355):
// neither a deny nor an ask rule is overridden by a hook "allow", and with a dead hook an ask rule
// blocks the call in -p mode (a human is prompted interactively). "ask" keeps a push approvable.
// Spike (claude 2.1.355, allow rules): `git * push:*` does NOT match `git -C d push …` / `git -c k=v
// push …` / `git --no-pager push …`; `git * push *` does. Both are listed; the hook (pushKind) is
// the real check for global-option forms.
export const PUSH_BACKSTOP_RULES = [
  "Bash(git push:*)",
  "Bash(git * push:*)",
  "Bash(git * push *)",
  "Bash(gh pr create:*)",
  "Bash(gh pr merge:*)",
  "Bash(gh repo sync:*)",
];
const EDIT_TOOLS = /^(Write|Edit|MultiEdit|NotebookEdit)$/;
const ROOM_READ = /^mcp__fixroom-.+__(read_messages|list_tasks)$/;

/** The node command the hook runs under: the same one rooms-agents uses. */
export function defaultNodeCommand(): string[] {
  const electron = Boolean(process.versions.electron);
  return electron ? ["ELECTRON_RUN_AS_NODE=1", process.execPath] : [process.execPath];
}

export function defaultScriptDir(): string {
  return join(homedir(), ".config", "jarvis", "fix-rooms");
}

function usesWrapper(nodeCommand: string[], platform: NodeJS.Platform): boolean {
  return platform === "win32" && nodeCommand.some((a) => ENV_ASSIGNMENT.test(a));
}

/** The win32 batch wrapper that sets the env assignments, as guard-install does. */
export function fixGuardWrapper(nodeCommand: string[], scriptPath: string): string {
  const q = (a: string) => quoteShellArg(a, "win32", { batch: true });
  const env = nodeCommand.filter((a) => ENV_ASSIGNMENT.test(a));
  const exe = nodeCommand.filter((a) => !ENV_ASSIGNMENT.test(a) && !/^env(\.exe)?$/i.test(a));
  return [
    "@echo off",
    ...env.map((a) => `@set ${q(a)}`),
    `${[...exe, scriptPath].map(q).join(" ")} %*`,
    "",
  ].join("\r\n");
}

export function hookSettings(
  nodeCommand: string[],
  scriptPath: string,
  secretPath: string,
  port: number,
  platform: NodeJS.Platform,
): object {
  const q = (a: string) => quoteShellArg(a, platform);
  const command = usesWrapper(nodeCommand, platform)
    ? [
        platform === "win32"
          ? win32.join(win32.dirname(scriptPath), WRAPPER_FILE)
          : join(dirname(scriptPath), WRAPPER_FILE),
        secretPath,
        String(port),
      ]
        .map(q)
        .join(" ")
    : [...nodeCommand, scriptPath, secretPath, String(port)].map(q).join(" ");
  const hook = [{ type: "command", command, timeout: HOOK_TIMEOUT_S }];
  return {
    permissions: { ask: PUSH_BACKSTOP_RULES },
    hooks: {
      SessionStart: [{ hooks: hook }],
      PreToolUse: [{ matcher: "^(Bash|mcp__.*|Write|Edit|MultiEdit|NotebookEdit)$", hooks: hook }],
      PostToolUse: [{ matcher: "^(Bash|mcp__.*)$", hooks: hook }],
      // A failed command (non-zero exit) reaches the hook as PostToolUseFailure, not PostToolUse.
      PostToolUseFailure: [{ matcher: "^(Bash|mcp__.*)$", hooks: hook }],
    },
  };
}

/** Writes read-only (0400); rewrites go through a chmod first. */
async function writeReadOnly(path: string, content: string): Promise<void> {
  const current = await readFile(path, "utf8").catch(() => undefined);
  if (current !== content) {
    if (current !== undefined) await chmod(path, 0o600);
    await writeFile(path, content, { mode: 0o600 });
  }
  await chmod(path, 0o400);
}

/** Created 0600 under a temp name and renamed, so the secret is never visible with looser modes. */
async function writeSecret(path: string, secret: string): Promise<void> {
  const tmp = `${path}.${randomBytes(6).toString("hex")}.tmp`;
  await writeFile(tmp, secret, { mode: 0o600, flag: "wx" });
  await rename(tmp, path);
}

async function realish(p: string): Promise<string> {
  try {
    return await realpath(p);
  } catch {
    try {
      return join(await realpath(dirname(p)), p.slice(dirname(p).length + 1));
    } catch {
      return p;
    }
  }
}

type Answer =
  | { decision: "allow"; updatedInput?: Record<string, unknown> }
  | { decision: "deny"; reason: string }
  | { decision: "pass"; updatedInput?: Record<string, unknown> };

const PASS: Answer = { decision: "pass" };

export function createFixGuard(deps: {
  secrets: { lookup(secret: string): string | undefined };
  log?(l: string): void;
  /** Tests inject these; defaults are the rooms-agents node command and ~/.config/jarvis/fix-rooms. */
  nodeCommand?: string[];
  scriptDir?: string;
}): FixGuard {
  const log = deps.log ?? (() => {});
  const nodeCommand = deps.nodeCommand ?? defaultNodeCommand();
  const scriptDir = deps.scriptDir ?? defaultScriptDir();
  const checkInListeners = new Set<(sessionId: string) => void>();
  const resultListeners = new Set<(r: { sessionId: string; ok: boolean; cwd: string }) => void>();
  const protectedDirs = new Set<string>([scriptDir, defaultScriptDir()]); // the guard's own files: never editable by a session
  const secretOf = new Map<string, string>(); // session id → secret (from prepare)
  const retired = new Set<string>();
  const checkedIn = new Set<string>(); // secrets whose first SessionStart was accepted
  const pendingPush = new Map<string, { sessionId: string; cwd: string }>(); // tool_use_id
  let policy: (call: PushCall) => Promise<GateDecision> = async () => ({
    allow: false,
    reason: "Pushing from a fix room needs Jarvis approval",
  });
  let server: Server | undefined;
  let listening: Promise<number> | undefined;

  const emit = <T>(set: Set<(x: T) => void>, x: T) => {
    for (const l of set) {
      try {
        l(x);
      } catch (e) {
        log(`fix-guard listener failed: ${(e as Error).message}`);
      }
    }
  };

  async function touchesGuard(raw: string, cwd: string): Promise<boolean> {
    const expanded = raw === "~" || raw.startsWith("~/") ? join(homedir(), raw.slice(1)) : raw;
    const target = await realish(resolve(cwd || "/", expanded));
    for (const d of protectedDirs) {
      const root = await realish(resolve(d));
      if (target === root || target.startsWith(root + sep)) return true;
    }
    return false;
  }

  function referencesGuard(command: string): boolean {
    const text = command.replace(/\\/g, "/");
    // The guard's installed script/wrapper and the fix-rooms dir only; source files named fix-guard* are fair game.
    // Installed script/wrapper names (also as globs), the config dir, and the fix-rooms dir by name
    // (relative, `cd`-ed into, or globbed). Repo sources such as fix-guard.ts / fix-rooms.ts stay editable.
    if (
      /fix-guard\.m|fix-guard\*|fix-g\*|run-fix-guard|\.config\/jarvis|fix-rooms?\*|fix-rooms?(?=[/\s"'`;&|)]|$)/i.test(
        text,
      )
    ) {
      return true;
    }
    for (const d of protectedDirs) if (text.includes(d.replace(/\\/g, "/"))) return true;
    return false;
  }

  async function decide(
    sessionId: string,
    secret: string,
    p: Record<string, unknown>,
  ): Promise<Answer> {
    const event = p.hook_event_name;
    const cwd = typeof p.cwd === "string" ? p.cwd : "";
    const toolUseId = typeof p.tool_use_id === "string" ? p.tool_use_id : "";
    if (event === "SessionStart") {
      if (!checkedIn.has(secret)) {
        checkedIn.add(secret);
        emit(checkInListeners, sessionId);
      }
      return PASS;
    }
    if (event === "PostToolUse" || event === "PostToolUseFailure") {
      const pending = pendingPush.get(toolUseId);
      if (pending && pending.sessionId === sessionId) {
        pendingPush.delete(toolUseId);
        const response = p.tool_response as { interrupted?: unknown } | undefined;
        const ok = event === "PostToolUse" && response?.interrupted !== true;
        emit(resultListeners, { sessionId, ok, cwd: pending.cwd });
      }
      return PASS;
    }
    if (event !== "PreToolUse") return PASS;

    const tool = typeof p.tool_name === "string" ? p.tool_name : "";
    const input = (p.tool_input ?? {}) as Record<string, unknown>;
    // A session must not rewrite its own guard (script, settings, secret).
    if (EDIT_TOOLS.test(tool)) {
      const raw = input.file_path ?? input.notebook_path;
      if (typeof raw !== "string" || (await touchesGuard(raw, cwd))) {
        return { decision: "deny", reason: "Fix-room guard files cannot be edited" };
      }
      return PASS;
    }
    if (
      tool === "Bash" &&
      referencesGuard(typeof input.command === "string" ? input.command : "")
    ) {
      return { decision: "deny", reason: "Fix-room guard files cannot be touched" };
    }
    if (ROOM_READ.test(tool) && typeof input.room === "string" && ROOM_ID.test(input.room)) {
      // Partyline refuses room reads that lack its guard tag; this guard stamps it.
      return { decision: "pass", updatedInput: { ...input, guard: GUARD_TAG } };
    }
    const command = typeof input.command === "string" ? input.command : "";
    const isBash = tool === "Bash";
    if (isBash ? pushKind(command) === "none" : !isPushTool(tool)) return PASS;
    // Jarvis performs approved pushes itself, and only plain branch pushes: anything else that
    // could publish (other git forms, gh, wrappers) is denied without asking the policy.
    const plain = isBash ? parsePlainPush(command) : null;
    if (isBash && !plain) return { decision: "deny", reason: PLAIN_ONLY_REASON };
    let d: GateDecision;
    try {
      d = await policy({ sessionId, command, tool, cwd, ...(plain ? { plain } : {}) });
    } catch (e) {
      log(`fix-guard push policy failed: ${(e as Error).message}`);
      return { decision: "deny", reason: "Jarvis could not decide on this push" };
    }
    if ("pass" in d) return PASS;
    if (d.allow) {
      if (toolUseId) {
        pendingPush.set(toolUseId, { sessionId, cwd });
        if (pendingPush.size > PENDING_MAX) {
          const oldest = pendingPush.keys().next().value;
          if (oldest !== undefined) pendingPush.delete(oldest);
        }
      }
      return { decision: "allow" };
    }
    return { decision: "deny", reason: d.reason };
  }

  function start(): Promise<number> {
    listening ??= new Promise<number>((resolve, reject) => {
      const s = createServer((req, res) => {
        const send = (status: number, body: unknown) => {
          res.writeHead(status, { "Content-Type": "application/json" });
          res.end(JSON.stringify(body));
        };
        const port = (s.address() as AddressInfo).port;
        if (req.headers.host !== `127.0.0.1:${port}`) return send(403, { error: "host" });
        if (req.method !== "POST" || req.url !== "/hook") return send(404, { error: "not found" });
        const auth = req.headers.authorization ?? "";
        const secret = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
        const chunks: Buffer[] = [];
        let size = 0;
        let tooBig = false;
        req.on("data", (c: Buffer) => {
          size += c.length;
          if (size > BODY_MAX) {
            tooBig = true;
            return;
          }
          chunks.push(c);
        });
        req.on("end", () => {
          if (tooBig) return send(413, { error: "too large" });
          if (retired.has(secret)) return send(200, PASS);
          const expected = secret ? deps.secrets.lookup(secret) : undefined;
          if (!expected) return send(401, { error: "unknown secret" });
          let p: Record<string, unknown>;
          try {
            const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
            if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed))
              throw new Error("shape");
            p = parsed as Record<string, unknown>;
          } catch {
            return send(400, { error: "bad body" });
          }
          if (p.session_id !== expected) {
            log("fix-guard: hook session id does not match its secret");
            return send(200, { decision: "deny", reason: "Jarvis guard: wrong session" });
          }
          decide(expected, secret, p).then(
            (a) => send(200, a),
            (e) => {
              log(`fix-guard decide failed: ${(e as Error).message}`);
              send(200, { decision: "deny", reason: "Jarvis guard error" });
            },
          );
        });
        req.on("error", () => res.destroy());
      });
      s.once("error", reject);
      s.listen(0, "127.0.0.1", () => {
        server = s;
        resolve((s.address() as AddressInfo).port);
      });
    });
    return listening;
  }

  return {
    port: () => (server?.listening ? (server.address() as AddressInfo).port : undefined),
    async prepare({ sessionId, dir, secret, platform }) {
      const port = await start();
      await mkdir(dir, { recursive: true, mode: 0o700 });
      await mkdir(scriptDir, { recursive: true, mode: 0o700 });
      const scriptPath = join(scriptDir, "fix-guard.mjs");
      await writeReadOnly(scriptPath, FIX_GUARD_HOOK_SCRIPT);
      if (usesWrapper(nodeCommand, platform)) {
        await writeReadOnly(
          join(scriptDir, WRAPPER_FILE),
          fixGuardWrapper(nodeCommand, scriptPath),
        );
      }
      const secretPath = join(dir, "secret");
      await chmod(dir, 0o700);
      await writeSecret(secretPath, secret);
      const settingsPath = join(dir, "settings.json");
      await writeReadOnly(
        settingsPath,
        JSON.stringify(hookSettings(nodeCommand, scriptPath, secretPath, port, platform), null, 2),
      );
      protectedDirs.add(dir);
      secretOf.set(sessionId, secret);
      retired.delete(secret);
      return ["--settings", settingsPath];
    },
    onCheckIn(l) {
      checkInListeners.add(l);
      return () => void checkInListeners.delete(l);
    },
    setPushPolicy(p) {
      policy = p;
    },
    onPushResult(l) {
      resultListeners.add(l);
      return () => void resultListeners.delete(l);
    },
    retire(sessionId) {
      const secret = secretOf.get(sessionId);
      if (secret) retired.add(secret);
    },
    async close() {
      const s = server;
      server = undefined;
      listening = undefined;
      if (!s) return;
      s.closeAllConnections();
      await new Promise<void>((r) => s.close(() => r()));
    },
  };
}
