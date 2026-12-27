import { describe, expect, it } from "vitest";
import { STRINGS } from "./i18n";
import { accessLineKeys, projectLevel, readAccessList } from "./project-access";

const answer = [
  { project: "jarvis", phone: "full", runner: "jobs" },
  { project: "globex", phone: "nope", runner: "off" },
  { project: 7, phone: "read" },
  null,
];

describe("project access on the phone", () => {
  it("takes only rows it understands", () => {
    const list = readAccessList(answer);
    expect(projectLevel(list, "jarvis")).toBe("full");
    expect(projectLevel(list, "globex")).toBeUndefined();
    expect(readAccessList("no")).toEqual([]);
  });

  it("has a label and a line for every level", () => {
    for (const level of ["live", "read", "edit", "full"] as const) {
      const { label, line } = accessLineKeys(level);
      expect(STRINGS[label]).toBeDefined();
      expect(STRINGS[line]).toBeDefined();
    }
  });
});
