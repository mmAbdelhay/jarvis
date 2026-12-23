import { execFile } from "node:child_process";
import { request } from "node:http";
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createFixGuard, type FixGuard, hookSettings } from "./fix-guard.js";
import { FIX_GUARD_HOOK_SCRIPT } from "./fix-guard-hook.js";
import { GUARD_TAG } from "./rooms-api.js";

const SID = "11111111-1111-4111-8111-111111111111";
const SECRET = "s3cret-token";
const ROOM = "a".repeat(32);

let tmp: string;
let guard: FixGuard;
let lines: string[];
let secrets: Map<string, string>;

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "fix-guard-"));
  lines = [];
  secrets = new Map([[SECRET, SID]]);
  guard = createFixGuard({
    secrets: { lookup: (s) => secrets.get(s) },
    log: (l) => lines.push(l),
    nodeCommand: [process.execPath],
    scriptDir: join(tmp, "scripts"),
  });
  await guard.prepare({ sessionId: SID, dir: join(tmp, "s"), secret: SECRET, platform: "linux" });
});
afterEach(async () => {
  await guard.close();
  await rm(tmp, { recursive: true, force: true });
});

function post(body: unknown, opts: { secret?: string; host?: string } = {}) {
  const port = guard.port() as number;
  const payload = typeof body === "string" ? body : JSON.stringify(body);
  // node:http, because fetch will not let a test set the Host header
  return new Promise<{
    status: number;
    json(): Promise<{ decision?: string; updatedInput?: unknown }>;
  }>((resolve, reject) => {
    const req = request(
      {
        host: "127.0.0.1",
        port,
        path: "/hook",
        method: "POST",
        headers: {
          Authorization: `Bearer ${opts.secret ?? SECRET}`,
          ...(opts.host ? { Host: opts.host } : {}),
        },
      },
      (res) => {
        let data = "";
        res.on("data", (c) => {
          data += c;
        });
        res.on("end", () =>
          resolve({ status: res.statusCode ?? 0, json: async () => JSON.parse(data) }),
        );
      },
    );
    req.on("error", reject);
    req.end(payload);
  });
}
const pre = (tool_name: string, tool_input: unknown, extra = {}) => ({
  session_id: SID,
  hook_event_name: "PreToolUse",
  cwd: "/repo",
  tool_name,
  tool_input,
  tool_use_id: "t1",
  ...extra,
});

describe("gate", () => {
  it("unknown secret is 401", async () => {
    const r = await post(pre("Bash", { command: "ls" }), { secret: "nope" });
    expect(r.status).toBe(401);
  });

  it("session_id mismatch is denied without naming ids", async () => {
    const r = await post({ ...pre("Bash", { command: "ls" }), session_id: "other-id-9" });
    expect((await r.json()).decision).toBe("deny");
    expect(lines.length).toBe(1);
    expect(lines.join()).not.toContain(SID);
    expect(lines.join()).not.toContain("other-id-9");
  });

  it("wrong Host header is refused", async () => {
    const r = await post(pre("Bash", { command: "ls" }), { host: "evil.example:80" });
    expect(r.status).toBe(403);
  });

  it("rejects bodies over 256 KiB", async () => {
    const r = await post(pre("Bash", { command: "x".repeat(300 * 1024) }));
    expect(r.status).toBe(413);
  });

  it("SessionStart with the right secret fires onCheckIn once", async () => {
    const seen: string[] = [];
    guard.onCheckIn((id) => seen.push(id));
    const body = { session_id: SID, hook_event_name: "SessionStart", source: "startup" };
    await post(body);
    await post({ ...body, source: "resume" });
    expect(seen).toEqual([SID]);
  });

  it("a mismatched SessionStart does not check in", async () => {
    const seen: string[] = [];
    guard.onCheckIn((id) => seen.push(id));
    await post({ session_id: "x", hook_event_name: "SessionStart" });
    expect(seen).toEqual([]);
  });

  it("non-push Bash passes; push is denied until a policy allows", async () => {
    expect((await (await post(pre("Bash", { command: "ls -la" }))).json()).decision).toBe("pass");
    expect(
      (await (await post(pre("Bash", { command: "git push origin x" }))).json()).decision,
    ).toBe("deny");
    guard.setPushPolicy(async () => ({ allow: true }));
    expect(
      (await (await post(pre("Bash", { command: "git push origin x" }))).json()).decision,
    ).toBe("allow");
    guard.setPushPolicy(async () => ({ pass: true }));
    expect((await (await post(pre("Bash", { command: "git push" }))).json()).decision).toBe("pass");
    guard.setPushPolicy(async () => {
      throw new Error("boom");
    });
    expect((await (await post(pre("Bash", { command: "git push" }))).json()).decision).toBe("deny");
  });

  it("only plain pushes reach the policy; every other push form is denied outright", async () => {
    const calls: unknown[] = [];
    guard.setPushPolicy(async (c) => {
      calls.push(c);
      return { allow: true };
    });
    const dec = async (command: string) =>
      (await (await post(pre("Bash", { command }, { cwd: "/w" }))).json()).decision;
    expect(await dec("git push origin x")).toBe("allow");
    expect(await dec("git -C sub push origin x")).toBe("allow");
    expect((calls as { plain: unknown }[]).map((c) => c.plain)).toEqual([
      { remote: "origin", branch: "x" },
      { remote: "origin", branch: "x" },
    ]);
    for (const c of [
      "git push --force origin x",
      "git push origin x:y",
      "bash -c 'git push'",
      "env git push",
      "gh pr merge 3",
      "gh api -X PUT repos/o/r/pulls/3/merge",
      "git status && git push",
    ])
      expect(await dec(c)).toBe("deny");
    expect(calls).toHaveLength(2);
    const r = (await (await post(pre("Bash", { command: "gh pr merge 3" }))).json()) as {
      reason?: string;
    };
    expect(r.reason).toMatch(/plain branch pushes/);
  });

  it("MCP push-like tools go to the policy; others pass", async () => {
    expect((await (await post(pre("mcp__github__merge_pull_request", {}))).json()).decision).toBe(
      "deny",
    );
    expect((await (await post(pre("mcp__x__create_or_update_file", {}))).json()).decision).toBe(
      "deny",
    );
    expect((await (await post(pre("mcp__x__get_file", {}))).json()).decision).toBe("pass");
  });

  it("stamps the guard tag on fix-room reads with a real room id, and only those", async () => {
    const a = await (
      await post(pre("mcp__fixroom-acme__read_messages", { room: ROOM, since: 3 }))
    ).json();
    expect(a).toEqual({
      decision: "pass",
      updatedInput: { room: ROOM, since: 3, guard: GUARD_TAG },
    });
    const b = await (await post(pre("mcp__fixroom-acme__list_tasks", { room: ROOM }))).json();
    expect(b.updatedInput).toEqual({ room: ROOM, guard: GUARD_TAG });
    const badRoom = await (
      await post(pre("mcp__fixroom-acme__read_messages", { room: "not-a-room" }))
    ).json();
    expect(badRoom).toEqual({ decision: "pass" });
    const otherServer = await (
      await post(pre("mcp__rooms-acme__read_messages", { room: ROOM }))
    ).json();
    expect(otherServer).toEqual({ decision: "pass" });
    const otherTool = await (
      await post(pre("mcp__fixroom-acme__post_message", { room: ROOM }))
    ).json();
    expect(otherTool).toEqual({ decision: "pass" });
  });

  it("reports ok for a push that succeeded and not-ok for one that failed", async () => {
    guard.setPushPolicy(async () => ({ allow: true }));
    const results: Array<{ sessionId: string; ok: boolean; cwd: string }> = [];
    guard.onPushResult((r) => results.push(r));
    await post(pre("Bash", { command: "git push" }, { tool_use_id: "ok1" }));
    await post({
      session_id: SID,
      hook_event_name: "PostToolUse",
      tool_use_id: "ok1",
      tool_response: { stdout: "done", interrupted: false },
    });
    await post(pre("Bash", { command: "git push" }, { tool_use_id: "bad1" }));
    await post({
      session_id: SID,
      hook_event_name: "PostToolUseFailure",
      tool_use_id: "bad1",
      error: "Exit code 128",
    });
    // a non-push command and an unknown id report nothing
    await post({ session_id: SID, hook_event_name: "PostToolUse", tool_use_id: "zzz" });
    expect(results).toEqual([
      { sessionId: SID, ok: true, cwd: "/repo" },
      { sessionId: SID, ok: false, cwd: "/repo" },
    ]);
  });

  it("retire makes the secret pass and never deny", async () => {
    guard.retire(SID);
    secrets.delete(SECRET); // the row is gone too
    for (const body of [
      pre("Bash", { command: "git push" }),
      { ...pre("Bash", { command: "ls" }), session_id: "other" },
    ]) {
      const r = await post(body);
      expect(r.status).toBe(200);
      expect((await r.json()).decision).toBe("pass");
    }
    const { stdout } = await hook(join(tmp, "s", "secret"), pre("Bash", { command: "git push" }));
    expect(stdout.trim()).toBe("");
  });
});

async function hook(secretPath: string, payload: unknown, port = guardPort()) {
  const script = join(tmp, "hook.mjs");
  await writeFile(script, FIX_GUARD_HOOK_SCRIPT);
  const child = execFile(process.execPath, [script, secretPath, String(port)]);
  child.stdin?.end(JSON.stringify(payload));
  return await new Promise<{ stdout: string; code: number | null }>((resolve) => {
    let stdout = "";
    child.stdout?.on("data", (c) => {
      stdout += c;
    });
    child.on("close", (code) => resolve({ stdout, code }));
  });
}
function guardPort(): number {
  return guard.port() as number;
}

describe("hook script", () => {
  it("denies when the gate is down", async () => {
    const r = await hook(join(tmp, "s", "secret"), pre("Bash", { command: "ls" }), 1);
    expect(r.code).toBe(0);
    const out = JSON.parse(r.stdout);
    expect(out.hookSpecificOutput.permissionDecision).toBe("deny");
    expect(out.hookSpecificOutput.permissionDecisionReason).toContain("Jarvis guard unreachable");
  });

  it("an unknown secret still makes the hook deny", async () => {
    secrets.clear();
    const r = await hook(join(tmp, "s", "secret"), pre("Bash", { command: "ls" }));
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout).hookSpecificOutput.permissionDecision).toBe("deny");
  });

  it("denies when the secret file is missing, and on unparseable input", async () => {
    const r = await hook(join(tmp, "nope"), pre("Bash", { command: "ls" }));
    expect(JSON.parse(r.stdout).hookSpecificOutput.permissionDecision).toBe("deny");
    const r2 = await hook(join(tmp, "s", "secret"), "not json");
    expect(JSON.parse(r2.stdout).hookSpecificOutput.permissionDecision).toBe("deny");
  });

  it("prints nothing for pass, allow for allow, deny for deny, and the tag for room reads", async () => {
    const secret = join(tmp, "s", "secret");
    expect((await hook(secret, pre("Bash", { command: "ls" }))).stdout).toBe("");
    expect(
      JSON.parse((await hook(secret, pre("Bash", { command: "git push" }))).stdout)
        .hookSpecificOutput.permissionDecision,
    ).toBe("deny");
    guard.setPushPolicy(async () => ({ allow: true }));
    expect(
      JSON.parse((await hook(secret, pre("Bash", { command: "git push" }))).stdout)
        .hookSpecificOutput.permissionDecision,
    ).toBe("allow");
    const read = JSON.parse(
      (await hook(secret, pre("mcp__fixroom-t__read_messages", { room: ROOM }))).stdout,
    ).hookSpecificOutput;
    expect(read.updatedInput).toEqual({ room: ROOM, guard: GUARD_TAG });
    expect(read.permissionDecision).toBeUndefined();
  });

  it("stays silent and exits 0 for non-PreToolUse events even when the gate is down", async () => {
    const r = await hook(
      join(tmp, "s", "secret"),
      { session_id: SID, hook_event_name: "SessionStart" },
      1,
    );
    expect(r).toEqual({ stdout: "", code: 0 });
  });
});

describe("self-protection", () => {
  const decisionOf = async (tool: string, input: unknown, cwd = "/repo") =>
    (await (await post(pre(tool, input, { cwd }))).json()).decision;

  it("denies edits to the guard script, the fix-rooms dir and session settings", async () => {
    for (const tool of ["Write", "Edit", "MultiEdit"]) {
      expect(await decisionOf(tool, { file_path: join(tmp, "scripts", "fix-guard.mjs") })).toBe(
        "deny",
      );
      expect(await decisionOf(tool, { file_path: join(tmp, "scripts", "other.txt") })).toBe("deny");
      expect(await decisionOf(tool, { file_path: join(tmp, "s", "settings.json") })).toBe("deny");
    }
    expect(await decisionOf("NotebookEdit", { notebook_path: join(tmp, "s", "secret") })).toBe(
      "deny",
    );
  });

  it("resolves .. and relative paths and ~", async () => {
    expect(
      await decisionOf("Write", { file_path: join(tmp, "x", "..", "s", "settings.json") }),
    ).toBe("deny");
    expect(
      await decisionOf("Write", { file_path: "../s/settings.json" }, join(tmp, "scripts")),
    ).toBe("deny");
    expect(
      await decisionOf("Write", { file_path: "~/.config/jarvis/fix-rooms/fix-guard.mjs" }),
    ).toBe("deny");
    expect(await decisionOf("Write", { file_path: "/repo/src/a.ts" })).toBe("pass");
    expect(await decisionOf("Write", {})).toBe("deny");
  });

  it("denies Bash that references the guard script or dir", async () => {
    expect(
      await decisionOf("Bash", { command: `echo > ${join(tmp, "scripts", "fix-guard.mjs")}` }),
    ).toBe("deny");
    expect(await decisionOf("Bash", { command: "rm -rf ~/.config/jarvis/fix-rooms/abc" })).toBe(
      "deny",
    );
    expect(await decisionOf("Bash", { command: `cat ${join(tmp, "s", "secret")}` })).toBe("deny");
    expect(await decisionOf("Bash", { command: "echo hi > fix-guard.mjs" })).toBe("deny");
    expect(await decisionOf("Bash", { command: "ls" })).toBe("pass");
  });

  it("allows editing source files named fix-guard* (a fix room on the Jarvis repo)", async () => {
    expect(
      await decisionOf("Edit", { file_path: "/repo/packages/desktop/src/core/fix-guard.ts" }),
    ).toBe("pass");
    expect(
      await decisionOf("Bash", { command: "sed -i s/a/b/ packages/desktop/src/core/fix-guard.ts" }),
    ).toBe("pass");
    expect(await decisionOf("Edit", { file_path: join(tmp, "scripts", "fix-guard.mjs") })).toBe(
      "deny",
    );
    expect(await decisionOf("Edit", { file_path: join(tmp, "scripts", "x.ts") })).toBe("deny");
  });

  it("denies Bash that reaches the guard by relative or glob forms, but not repo sources", async () => {
    for (const command of [
      "cd ~/.config/jarvis && cp x fix-rooms/y",
      "rm -rf fix-room*",
      "cat ~/.config/jarvis/fix*",
      "cp x fix-guard.m*",
      "echo > run-fix-guard.cmd",
      "ls fix-rooms",
    ]) {
      expect(await decisionOf("Bash", { command })).toBe("deny");
    }
    for (const command of [
      "sed -i s/a/b/ packages/desktop/src/core/fix-guard.ts",
      "git add packages/desktop/src/core/fix-rooms.ts packages/desktop/src/core/fix-rooms.test.ts",
    ]) {
      expect(await decisionOf("Bash", { command })).toBe("pass");
    }
  });

  it("a read-only script is rewritten by prepare when it changes", async () => {
    const path = join(tmp, "scripts", "fix-guard.mjs");
    await chmod(path, 0o600);
    await writeFile(path, "tampered");
    await chmod(path, 0o400);
    await guard.prepare({ sessionId: SID, dir: join(tmp, "s"), secret: SECRET, platform: "linux" });
    expect(await readFile(path, "utf8")).toBe(FIX_GUARD_HOOK_SCRIPT);
    if (process.platform !== "win32") expect((await stat(path)).mode & 0o777).toBe(0o400);
  });
});

describe("prepare and settings", () => {
  it("settings carry the permission backstop for push forms", async () => {
    const s = JSON.parse(await readFile(join(tmp, "s", "settings.json"), "utf8"));
    expect(s.permissions.ask).toEqual(
      expect.arrayContaining([
        "Bash(git push:*)",
        "Bash(git * push:*)",
        "Bash(git * push *)",
        "Bash(gh pr create:*)",
        "Bash(gh repo sync:*)",
      ]),
    );
    expect(s.hooks.PreToolUse[0].matcher).toBe(
      "^(Bash|mcp__.*|Write|Edit|MultiEdit|NotebookEdit)$",
    );
  });

  it("writes a 0600 secret and returns the --settings args", async () => {
    const args = await guard.prepare({
      sessionId: SID,
      dir: join(tmp, "s2"),
      secret: SECRET,
      platform: "linux",
    });
    expect(args).toEqual(["--settings", join(tmp, "s2", "settings.json")]);
    expect(await readFile(join(tmp, "s2", "secret"), "utf8")).toBe(SECRET);
    if (process.platform !== "win32") {
      expect((await stat(join(tmp, "s2", "secret"))).mode & 0o777).toBe(0o600);
    }
    if (process.platform !== "win32") {
      expect((await stat(join(tmp, "scripts", "fix-guard.mjs"))).mode & 0o777).toBe(0o400);
    }
    if (process.platform !== "win32") {
      expect((await stat(join(tmp, "s2", "settings.json"))).mode & 0o777).toBe(0o400);
    }
    const settings = await readFile(join(tmp, "s2", "settings.json"), "utf8");
    expect(settings).not.toContain(SECRET);
  });

  it("settings file has the events and quotes paths with spaces", () => {
    const s = hookSettings(
      ["ELECTRON_RUN_AS_NODE=1", "/Applications/My App/Jarvis"],
      "/a b/fix-guard.mjs",
      "/c d/secret",
      4242,
      "darwin",
    ) as {
      hooks: Record<
        string,
        Array<{ matcher?: string; hooks: Array<{ command: string; timeout: number }> }>
      >;
    };
    expect(Object.keys(s.hooks).sort()).toEqual([
      "PostToolUse",
      "PostToolUseFailure",
      "PreToolUse",
      "SessionStart",
    ]);
    expect(s.hooks.SessionStart?.[0]?.matcher).toBeUndefined();
    expect(s.hooks.PreToolUse?.[0]?.matcher).toBe(
      "^(Bash|mcp__.*|Write|Edit|MultiEdit|NotebookEdit)$",
    );
    expect(s.hooks.PostToolUse?.[0]?.matcher).toBe("^(Bash|mcp__.*)$");
    expect(s.hooks.PostToolUseFailure?.[0]?.matcher).toBe("^(Bash|mcp__.*)$");
    const h = s.hooks.PreToolUse?.[0]?.hooks[0];
    expect(h?.timeout).toBe(30);
    expect(h?.command).toBe(
      "ELECTRON_RUN_AS_NODE=1 '/Applications/My App/Jarvis' '/a b/fix-guard.mjs' '/c d/secret' 4242",
    );
  });

  it("win32 uses the run-fix-guard.cmd wrapper when env assignments are needed", () => {
    const s = hookSettings(
      ["ELECTRON_RUN_AS_NODE=1", "C:\\Program Files\\Jarvis\\Jarvis.exe"],
      "C:\\Users\\a b\\fix-rooms\\fix-guard.mjs",
      "C:\\Users\\a b\\secret",
      9,
      "win32",
    ) as {
      hooks: { PreToolUse: Array<{ hooks: Array<{ command: string }> }> };
    };
    const cmd = s.hooks.PreToolUse[0]?.hooks[0]?.command ?? "";
    expect(cmd).toContain("run-fix-guard.cmd");
    expect(cmd.startsWith('"')).toBe(true);
    expect(cmd).not.toContain("ELECTRON_RUN_AS_NODE");
    expect(cmd.endsWith(" 9")).toBe(true);
  });

  it("works through the real script end to end after prepare", async () => {
    const settings = JSON.parse(await readFile(join(tmp, "s", "settings.json"), "utf8"));
    const command: string = settings.hooks.PreToolUse[0].hooks[0].command;
    const [exe, ...rest] = command.split(" ").map((a: string) => a.replace(/^'|'$/g, ""));
    const child = execFile(exe as string, rest);
    child.stdin?.end(JSON.stringify(pre("Bash", { command: "git push" })));
    const out = await new Promise<string>((resolve) => {
      let o = "";
      child.stdout?.on("data", (c) => {
        o += c;
      });
      child.on("close", () => resolve(o));
    });
    expect(JSON.parse(out).hookSpecificOutput.permissionDecision).toBe("deny");
  });
});
