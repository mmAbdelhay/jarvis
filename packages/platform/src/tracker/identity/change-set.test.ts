import { describe, expect, it } from "vitest";

import type { GraphCommit } from "../mirror/commit-reads.js";

import { type ChangeSetEntry, commitGraphOf, selectChangeSet } from "./change-set.js";

// Plain names stand in for SHAs: the rule only compares them. Rows are children first, as
// `rev-list --topo-order --parents` prints them; a parent missing from the rows is one the fork
// point reaches.
const graph = (rows: ReadonlyArray<readonly string[]>) =>
  commitGraphOf(rows.map(([sha = "", ...parents]) => ({ sha, parents })));

const commit = (sha: string): ChangeSetEntry => ({ sha, kind: "commit" });
const merge = (sha: string): ChangeSetEntry => ({ sha, kind: "merge" });

describe("selectChangeSet (rule 3)", () => {
  it("takes every commit of a plain branch, newest first", () => {
    const plain = graph([
      ["F3", "F2"],
      ["F2", "F1"],
      ["F1", "D1"],
    ]);
    expect(selectChangeSet(plain, "F3", "D1", [])).toEqual([
      commit("F3"),
      commit("F2"),
      commit("F1"),
    ]);
  });

  it("is empty when the head is the fork point", () => {
    expect(selectChangeSet(graph([]), "D1", "D1", [])).toEqual([]);
  });

  it("refuses a fork point that is not on the first-parent line", () => {
    const offLine = graph([
      ["M", "F1", "X"],
      ["F1", "D1"],
      ["X", "D1"],
    ]);
    expect(selectChangeSet(offLine, "M", "X", [])).toBeUndefined();
  });

  it("refuses a line that ends at a root before the fork point", () => {
    expect(selectChangeSet(graph([["O1"]]), "O1", "D1", [])).toBeUndefined();
  });

  it("drops what a merged environment brought, keeping the merge for its resolution", () => {
    const devMergedIn = graph([
      ["F2", "M1"],
      ["M1", "F1", "D2"],
      ["F1", "D1"],
      ["D2", "D1"],
    ]);
    expect(selectChangeSet(devMergedIn, "F2", "D1", ["D2"])).toEqual([
      commit("F2"),
      merge("M1"),
      commit("F1"),
    ]);
  });

  it("keeps a side line pulled in that no environment holds, right after its merge", () => {
    const pulledSide = graph([
      ["M", "F2", "S1"],
      ["F2", "F1"],
      ["S1", "F1"],
      ["F1", "D1"],
    ]);
    expect(selectChangeSet(pulledSide, "M", "D1", ["D1"])).toEqual([
      merge("M"),
      commit("S1"),
      commit("F2"),
      commit("F1"),
    ]);
  });

  it("measures an environment holding the merge from just before the merge reached it", () => {
    // dev merged the feature at Y after the feature had merged dev at M.
    const mergedBack = graph([
      ["Y", "D2", "M"],
      ["M", "F1", "D2"],
      ["F1", "D1"],
      ["D2", "D1"],
    ]);
    expect(selectChangeSet(mergedBack, "M", "D1", ["Y"])).toEqual([merge("M"), commit("F1")]);
  });

  it("counts the old dev commit as brought in after a foxtrot (case 22a, too many)", () => {
    // dev fast-forwarded to M, so its line now runs through F1 and D2 is off it.
    const foxtrot = graph([
      ["M", "F1", "D2"],
      ["F1", "D1"],
      ["D2", "D1"],
    ]);
    expect(selectChangeSet(foxtrot, "M", "D1", ["M"])).toEqual([
      merge("M"),
      commit("D2"),
      commit("F1"),
    ]);
  });

  it("gives an octopus no merge entry, by its parent count (rule 4)", () => {
    const octopus = graph([
      ["M", "F1", "D2", "U1"],
      ["F1", "D1"],
      ["D2", "D1"],
      ["U1", "R"],
    ]);
    expect(selectChangeSet(octopus, "M", "D1", ["D2", "U1"])).toEqual([commit("F1")]);
  });

  it("lists a commit two octopus sides share once", () => {
    const shared = graph([
      ["M", "F1", "S2", "S3"],
      ["S2", "S1"],
      ["S3", "S1"],
      ["S1", "F1"],
      ["F1", "D1"],
    ]);
    expect(selectChangeSet(shared, "M", "D1", [])).toEqual([
      commit("S2"),
      commit("S3"),
      commit("S1"),
      commit("F1"),
    ]);
  });

  it("turns a merge inside a side into a merge entry, and drops an octopus there", () => {
    const sideMerges = graph([
      ["M", "F1", "S3"],
      ["S3", "S2", "T1"],
      ["S2", "S1", "T1", "U1"],
      ["T1", "F1"],
      ["S1", "F1"],
      ["U1", "F1"],
      ["F1", "D1"],
    ]);
    expect(selectChangeSet(sideMerges, "M", "D1", [])).toEqual([
      merge("M"),
      merge("S3"),
      commit("T1"),
      commit("S1"),
      commit("U1"),
      commit("F1"),
    ]);
  });

  it("keeps a side only the merge brought to an environment, which the tip itself reaches", () => {
    // dev merged the feature at Y, so dev's tip reaches S1; before Y, dev stood at D2.
    const sideThroughFeature = graph([
      ["Y", "D2", "M"],
      ["M", "F2", "S1"],
      ["F2", "F1"],
      ["S1", "F1"],
      ["F1", "D1"],
      ["D2", "D1"],
    ]);
    expect(selectChangeSet(sideThroughFeature, "M", "D1", ["Y"])).toEqual([
      merge("M"),
      commit("S1"),
      commit("F2"),
      commit("F1"),
    ]);
  });

  describe("on a large history", () => {
    // Reads of the graph, so the test measures work rather than time.
    class CountingMap<K, V> extends Map<K, V> {
      reads = 0;

      override get(key: K): V | undefined {
        this.reads += 1;
        return super.get(key);
      }

      override has(key: K): boolean {
        this.reads += 1;
        return super.has(key);
      }
    }

    // dev runs D1..D20000 off the fork point D0; the feature merges dev every 200 dev commits.
    const DEV_COMMITS = 20_000;
    const EVERY = 200;
    const rows: GraphCommit[] = [];
    let head = "D0";
    for (let i = 1; i <= DEV_COMMITS; i++) {
      rows.push({ sha: `D${i}`, parents: [`D${i - 1}`] });
      if (i % EVERY === 0) {
        rows.push({ sha: `F${i}`, parents: [head] });
        rows.push({ sha: `M${i}`, parents: [`F${i}`, `D${i}`] });
        head = `M${i}`;
      }
    }
    rows.reverse();

    const countingGraph = () => {
      const parents = new CountingMap(rows.map(({ sha, parents: list }) => [sha, list] as const));
      return { graph: { parents, order: commitGraphOf(rows).order }, parents };
    };

    it.each([
      ["with dev as an environment", [`D${DEV_COMMITS}`], 200],
      ["with no environment, listing every dev commit", [], 200 + DEV_COMMITS],
    ])("reads each commit a bounded number of times, %s", (_label, tips, expected) => {
      const { graph: large, parents } = countingGraph();
      const entries = selectChangeSet(large, head, "D0", tips);
      expect(entries).toHaveLength(expected);
      expect(entries?.slice(0, 2)).toEqual([
        merge(`M${DEV_COMMITS}`),
        ...(tips.length === 0 ? [commit(`D${DEV_COMMITS}`)] : [commit(`F${DEV_COMMITS}`)]),
      ]);
      expect(parents.reads).toBeLessThan(10 * rows.length);
    });
  });

  it("ignores an environment tip the fork point reaches", () => {
    const pulledSide = graph([
      ["M", "F1", "S1"],
      ["S1", "F1"],
      ["F1", "D1"],
    ]);
    expect(selectChangeSet(pulledSide, "M", "D1", ["R"])).toEqual([
      merge("M"),
      commit("S1"),
      commit("F1"),
    ]);
  });
});
