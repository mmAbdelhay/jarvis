import { describe, expect, it } from "vitest";
import type { ExistingTracker } from "./draft.js";
import { groupProjects } from "./grouping.js";

const picked = [
  { projectName: "web", key: "k1" },
  { projectName: "api", key: "k2" },
  { projectName: "web-copy", key: "k1" },
];
const tracker: ExistingTracker = {
  workspaceId: "w9",
  name: "T",
  projectKey: "k2",
  environments: [],
  repos: [],
};

describe("groupProjects", () => {
  it("same key → one group in each mode", () => {
    const together = groupProjects(picked, { mode: "together" }, []);
    expect(together).toEqual([
      { group: "A", projects: ["web", "api", "web-copy"], workspaceId: null },
    ]);
    const each = groupProjects(picked, { mode: "each" }, []);
    expect(each).toEqual([
      { group: "web", projects: ["web", "web-copy"], workspaceId: null },
      { group: "api", projects: ["api"], workspaceId: null },
    ]);
    const mix = groupProjects(
      picked,
      { mode: "mix", groups: { web: "A", api: "B", "web-copy": "C" } },
      [],
    );
    expect(mix.map((g) => g.group)).toEqual(["A", "B"]);
    expect(mix[0]!.projects).toEqual(["web", "web-copy"]);
  });
  it("tracked-elsewhere project joins that tracker's group in mix", () => {
    const out = groupProjects(
      picked,
      { mode: "mix", groups: { web: "A", api: "B", "web-copy": "A" } },
      [tracker],
    );
    expect(out).toEqual([
      { group: "A", projects: ["web", "web-copy"], workspaceId: null },
      { group: "existing:w9", projects: ["api"], workspaceId: "w9" },
    ]);
  });
  it('together → one group "A"', () => {
    expect(
      groupProjects(
        [
          { projectName: "x", key: "x" },
          { projectName: "y", key: "y" },
        ],
        { mode: "together" },
        [],
      ),
    ).toHaveLength(1);
  });
  it("project whose repo is tracked in an unlinked tracker joins that tracker's group", () => {
    const unlinked: ExistingTracker = {
      workspaceId: "w7",
      name: "U",
      projectKey: null,
      environments: [],
      repos: [{ owner: "Acme", name: "Shop", label: "shop", profileId: "p", mapping: {} }],
    };
    const p = [
      { projectName: "shop", key: "github.com/acme/shop" },
      { projectName: "other", key: "github.com/acme/other" },
    ];
    const expected = [{ group: "existing:w7", projects: ["shop"], workspaceId: "w7" }];
    expect(groupProjects(p, { mode: "together" }, [unlinked]).slice(0, 1)).toEqual(expected);
    const mix = groupProjects(p, { mode: "mix", groups: { shop: "B", other: "B" } }, [unlinked]);
    expect(mix).toEqual([...expected, { group: "B", projects: ["other"], workspaceId: null }]);
  });
});
