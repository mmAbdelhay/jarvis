#!/usr/bin/env node
// A `gh` with accounts but no GitHub, for the clone tests here and in the container. The token of
// a login is `token-<login>`. FAKE_GH_STATE is a JSON file: { "accounts": [{ login, active }] };
// each clone's GH_TOKEN is noted in <FAKE_GH_STATE>.log.
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";

const [group, command, ...rest] = process.argv.slice(2);
const { accounts } = JSON.parse(readFileSync(process.env.FAKE_GH_STATE, "utf8"));
const active = accounts.find((a) => a.active);
const git = (...args) => execFileSync("git", args, { stdio: "ignore" });
const HELPER = "credential.https://github.com.helper";

if (group === "auth" && command === "status") {
  console.log(JSON.stringify({ hosts: accounts.length ? { "github.com": accounts } : {} }));
} else if (group === "auth" && command === "token") {
  const login = rest[rest.indexOf("--user") + 1];
  if (!accounts.some((a) => a.login === login)) process.exit(1);
  console.log(`token-${login}`);
} else if (group === "auth" && command === "setup-git") {
  git("config", "--global", "--replace-all", HELPER, "");
  git("config", "--global", "--add", HELPER, `!'${process.argv[1]}' auth git-credential`);
} else if (group === "auth" && command === "git-credential") {
  // What real gh answers: GH_TOKEN if given, else the active account.
  if (rest[0] === "get") {
    console.log(`username=${active.login}`);
    console.log(`password=${process.env.GH_TOKEN || `token-${active.login}`}`);
  }
} else if (group === "repo" && command === "clone") {
  const [address, folder] = rest;
  git("init", "-q", "-b", "main", folder);
  git("-C", folder, "remote", "add", "origin", address);
  appendFileSync(`${process.env.FAKE_GH_STATE}.log`, `${process.env.GH_TOKEN ?? "none"}\n`);
} else {
  process.exit(2);
}
