// A stand-in for `gh`: sign-in state in $HOME, pull requests in the fake API (DAY_GH_API).
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const api = process.env.DAY_GH_API ?? "http://127.0.0.1:7799";
const login = process.env.DAY_GH_LOGIN ?? "alex";
const expired = existsSync(join(process.env.HOME, ".gh-expired"));
const out = (value) => console.log(typeof value === "string" ? value : JSON.stringify(value));
const fail = (text) => {
  console.error(text);
  process.exit(1);
};
const flag = (name) => {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
};
const git = (...a) => execFileSync("git", a, { encoding: "utf8" }).trim();
const repo = () =>
  flag("--repo") ??
  git("config", "remote.origin.url")
    .replace(/^.*github\.com[:/]/, "")
    .replace(/\.git$/, "");
const call = async (path, body) => {
  const res = await fetch(`${api}${path}`, body && { method: "POST", body: JSON.stringify(body) });
  return res.ok ? res.json() : undefined;
};
// Built here so nothing in the repository looks like a token.
const token = () => ["gh", "o_", "fake".repeat(9)].join("");

if (expired) fail("To get started with GitHub CLI, please run: gh auth login");
const [area, verb] = args;
if (area === "auth" && verb === "status") {
  if (args.includes("--json")) {
    out({ hosts: { "github.com": [{ login, state: "success", active: true }] } });
  } else out(`github.com\n  Logged in to github.com account ${login}`);
} else if (area === "auth" && verb === "token") out(token());
else if (area === "pr" && verb === "create") {
  const made = await call("/pulls", {
    repo: repo(),
    head: git("branch", "--show-current"),
    title: git("log", "-1", "--format=%s"),
    author: login,
  });
  out(made.url);
} else if (area === "pr" && (verb === "view" || verb === "checks")) {
  const number = /^\d+$/.test(args[2] ?? "") ? args[2] : undefined;
  const found = await call(
    `/pull?repo=${repo()}&${number ? `number=${number}` : `head=${git("branch", "--show-current")}`}`,
  );
  if (!found) fail("no pull requests found");
  if (verb === "checks") {
    out(found.statusCheckRollup.map((c) => `${c.name}\t${c.conclusion.toLowerCase()}`).join("\n"));
    out(`state: ${found.state}  review: ${found.reviewDecision || "none"}`);
  } else out(found);
} else if (area === "api") out({});
else fail(`fake gh does not do: ${args.join(" ")}`);
