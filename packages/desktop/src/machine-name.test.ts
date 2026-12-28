import { describe, expect, it } from "vitest";
import { machineName, plainName, tidyName } from "./machine-name.js";

describe("what a machine is called", () => {
  it("is the name in macOS's settings on a Mac", async () => {
    expect(await machineName("darwin", async () => "Sam’s MacBook\n", "sams-mbp.local")).toBe(
      "Sam’s MacBook",
    );
  });
  it("falls back to the network's name when that cannot be read, or is empty", async () => {
    const failing = () => Promise.reject(new Error("no"));
    expect(await machineName("darwin", failing, "sams-mbp.local")).toBe("sams-mbp");
    expect(await machineName("darwin", async () => " \n", "sams-mbp.local")).toBe("sams-mbp");
  });
  it("never asks macOS elsewhere", async () => {
    const asked = () => Promise.reject(new Error("asked"));
    expect(await machineName("linux", asked, "workbench.lan")).toBe("workbench");
  });
  it("is one short line", () => {
    expect(tidyName("a\nb")).toBe("a b");
    expect(tidyName("x".repeat(200))).toHaveLength(60);
    expect(plainName("")).toBe("Jarvis");
  });
});
