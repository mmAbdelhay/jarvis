import { describe, expect, it } from "vitest";

import {
  environmentColumnId,
  environmentOfColumn,
  withoutUnknownEnvironmentSorts,
} from "./matrix-sorting.js";

describe("environment column ids", () => {
  it("round-trips an environment name through its column id", () => {
    expect(environmentColumnId("uat")).toBe("env:uat");
    expect(environmentOfColumn("env:uat")).toBe("uat");
    expect(environmentOfColumn("title")).toBeNull();
  });
});

describe("withoutUnknownEnvironmentSorts", () => {
  it("drops sorts on environments that are gone and keeps the rest in order", () => {
    const sorting = [
      { id: "env:uat", desc: false },
      { id: "title", desc: true },
      { id: "env:dev", desc: true },
    ];

    expect(withoutUnknownEnvironmentSorts(sorting, ["dev", "master"])).toEqual([
      { id: "title", desc: true },
      { id: "env:dev", desc: true },
    ]);
  });

  it("returns the same list when nothing is dropped, so nothing reacts", () => {
    const sorting = [{ id: "env:dev", desc: false }];

    expect(withoutUnknownEnvironmentSorts(sorting, ["dev"])).toBe(sorting);
  });
});
