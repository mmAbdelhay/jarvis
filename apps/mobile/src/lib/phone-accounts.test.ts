import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import {
  type PhoneAccount,
  accountState,
  githubSignIn,
  readPhoneAccounts,
  signInAll,
  stepsToSignIn,
} from "./phone-accounts";

describe("phone accounts", () => {
  it("reads each account and says what it needs", () => {
    const base = { cli: "claude", installed: true, signInCommand: "claude auth login" };
    const reply = readPhoneAccounts({
      ok: true,
      accounts: [
        { ...base, id: "work", signedIn: true },
        { ...base, id: "home", signedIn: false },
        { ...base, id: "copilot", cli: "copilot", signedIn: null },
        { ...base, id: "codex", cli: "codex", installed: false },
        { id: "bad" },
      ],
    });
    expect(reply.ok && reply.accounts.map((a) => [a.id, accountState(a)])).toEqual([
      ["work", "accounts.in"],
      ["home", "accounts.out"],
      ["copilot", "accounts.unknown"],
      ["codex", "accounts.missing"],
    ]);
  });

  it("is a failure when the core says no", () => {
    expect(readPhoneAccounts({ ok: false, reason: "failed" }).ok).toBe(false);
  });
});

describe("signing in to everything", () => {
  const agent = (id: string, signedIn: boolean | null, installed = true): PhoneAccount => ({
    id,
    cli: "claude",
    installed,
    signedIn,
    signInCommand: `echo ran-${id}`,
  });
  const names = (steps: { name: string }[]) => steps.map((step) => step.name);

  it("lists GitHub, then what needs it, then what cannot say", () => {
    const agents = [
      agent("copilot", null),
      agent("home", false),
      agent("work", true),
      agent("codex", false, false),
    ];
    const sam = [{ login: "sam", active: true }];
    expect(names(stepsToSignIn(agents, { accounts: sam, needed: ["sam_work"] }))).toEqual([
      "GitHub sam_work",
      "home",
      "copilot",
    ]);
    expect(names(stepsToSignIn([], { accounts: [], needed: [] }))).toEqual(["GitHub"]);
    expect(stepsToSignIn([], { accounts: sam, needed: [] })).toEqual([]);
    expect(stepsToSignIn([], undefined)).toEqual([]);
  });

  it("adds a GitHub account without changing the default one", () => {
    expect(githubSignIn({ accounts: [], needed: [] })).not.toContain("switch");
    expect(githubSignIn({ accounts: [{ login: "sam", active: true }], needed: [] })).toMatch(
      / && gh auth switch --hostname github\.com --user sam$/,
    );
  });

  it("runs one after another in a shell, past a skipped and a failed one", () => {
    const steps = [
      { name: "it's one", command: "A='x y' sh -c 'echo ran-$A'" },
      { name: "two", command: "echo ran-two" },
      { name: "three", command: "false" },
      { name: "four", command: "echo ran-four" },
    ];
    const out = spawnSync("bash", ["-c", signInAll(steps)], {
      input: "\ns\n\n\n",
      encoding: "utf8",
    }).stdout;
    expect(out.match(/ran-.*|\d of 4: .*/g)).toEqual([
      "1 of 4: it's one",
      "ran-x y",
      "2 of 4: two",
      "3 of 4: three",
      "4 of 4: four",
      "ran-four",
    ]);
    expect(out).toContain("Done.");
  });
});
