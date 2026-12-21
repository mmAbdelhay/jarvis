import { describe, expect, it } from "vitest";

import type { RepoEnvironmentBranch } from "../model.js";

import {
  areTitlesSimilar,
  branchNameKey,
  comparableTitle,
  environmentNameKeys,
  environmentNameVariants,
  type KindBranchPrefixes,
  MIN_COMPARABLE_TITLE_LENGTH,
  normaliseTitle,
  SIMILAR_TITLE_THRESHOLD,
  stripKindPrefix,
  titleSimilarity,
  titleTicketKeys,
} from "./names.js";

const PREFIXES: KindBranchPrefixes = {
  feature: ["feature/", "feat/"],
  bug: ["fix/", "bug/", "bugfix/"],
  hotfix: ["hotfix/"],
};

const ENVIRONMENTS: RepoEnvironmentBranch[] = [
  { environment: "dev", branch: "dev" },
  { environment: "uat", branch: "uat" },
  { environment: "master", branch: "master" },
];

const SETTINGS = { kindBranchPrefixes: PREFIXES, copyBranchPattern: "{branch}--{env}" };

describe("stripKindPrefix", () => {
  it("drops one kind prefix from any kind", () => {
    expect(stripKindPrefix("feature/wallet-limits", PREFIXES)).toBe("wallet-limits");
    expect(stripKindPrefix("hotfix/login", PREFIXES)).toBe("login");
    expect(stripKindPrefix("bugfix/x", PREFIXES)).toBe("x");
  });

  it("takes the longest matching prefix, and only once", () => {
    const nested: KindBranchPrefixes = { feature: ["f/", "f/x/"], bug: [], hotfix: [] };
    expect(stripKindPrefix("f/x/y", nested)).toBe("y");
    expect(stripKindPrefix("feature/feature/x", PREFIXES)).toBe("feature/x");
  });

  it("is case-sensitive, like branch names", () => {
    expect(stripKindPrefix("Feature/x", PREFIXES)).toBe("Feature/x");
  });

  it("keeps a name that is only a prefix", () => {
    expect(stripKindPrefix("feature/", PREFIXES)).toBe("feature/");
  });

  it("leaves names without a prefix alone", () => {
    expect(stripKindPrefix("wallet-limits", PREFIXES)).toBe("wallet-limits");
    expect(branchNameKey("wallet-limits", PREFIXES)).toBe("wallet-limits");
    expect(branchNameKey("feat/wallet-limits", PREFIXES)).toBe("wallet-limits");
  });
});

describe("environmentNameVariants", () => {
  const variants = (name: string, pattern = "{branch}--{env}") =>
    environmentNameVariants(name, ENVIRONMENTS, pattern);

  it.each([
    ["x-dev", "suffix-dash"],
    ["x_dev", "suffix-underscore"],
    ["x/dev", "suffix-slash"],
    ["dev/x", "prefix-slash"],
  ] as const)("reads %s as x for dev", (name, form) => {
    expect(variants(name)).toContainEqual({ baseName: "x", environment: "dev", form });
  });

  it("reads x--dev through both the double dash and the copy pattern", () => {
    expect(variants("x--dev")).toEqual(
      expect.arrayContaining([
        { baseName: "x", environment: "dev", form: "suffix-double-dash" },
        { baseName: "x", environment: "dev", form: "copy-pattern" },
      ]),
    );
  });

  it("uses the configured copy pattern", () => {
    expect(variants("copy.uat.x", "copy.{env}.{branch}")).toContainEqual({
      baseName: "x",
      environment: "uat",
      form: "copy-pattern",
    });
  });

  it("matches environment branch names, reported as their environment", () => {
    const renamed: RepoEnvironmentBranch[] = [{ environment: "dev", branch: "develop" }];
    expect(environmentNameVariants("x-develop", renamed, "{branch}--{env}")).toContainEqual({
      baseName: "x",
      environment: "dev",
      form: "suffix-dash",
    });
  });

  it("finds nothing in names without an environment, or that are only an environment", () => {
    expect(variants("wallet-limits")).toEqual([]);
    expect(variants("dev")).toEqual([]);
    expect(variants("-dev")).toEqual([]);
    expect(variants("devx")).toEqual([]);
    expect(variants("x-Dev")).toEqual([]);
  });

  it("skips a copy pattern that names the branch twice", () => {
    expect(variants("x--dev--x", "{branch}--{env}--{branch}")).toEqual([]);
    expect(variants("x--dev--{branch}", "{branch}--{env}--{branch}")).toEqual([]);
  });

  it("never reads an empty base out of a pattern whose ends overlap in the name", () => {
    expect(variants("dev-dev", "{env}-{branch}-{env}")).toEqual([
      { baseName: "dev", environment: "dev", form: "suffix-dash" },
    ]);
  });

  it("is sorted and has no repeats", () => {
    const found = variants("dev/x-uat");
    const keys = found.map(
      (variant) => `${variant.baseName}|${variant.environment}|${variant.form}`,
    );
    expect(new Set(keys).size).toBe(keys.length);
    expect([...keys].sort()).toEqual(keys);
  });
});

describe("environmentNameKeys", () => {
  it("strips kind prefixes before and after the environment part", () => {
    expect(environmentNameKeys("feature/x-dev", ENVIRONMENTS, SETTINGS)).toContainEqual({
      key: "x",
      environment: "dev",
    });
    expect(environmentNameKeys("dev/feature/x", ENVIRONMENTS, SETTINGS)).toContainEqual({
      key: "x",
      environment: "dev",
    });
    expect(environmentNameKeys("feature/x--uat", ENVIRONMENTS, SETTINGS)).toContainEqual({
      key: "x",
      environment: "uat",
    });
  });

  it("reads an environment part found only after the kind prefix", () => {
    expect(environmentNameKeys("feature/dev/x", ENVIRONMENTS, SETTINGS)).toEqual([
      { key: "x", environment: "dev" },
    ]);
  });

  it("lists each key and environment once", () => {
    const keys = environmentNameKeys("x--dev", ENVIRONMENTS, SETTINGS);
    expect(keys.filter((entry) => entry.key === "x" && entry.environment === "dev")).toHaveLength(
      1,
    );
  });

  it("is empty for a name without an environment", () => {
    expect(environmentNameKeys("feature/wallet-limits", ENVIRONMENTS, SETTINGS)).toEqual([]);
  });
});

describe("hostile names", () => {
  it("handles a very long name quickly", () => {
    const long = `${"a-".repeat(50_000)}dev`;
    const started = performance.now();
    const keys = environmentNameKeys(long, ENVIRONMENTS, SETTINGS);
    expect(performance.now() - started).toBeLessThan(500);
    expect(keys).toContainEqual({ key: `${"a-".repeat(49_999)}a`, environment: "dev" });
  });

  it("keeps unicode names intact", () => {
    expect(environmentNameKeys("feature/حد-المحفظة-dev", ENVIRONMENTS, SETTINGS)).toContainEqual({
      key: "حد-المحفظة",
      environment: "dev",
    });
    expect(branchNameKey("feature/💸-limits", PREFIXES)).toBe("💸-limits");
  });
});

describe("normaliseTitle", () => {
  it("folds case, punctuation and whitespace", () => {
    expect(normaliseTitle("  Wallet   LIMITS: add, caps! ")).toBe("wallet limits add caps");
  });

  it.each([
    "[WIP] Wallet limits",
    "WIP: Wallet limits",
    "Draft: Wallet limits",
    "(draft) wip Wallet limits",
  ])("drops leading markers from %s", (title) => {
    expect(normaliseTitle(title)).toBe("wallet limits");
  });

  it("drops ticket keys anywhere, but not ordinary hyphenated words", () => {
    expect(normaliseTitle("ABC-123: Wallet limits")).toBe("wallet limits");
    expect(normaliseTitle("[PAY-9] Wallet limits (PAY-10)")).toBe("wallet limits");
    expect(normaliseTitle("#42 Wallet limits")).toBe("wallet limits");
    expect(normaliseTitle("Covid-19 banner")).toBe("covid 19 banner");
    expect(comparableTitle("Covid-19 banner")).toBe("covid 19 banner");
    expect(normaliseTitle("4K-60 video export")).toBe("4k 60 video export");
  });

  it("lists the ticket keys of a title", () => {
    expect([...titleTicketKeys("[PAY-9] Wallet limits (PAY-10), see #42 and Covid-19")]).toEqual([
      "PAY-9",
      "PAY-10",
    ]);
    expect(titleTicketKeys("Wallet limits").size).toBe(0);
  });

  it("keeps markers that are part of the title", () => {
    expect(normaliseTitle("Show draft invoices")).toBe("show draft invoices");
  });

  it("keeps letters from any script", () => {
    expect(normaliseTitle("حد المحفظة")).toBe("حد المحفظة");
    expect(normaliseTitle("Ｗａｌｌｅｔ")).toBe("wallet");
  });
});

describe("title comparison", () => {
  it("ignores titles too short to mean anything", () => {
    expect(comparableTitle("Fix")).toBeNull();
    expect(comparableTitle("[WIP] Update")).toBeNull();
    expect(comparableTitle("Wallet limits")).toBe("wallet limits");
    expect("wallet limits".length).toBeGreaterThanOrEqual(MIN_COMPARABLE_TITLE_LENGTH);
  });

  it("scores identical titles 1 and unrelated ones low", () => {
    expect(titleSimilarity("wallet limits", "wallet limits")).toBe(1);
    expect(titleSimilarity("wallet limits", "login page redesign")).toBeLessThan(0.3);
  });

  it("is symmetric and deterministic", () => {
    const first = titleSimilarity("add wallet limits", "wallet limits added");
    expect(titleSimilarity("wallet limits added", "add wallet limits")).toBe(first);
  });

  it("calls near-identical titles similar, at the named threshold", () => {
    expect(
      areTitlesSimilar("Wallet limits for merchants", "[WIP] wallet limit for merchants"),
    ).toBe(true);
    expect(
      titleSimilarity("wallet limits for merchants", "wallet limit for merchants"),
    ).toBeGreaterThanOrEqual(SIMILAR_TITLE_THRESHOLD);
    expect(areTitlesSimilar("Add wallet limits", "Remove wallet limits")).toBe(false);
    expect(areTitlesSimilar("Fix", "Fix")).toBe(false);
  });

  it("never matches titles whose ticket keys are all different", () => {
    expect(areTitlesSimilar("ABC-123 Update translations", "XYZ-9 Update translations")).toBe(
      false,
    );
    expect(areTitlesSimilar("ABC-123 Update translations", "Update translations")).toBe(true);
    expect(areTitlesSimilar("ABC-1 ABC-2 Update translations", "ABC-2: Update translations")).toBe(
      true,
    );
  });

  it("counts repeated bigrams as a multiset", () => {
    expect(titleSimilarity("aaaa", "aa")).toBe(0.5);
    expect(titleSimilarity("aaaa", "aaa")).toBe(0.8);
  });

  it("compares very long titles quickly", () => {
    const long = "wallet ".repeat(40_000);
    const started = performance.now();
    expect(areTitlesSimilar(long, `${long}x`)).toBe(true);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});
