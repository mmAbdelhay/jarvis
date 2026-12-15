import { describe, expect, it } from "vitest";

import type { ApprovalMode, ApprovalOverrides } from "../model.js";

import { type ApprovalModeInput, resolveApprovalMode } from "./approval-mode.js";

const none: ApprovalOverrides = { byRepository: {}, byKind: {} };

const input = (changes: Partial<ApprovalModeInput>): ApprovalModeInput => ({
  global: "user",
  overrides: none,
  kind: "test-noop",
  repositoryIds: ["backend"],
  needsGuardOverride: false,
  ...changes,
});

describe("resolveApprovalMode", () => {
  const table: Array<[name: string, changes: Partial<ApprovalModeInput>, expected: ApprovalMode]> =
    [
      ["global user", {}, "user"],
      ["global self", { global: "self" }, "self"],
      [
        "a user-only kind needs the user whatever is set (spec 021)",
        {
          global: "self",
          kind: "delete-branches",
          overrides: {
            byRepository: { backend: "self" },
            byKind: { "delete-branches": "self", "restore-branch": "self" },
          },
        },
        "user",
      ],
      ["a restore needs the user too", { global: "self", kind: "restore-branch" }, "user"],
      [
        "repo override beats global",
        { global: "user", overrides: { byRepository: { backend: "self" }, byKind: {} } },
        "self",
      ],
      [
        "repo override to user beats a global self",
        { global: "self", overrides: { byRepository: { backend: "user" }, byKind: {} } },
        "user",
      ],
      [
        "an override for another repo changes nothing",
        { global: "user", overrides: { byRepository: { portal: "self" }, byKind: {} } },
        "user",
      ],
      [
        "kind override beats repo and global",
        {
          global: "user",
          overrides: { byRepository: { backend: "user" }, byKind: { "test-noop": "self" } },
        },
        "self",
      ],
      [
        "kind override to user beats a repo self",
        {
          global: "self",
          overrides: { byRepository: { backend: "self" }, byKind: { "test-noop": "user" } },
        },
        "user",
      ],
      [
        "several repos: any that needs the user wins",
        {
          global: "self",
          repositoryIds: ["backend", "portal"],
          overrides: { byRepository: { portal: "user" }, byKind: {} },
        },
        "user",
      ],
      ["no repo: the global setting", { global: "self", repositoryIds: [] }, "self"],
      [
        "a guard override needs the user under a global self",
        { global: "self", needsGuardOverride: true },
        "user",
      ],
      [
        "a guard override needs the user whatever the overrides",
        {
          global: "self",
          overrides: { byRepository: { backend: "self" }, byKind: { "test-noop": "self" } },
          needsGuardOverride: true,
        },
        "user",
      ],
    ];

  it.each(table)("%s", (_name, changes, expected) => {
    expect(resolveApprovalMode(input(changes))).toBe(expected);
  });
});
