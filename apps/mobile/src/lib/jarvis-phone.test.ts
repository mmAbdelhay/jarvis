import { envBlock } from "./jarvis-phone";
import { describe, expect, it } from "vitest";
import {
  PHONE_PORT,
  packManifestAddress,
  parseManifest,
  parsePackManifest,
  parsePair,
  parseServices,
  parseSetup,
  parseUsage,
  pairCommand,
  serviceCommand,
  setupCommand,
} from "./jarvis-phone";

const out = (output: string, exitCode = 0) => ({
  exitCode,
  output,
  truncated: false,
  timedOut: false,
});

describe("commands", () => {
  it("hands the password over in the environment, never as an argument", () => {
    expect(setupCommand("abc-_123")).toBe("JARVIS_PHONE_PASSWORD='abc-_123' jarvis-phone setup");
  });

  it("refuses a password or a name that could break out of the quotes", () => {
    expect(() => setupCommand("a'b")).toThrow();
    expect(() => pairCommand("x'; rm -rf /")).toThrow();
    expect(() => serviceCommand("start", "a b")).toThrow();
  });

  it("uses the phone's own port, not the laptop's", () => {
    expect(PHONE_PORT).toBe(7727);
  });
});

describe("answers", () => {
  it("reads the last JSON line, whatever was printed above it", () => {
    const answer = parseSetup(
      out('warning: x\n{"ok":true,"password":"set","remote":{"port":7727}}\n'),
    );
    expect(answer).toEqual({ ok: true, password: "set" });
  });

  it("carries the code and message of a failure", () => {
    expect(
      parsePair(out('{"ok":false,"error":"not-running","message":"Jarvis is not running"}', 1)),
    ).toEqual({ ok: false, code: "not-running", message: "Jarvis is not running" });
  });

  it("never quotes output it could not read, which may hold a secret", () => {
    const answer = parsePair(out("jarvis://pair?s=SECRET garbage", 1));
    expect(answer).toEqual({ ok: false, code: "unreadable", message: "exit 1" });
  });

  it("strips a pairing link out of a failure message", () => {
    const answer = parsePair(
      out('{"ok":false,"error":"failed","message":"bad jarvis://pair?s=SECRET here"}', 1),
    );
    expect(JSON.stringify(answer)).not.toContain("SECRET");
  });

  it("says a command that timed out did", () => {
    expect(parseSetup({ ...out(""), exitCode: -1, timedOut: true })).toMatchObject({
      ok: false,
      code: "timeout",
    });
  });

  it("returns the pairing link", () => {
    expect(parsePair(out('{"ok":true,"link":"jarvis://pair?x=1","expiresAt":5}'))).toEqual({
      ok: true,
      link: "jarvis://pair?x=1",
    });
  });

  it("parses services field by field and drops what is not one", () => {
    const answer = parseServices(
      out(
        '{"ok":true,"services":[{"name":"mysql","running":true,"port":3306,"memoryKb":2048},{"running":true},{"name":"redis","running":false,"port":6379}]}',
      ),
    );
    expect(answer).toEqual({
      ok: true,
      services: [
        { name: "mysql", running: true, port: 3306, memoryKb: 2048 },
        { name: "redis", running: false, port: 6379 },
      ],
    });
  });

  it("parses storage and memory", () => {
    expect(parseUsage(out("used 1200\nfree 5000\nmemory 300\ntotal 6000\n"))).toEqual({
      usedKb: 1200,
      freeKb: 5000,
      memoryKb: 300,
      totalKb: 6000,
    });
    expect(parseUsage(out("nothing"))).toEqual({});
  });
});

describe("parseManifest", () => {
  const sha256 = "a".repeat(64);

  it("reads the version, the hash and the size", () => {
    expect(
      parseManifest(JSON.stringify({ version: "1.0.0", sha256, unpackedBytes: 10 }), undefined),
    ).toEqual({ version: "1.0.0", sha256, unpackedBytes: 10 });
  });

  it("resolves the image address against the manifest's own", () => {
    expect(
      parseManifest(
        JSON.stringify({ version: "1", sha256: sha256.toUpperCase(), file: "image.tar.gz" }),
        "https://example.test/a/manifest.json",
      ),
    ).toEqual({ version: "1", sha256, source: "https://example.test/a/image.tar.gz" });
  });

  it("takes the base image's manifest and not a pack's", () => {
    const manifest = (name: string) =>
      parseManifest(JSON.stringify({ name, version: "1", sha256 }), undefined);
    expect(manifest("jarvis-phone-base")).toBeDefined();
    expect(manifest("jarvis-phone-pack-php")).toBeUndefined();
  });

  it("refuses a bad hash, a bad version and a plain http image", () => {
    expect(parseManifest(JSON.stringify({ version: "1", sha256: "x" }), undefined)).toBeUndefined();
    expect(parseManifest(JSON.stringify({ version: "a b", sha256 }), undefined)).toBeUndefined();
    expect(
      parseManifest(
        JSON.stringify({ version: "1", sha256, url: "http://x/i.tgz" }),
        "https://x/m.json",
      ),
    ).toBeUndefined();
    expect(parseManifest("not json", undefined)).toBeUndefined();
  });
});

describe("pack manifests", () => {
  const sha256 = "a".repeat(64);
  const text = JSON.stringify({
    name: "jarvis-phone-pack-go",
    version: "1",
    sha256,
    bytes: 100,
    unpackedBytes: 300,
    file: "jarvis-phone-pack-go-1.tar.gz",
  });

  it("is taken only for the pack it says it is", () => {
    expect(parsePackManifest(text, "go", undefined)).toEqual({
      version: "1",
      sha256,
      bytes: 100,
      unpackedBytes: 300,
    });
    expect(parsePackManifest(text, "php", undefined)).toBeUndefined();
  });

  it("is found beside an image that came from an address, and its archive beside it", () => {
    const address = packManifestAddress("https://x.test/a/jarvis-phone-base-1.tar.gz", "go", "1");
    expect(address).toBe("https://x.test/a/jarvis-phone-pack-go-1.json");
    expect(parsePackManifest(text, "go", address)?.source).toBe(
      "https://x.test/a/jarvis-phone-pack-go-1.tar.gz",
    );
    expect(packManifestAddress("file:///cache/i.tar.gz", "go", "1")).toBeUndefined();
  });
});

describe("database login", () => {
  it("is read from the list and written as .env lines", () => {
    const login = { user: "root", password: "0a1b" };
    expect(envBlock(3306, login)).toBe(
      "DB_HOST=127.0.0.1\nDB_PORT=3306\nDB_USERNAME=root\nDB_PASSWORD=0a1b",
    );
  });
});
