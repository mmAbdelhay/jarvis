import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAppleSupport } from "./support.js";

const DEVICE = { productType: "iPad8,9", os: "27.2.1", build: "24B156" };
const FOLDER = "Library/Developer/Xcode/iOS DeviceSupport/iPad8,9 27.2.1 (24B156)";
const { signal } = new AbortController();

let home: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "apple-support-"));
});
afterEach(() => rm(home, { recursive: true, force: true }));

function setup(code = 0) {
  const calls: string[][] = [];
  let finish = () => {};
  const support = createAppleSupport({
    home,
    run: (file, args) => {
      calls.push([file, ...args]);
      return new Promise((done) => {
        finish = () => done({ code, out: "" });
      });
    },
  });
  return { support, calls, finish: () => finish() };
}

describe("Xcode's copy of a device's iOS", () => {
  it("is used when Xcode has all of it, and only for the same iOS", async () => {
    const { support } = setup();
    expect(await support.ready(DEVICE)).toBe(false);
    await mkdir(join(home, FOLDER, ".tmp"), { recursive: true });
    await writeFile(join(home, FOLDER, "arm64e"), "");
    expect(await support.ready(DEVICE)).toBe(false);
    await rm(join(home, FOLDER, ".tmp"), { recursive: true });
    expect(await support.ready(DEVICE)).toBe(true);
    expect(await support.ready({ ...DEVICE, build: "24C64" })).toBe(false);
  });

  it("is asked for once, and says while it is on its way", async () => {
    const { support, calls, finish } = setup();
    const both = [support.prepare(DEVICE, signal), support.prepare(DEVICE, signal)];
    expect(support.preparing(DEVICE)).toBe(true);
    expect(await support.ready(DEVICE)).toBe(false);
    finish();
    expect(await Promise.all(both)).toEqual([true, true]);
    expect(calls).toEqual([
      [
        "/usr/bin/xcrun",
        "xcodebuild",
        "-prepareDeviceSupport",
        "-platform",
        "iOS",
        "-osVersion",
        "27.2.1",
        "-modelCode",
        "iPad8,9",
      ],
    ]);
    expect(support.preparing(DEVICE)).toBe(false);
    // Whatever Xcode calls the folder.
    expect(await support.ready(DEVICE)).toBe(true);
  });

  it("lets the debugger try once without it when Xcode cannot get it", async () => {
    const { support, finish } = setup(70);
    const work = support.prepare(DEVICE, signal);
    finish();
    expect(await work).toBe(false);
    expect(await support.ready(DEVICE)).toBe(true);
    expect(await support.ready(DEVICE)).toBe(false);
  });

  it("asks for nothing when the device does not say what it runs", async () => {
    expect(await setup().support.ready({ ...DEVICE, os: "" })).toBe(true);
  });
});
