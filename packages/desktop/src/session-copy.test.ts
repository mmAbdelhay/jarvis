// sessionCopy:* — a finished conversation from one project path to another and
// back, between two cores with their own Claude config folders.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentConfig } from "@jarvis/core";
import type { CopyResult, PhoneAccessLevel, SessionCopyReceived } from "@jarvis/wire";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JarvisConfig } from "./config.js";
import { createPhoneAgent } from "./copy-agents.js";
import { createTransfers } from "./copy-transfers.js";
import type { Origin } from "./dispatch.js";
import { resumeCommandFor } from "./ipc.js";
import { claudeProjectFolder, createSessionCopy, type SessionCopy } from "./session-copy.js";

const PHONE: Origin = { kind: "remote", deviceId: "abcd1234", deviceName: "A52" };
const APP: Origin = { kind: "remote", deviceId: "app00000", deviceName: "App" };
const ID = "0b9f7c52-1111-4222-8333-944455556666";

let tmp: string;
beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "jarvis-session-test-")));
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

function ok<T>(result: CopyResult<T>): T {
  if (!result.ok) throw new Error(`${result.reason}: ${result.detail ?? ""}`);
  return result;
}
const reason = (result: CopyResult<unknown>) => (result.ok ? "ok" : result.reason);

type Side = {
  copy: SessionCopy;
  project: string;
  configDir: string;
  live: Set<string>;
  imported: ReturnType<typeof vi.fn>;
  setAccess(level: PhoneAccessLevel): void;
  transcript(id?: string): string;
};

function side(name: string, isPhone: boolean, agentIds: string[]): Side {
  const project = join(tmp, name, "my.app");
  mkdirSync(project, { recursive: true });
  const configDir = join(tmp, name, "claude-work");
  const agents = agentIds.map((id) => ({
    id,
    command: "claude",
    vendor: "anthropic",
    configDir: id === agentIds[0] ? configDir : join(tmp, name, id),
  })) as unknown as AgentConfig[];
  let config = {
    projects: { app: project },
    access: { app: { phone: "edit", runner: "off" } },
  } as unknown as JarvisConfig;
  const live = new Set<string>();
  const imported = vi.fn(async () => 0);
  const copy = createSessionCopy({
    language: "en",
    isPhone,
    config: () => config,
    transfers: createTransfers({ dir: join(tmp, `${name}-tmp`) }),
    agents: () => agents,
    home: join(tmp, name),
    running: async () => live,
    imported,
  });
  return {
    copy,
    project,
    configDir,
    live,
    imported,
    setAccess(level) {
      config = { ...config, access: { app: { phone: level, runner: "off" } } };
    },
    transcript: (id = ID) =>
      join(configDir, "projects", claudeProjectFolder(project), `${id}.jsonl`),
  };
}

const record = (cwd: string, text: string, id = ID) =>
  `${JSON.stringify({ type: "user", sessionId: id, cwd, timestamp: "2026-12-25T00:00:00Z", message: { role: "user", content: text } })}\n`;

function say(at: Side, text: string) {
  const path = at.transcript();
  mkdirSync(join(path, ".."), { recursive: true });
  const before = existsSync(path) ? readFileSync(path, "utf8") : "";
  writeFileSync(path, before + record(at.project, text));
}

async function move(
  from: Side,
  fromOrigin: Origin,
  to: Side,
  toOrigin: Origin,
  targetAgentId?: string,
): Promise<SessionCopyReceived> {
  const offer = ok(await from.copy.offer(fromOrigin, "app", ID));
  const chunk = ok(await from.copy.read(fromOrigin, offer.offerId, 0));
  ok(await from.copy.close(fromOrigin, offer.offerId));
  const input = { ...offer, ...(targetAgentId === undefined ? {} : { targetAgentId }) };
  const begun = ok(await to.copy.receiveBegin(toOrigin, input));
  ok(await to.copy.receiveAppend(toOrigin, begun.receiveId, 0, chunk.data));
  return ok(await to.copy.receiveFinish(toOrigin, begun.receiveId));
}

describe("sessionCopy:*", () => {
  it("names the folder as Claude does", () => {
    expect(claudeProjectFolder("/Users/a.b/projects/my_app")).toBe("-Users-a-b-projects-my-app");
  });

  it("goes to the phone and comes back under each side's own path", async () => {
    const laptop = side("laptop", false, ["work"]);
    const phone = side("phone", true, ["work"]);
    say(laptop, "hello");
    const folder = join(laptop.transcript(), "..", ID);
    mkdirSync(join(folder, "subagents"), { recursive: true });
    writeFileSync(join(folder, "subagents/agent.jsonl"), record(laptop.project, "sub"));
    writeFileSync(join(folder, "output.txt"), "kept as it is\n");
    symlinkSync("/etc/hosts", join(folder, "link"));
    const original = readFileSync(laptop.transcript(), "utf8");

    expect(ok(await laptop.copy.list(PHONE, "app")).sessions).toMatchObject([
      { sessionId: ID, agentId: "work", summary: "hello", running: false },
    ]);
    expect(await move(laptop, PHONE, phone, APP)).toMatchObject({
      sessionId: ID,
      agentId: "work",
      result: "written",
    });
    expect(phone.imported).toHaveBeenCalled();
    expect(readFileSync(phone.transcript(), "utf8")).toBe(record(phone.project, "hello"));
    const there = join(phone.transcript(), "..", ID);
    expect(readFileSync(join(there, "subagents/agent.jsonl"), "utf8")).toBe(
      record(phone.project, "sub"),
    );
    expect(readFileSync(join(there, "output.txt"), "utf8")).toBe("kept as it is\n");
    expect(existsSync(join(there, "link"))).toBe(false);

    expect((await move(laptop, PHONE, phone, APP)).result).toBe("identical");

    say(phone, "more, on the phone");
    expect((await move(phone, APP, laptop, PHONE)).result).toBe("updated");
    expect(readFileSync(laptop.transcript(), "utf8")).toBe(
      original + record(laptop.project, "more, on the phone"),
    );
  });

  it("keeps both rather than overwrite a longer or different conversation", async () => {
    const laptop = side("laptop", false, ["work"]);
    const phone = side("phone", true, ["work"]);
    say(laptop, "hello");
    await move(laptop, PHONE, phone, APP);
    say(phone, "the phone went on");
    const ahead = readFileSync(phone.transcript(), "utf8");

    const back = await move(laptop, PHONE, phone, APP);
    expect(back.result).toBe("kept-both");
    expect(back.text).toContain("both were kept");
    expect(back.sessionId).not.toBe(ID);
    expect(readFileSync(phone.transcript(), "utf8")).toBe(ahead);
    expect(readFileSync(phone.transcript(back.sessionId), "utf8")).toBe(
      record(phone.project, "hello", back.sessionId),
    );
  });

  it("adds one copy however often the same conversation is sent", async () => {
    const laptop = side("laptop", false, ["work"]);
    const phone = side("phone", true, ["work"]);
    say(laptop, "hello");
    await move(laptop, PHONE, phone, APP);
    say(phone, "the phone went on");
    const first = await move(laptop, PHONE, phone, APP);
    const again = await move(laptop, PHONE, phone, APP);
    expect(again).toMatchObject({ sessionId: first.sessionId, result: "identical" });
    // Going on in that copy does not bring another, or undo it.
    const path = phone.transcript(first.sessionId);
    const longer = readFileSync(path, "utf8") + record(phone.project, "more", first.sessionId);
    writeFileSync(path, longer);
    expect((await move(laptop, PHONE, phone, APP)).result).toBe("identical");
    expect(readFileSync(path, "utf8")).toBe(longer);
    expect(readdirSync(join(path, ".."))).toHaveLength(2);
  });

  it("answers a repeated finish with the first one's result", async () => {
    const laptop = side("laptop", false, ["work"]);
    const phone = side("phone", true, ["work"]);
    say(laptop, "hello");
    const offer = ok(await laptop.copy.offer(PHONE, "app", ID));
    const part = ok(await laptop.copy.read(PHONE, offer.offerId, 0));
    const { receiveId } = ok(await phone.copy.receiveBegin(APP, offer));
    ok(await phone.copy.receiveAppend(APP, receiveId, 0, part.data));
    const first = phone.copy.receiveFinish(APP, receiveId);
    const during = phone.copy.receiveFinish(APP, receiveId);
    expect(ok(await first).result).toBe("written");
    expect(await during).toEqual(await first);
    expect(await phone.copy.receiveFinish(APP, receiveId)).toEqual(await first);
  });

  it("refuses a conversation that is running, on either side", async () => {
    const laptop = side("laptop", false, ["work"]);
    const phone = side("phone", true, ["work"]);
    say(laptop, "hello");
    laptop.live.add(ID);
    expect(reason(await laptop.copy.offer(PHONE, "app", ID))).toBe("running");

    // Claude's own pid file says so too, before any scan has.
    laptop.live.clear();
    mkdirSync(join(laptop.configDir, "sessions"), { recursive: true });
    const pidFile = join(laptop.configDir, "sessions", `${process.pid}.json`);
    writeFileSync(pidFile, JSON.stringify({ pid: process.pid, sessionId: ID }));
    expect(reason(await laptop.copy.offer(PHONE, "app", ID))).toBe("running");
    rmSync(pidFile);
    const gone = spawnSync(process.execPath, ["-e", ""]).pid as number;
    writeFileSync(
      join(laptop.configDir, "sessions", `${gone}.json`),
      JSON.stringify({ pid: gone, sessionId: ID }),
    );
    const offer = ok(await laptop.copy.offer(PHONE, "app", ID));

    phone.live.add(ID);
    expect(reason(await phone.copy.receiveBegin(APP, offer))).toBe("running");
  });

  it("maps the account by agent id, else by the caller's choice", async () => {
    const laptop = side("laptop", false, ["work"]);
    const phone = side("phone", true, ["personal", "other"]);
    say(laptop, "hello");
    const offer = ok(await laptop.copy.offer(PHONE, "app", ID));
    expect(await phone.copy.receiveBegin(APP, offer)).toMatchObject({
      ok: false,
      reason: "choose-agent",
      agents: ["personal", "other"],
    });
    expect((await move(laptop, PHONE, phone, APP, "personal")).agentId).toBe("personal");
    expect(existsSync(phone.transcript())).toBe(true);
  });

  it("only lists conversations held inside the project", async () => {
    const laptop = side("laptop", false, ["work"]);
    say(laptop, "hello");
    const sibling = `${laptop.project}-web`;
    const dir = join(laptop.configDir, "projects", claudeProjectFolder(sibling));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "other.jsonl"), record(sibling, "elsewhere", "other"));
    expect(ok(await laptop.copy.list(PHONE, "app")).sessions.map((s) => s.sessionId)).toEqual([ID]);
    expect(reason(await laptop.copy.offer(PHONE, "app", "other"))).toBe("not-found");
    expect(reason(await laptop.copy.offer(PHONE, "app", "../x"))).toBe("invalid");
  });

  it("follows the project's access level", async () => {
    const laptop = side("laptop", false, ["work"]);
    say(laptop, "hello");
    const offer = ok(await laptop.copy.offer(PHONE, "app", ID));
    laptop.setAccess("read");
    expect(reason(await laptop.copy.list(PHONE, "app"))).toBe("ok");
    expect(reason(await laptop.copy.receiveBegin(PHONE, offer))).toBe("no-access");
    laptop.setAccess("live");
    expect(reason(await laptop.copy.list(PHONE, "app"))).toBe("no-access");
    expect(reason(await laptop.copy.offer(PHONE, "app", ID))).toBe("no-access");
  });

  it("refuses a packed file that would write outside the conversation", async () => {
    const phone = side("phone", true, ["work"]);
    const packed = Buffer.from(
      `${JSON.stringify({ root: "/x", files: [{ path: `${ID}/../../evil`, size: 1 }] })}\nx`,
    );
    const begun = ok(
      await phone.copy.receiveBegin(APP, {
        project: "app",
        sessionId: ID,
        agentId: "work",
        size: packed.length,
        sha256: createHash("sha256").update(packed).digest("hex"),
      }),
    );
    ok(await phone.copy.receiveAppend(APP, begun.receiveId, 0, packed.toString("base64")));
    expect(reason(await phone.copy.receiveFinish(APP, begun.receiveId))).toBe("invalid");
    expect(existsSync(phone.configDir) ? readdirSync(phone.configDir) : []).toEqual([]);
  });
});

describe("a copied project's account", () => {
  it("receives the transcript in its own folder, where the resume command reads", async () => {
    const laptop = side("laptop", false, ["work"]);
    say(laptop, "hello");
    const home = join(tmp, "phone-home");
    const made = await createPhoneAgent("work", home);
    const project = join(tmp, "phone", "my.app");
    mkdirSync(project, { recursive: true });
    const copy = createSessionCopy({
      language: "en",
      isPhone: true,
      config: () => ({ projects: { app: project }, access: {} }) as unknown as JarvisConfig,
      transfers: createTransfers({ dir: join(tmp, "phone-tmp") }),
      agents: () => [{ id: "work", ...made }],
      home,
      running: async () => new Set(),
      imported: async () => 0,
    });
    const offer = ok(await laptop.copy.offer(PHONE, "app", ID));
    const data = ok(await laptop.copy.read(PHONE, offer.offerId, 0)).data;
    const begun = ok(await copy.receiveBegin(APP, offer));
    ok(await copy.receiveAppend(APP, begun.receiveId, 0, data));
    expect(ok(await copy.receiveFinish(APP, begun.receiveId)).agentId).toBe("work");

    // A stand-in claude that opens the transcript the way --resume looks for it.
    writeFileSync(
      join(tmp, "claude"),
      `#!/bin/sh\ncat "$CLAUDE_CONFIG_DIR/projects/${claudeProjectFolder(project)}/$2.jsonl"\n`,
    );
    chmodSync(join(tmp, "claude"), 0o755);
    const command = resumeCommandFor(made.command, ID, "posix") as string;
    // Only on a phone, so never on Windows.
    if (process.platform !== "win32") {
      const out = execFileSync("sh", ["-c", command], {
        env: { PATH: `${tmp}:/usr/bin:/bin` },
        encoding: "utf8",
      });
      expect(out).toBe(record(project, "hello"));
    }
  });
});
