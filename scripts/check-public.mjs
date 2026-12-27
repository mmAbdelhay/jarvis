#!/usr/bin/env node
// Fails when a tracked or new file holds something that must not be in a public repository:
// token-like text, a private key, a home folder with a user name, or a word from a private list.
// The list is a file outside the repository, one word per line, named by
// JARVIS_PRIVATE_WORDS. Neither it nor any matched value is ever printed in full.
//
// Older fakes are listed in check-public.allow, one "<hash of the value> <file>" per line
// (`--print-allow` prints today's lines). Private words are never allowed that way.
// A deliberate fake in a test is allowed with "check-public:allow" on its line or the line above.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const MARKER = "check-public:allow";
const ALLOW_FILE = "scripts/check-public.allow";
const MAX_BYTES = 5 * 1024 * 1024;

const TOKENS = [
  ["github-token", /\bgh[pousr]_[A-Za-z0-9]{20,}/],
  ["github-token", /\bgithub_pat_[A-Za-z0-9_]{22,}/],
  ["api-key", /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{24,}/],
  ["aws-key", /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ["google-key", /\bAIza[0-9A-Za-z_-]{35}/],
  ["slack-token", /\bxox[abprs]-[0-9A-Za-z-]{20,}/],
  ["npm-token", /\bnpm_[A-Za-z0-9]{36}\b/],
  ["gitlab-token", /\bglpat-[A-Za-z0-9_-]{20,}/],
  ["jwt", /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
];
// A header followed by key material, with real or escaped line breaks.
const KEY_BLOCK =
  /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----(?:\\r|\\n|\s|["'+,])*[A-Za-z0-9+/]{40,}/g;
const HOME = /(?:\/Users\/|\/home\/|[A-Za-z]:\\{1,2}Users\\{1,2})([A-Za-z0-9][A-Za-z0-9._-]*)/g;
// Invented or generic account names that name nobody.
const GENERIC = new Set(
  (
    "alex alice bob carol dev developer foo bar me name node nobody pat person runner sam shared " +
    "test tester u user username x you someone somebody jarvis root public default example admin " +
    "coder ubuntu vscode linuxbrew john jane janet joe pi app work demo lap laptop phone tmp library"
  ).split(" "),
);

const hash = (text) => createHash("sha256").update(text).digest("hex").slice(0, 12);
const mask = (text) => `${text.slice(0, 2)}***(${text.length})`;

export function scan(text, words = []) {
  const found = [];
  const lines = text.split("\n");
  const allowed = (n) => lines[n]?.includes(MARKER) || lines[n - 1]?.includes(MARKER);
  const add = (n, kind, value) => {
    if (!allowed(n)) found.push({ line: n + 1, kind, value: mask(value), hash: hash(value) });
  };
  const lowered = words.map((w) => w.toLowerCase());
  for (const [n, line] of lines.entries()) {
    for (const [kind, pattern] of TOKENS) {
      const match = pattern.exec(line);
      if (match) add(n, kind, match[0]);
    }
    for (const match of line.matchAll(HOME)) {
      const user = match[1].replace(/[._-]+$/, "").toLowerCase();
      if (user.length > 1 && !GENERIC.has(user)) add(n, "home-path", match[1]);
    }
    const low = line.toLowerCase();
    for (const [i, word] of lowered.entries()) {
      if (low.includes(word)) add(n, `private-word #${i + 1}`, words[i]);
    }
  }
  for (const match of text.matchAll(KEY_BLOCK)) {
    add(text.slice(0, match.index).split("\n").length - 1, "private-key", "key");
  }
  return found;
}

export function readWords(path) {
  if (!path) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .map((w) => w.trim())
    .filter((w) => w.length >= 3 && !w.startsWith("#"));
}

export function repoFiles(root) {
  return execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
    .split("\0")
    .filter(Boolean);
}

export function checkFiles(root, files, words, allow = new Set()) {
  const findings = [];
  for (const file of files) {
    let bytes;
    try {
      const path = join(root, file);
      const stat = statSync(path);
      if (!stat.isFile() || stat.size > MAX_BYTES) continue;
      bytes = readFileSync(path);
    } catch {
      continue; // Deleted but still tracked, or a broken link.
    }
    // The name itself is published too.
    for (const hit of scan(file, words)) findings.push({ ...hit, file, line: 0 });
    if (bytes.includes(0)) continue;
    for (const hit of scan(bytes.toString("utf8"), words)) {
      // Third-party builds carry their builder's paths; they are not ours to change.
      if (hit.kind === "home-path" && file.includes("/vendor/")) continue;
      if (!hit.kind.startsWith("private-word") && allow.has(`${hit.hash} ${file}`)) continue;
      findings.push({ ...hit, file });
    }
  }
  return findings;
}

export function readAllowed(root) {
  try {
    return new Set(readFileSync(join(root, ALLOW_FILE), "utf8").split("\n"));
  } catch {
    return new Set();
  }
}

/** The added lines and the messages of commits: both stay public after a later commit removes them.
 *  `git` runs git and returns its output; `range` is what `git log` takes. */
export function checkCommits(git, range, words, allow = new Set()) {
  const findings = [];
  const log = (...args) => git("log", "--no-color", ...args, ...range);
  const messages = log("--format=%x01%h%n%B").split("\x01").filter(Boolean);
  for (const text of messages) {
    const [commit, ...lines] = text.split("\n");
    for (const hit of scan(lines.join("\n"), words)) {
      findings.push({ ...hit, file: `message of ${commit}` });
    }
  }
  let commit = "";
  let file = "";
  let added = [];
  const flush = () => {
    for (const hit of scan(added.join("\n"), words)) {
      if (hit.kind === "home-path" && file.includes("/vendor/")) continue;
      if (!hit.kind.startsWith("private-word") && allow.has(`${hit.hash} ${file}`)) continue;
      findings.push({ ...hit, file: `${commit} ${file}` });
    }
    added = [];
  };
  // -m: what a merge itself changes is published as well.
  const patch = log("-p", "-U0", "-m", "--first-parent", "--no-textconv", "--format=%x01%h");
  for (const line of patch.split("\n")) {
    if (line.startsWith("\x01")) {
      flush();
      commit = line.slice(1);
    } else if (line.startsWith("+++ ")) {
      flush();
      file = line.slice(4).replace(/^b\//, "");
    } else if (line.startsWith("+")) added.push(line.slice(1));
  }
  flush();
  return findings;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const printAllow = args.includes("--print-allow");
  const root = resolve(args.find((a) => !a.startsWith("--")) ?? ".");
  const words = readWords(process.env.JARVIS_PRIVATE_WORDS);
  const allow = printAllow ? new Set() : readAllowed(root);
  const findings = checkFiles(root, repoFiles(root), words, allow);
  if (printAllow) {
    const lines = findings.filter((f) => !f.kind.startsWith("private-word"));
    console.log([...new Set(lines.map((f) => `${f.hash} ${f.file}`))].sort().join("\n"));
    process.exit(0);
  }
  for (const f of findings) console.log(`${f.file}:${f.line}: ${f.kind} ${f.value}`);
  console.log(
    `check-public: ${findings.length} finding(s)${words.length ? `, ${words.length} private words` : ", no private word list"}`,
  );
  process.exitCode = findings.length ? 1 : 0;
}
