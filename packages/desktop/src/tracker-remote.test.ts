import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TrackerService } from "@jarvis/platform/tracker";
import { afterEach, describe, expect, it, vi } from "vitest";
import { remoteRequestHandler } from "./remote-access.js";
import type { TrackerHandlers } from "./tracker-ipc.js";
import {
  exportDefinitions,
  importDefinitions,
  REFUSAL_CONFIRM,
  REFUSAL_PLAN,
  REFUSAL_TOKEN,
  remoteTrackerCalls,
} from "./tracker-remote.js";

const ok = <T>(value: T) => Promise.resolve({ ok: true as const, value });

function handlers(kind: string) {
  return {
    planAction: vi.fn(() => ok({})),
    getPlan: vi.fn(() => ok({ kind })),
    confirmPlan: vi.fn(() => ok({})),
    addAccountProfile: vi.fn(() => ok({})),
  };
}

describe("a phone's tracker calls", () => {
  it("plans and confirms a send to an environment, and nothing else", async () => {
    const send = handlers("send-to-environment");
    const calls = remoteTrackerCalls(send as unknown as TrackerHandlers);
    await calls.planAction("send-to-environment", { feature: "F-0001" });
    await calls.confirmPlan("p1");
    expect(send.planAction).toHaveBeenCalledOnce();
    expect(send.confirmPlan).toHaveBeenCalledWith("p1");

    const remove = handlers("delete-branches");
    const refusing = remoteTrackerCalls(remove as unknown as TrackerHandlers);
    expect(await refusing.planAction("delete-branches", {})).toMatchObject({
      ok: false,
      error: { message: REFUSAL_PLAN },
    });
    expect(await refusing.confirmPlan("p2")).toMatchObject({
      ok: false,
      error: { message: REFUSAL_CONFIRM },
    });
    expect(remove.planAction).not.toHaveBeenCalled();
    expect(remove.confirmPlan).not.toHaveBeenCalled();
  });

  it("never carries a token into a profile", async () => {
    const tracker = handlers("x");
    const calls = remoteTrackerCalls(tracker as unknown as TrackerHandlers);
    expect(await calls.addAccountProfile({ tokenSource: "keychain" })).toMatchObject({
      ok: false,
      error: { message: REFUSAL_TOKEN },
    });
    expect(tracker.addAccountProfile).not.toHaveBeenCalled();
    await calls.addAccountProfile({ tokenSource: "gh" });
    expect(tracker.addAccountProfile).toHaveBeenCalledOnce();
  });
});

describe("the bridge of each core", () => {
  const table = { "todos:createList": async () => "made", "access:set": async () => "set" };
  const device = { id: "d", name: "phone" } as never;
  const call = (isPhone: boolean, channel: string) =>
    remoteRequestHandler(
      () => table as never,
      () => ({}),
      isPhone,
    )(channel, [], device);

  it("refuses a window's action on a laptop and runs it on this phone", async () => {
    expect(await call(false, "todos:createList")).toEqual({ kind: "forbidden" });
    expect(await call(true, "todos:createList")).toEqual({ kind: "value", value: "made" });
    expect(await call(true, "access:set")).toEqual({ kind: "forbidden" });
  });
});

describe("copying workspace definitions", () => {
  const roots: string[] = [];
  const services: TrackerService[] = [];
  const open = async () => {
    const root = await mkdtemp(join(tmpdir(), "jarvis-tracker-copy-"));
    roots.push(root);
    const service = await TrackerService.open({
      platform: process.platform,
      dataDirectory: root,
    });
    services.push(service);
    return service;
  };
  afterEach(async () => {
    for (const service of services.splice(0)) service.close();
    for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
  });

  it("takes only projects a phone may copy, carries no token and adds once", async () => {
    const laptop = await open();
    const profile = await laptop.addAccountProfile({
      label: "work",
      githubLogin: "example",
      tokenSource: "keychain",
      sshHost: "github-work",
      commitName: "A",
      commitEmail: "a@example.com",
      myIdentities: [],
    });
    const workspace = await laptop.createWorkspace("Shop");
    for (const name of ["open", "private"]) {
      await laptop.addRepository({
        owner: "example",
        name,
        label: name,
        accountProfileId: profile.id,
        workspaceId: workspace.id,
      });
    }
    const definitions = await exportDefinitions({
      service: laptop,
      config: () => ({
        projects: { a: "/a", b: "/b" },
        access: { a: { phone: "read" } },
      }),
      originOf: async (path) => `git@github.com:example/${path === "/a" ? "open" : "private"}.git`,
    });
    expect(definitions.keptBack).toBe(1);
    expect(definitions.workspaces[0]?.repositories.map((r) => r.name)).toEqual(["open"]);
    expect(JSON.stringify(definitions)).not.toMatch(/token|keychain|github-work/);

    const phone = await open();
    const first = await importDefinitions(phone, definitions);
    expect(first).toEqual({ workspaces: 1, repositories: 1, problems: [] });
    expect(await phone.listAccountProfiles()).toMatchObject([
      { label: "work", tokenSource: "gh", sshHost: "github.com" },
    ]);
    expect(await importDefinitions(phone, definitions)).toEqual({
      workspaces: 0,
      repositories: 0,
      problems: [],
    });
    await expect(importDefinitions(phone, { version: 2 })).rejects.toThrow();
  });

  it("does not put repositories under another account with the same label", async () => {
    const phone = await open();
    const profile = { label: "work", commitName: "A", commitEmail: "a@example.com" };
    await phone.addAccountProfile({
      ...profile,
      githubLogin: "old-login",
      tokenSource: "gh",
      sshHost: "github.com",
      myIdentities: [],
    });
    const summary = await importDefinitions(phone, {
      version: 1,
      profiles: [{ ...profile, label: "Work", githubLogin: "new-login", myIdentities: [] }],
      workspaces: [
        {
          name: "Shop",
          environments: [{ name: "Live" }],
          repositories: [
            { owner: "example", name: "api", label: "api", profile: "Work", environments: [] },
          ],
        },
      ],
      keptBack: 0,
    });
    expect(summary.repositories).toBe(0);
    expect(summary.problems).toEqual([expect.stringMatching(/^Work: .*old-login.*new-login/)]);
    expect(await phone.listRepositories()).toEqual([]);
  });
});
