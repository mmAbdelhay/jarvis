import { describe, expect, it } from "vitest";

import type { FeatureKind } from "../model.js";

import {
  FEW_COMMITS_FOR_HOTFIX,
  guessKind,
  type KindGuessInput,
  type KindSettings,
} from "./kind.js";

const SETTINGS: KindSettings = {
  kindLabelMap: { bug: "bug", hotfix: "hotfix" },
  kindBranchPrefixes: {
    feature: ["feature/", "feat/"],
    bug: ["fix/", "bug/", "bugfix/"],
    hotfix: ["hotfix/"],
  },
};

const input = (changes: Partial<KindGuessInput> = {}): KindGuessInput => ({
  branchName: "wallet-limits",
  labels: [],
  pullRequestBase: null,
  forkedFrom: null,
  commitCount: null,
  productionBranch: "master",
  ...changes,
});

// Builds a label map the way the settings store does: defined, so `__proto__` stays a key.
const labelMap = (entries: Array<[string, FeatureKind]>): Record<string, FeatureKind> => {
  const map: Record<string, FeatureKind> = {};
  for (const [label, kind] of entries) {
    Object.defineProperty(map, label, {
      value: kind,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return map;
};

describe("guessKind", () => {
  it("uses PR labels first, matched trimmed and case-insensitively", () => {
    const guess = guessKind(input({ labels: ["  BUG "], branchName: "hotfix/x" }), SETTINGS);
    expect(guess).toEqual({ kind: "bug", guessed: false, rule: "label", detail: 'label "BUG"' });
  });

  it("matches map keys that differ in case or spacing from the PR label", () => {
    const settings = { ...SETTINGS, kindLabelMap: labelMap([[" Needs Hotfix", "hotfix"]]) };
    expect(guessKind(input({ labels: ["needs hotfix"] }), settings).kind).toBe("hotfix");
  });

  it("picks hotfix over bug over feature when labels disagree, whatever their order", () => {
    const settings = {
      ...SETTINGS,
      kindLabelMap: labelMap([
        ["enhancement", "feature"],
        ["bug", "bug"],
        ["urgent", "hotfix"],
      ]),
    };
    expect(guessKind(input({ labels: ["enhancement", "bug", "urgent"] }), settings)).toMatchObject({
      kind: "hotfix",
      detail: 'label "urgent"',
    });
    expect(guessKind(input({ labels: ["bug", "enhancement"] }), settings).kind).toBe("bug");
    expect(guessKind(input({ labels: ["enhancement"] }), settings)).toMatchObject({
      kind: "feature",
      rule: "label",
    });
  });

  it.each(["constructor", "__proto__", "toString", "hasOwnProperty", "valueOf"])(
    "never reads a kind from the object prototype for label %s",
    (label) => {
      expect(guessKind(input({ labels: [label] }), SETTINGS)).toMatchObject({
        kind: "feature",
        rule: "default",
      });
    },
  );

  it("honours a configured __proto__ label", () => {
    const settings = { ...SETTINGS, kindLabelMap: labelMap([["__proto__", "bug"]]) };
    expect(guessKind(input({ labels: ["__proto__"] }), settings).kind).toBe("bug");
  });

  it("ignores labels the map does not know", () => {
    expect(
      guessKind(input({ labels: ["documentation"], branchName: "fix/x" }), SETTINGS),
    ).toMatchObject({
      kind: "bug",
      rule: "branch-prefix",
    });
  });

  it.each([
    ["feature/x", "feature", "feature/"],
    ["feat/x", "feature", "feat/"],
    ["fix/x", "bug", "fix/"],
    ["bugfix/x", "bug", "bugfix/"],
    ["hotfix/x", "hotfix", "hotfix/"],
  ] as const)("reads the prefix of %s", (branchName, kind, prefix) => {
    expect(guessKind(input({ branchName }), SETTINGS)).toEqual({
      kind,
      guessed: false,
      rule: "branch-prefix",
      detail: `prefix "${prefix}"`,
    });
  });

  it("matches prefixes case-sensitively and never a bare prefix", () => {
    expect(guessKind(input({ branchName: "Hotfix/x" }), SETTINGS).rule).toBe("default");
    expect(guessKind(input({ branchName: "hotfix/" }), SETTINGS).rule).toBe("default");
  });

  it("takes the longest prefix when two kinds share a start", () => {
    const settings: KindSettings = {
      ...SETTINGS,
      kindBranchPrefixes: { feature: ["fix/"], bug: [], hotfix: ["fix/urgent/"] },
    };
    expect(guessKind(input({ branchName: "fix/urgent/x" }), settings).kind).toBe("hotfix");
  });

  it("guesses hotfix from a short branch off master with a PR to master", () => {
    const guess = guessKind(
      input({
        forkedFrom: "master",
        pullRequestBase: "master",
        commitCount: FEW_COMMITS_FOR_HOTFIX,
      }),
      SETTINGS,
    );
    expect(guess).toEqual({
      kind: "hotfix",
      guessed: true,
      rule: "base-heuristic",
      detail: `forked from master, PR to master, ${FEW_COMMITS_FOR_HOTFIX} commits`,
    });
  });

  it.each([
    ["too many commits", { commitCount: FEW_COMMITS_FOR_HOTFIX + 1 }],
    ["no commits", { commitCount: 0 }],
    ["unknown commit count", { commitCount: null }],
    ["forked from dev", { forkedFrom: "dev" }],
    ["PR to dev", { pullRequestBase: "dev" }],
    ["no PR", { pullRequestBase: null }],
    ["no production branch", { productionBranch: null }],
  ] as const)("falls back to feature with %s", (__name, changes) => {
    const guess = guessKind(
      input({ forkedFrom: "master", pullRequestBase: "master", commitCount: 1, ...changes }),
      SETTINGS,
    );
    expect(guess).toEqual({
      kind: "feature",
      guessed: false,
      rule: "default",
      detail: "no rule matched",
    });
  });

  it("never guesses hotfix without a production branch, even with no fork or PR base", () => {
    const guess = guessKind(
      input({ productionBranch: null, forkedFrom: null, pullRequestBase: null, commitCount: 1 }),
      SETTINGS,
    );
    expect(guess.rule).toBe("default");
  });

  it("lets a prefix win over the base heuristic", () => {
    const guess = guessKind(
      input({
        branchName: "feature/x",
        forkedFrom: "master",
        pullRequestBase: "master",
        commitCount: 1,
      }),
      SETTINGS,
    );
    expect(guess).toMatchObject({ kind: "feature", rule: "branch-prefix", guessed: false });
  });
});
