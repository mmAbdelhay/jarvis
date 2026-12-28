import type { PhonePart } from "@jarvis/wire";
import { describe, expect, it } from "vitest";
import { draftGuide, guideText, mergeGuide } from "./phone-guide.js";

const use = (name: string, sign: string, account = "shop") =>
  ({ by: "skill", account, name, sign }) as const;
const parts: PhonePart[] = [
  { id: "pack:php", kind: "ready", pack: "php", uses: [] },
  { id: "apt:jq", kind: "own", package: { from: "apt", name: "jq" }, uses: [use("report", "jq")] },
  { id: "docker", kind: "replaced", uses: [use("start", "docker"), use("theirs", "docker", "b")] },
  { id: "mac", kind: "impossible", why: "mac", uses: [use("start", "open")] },
];
const text = (ticked: string[], account = "shop") =>
  guideText({ lines: draftGuide(account, parts, ticked) });

describe("a phone guide", () => {
  it("says what is there and, per skill, what to do instead", () => {
    const guide = text(["pack:php", "apt:jq"]);
    expect(guide).toContain("service start mysql");
    expect(guide).toContain("Also installed: jq.");
    expect(guide).toMatch(/\*\*start\*\* — docker: There is no Docker.* open: This needs a Mac/);
    expect(guide).not.toContain("report");
  });

  it("names a part that was left out for the skills that wanted it", () => {
    expect(text([])).toMatch(/\*\*report\*\* — jq: This is not installed/);
  });

  it("never names another account's skill", () => {
    expect(text([])).not.toContain("theirs");
    expect(text([], "b")).toContain("theirs");
    expect(text([], "b")).not.toContain("report");
  });

  it("keeps the person's lines when things change, and tells what changed", () => {
    const first = mergeGuide(undefined, draftGuide("shop", parts, ["apt:jq"]));
    expect(first.changes).toEqual([]);
    const saved = {
      lines: first.guide.lines.map((line) =>
        line.id === "skill:start"
          ? { ...line, text: "Use my script.", edited: true as const }
          : line,
      ),
    };

    const next = mergeGuide(saved, draftGuide("shop", parts.slice(1, 2), []));

    expect(guideText(next.guide)).toContain("**start** — Use my script.");
    expect(next.changes.map((change) => change.id)).toEqual(["skill:report", "own"]);
  });
});
