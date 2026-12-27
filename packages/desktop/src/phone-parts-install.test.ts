import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createPartsInstaller } from "./phone-parts-install.js";
import { PARTS_TARGET } from "./phone-setup-paths.js";

let home: string;
let finished: number[];
let ran: string[];
let failing: string | undefined;
let clock: number;
/** Holds the package of this name until it is let go. */
let hold: { name: string; until: Promise<void> } | undefined;
const send = (list: unknown) => {
  mkdirSync(dirname(join(home, PARTS_TARGET)), { recursive: true });
  writeFileSync(join(home, PARTS_TARGET), JSON.stringify(list));
};
const installer = () =>
  createPartsInstaller({
    home,
    recordPath: join(home, "image/own-parts.json"),
    env: () => ({}),
    now: () => clock,
    finished: (count) => finished.push(count),
    run: async (command, args) => {
      ran.push([command, ...args].join(" "));
      if (hold !== undefined && args.includes(hold.name)) await hold.until;
      const failed = failing !== undefined && args.includes(failing);
      return { code: failed ? 1 : 0, stdout: "", stderr: "" };
    },
  });
const LIST = {
  packs: ["php", "nonsense"],
  own: [
    { from: "apt", name: "jq" },
    { from: "pypi", name: "openpyxl" },
    { from: "apt", name: "--option" },
    { from: "npm", name: "https://x.example/a.tgz" },
  ],
};

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "own-"));
  ran = [];
  finished = [];
  failing = undefined;
  hold = undefined;
  clock = 1_000;
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

it("installs nothing before a yes to exactly this list", async () => {
  send(LIST);
  const parts = installer();
  await parts.start();
  expect(ran).toEqual([]);
  const { key, list } = await parts.state();
  expect(list).toEqual({ packs: ["php"], own: LIST.own.slice(0, 2) });

  send({ ...LIST, own: [{ from: "apt", name: "tree" }] });
  expect(await parts.accept(key)).toBe(false);
  await parts.start();
  expect(ran).toEqual([]);
});

it("installs by plain name, once, and again in a new image", async () => {
  send(LIST);
  const parts = installer();
  expect(await parts.accept((await parts.state()).key)).toBe(true);
  await parts.start();
  expect(ran).toEqual([
    "dpkg --configure -a",
    "apt-get update",
    "apt-get install -y --no-install-recommends -- jq",
    "uv pip install --system --break-system-packages --link-mode=copy -- openpyxl",
  ]);
  expect((await parts.state()).own.map((entry) => entry.state)).toEqual(["installed", "installed"]);

  await parts.start();
  expect(ran).toHaveLength(4);
  rmSync(join(home, "image"), { recursive: true });
  await installer().start();
  expect(ran).toHaveLength(8);
  // Once per round that did something, not for the one with nothing to do.
  expect(finished).toEqual([0, 0]);
});

it("goes on after a failure, and tries that one again later or when asked", async () => {
  send(LIST);
  failing = "jq";
  const parts = installer();
  const { key } = await parts.state();
  await parts.accept(key);
  await parts.start();
  expect((await parts.state()).own.map((entry) => entry.state)).toEqual(["failed", "installed"]);
  const tries = () => ran.filter((line) => line.endsWith(" jq")).length;
  await parts.start();
  expect(tries()).toBe(1);
  clock += 31 * 60_000;
  await parts.start();
  expect(tries()).toBe(2);
  failing = undefined;
  await parts.accept(key);
  await parts.start();
  expect((await parts.state()).own[0]?.state).toBe("installed");
});

it("tries what was cut short again at the next start, without waiting", async () => {
  send(LIST);
  failing = "jq";
  const parts = installer();
  await parts.accept((await parts.state()).key);
  await parts.start();
  failing = undefined;
  clock += 5_000;
  await installer().start();
  expect((await parts.state()).own.map((entry) => entry.state)).toEqual(["installed", "installed"]);
});

it("installs a list accepted while another was going in, and ends when one of it fails", async () => {
  send(LIST);
  let release = () => {};
  const until = new Promise<void>((resolve) => {
    release = resolve;
  });
  hold = { name: "jq", until };
  failing = "tree";
  const parts = installer();
  await parts.accept((await parts.state()).key);
  await vi.waitFor(() => expect(ran.at(-1)).toContain(" jq"));
  send({ ...LIST, own: [...LIST.own, { from: "apt", name: "tree" }] });
  expect(await parts.accept((await parts.state()).key)).toBe(true);
  const running = parts.start();
  release();
  await running;
  expect((await parts.state()).own.map((entry) => entry.state)).toEqual([
    "installed",
    "installed",
    "failed",
  ]);
  expect(ran.filter((line) => line.endsWith(" tree"))).toHaveLength(1);
});
