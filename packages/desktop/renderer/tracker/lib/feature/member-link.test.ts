// PT lib/feature/member-link.test.ts; the worded results take the language.
import { describe, expect, it } from "vitest";

import { trackedBranch, unassignedBranch } from "../../__fixtures__/fake-tracker.js";
import { detailMember } from "../../__fixtures__/feature-fixtures.js";
import {
  firstLinkError,
  type LinkChoice,
  linkFieldOf,
  linkOptions,
  roleLabel,
  roleOptions,
  sameRepositoryBranches,
  searchBranches,
  validateLink,
} from "./member-link.js";

const MEMBERS = [
  detailMember({ branchName: "feature/login" }),
  detailMember({ branchName: "feature/gone", deletedAt: "2026-11-03T08:00:00.000Z" }),
  detailMember({ repositoryId: "repo-portal", branchName: "feature/login" }),
];

const choice = (overrides: Partial<LinkChoice> = {}): LinkChoice => ({
  role: "main",
  parent: "",
  forEnvironment: "",
  source: "",
  ...overrides,
});

describe("sameRepositoryBranches", () => {
  it("lists the live branches of this feature in the same repo, never the branch itself", () => {
    expect(sameRepositoryBranches(MEMBERS, trackedBranch({ name: "feature/new" }))).toEqual([
      "feature/login",
    ]);
    expect(sameRepositoryBranches(MEMBERS, trackedBranch({ name: "feature/login" }))).toEqual([]);
  });
});

describe("roleOptions", () => {
  it("offers env copy always, and stack only with another live branch in that repo", () => {
    const backend = roleOptions(MEMBERS, trackedBranch({ name: "feature/new" }), "en");
    const mobile = roleOptions(MEMBERS, trackedBranch({ repositoryId: "repo-mobile" }), "en");

    expect(backend.map(({ unavailable }) => unavailable)).toEqual([null, null, null]);
    expect(mobile[0]?.unavailable).toBeNull();
    expect(mobile[1]?.unavailable).toBeNull();
    expect(mobile[2]?.unavailable).toMatch(/no other live branch/u);
  });

  it("wants a branch first", () => {
    const roles = roleOptions(MEMBERS, null, "en");

    expect(roles[1]?.unavailable).toBe("Pick a branch first.");
    expect(roles[2]?.unavailable).toBe("Pick a branch first.");
    expect(roleOptions(MEMBERS, null, "ar")[1]?.unavailable).not.toBe("Pick a branch first.");
  });

  it("labels each role as PT does, and differently in Arabic", () => {
    expect((["main", "env-copy", "stack"] as const).map((role) => roleLabel(role, "en"))).toEqual([
      "Main",
      "Env copy",
      "Stack",
    ]);
    expect(roleLabel("env-copy", "ar")).not.toBe("Env copy");
  });
});

describe("validateLink and linkOptions", () => {
  const branch = trackedBranch();

  it("wants a branch and a parent for a stack; an env copy needs neither field", () => {
    expect(validateLink(null, choice(), "en")).toEqual({ branch: "Pick a branch." });
    expect(validateLink(branch, choice({ role: "stack" }), "en")).toEqual({
      parent: "Pick the branch it builds on.",
    });
    expect(validateLink(branch, choice({ role: "env-copy" }), "en")).toEqual({});
    expect(validateLink(branch, choice(), "en")).toEqual({});
    expect(validateLink(null, choice(), "ar").branch).not.toBe("Pick a branch.");
  });

  it("sends only the chosen role's fields, and an env copy's only when picked", () => {
    const filled = { parent: "a", forEnvironment: "uat", source: "b" };

    expect(linkOptions(choice({ ...filled }))).toEqual({});
    expect(linkOptions(choice({ ...filled, role: "stack" }))).toEqual({ parent: "a" });
    expect(linkOptions(choice({ ...filled, role: "env-copy" }))).toEqual({
      forEnvironment: "uat",
      source: "b",
    });
    expect(linkOptions(choice({ role: "env-copy", forEnvironment: "uat" }))).toEqual({
      forEnvironment: "uat",
    });
    expect(linkOptions(choice({ role: "env-copy" }))).toEqual({});
  });

  it("finds the first field in error in form order", () => {
    expect(firstLinkError({ source: "x", parent: "y" })).toBe("parent");
    expect(firstLinkError({})).toBeNull();
  });
});

describe("linkFieldOf", () => {
  it("maps core's fields and not-found entities to the form's fields", () => {
    const stack = choice({ role: "stack", parent: "feature/login" });

    expect(linkFieldOf({ kind: "validation", message: "x", field: "parent" }, stack)).toBe(
      "parent",
    );
    expect(linkFieldOf({ kind: "validation", message: "x", field: "member" }, stack)).toBe(
      "branch",
    );
    expect(linkFieldOf({ kind: "not-found", message: "x", entity: "environment" }, stack)).toBe(
      "forEnvironment",
    );
    expect(
      linkFieldOf(
        { kind: "not-found", message: "x", entity: "tracked branch", id: "feature/login" },
        stack,
      ),
    ).toBe("parent");
    expect(
      linkFieldOf(
        { kind: "not-found", message: "x", entity: "tracked branch", id: "other" },
        stack,
      ),
    ).toBe("branch");
    expect(linkFieldOf({ kind: "conflict", message: "archived" }, stack)).toBeNull();
  });
});

describe("searchBranches", () => {
  const branches = [
    unassignedBranch({ name: "feature/orphan" }),
    unassignedBranch({ repositoryId: "repo-portal", name: "fix/thing" }),
  ];
  const label = (id: string): string => (id === "repo-portal" ? "portal" : "backend");

  it("matches the branch name or repo label, ignoring case", () => {
    expect(searchBranches(branches, "ORPHAN", label)).toHaveLength(1);
    expect(searchBranches(branches, "portal", label)[0]?.branch.name).toBe("fix/thing");
    expect(searchBranches(branches, " ", label)).toHaveLength(2);
  });
});
