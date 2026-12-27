import { describe, expect, it } from "vitest";
import { redirectSystemPath } from "./native-intent";
import { parseDevInstall, takeDevInstall } from "./this-phone-dev";

const sha256 = "a".repeat(64);
const file = "/sdcard/Android/data/dev.jarvis.mobile.ao/files/image.tar.gz";
const link = (path: string) =>
  `jarvis-ao://this-phone-install?path=${encodeURIComponent(path)}&sha256=${sha256}&version=1.0`;

describe("the test build's install link", () => {
  it("reads a file path, its hash and its version", () => {
    expect(parseDevInstall(link(file))).toEqual({
      image: { source: file, sha256, version: "1.0" },
    });
    expect(parseDevInstall(`${link(file)}&unpackedBytes=5`)?.image.unpackedBytes).toBe(5);
  });

  it("names a pack, and only one there is", () => {
    expect(parseDevInstall(`${link(file)}&pack=go`)?.pack).toBe("go");
    expect(parseDevInstall(`${link(file)}&pack=rust`)).toBeUndefined();
  });

  it("takes files from the test app's own external folder and nowhere else", () => {
    const other = file.replace("/sdcard", "/storage/emulated/0");
    expect(parseDevInstall(link(other))).toBeDefined();
    for (const path of [
      "/sdcard/Download/image.tar.gz",
      "/data/local/tmp/image.tar.gz",
      "/sdcard/Android/data/dev.jarvis.mobile.ao/files/../../../x",
      "/sdcard/Android/data/dev.jarvis.mobile.aoX/files/image.tar.gz",
      "https://example.test/image.tar.gz",
      "image.tar.gz",
    ]) {
      expect(parseDevInstall(link(path)), path).toBeUndefined();
    }
  });

  it("refuses anything incomplete", () => {
    expect(parseDevInstall("jarvis-ao://this-phone-install?path=%2Fa")).toBeUndefined();
    expect(parseDevInstall("jarvis-ao://pair?x=1")).toBeUndefined();
  });

  it("is taken only by the test build", () => {
    expect(redirectSystemPath(link(file))).toBe("/");
    expect(takeDevInstall()).toBeUndefined();
    expect(redirectSystemPath(link(file), true)).toBe("/this-phone");
    expect(takeDevInstall()?.image.version).toBe("1.0");
    expect(takeDevInstall()).toBeUndefined();
  });
});
