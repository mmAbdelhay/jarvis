import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { trackerDataDirectory } from "./data-directory.js";

describe("trackerDataDirectory", () => {
  const home = join("/", "home", "someone");

  it("uses ~/.config/jarvis/tracker", () => {
    expect(trackerDataDirectory(home)).toBe(join(home, ".config", "jarvis", "tracker"));
  });
});
