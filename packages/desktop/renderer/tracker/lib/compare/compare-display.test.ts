// PT lib/compare/compare-display.test.ts. The words moved to MESSAGES (trackerCompareUi), so the
// wording functions take the language last; the English cases are PT's, the Arabic ones Jarvis's.
import { describe, expect, it } from "vitest";

import {
  COMPARISON_SECTIONS,
  defaultPicks,
  describeComparisonError,
  describeSide,
  promotionHint,
  readCompareQuery,
  resolvePicks,
  sectionEmptyLine,
  sectionTitle,
  toCompareQuery,
  toComparisonFilter,
} from "./compare-display.js";

const NAMES = ["dev", "uat", "master"];
const iso = (text: string): string => `⁨${text}⁩`;

describe("defaultPicks", () => {
  it("picks the last promotion step", () => {
    expect(defaultPicks(NAMES)).toEqual({ a: "uat", b: "master" });
    expect(defaultPicks(["dev", "master"])).toEqual({ a: "dev", b: "master" });
  });

  it("has nothing to pick with fewer than two environments", () => {
    expect(defaultPicks([])).toBeNull();
    expect(defaultPicks(["master"])).toBeNull();
  });
});

describe("resolvePicks", () => {
  it("compares the last promotion step with neither pick", () => {
    expect(resolvePicks(NAMES, null, null)).toEqual({ a: "uat", b: "master" });
  });

  it("defaults A to the environment just before B, else just after", () => {
    expect(resolvePicks(NAMES, null, "uat")).toEqual({ a: "dev", b: "uat" });
    expect(resolvePicks(NAMES, null, "master")).toEqual({ a: "uat", b: "master" });
    expect(resolvePicks(NAMES, null, "dev")).toEqual({ a: "uat", b: "dev" });
  });

  it("defaults B to the environment just after A, else just before", () => {
    expect(resolvePicks(NAMES, "dev", null)).toEqual({ a: "dev", b: "uat" });
    expect(resolvePicks(NAMES, "uat", null)).toEqual({ a: "uat", b: "master" });
    expect(resolvePicks(NAMES, "master", null)).toEqual({ a: "master", b: "uat" });
  });

  it("gives a pick the environments don’t know the last step’s other side", () => {
    expect(resolvePicks(NAMES, "staging", null)).toEqual({ a: "staging", b: "master" });
    expect(resolvePicks(NAMES, null, "staging")).toEqual({ a: "uat", b: "staging" });
  });

  it("has no default beside a lone environment", () => {
    expect(resolvePicks(["master"], "master", null)).toEqual({ a: "master", b: null });
  });

  it("keeps two equal picks from the address, for the screen to refuse", () => {
    expect(resolvePicks(NAMES, "uat", "uat")).toEqual({ a: "uat", b: "uat" });
  });

  it("keeps address picks before the environments load", () => {
    expect(resolvePicks([], "uat", "master")).toEqual({ a: "uat", b: "master" });
    expect(resolvePicks([], null, null)).toEqual({ a: null, b: null });
  });
});

describe("the compare address", () => {
  it("reads picks and filters, dropping empty and unknown values", () => {
    expect(
      readCompareQuery({ a: "uat", b: "master", kind: "hotfix", repo: "acme/backend", text: "x" }),
    ).toEqual({ a: "uat", b: "master", kind: "hotfix", repo: "acme/backend", text: "x" });
    expect(readCompareQuery({ a: "", b: ["x"], kind: "epic" })).toEqual({
      a: null,
      b: null,
      kind: null,
      repo: null,
      text: null,
    });
  });

  it("writes only the parts that are set", () => {
    expect(toCompareQuery({ a: "dev", b: "uat", kind: "bug", repo: null, text: "  " })).toEqual({
      a: "dev",
      b: "uat",
      kind: "bug",
    });
  });

  it("round-trips", () => {
    const query = { a: "dev", b: "master", kind: "hotfix", repo: "acme/web", text: "login" };
    expect(toCompareQuery(readCompareQuery(query))).toEqual(query);
  });

  it("builds the service filter from the set parts, text trimmed", () => {
    expect(
      toComparisonFilter({ a: "dev", b: "uat", kind: "hotfix", repo: null, text: " cart " }),
    ).toEqual({ kind: "hotfix", text: "cart" });
    expect(toComparisonFilter({ a: null, b: null, kind: null, repo: null, text: null })).toEqual(
      {},
    );
  });

  it("lists the sections in PT's order", () => {
    expect(COMPARISON_SECTIONS).toEqual(["inANotB", "inBNotA", "heldOrNotTargeted", "unknown"]);
  });
});

describe("section wording", () => {
  it("names the gap sections with the environments", () => {
    expect(sectionTitle("inANotB", "uat", "master", "en")).toBe("In uat, not in master");
    expect(sectionTitle("inBNotA", "uat", "master", "en")).toBe("In master, not in uat");
    expect(sectionTitle("heldOrNotTargeted", "uat", "master", "en")).toBe("Held or not targeted");
    expect(sectionTitle("unknown", "uat", "master", "en")).toBe("Couldn’t tell");
  });

  it("has a plain empty line per section", () => {
    expect(sectionEmptyLine("inANotB", "uat", "master", "en")).toBe(
      "Nothing in uat is missing from master.",
    );
    expect(sectionEmptyLine("inBNotA", "uat", "master", "en")).toBe(
      "Nothing in master is missing from uat.",
    );
    expect(sectionEmptyLine("heldOrNotTargeted", "uat", "master", "en")).toBe(
      "No feature is held or left out on purpose.",
    );
    expect(sectionEmptyLine("unknown", "uat", "master", "en")).toBe("Every feature could be told.");
  });

  it("explains the main use", () => {
    expect(promotionHint("uat", "master", "en")).toMatch(
      /^What reaches master if uat is promoted/u,
    );
  });

  it("names the side that set a feature aside", () => {
    expect(describeSide("a", "uat", "master", "en")).toBe("uat");
    expect(describeSide("b", "uat", "master", "en")).toBe("master");
    expect(describeSide("both", "uat", "master", "en")).toBe("uat and master");
  });

  it("isolates the environment names in Arabic, and words every section differently", () => {
    expect(sectionTitle("inANotB", "uat", "master", "ar")).toContain(iso("uat"));
    expect(sectionTitle("inANotB", "uat", "master", "ar")).toContain(iso("master"));
    expect(describeSide("both", "uat", "master", "ar")).toBe(`${iso("uat")} و${iso("master")}`);
    expect(describeSide("a", "uat", "master", "ar")).toBe("uat");
    expect(promotionHint("uat", "master", "ar")).toContain(iso("master"));
    for (const section of COMPARISON_SECTIONS) {
      expect(sectionTitle(section, "uat", "master", "ar")).not.toBe(
        sectionTitle(section, "uat", "master", "en"),
      );
      expect(sectionEmptyLine(section, "uat", "master", "ar")).not.toBe(
        sectionEmptyLine(section, "uat", "master", "en"),
      );
    }
  });
});

describe("describeComparisonError", () => {
  it("says plainly that an environment or repo is gone", () => {
    expect(
      describeComparisonError(
        { kind: "not-found", entity: "environment", id: "staging", message: "x" },
        "en",
      ),
    ).toBe("The environment “staging” no longer exists");
    expect(
      describeComparisonError(
        { kind: "not-found", entity: "repository", id: "a/b", message: "x" },
        "en",
      ),
    ).toBe("The repo “a/b” is no longer tracked");
    expect(
      describeComparisonError({ kind: "not-found", entity: "environment", message: "x" }, "en"),
    ).toBe("The environment no longer exists");
  });

  it("says it in Arabic with the name isolated", () => {
    const text = describeComparisonError(
      { kind: "not-found", entity: "repository", id: "a/b", message: "x" },
      "ar",
    );
    expect(text).toContain(iso("a/b"));
    expect(text).not.toContain("tracked");
  });

  it("leaves other errors to their own title", () => {
    expect(describeComparisonError({ kind: "other", message: "boom" }, "en")).toBeNull();
    expect(
      describeComparisonError({ kind: "not-found", entity: "feature", message: "x" }, "en"),
    ).toBeNull();
  });
});
