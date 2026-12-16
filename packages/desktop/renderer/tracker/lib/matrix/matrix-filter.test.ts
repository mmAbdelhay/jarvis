import { describe, expect, it } from "vitest";

import { matrixRow, repository } from "../../__fixtures__/fake-tracker.js";

import {
  emptyMatrixFilterForm,
  filterRowsInView,
  isMatrixFilterActive,
  toServiceFilter,
} from "./matrix-filter.js";

const repositories = new Map([
  ["repo-backend", repository()],
  ["repo-portal", repository({ id: "repo-portal", name: "portal", label: "portal" })],
]);

describe("the service filter", () => {
  it("is empty for an empty form", () => {
    expect(toServiceFilter(emptyMatrixFilterForm(), repositories)).toEqual({});
  });

  it("passes kind, state, status and trimmed text", () => {
    const filter = toServiceFilter(
      {
        ...emptyMatrixFilterForm(),
        kind: "bug",
        state: "archived",
        status: "partial",
        text: "  login ",
      },
      repositories,
    );

    expect(filter).toEqual({ kind: "bug", state: "archived", status: "partial", text: "login" });
  });

  it("passes a single repo as owner/name and leaves several to the view", () => {
    const one = { ...emptyMatrixFilterForm(), repositoryIds: ["repo-portal"] };
    const two = { ...emptyMatrixFilterForm(), repositoryIds: ["repo-portal", "repo-backend"] };

    expect(toServiceFilter(one, repositories)).toEqual({ repo: "acme/portal" });
    expect(toServiceFilter(two, repositories)).toEqual({});
  });
});

describe("the filters applied in the view", () => {
  const rows = [
    matrixRow({ id: "F-0001", repositoryIds: ["repo-backend"] }),
    matrixRow({ id: "F-0002", repositoryIds: ["repo-portal"] }),
    matrixRow({ id: "F-0003", repositoryIds: ["repo-other"] }),
  ];

  it("keeps every row for an empty form", () => {
    expect(filterRowsInView(rows, emptyMatrixFilterForm(), new Set())).toHaveLength(3);
  });

  it("keeps rows touching any of several selected repos", () => {
    const form = { ...emptyMatrixFilterForm(), repositoryIds: ["repo-backend", "repo-portal"] };

    const kept = filterRowsInView(rows, form, new Set());

    expect(kept.map((row) => row.feature.id)).toEqual(["F-0001", "F-0002"]);
  });

  it("keeps only rows in the attention list when asked", () => {
    const form = { ...emptyMatrixFilterForm(), attentionOnly: true };

    const kept = filterRowsInView(rows, form, new Set(["F-0003"]));

    expect(kept.map((row) => row.feature.id)).toEqual(["F-0003"]);
  });
});

describe("whether a filter is set", () => {
  it("is false for an empty form and blank text", () => {
    expect(isMatrixFilterActive(emptyMatrixFilterForm())).toBe(false);
    expect(isMatrixFilterActive({ ...emptyMatrixFilterForm(), text: "   " })).toBe(false);
  });

  it("is true for any field", () => {
    expect(isMatrixFilterActive({ ...emptyMatrixFilterForm(), attentionOnly: true })).toBe(true);
    expect(isMatrixFilterActive({ ...emptyMatrixFilterForm(), repositoryIds: ["x"] })).toBe(true);
  });
});
