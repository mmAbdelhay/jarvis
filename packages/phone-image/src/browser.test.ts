import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { holders, main, parseArgs } from "./browser.mjs";

let home: string;
let server: Server | undefined;
let client: Socket | undefined;
let asked: string;
let said: string[];

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "jb-")));
  mkdirSync(join(home, ".jarvis-phone/browser"), { recursive: true });
  asked = "";
  said = [];
});
afterEach(() => {
  client?.destroy();
  server?.close();
  server = undefined;
  rmSync(home, { recursive: true, force: true });
});

function jarvis(answer: object): Promise<void> {
  server = createServer((socket) => {
    client = socket;
    socket.on("data", (d) => {
      asked += d;
      socket.write(`${JSON.stringify(answer)}\n`);
    });
  });
  return new Promise((resolve) => {
    server?.listen(join(home, ".jarvis-phone/browser/control.sock"), resolve);
  });
}

const run = (argv: string[]) =>
  main(argv, {
    env: { HOME: home, PATH: process.env["PATH"] },
    cwd: home,
    print: (line: string) => said.push(line),
  });

describe("jarvis-browser", () => {
  it("reads its arguments", () => {
    expect(parseArgs(["run", "a.js", "-x"])).toEqual({ script: "a.js", args: ["-x"] });
    expect(parseArgs(["run", "--project", "p", "a.js"])).toMatchObject({ project: "p" });
    for (const argv of [[], ["run"], ["run", "--project"], ["list"], ["run", "--eval"]]) {
      expect(parseArgs(argv)).toBeUndefined();
    }
  });

  it("runs the script with the lent profile and passes its exit code on", async () => {
    await jarvis({ ok: true, profile: join(home, "p"), options: { headless: true } });
    writeFileSync(
      join(home, "s.js"),
      `require("fs").writeFileSync("out", process.env.JARVIS_BROWSER_PROFILE + "\\n" + process.env.JARVIS_BROWSER_OPTIONS); process.exit(3);`,
    );
    expect(await run(["run", "s.js"])).toBe(3);
    expect(JSON.parse(asked)).toEqual({ op: "acquire", cwd: home });
    const { readFileSync } = await import("node:fs");
    expect(readFileSync(join(home, "out"), "utf8")).toBe(`${join(home, "p")}\n{"headless":true}`);
  });

  it("ends the script when Jarvis goes away", async () => {
    await jarvis({ ok: true, profile: join(home, "p"), options: {} });
    writeFileSync(join(home, "s.js"), "setInterval(() => {}, 1000);");
    const ran = run(["run", "s.js"]);
    setTimeout(() => client?.destroy(), 300);
    expect(await ran).toBe(1);
  });

  it("says why it was refused, and runs nothing", async () => {
    await jarvis({ ok: false, reason: "in-use" });
    expect(await run(["run", "s.js"])).toBe(1);
    expect(said.join()).toContain("Another jarvis-browser script");
  });

  it("says when Jarvis is not running", async () => {
    expect(await run(["run", "s.js"])).toBe(1);
    expect(said.join()).toContain("not running");
  });

  it("finds what still holds a profile", () => {
    const proc = join(home, "proc");
    mkdirSync(join(proc, "12"), { recursive: true });
    mkdirSync(join(proc, "13"));
    writeFileSync(join(proc, "12/cmdline"), "chromium\0--user-data-dir=/p/a\0");
    writeFileSync(join(proc, "13/cmdline"), "node\0");
    expect(holders("/p/a", proc)).toEqual([12]);
  });
});
