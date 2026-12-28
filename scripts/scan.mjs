#!/usr/bin/env node
// `pnpm scan`: nothing private, no secret and no known serious hole goes to the public repository.
//
//   node scripts/scan.mjs              the last commit, and every commit no remote has yet
//   node scripts/scan.mjs --history    the last commit, and the whole history
//   node scripts/scan.mjs --pre-push   from the git hook: exactly the commits being pushed
//
// Your own names, clients and addresses go in a file outside the repository, one per line:
//   git config jarvis.privateWords ~/private-words.txt
//
// Four checks: check-public.mjs over the files, the same over what the commits add and say,
// gitleaks over the commits, trivy over the files. Every one of them must run: a missing program
// fails the scan. No secret is printed. GitHub runs TruffleHog and zizmor as well (security.yml).
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkCommits, checkFiles, readAllowed, readWords } from "./check-public.mjs";

const INSTALL = {
  gitleaks: "https://github.com/gitleaks/gitleaks#installing (macOS: brew install gitleaks)",
  trivy: "https://trivy.dev/latest/getting-started/installation (macOS: brew install trivy)",
};
const ZERO = /^0+$/;

/** What to look at, as `git log` takes it. Lines are git's own: local ref, sha, remote ref, sha. */
export function pushedRanges(input) {
  return input
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .filter((parts) => parts.length === 4 && !ZERO.test(parts[1]))
    .map(([, local, , remote]) =>
      // A commit that is not known here (a forced push over someone's work) falls back too.
      ZERO.test(remote) ? { tip: local } : { tip: local, base: remote },
    );
}

function main() {
  const mode = process.argv[2];
  const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
  const git = (...args) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 1024 * 1024 * 1024 });
  const known = (sha) =>
    spawnSync("git", ["cat-file", "-e", `${sha}^{commit}`], { cwd: root }).status === 0;

  let targets;
  if (mode === "--pre-push") targets = pushedRanges(readFileSync(0, "utf8"));
  else targets = [{ tip: git("rev-parse", "HEAD").trim(), all: mode === "--history" }];
  if (targets.length === 0) return 0;

  let failed = 0;
  const say = (ok, name, detail = "") => {
    if (!ok) failed++;
    console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail === "" ? "" : `: ${detail}`}`);
  };
  const run = (program, args, cwd = root) => {
    const done = spawnSync(program, args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    if (done.error?.code === "ENOENT") return { missing: true };
    return { code: done.status ?? 1, text: `${done.stdout}${done.stderr}`.trim() };
  };
  const tool = (name, label, args, cwd) => {
    const result = run(name, args, cwd);
    if (result.missing) {
      say(false, label, `${name} is not installed. ${INSTALL[name]}`);
      return;
    }
    say(result.code === 0, label);
    if (result.code !== 0) console.log(result.text.split("\n").slice(-60).join("\n"));
  };

  // The hook runs without the shell's variables, so git's own settings can name the list too.
  const listed = spawnSync("git", ["config", "--type=path", "--get", "jarvis.privateWords"], {
    cwd: root,
    encoding: "utf8",
  });
  const words = readWords(process.env.JARVIS_PRIVATE_WORDS || listed.stdout.trim());
  for (const { tip, base, all } of targets) {
    const range = all
      ? [tip]
      : base !== undefined && known(base)
        ? [`${base}..${tip}`]
        : [tip, "--not", "--remotes"];
    const folder = mkdtempSync(join(tmpdir(), "jarvis-scan-"));
    try {
      // The commit itself, not the folder: what is not committed is not pushed.
      const archive = join(folder, "tree.tar");
      const tree = join(folder, "tree");
      git("archive", "--format=tar", "--prefix=tree/", "-o", archive, tip);
      execFileSync("tar", ["-xf", archive, "-C", folder]);
      const files = git("ls-tree", "-r", "-z", "--name-only", tip).split("\0").filter(Boolean);
      const hits = [
        ...checkFiles(tree, files, words, readAllowed(tree)),
        ...(all ? [] : checkCommits(git, range, words, readAllowed(tree))),
      ];
      say(hits.length === 0, "nothing private", words.length ? "" : "no private word list");
      for (const f of hits) console.log(`     ${f.file}:${f.line}: ${f.kind} ${f.value}`);
      tool("gitleaks", "gitleaks", [
        "git",
        root,
        "--no-banner",
        "--redact",
        `--gitleaks-ignore-path=${tree}`,
        `--log-opts=${range.join(" ")}`,
      ]);
      tool(
        "trivy",
        "trivy",
        [
          "fs",
          "--quiet",
          "--scanners=vuln,secret,misconfig",
          "--severity=HIGH,CRITICAL",
          "--ignorefile=.trivyignore.yaml",
          "--skip-dirs=spikes",
          "--exit-code=1",
          ".",
        ],
        tree,
      );
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }
  console.log(failed === 0 ? "scan: clean" : `scan: ${failed} check(s) failed, nothing was pushed`);
  return failed === 0 ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = main();
}
