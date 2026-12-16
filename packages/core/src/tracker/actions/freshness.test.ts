import { describe, expect, it } from "vitest";

import type { ActionPrecondition } from "../model.js";

import {
  addMilliseconds,
  APPROVAL_LIFETIME_MILLISECONDS,
  PLAN_LIFETIME_MILLISECONDS,
  staleReason,
} from "./freshness.js";

const createdAt = "2026-11-10T09:00:00.000Z";
const expiresAt = addMilliseconds(createdAt, PLAN_LIFETIME_MILLISECONDS);
const head = "1".repeat(40);
const moved = "2".repeat(40);

const preconditions: ActionPrecondition[] = [
  { repositoryId: "backend", branch: "feature/login", sha: head },
  { repositoryId: "backend", branch: "feature/new", sha: null },
];

describe("staleReason", () => {
  it("sets a plan to 30 minutes and an approval request to 24 hours", () => {
    expect(expiresAt).toBe("2026-11-10T09:30:00.000Z");
    expect(addMilliseconds(createdAt, APPROVAL_LIFETIME_MILLISECONDS)).toBe(
      "2026-11-11T09:00:00.000Z",
    );
  });

  it("is fresh while every branch is where it was and time is left", () => {
    expect(
      staleReason({
        preconditions,
        current: [...preconditions].reverse(),
        expiresAt,
        now: new Date("2026-11-10T09:29:59.999Z"),
      }),
    ).toBeUndefined();
  });

  it("expires at expiresAt", () => {
    expect(
      staleReason({ preconditions, current: preconditions, expiresAt, now: new Date(expiresAt) }),
    ).toBe(`It expired at ${expiresAt}.`);
  });

  it("has no time limit without expiresAt", () => {
    expect(
      staleReason({
        preconditions,
        current: preconditions,
        expiresAt: undefined,
        now: new Date("2030-01-01T00:00:00Z"),
      }),
    ).toBeUndefined();
  });

  it("is stale when a branch moved, was created or was deleted", () => {
    const now = new Date(createdAt);

    expect(
      staleReason({
        preconditions,
        current: [
          { repositoryId: "backend", branch: "feature/login", sha: moved },
          { repositoryId: "backend", branch: "feature/new", sha: null },
        ],
        expiresAt,
        now,
      }),
    ).toBe(
      "A branch it was made from moved: feature/login (111111111111 → 222222222222). Make a new plan.",
    );
    expect(
      staleReason({
        preconditions,
        current: [
          { repositoryId: "backend", branch: "feature/login", sha: null },
          { repositoryId: "backend", branch: "feature/new", sha: moved },
        ],
        expiresAt,
        now,
      }),
    ).toContain("feature/login (111111111111 → no branch), feature/new (no branch → 222222222222)");
  });

  it("is stale when a branch was not read at all", () => {
    expect(
      staleReason({
        preconditions,
        current: preconditions.slice(0, 1),
        expiresAt,
        now: new Date(createdAt),
      }),
    ).toContain("feature/new (no branch → unread)");
  });

  it("tells branches of different repos apart", () => {
    expect(
      staleReason({
        preconditions: [{ repositoryId: "backend", branch: "dev", sha: head }],
        current: [{ repositoryId: "portal", branch: "dev", sha: head }],
        expiresAt,
        now: new Date(createdAt),
      }),
    ).toContain("dev (111111111111 → unread)");
  });
});
