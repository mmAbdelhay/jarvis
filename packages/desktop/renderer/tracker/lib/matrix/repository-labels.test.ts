import { describe, expect, it } from "vitest";

import { shortRepositoryLabels } from "./repository-labels.js";

describe("short repo labels", () => {
  it("takes the first two letters of a one-word label, upper case", () => {
    const labels = shortRepositoryLabels([
      { id: "repo-backend", label: "backend" },
      { id: "repo-portal", label: "portal" },
    ]);

    expect(labels.get("repo-backend")).toBe("BA");
    expect(labels.get("repo-portal")).toBe("PO");
  });

  it("takes initials of a label with several words", () => {
    const labels = shortRepositoryLabels([
      { id: "one", label: "mobile-app" },
      { id: "two", label: "front end" },
    ]);

    expect(labels.get("one")).toBe("MA");
    expect(labels.get("two")).toBe("FE");
  });

  it("keeps a label of three characters or fewer as it is, upper case", () => {
    expect(shortRepositoryLabels([{ id: "one", label: "be" }]).get("one")).toBe("BE");
  });

  it("falls back to the full label when two short ones would clash", () => {
    const labels = shortRepositoryLabels([
      { id: "one", label: "portal" },
      { id: "two", label: "positions" },
    ]);

    expect(labels.get("one")).toBe("portal");
    expect(labels.get("two")).toBe("positions");
  });
});
