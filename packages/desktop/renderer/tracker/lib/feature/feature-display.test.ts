// PT lib/feature/feature-display.test.ts, with the Arabic beside PT's English.
import { describe, expect, it } from "vitest";

import {
  defaultPanelOpen,
  describeHold,
  describeReference,
  describeTargets,
  LONG_LIST,
  shortSha,
} from "./feature-display.js";

describe("shortSha", () => {
  it("keeps the first seven characters", () => {
    expect(shortSha("0123456789abcdef")).toBe("0123456");
    expect(shortSha("abc")).toBe("abc");
  });
});

describe("describeTargets", () => {
  it("words all, none and a list", () => {
    expect(describeTargets("all", "en")).toBe("All environments");
    expect(describeTargets([], "en")).toBe("None");
    expect(describeTargets(["dev", "uat"], "en")).toBe("dev, uat");
  });

  it("words them in Arabic, keeping the names", () => {
    expect(describeTargets("all", "ar")).not.toBe("All environments");
    expect(describeTargets([], "ar")).not.toBe("None");
    expect(describeTargets(["dev", "uat"], "ar")).toBe("⁨dev⁩، ⁨uat⁩");
  });
});

describe("describeReference", () => {
  it("says nothing when the ref names the feature shown, by number", () => {
    expect(describeReference("F-0001", "F-0001", "en")).toBeNull();
    expect(describeReference("f-1", "F-0001", "en")).toBeNull();
    expect(describeReference(" F-00001 ", "F-0001", "en")).toBeNull();
  });

  it("says a feature id that reads as another was merged into it", () => {
    expect(describeReference("F-3", "F-0001", "en")).toBe("F-3 was merged into F-0001.");
  });

  it("says which other ref opened it", () => {
    expect(describeReference("backend:feature/login", "F-0001", "en")).toBe(
      "Opened from backend:feature/login.",
    );
  });

  it("isolates both refs in Arabic", () => {
    expect(describeReference("F-3", "F-0001", "ar")).toContain("⁨F-3⁩");
    expect(describeReference("backend:feature/login", "F-0001", "ar")).toContain(
      "⁨backend:feature/login⁩",
    );
  });
});

describe("describeHold", () => {
  it("words a hold with or without its note", () => {
    expect(describeHold("QA first", "en")).toBe("Held: QA first");
    expect(describeHold("  ", "en")).toBe("Held");
    expect(describeHold("QA first", "ar")).toContain("QA first");
    expect(describeHold("QA first", "ar")).not.toContain("Held");
  });
});

describe("defaultPanelOpen", () => {
  it("opens short lists and closes empty and long ones", () => {
    expect(defaultPanelOpen(0)).toBe(false);
    expect(defaultPanelOpen(1)).toBe(true);
    expect(defaultPanelOpen(LONG_LIST)).toBe(true);
    expect(defaultPanelOpen(LONG_LIST + 1)).toBe(false);
  });
});
