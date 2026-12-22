// Recognises the commands a fix-room session uses to publish work, and parses the one narrow form
// Jarvis itself will perform after the user approves.
//
// Two jobs with opposite bias:
//   - pushKind classifies BROADLY: anything that could plausibly push (or merge / open a PR) is a
//     push and is denied by the fix guard. A false positive costs a denied command and a message.
//   - parsePlainPush parses NARROWLY: only plain, unambiguous branch pushes; everything else is null.
//
// Targeting: what Jarvis actually pushes, and where, comes from the gh snapshot of the PR in T15
// (its own temp bare repo, the PR's URL and head branch). The remote/branch parsed here only signal
// the agent's intent, and `-C <dir>` / the hook's cwd are never used to choose a target.
//
// This is NOT a sandbox. It reads the command text the agent's tool call carries; a program the
// agent writes and runs, an alias it installs, or a shell trick we did not think of will not be
// caught here. The real boundary is that fix-room sessions hold no push credentials (Task 10).
// These matchers make the honest paths loud and give Jarvis one place to ask the user.

export type PushKind = "git-push" | "gh-push" | "none";

// MCP tools that publish: the single definition, used by the fix guard for every MCP call.
// Names are matched anywhere in the tool name (mcp__<server>__<tool>).
export const PUSH_TOOL_PATTERN =
  /(push|merge|create_or_update_file|delete_file|create_pull_request|update_pull_request_branch|create_branch|delete_branch|create_tag|create_ref|update_ref)/i;

export function isPushTool(toolName: string): boolean {
  return PUSH_TOOL_PATTERN.test(toolName);
}

// ---------- classification ----------

/** git subcommands that publish commits to a remote. */
const PUSHING_SUBCOMMANDS = new Set(["push", "send-pack", "http-push"]);

/** git global options that take their value as the next word. */
const GIT_OPTS_WITH_VALUE = new Set([
  "-c",
  "-C",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--super-prefix",
  "--config-env",
]);

/** Quotes and backslashes vanish (so `g"i"t`, `\git`, `'git push'` read as plain words); shell
 * separators and grouping become spaces so every chained / nested / `bash -c` word is visible. */
function words(command: string, backslash: "drop" | "slash"): string[] {
  return command
    .replace(/\\/g, backslash === "drop" ? "" : "/")
    .replace(/["']/g, "")
    .replace(/[;&|()<>`{}!\n\r]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
}

function base(word: string): string {
  return (
    (word.split("/").pop() ?? "")
      .toLowerCase()
      // `git.exe`, `gh.cmd`
      .replace(/\.(exe|cmd|bat)$/, "")
  );
}

function gitPushAt(w: string[], start: number): boolean {
  for (let i = start; i < w.length; i++) {
    const t = w[i] as string;
    if (GIT_OPTS_WITH_VALUE.has(t)) {
      const value = w[i + 1] ?? "";
      // `-c alias.p=push` makes `git p` a push.
      const alias = /^alias\.([^=]+)=(.*)$/i.exec(value);
      // An alias defined on the command line can expand to anything: using it counts as a push.
      // (A quoted alias value is split into words here, so look for the name anywhere after it.)
      if (t === "-c" && alias && w.slice(i + 2).includes(alias[1] as string)) return true;
      i++;
      continue;
    }
    if (t.startsWith("-")) continue; // --no-pager, --git-dir=x, -ccore.x=y, -Cdir, -p …
    const sub = t.toLowerCase();
    // An unresolvable subcommand (`git $X origin`) could be anything: treat it as a push.
    if (PUSHING_SUBCOMMANDS.has(sub) || t.includes("$")) return true;
    // `git subtree push`: the next non-option word.
    if (sub === "subtree")
      return (
        w
          .slice(i + 1)
          .find((x) => !x.startsWith("-"))
          ?.toLowerCase() === "push"
      );
    return false;
  }
  return false;
}

const GH_MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const GH_PUSHY_PATH =
  /(^|\/)(git\/|merges?(\/|$)|merge-upstream|update-branch|pulls(\/|$)|contents\/|refs\/)/i;
const GH_DATA_FLAGS = new Set(["-f", "-F", "--field", "--raw-field", "--input"]);

function ghApiPush(w: string[], start: number): boolean {
  let method: string | undefined;
  let endpoint: string | undefined;
  let hasData = false;
  for (let i = start; i < w.length; i++) {
    const t = w[i] as string;
    if (t === "-X" || t === "--method") method = w[++i];
    else if (/^-X./.test(t)) method = t.slice(2).replace(/^=/, "");
    else if (t.startsWith("--method=")) method = t.slice(9);
    else if (GH_DATA_FLAGS.has(t) || /^--(field|raw-field|input)=/.test(t) || /^-[fF]./.test(t))
      hasData = true;
    else if (!t.startsWith("-") && endpoint === undefined) endpoint = t;
  }
  // `gh api` defaults to POST as soon as it has body fields.
  const effective = (method ?? (hasData ? "POST" : "GET")).toUpperCase();
  if (!GH_MUTATING.has(effective)) return false;
  const rest = w.slice(start).join(" ");
  if (endpoint === "graphql" && /mutation/i.test(rest)) return true;
  return endpoint !== undefined && GH_PUSHY_PATH.test(endpoint.replace(/^\/+/, ""));
}

function ghPushAt(w: string[], start: number): boolean {
  const pos: string[] = [];
  let apiAt = -1;
  for (let i = start; i < w.length && pos.length < 2; i++) {
    const t = w[i] as string;
    if (t === "-R" || t === "--repo") {
      i++;
      continue;
    }
    if (t.startsWith("-")) continue;
    if (pos.length === 0 && t.toLowerCase() === "api") apiAt = i;
    pos.push(t.toLowerCase());
  }
  const [a, b] = pos;
  if (apiAt >= 0) return ghApiPush(w, apiAt + 1);
  if (a === "pr") return b === "create" || b === "merge" || b === "update-branch";
  if (a === "repo") return b === "sync" || b === "create";
  if (a === "release") return b === "create";
  return false;
}

function classify(w: string[]): PushKind {
  let kind: PushKind = "none";
  for (let i = 0; i < w.length; i++) {
    const b = base(w[i] as string);
    if (b === "git-push") return "git-push";
    if (b === "git" && gitPushAt(w, i + 1)) return "git-push";
    if (b === "gh" && ghPushAt(w, i + 1)) kind = "gh-push";
  }
  return kind;
}

export function pushKind(command: string): PushKind {
  const a = classify(words(command, "drop"));
  if (a === "git-push") return a;
  // Windows paths (`C:\Git\bin\git.exe push`) need backslashes read as separators instead.
  const b = classify(words(command, "slash"));
  if (b === "git-push") return b;
  return a === "gh-push" ? a : b;
}

// ---------- the one form Jarvis performs ----------

export type PlainPush = {
  /** Remote name; "" when the command names none (the repo's default / upstream). */
  remote: string;
  /** Branch name; "" when the command names none (the current branch's upstream). */
  branch: string;
};

const SAFE_CHARS = /^[A-Za-z0-9._/ \t-]+$/;
const REMOTE = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;
const BRANCH = /^[A-Za-z0-9_][A-Za-z0-9._/-]*$/;

function okBranch(b: string): boolean {
  return (
    BRANCH.test(b) &&
    !b.includes("..") &&
    !b.includes("//") &&
    !b.startsWith("refs/") &&
    !/[./]$/.test(b) &&
    !b.endsWith(".lock")
  );
}

/**
 * `git push`, `git push <remote>`, `git push <remote> <branch>`, `git push -u|--set-upstream
 * <remote> <branch>`, each optionally as `git -C <dir> push …` (the dir is parsed past and discarded). Anything else is null: refspecs,
 * force flags, --delete/--mirror/--all/--tags, chains, subshells, variables, quotes, wrappers
 * (`bash -c`, `env`, `sh -c`, `xargs`), URLs as remotes, or paths other than a bare `git`.
 */
export function parsePlainPush(command: string): PlainPush | null {
  const text = command.trim();
  if (!text || !SAFE_CHARS.test(text)) return null;
  const w = text.split(/\s+/);
  let i = 0;
  if (w[i++] !== "git") return null;
  if (w[i] === "-C") {
    const d = w[i + 1];
    if (d === undefined || d.startsWith("-")) return null;
    i += 2;
  }
  if (w[i++] !== "push") return null;
  let upstream = false;
  const pos: string[] = [];
  for (; i < w.length; i++) {
    const t = w[i] as string;
    if (t === "-u" || t === "--set-upstream") upstream = true;
    else if (t.startsWith("-")) return null;
    else pos.push(t);
  }
  if (pos.length > 2 || (upstream && pos.length !== 2)) return null;
  const [remote = "", branch = ""] = pos;
  if (remote && !REMOTE.test(remote)) return null;
  if (branch && !okBranch(branch)) return null;
  return { remote, branch };
}
