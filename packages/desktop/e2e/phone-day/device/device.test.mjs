// The device driver's own logic, against saved screen dumps: `node --test` on this file.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { inputText } from "./adb.mjs";
import { createDriver, report } from "./driver.mjs";
import { insideRepo, parseArgs } from "./run.mjs";
import { home as goHome } from "./scenes.mjs";
import { programResults } from "./smoke.mjs";
import { center, find, labelOf, parse, screenFlags } from "./ui.mjs";

const home = readFileSync(new URL("./fixtures/home.xml", import.meta.url), "utf8");
// 420 dpi: 44 dp is 115.5 px.
const screen = { width: 1080, height: 2340, density: 420 };

test("labels come from the description, else the words inside", () => {
  const nodes = parse(home);
  assert.equal(labelOf(find(nodes, "People")), "People");
  assert.deepEqual(center(find(nodes, "Home")), [108, 2180]);
  assert.equal(find(nodes, /branch name & project/).cls, "android.widget.TextView");
  assert.equal(find(nodes, "Nowhere"), undefined);
});

test("flags what a thumb or a screen reader would trip on", () => {
  const flags = screenFlags(parse(home), screen).map((f) => f.kind);
  assert.deepEqual(flags.sort(), [
    "missing-label",
    "small-target",
    "small-target",
    "spinner-without-words",
    "text-maybe-cut",
  ]);
});

function fake(dumps) {
  let at = 0;
  let clock = 0;
  const pressed = [];
  const device = {
    screen: () => screen,
    dump: async () => {
      clock += 1000;
      return dumps[Math.min(at, dumps.length - 1)];
    },
    tap: async (x, y) => pressed.push([x, y]),
    scroll: async () => {
      at += 1;
    },
    type: async () => {},
    key: async () => {},
    screenshot: async (name) => `/out/${name}.png`,
    sleep: async (ms) => {
      clock += ms;
      at += 1;
    },
  };
  return { device, pressed, now: () => clock };
}

const empty = '<hierarchy><node bounds="[0,0][1080,2340]" /></hierarchy>';
const scrolling = '<hierarchy><node scrollable="true" bounds="[0,0][1080,2340]" /></hierarchy>';

test("a scene counts taps and long waits", async () => {
  const { device, pressed, now } = fake([empty, empty, empty, home]);
  const driver = createDriver(device, { now });
  const result = await driver.scene("x", async () => driver.tap("Home"));
  assert.equal(result.ok, true);
  assert.equal(result.taps, 1);
  assert.deepEqual(pressed, [[108, 2180]]);
  assert.equal(result.waits.length, 1);
  assert.equal(result.screenshot, "/out/x.png");
});

test("a main action two scrolls away is flagged, and a missing one fails the scene", async () => {
  const { device, now } = fake([scrolling, scrolling, home]);
  const driver = createDriver(device, { now });
  const far = await driver.scene("far", async () => driver.tap("Home", { main: true }));
  assert.ok(far.flags.some((f) => f.kind === "far-main-action"));
  const gone = await driver.scene("gone", async () => driver.tap("Nowhere", { timeout: 1000 }));
  assert.equal(gone.ok, false);
  assert.match(report([far, gone], "dev.example.app"), /\| gone \| failed \|/);
});

test("a screen the phone could not read is asked for again, and is not the app's wait", async () => {
  const { device, now } = fake(["", "", "", home]);
  const dump = device.dump;
  let reads = 0;
  device.dump = async () => {
    const text = await dump();
    reads += 1;
    return text;
  };
  const d = createDriver(device, { now, timeoutMs: 1000 });
  const result = await d.scene("read", () => d.tap("People"));
  assert.equal(result.ok, true);
  assert.equal(reads, 4);
});

test("home starts at its top, whatever was searched there before", async () => {
  const { device, now } = fake([home]);
  const scrolled = [];
  device.scroll = async (way = "down") => scrolled.push(way);
  device.openApp = async () => {};
  const d = createDriver(device, { now });
  await d.scene("home", () => goHome(d));
  assert.deepEqual(scrolled, ["up", "up", "up"]);
});

test("the phone and the app must be named, and nothing is written into the repository", () => {
  assert.throws(() => parseArgs([]));
  assert.throws(() => parseArgs(["SERIAL"]));
  assert.throws(() => parseArgs(["SERIAL", "not an app"]));
  assert.deepEqual(parseArgs(["SERIAL", "dev.example.app", "--contact", "sam", "01"]), {
    scenes: ["01"],
    contact: "sam",
    serial: "SERIAL",
    app: "dev.example.app",
  });
  assert.equal(insideRepo("packages/desktop"), true);
  assert.equal(insideRepo("/tmp/out"), false);
  assert.equal(inputText("it's a b"), "'it'\\''s%sa%sb'");
});

test("the smoke test fails on a failed program and on silence, not on a missing pack", () => {
  assert.equal(programResults("PASS git (1s): x\nSKIP go: not on this phone\n").ok, true);
  assert.equal(programResults("PASS git (1s): x\nFAIL php exit=1: y\n").ok, false);
  assert.equal(programResults("").ok, false);
});
