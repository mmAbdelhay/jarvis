import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { editProject } from "./projects.mjs";

// The image takes `yaml` from Jarvis's own node_modules; here, from the desktop package's.
const yaml = createRequire(new URL("../../desktop/package.json", import.meta.url))("yaml");

function fake(text: string | undefined, daemon?: { projects: Record<string, string> } | Error) {
  const state = { text, saved: undefined as Record<string, unknown> | undefined };
  const deps = {
    connect: async () => {
      if (daemon instanceof Error) throw daemon;
      if (!daemon) throw Object.assign(new Error("down"), { code: "ECONNREFUSED" });
      return {
        invoke: async (channel: string, args: unknown[]) => {
          if (channel === "settings:read") return { other: 1, ...daemon };
          state.saved = args[0] as Record<string, unknown>;
          return { ok: true };
        },
        close() {},
      };
    },
    readConfigText: () => state.text,
    writeConfig: (next: string) => {
      state.text = next;
    },
    parseDocument: (t: string) => yaml.parseDocument(t),
    validate: () => {},
    isDirectory: (p: string) => !p.endsWith("missing"),
  };
  return { state, deps };
}

describe("projects through the daemon", () => {
  it("saves every other setting back as it was", async () => {
    const { state, deps } = fake(undefined, { projects: { a: "/root/projects/a" } });
    expect(await editProject("b", "/root/projects/b", deps)).toEqual({
      changed: true,
      through: "daemon",
    });
    expect(state.saved).toEqual({
      other: 1,
      projects: { a: "/root/projects/a", b: "/root/projects/b" },
    });
    await editProject("a", undefined, deps);
    expect(state.saved).toMatchObject({ projects: {} });
  });

  it("never repoints an existing name, and repeats harmlessly", async () => {
    const { state, deps } = fake(undefined, { projects: { a: "/root/a" } });
    await expect(editProject("a", "/root/b", deps)).rejects.toMatchObject({ code: "exists" });
    expect(await editProject("a", "/root/a", deps)).toMatchObject({ changed: false });
    expect(await editProject("z", undefined, deps)).toMatchObject({ changed: false });
    expect(state.saved).toBeUndefined();
  });

  it("does not edit the file under a daemon that refused", async () => {
    const { state, deps } = fake("projects: {}\n", new Error("different build"));
    await expect(editProject("a", "/root/a", deps)).rejects.toThrow("different build");
    expect(state.text).toBe("projects: {}\n");
  });
});

describe("projects in the file", () => {
  const file = "# mine\nagents: {}\naccess:\n  a: full\nprojects:\n  a: /root/a # keep\n";

  it("keeps comments and other keys", async () => {
    const { state, deps } = fake(file);
    await editProject("b", "/root/b", deps);
    expect(state.text).toContain("# mine");
    expect(state.text).toContain("a: /root/a # keep");
    expect(yaml.parse(state.text).projects).toEqual({ a: "/root/a", b: "/root/b" });
    await editProject("a", undefined, deps);
    const parsed = yaml.parse(state.text);
    expect(parsed.projects).toEqual({ b: "/root/b" });
    expect(parsed.access).toEqual({});
  });

  it.each(["agents: {}\n", "agents: {}\nprojects:\n"])("adds to %j", async (text) => {
    const { state, deps } = fake(text);
    await editProject("a", "/root/a", deps);
    expect(yaml.parse(state.text).projects).toEqual({ a: "/root/a" });
  });

  it.each([
    ["a", "/projects/a", "invalid-path"],
    ["a", "/root/../etc", "invalid-path"],
    ["a", "relative", "invalid-path"],
    ["a", "/root/missing", "invalid-path"],
    ["__proto__", "/root/a", "invalid-name"],
  ])("refuses %s at %s", async (name, path, code) => {
    await expect(editProject(name, path, fake(file).deps)).rejects.toMatchObject({ code });
  });
});
