import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  unlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createFileSecretStore } from "./file-secret-store.js";

const SECRET = "ghp_pastedFileToken1122334455";

describe("createFileSecretStore", () => {
  let directory: string;
  let filePath: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "jarvis-tracker-secrets-"));
    filePath = join(directory, "nested", "secrets.json");
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  const readStored = async (): Promise<unknown> => JSON.parse(await readFile(filePath, "utf8"));

  it("round-trips a token through a versioned JSON file, leaving no temp files", async () => {
    const store = createFileSecretStore(filePath);
    await store.set("profile-token:1", SECRET);

    expect(await store.get("profile-token:1")).toBe(SECRET);
    expect(await createFileSecretStore(filePath).get("profile-token:1")).toBe(SECRET);
    expect(await readStored()).toEqual({ v: 1, secrets: { "profile-token:1": SECRET } });
    expect(await readdir(join(directory, "nested"))).toEqual(["secrets.json"]);
  });

  // Windows relies on the profile ACL.
  describe.skipIf(process.platform === "win32")("file modes", () => {
    it("writes the file 0600 in a 0700 directory", async () => {
      await createFileSecretStore(filePath).set("profile-token:1", SECRET);

      expect((await stat(filePath)).mode & 0o777).toBe(0o600);
      expect((await stat(join(directory, "nested"))).mode & 0o777).toBe(0o700);
    });
  });

  it("reads the file lazily: a store over a corrupt file only fails when used", async () => {
    await createFileSecretStore(filePath).set("seed", "value");
    await writeFile(filePath, "{");

    const store = createFileSecretStore(filePath);
    await expect(store.get("seed")).rejects.toThrow(/is not valid JSON/u);
  });

  it("keeps every value from concurrent sets", async () => {
    const store = createFileSecretStore(filePath);
    await Promise.all([store.set("a", "first"), store.set("b", "second"), store.set("c", "third")]);

    expect(await store.get("a")).toBe("first");
    expect(await store.get("b")).toBe("second");
    expect(await store.get("c")).toBe("third");
    expect(await readdir(join(directory, "nested"))).toEqual(["secrets.json"]);
  });

  it.each([
    ["corrupt JSON", `{"v": 1, "secrets": {"key": "${SECRET}"}`, /is not valid JSON/u],
    ["an array", "[]", /doesn't have the expected shape/u],
    ["null", "null", /doesn't have the expected shape/u],
    [
      "another version",
      `{"v": 2, "secrets": {"key": "${SECRET}"}}`,
      /doesn't have the expected shape/u,
    ],
    ["no secrets object", '{"v": 1}', /doesn't have the expected shape/u],
    [
      "secrets as an array",
      `{"v": 1, "secrets": ["${SECRET}"]}`,
      /doesn't have the expected shape/u,
    ],
    ["a non-string value", '{"v": 1, "secrets": {"key": 1}}', /doesn't have the expected shape/u],
  ])("throws for %s, without echoing the contents", async (_case, contents, message) => {
    await createFileSecretStore(filePath).set("seed", "value");
    await writeFile(filePath, contents);
    const store = createFileSecretStore(filePath);

    const error = await store.get("key").then(
      () => undefined,
      (rejection: unknown) => rejection,
    );
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(message);
    expect((error as Error).message).not.toContain(SECRET);
    await expect(store.delete("key")).rejects.toThrow(message);
    expect(await readFile(filePath, "utf8")).toBe(contents);
  });

  it("treats __proto__ and toString as ordinary keys", async () => {
    const store = createFileSecretStore(filePath);
    expect(await store.get("toString")).toBeUndefined();
    expect(await store.get("__proto__")).toBeUndefined();

    await store.set("__proto__", "proto value");
    await store.set("toString", "string value");

    expect(await store.get("__proto__")).toBe("proto value");
    expect(await store.get("toString")).toBe("string value");
    expect(await store.get("constructor")).toBeUndefined();
    const stored = (await readStored()) as { secrets: object };
    expect(Object.hasOwn(stored.secrets, "__proto__")).toBe(true);

    await store.delete("__proto__");
    expect(await store.get("__proto__")).toBeUndefined();
    expect(await store.get("toString")).toBe("string value");
  });

  it("returns undefined for a missing key, with or without a file", async () => {
    const store = createFileSecretStore(filePath);
    expect(await store.get("missing")).toBeUndefined();
    await store.set("key", SECRET);
    expect(await store.get("missing")).toBeUndefined();
  });

  it("deletes a key, and leaves the file alone when the key is missing", async () => {
    const store = createFileSecretStore(filePath);
    await store.delete("missing");
    expect(await readdir(directory)).toEqual([]);

    await store.set("key", SECRET);
    await store.set("other", "kept");
    const before = await stat(filePath);
    await store.delete("missing");
    const after = await stat(filePath);
    // A write replaces the file by rename, which gives it a new inode.
    expect(after.ino).toBe(before.ino);
    expect(after.mtimeMs).toBe(before.mtimeMs);

    await store.delete("key");
    expect(await store.get("key")).toBeUndefined();
    expect(await store.get("other")).toBe("kept");
  });

  it("leaves an empty versioned file after deleting the last key", async () => {
    const store = createFileSecretStore(filePath);
    await store.set("profile-token:1", SECRET);

    await store.delete("profile-token:1");

    expect(await readStored()).toEqual({ v: 1, secrets: {} });
    expect(await readFile(filePath, "utf8")).not.toContain(SECRET);
  });

  describe("a corrupt file on set", () => {
    it.each([
      ["corrupt JSON", `{"v": 1, "secrets": {"key": "${SECRET}"}`],
      ["an array", "[]"],
      ["null", "null"],
      ["no secrets object", '{"v": 1}'],
      ["secrets as an array", `{"v": 1, "secrets": ["${SECRET}"]}`],
      ["a non-string value", '{"v": 1, "secrets": {"key": 1}}'],
    ])("moves %s aside and starts a fresh file with the new key", async (_case, contents) => {
      await createFileSecretStore(filePath).set("seed", "value");
      await writeFile(filePath, contents);
      const store = createFileSecretStore(filePath);

      await store.set("key", "value");

      expect(await readStored()).toEqual({ v: 1, secrets: { key: "value" } });
      expect(await store.get("key")).toBe("value");
      const names = await readdir(join(directory, "nested"));
      const corrupt = names.filter((name) => /^secrets\.json\.corrupt-\d+$/u.test(name));
      expect(corrupt).toHaveLength(1);
      expect(await readFile(join(directory, "nested", corrupt[0] ?? ""), "utf8")).toBe(contents);
      expect(names.sort()).toEqual([corrupt[0], "secrets.json"].sort());
    });

    it("refuses to replace a file from another version", async () => {
      const contents = `{"v": 2, "secrets": {"key": "${SECRET}"}}`;
      await createFileSecretStore(filePath).set("seed", "value");
      await writeFile(filePath, contents);

      await expect(createFileSecretStore(filePath).set("key", "value")).rejects.toThrow(
        /doesn't have the expected shape/u,
      );
      expect(await readFile(filePath, "utf8")).toBe(contents);
      expect(await readdir(join(directory, "nested"))).toEqual(["secrets.json"]);
    });
  });

  describe("cross-process lock", () => {
    const lockPath = () => `${filePath}.lock`;

    it("keeps both keys when two stores on one path set at once", async () => {
      const first = createFileSecretStore(filePath);
      const second = createFileSecretStore(filePath);

      await Promise.all([
        first.set("a", "first"),
        second.set("b", "second"),
        first.set("c", "third"),
        second.set("d", "fourth"),
      ]);

      expect((await readStored()) as unknown).toEqual({
        v: 1,
        secrets: { a: "first", b: "second", c: "third", d: "fourth" },
      });
      expect(await readdir(join(directory, "nested"))).toEqual(["secrets.json"]);
    });

    it("breaks a stale lock", async () => {
      await mkdir(join(directory, "nested"), { recursive: true });
      await writeFile(lockPath(), "");
      const old = new Date(Date.now() - 60_000);
      await utimes(lockPath(), old, old);

      await createFileSecretStore(filePath).set("key", SECRET);

      expect(await createFileSecretStore(filePath).get("key")).toBe(SECRET);
      expect(await readdir(join(directory, "nested"))).toEqual(["secrets.json"]);
    });

    it("waits for a fresh lock, then writes once it is released", async () => {
      await mkdir(join(directory, "nested"), { recursive: true });
      await writeFile(lockPath(), "");
      let settled = false;
      const pending = createFileSecretStore(filePath)
        .set("key", SECRET)
        .finally(() => {
          settled = true;
        });

      await delay(200);
      expect(settled).toBe(false);
      await expect(stat(filePath)).rejects.toMatchObject({ code: "ENOENT" });

      await unlink(lockPath());
      await pending;
      expect(await createFileSecretStore(filePath).get("key")).toBe(SECRET);
      expect(await readdir(join(directory, "nested"))).toEqual(["secrets.json"]);
    });

    it("gives up on a lock held past the timeout, naming the path", async () => {
      await mkdir(join(directory, "nested"), { recursive: true });
      await writeFile(lockPath(), "");
      const store = createFileSecretStore(filePath, { lockTimeoutMilliseconds: 150 });

      await expect(store.set("key", SECRET)).rejects.toThrow(filePath);
      expect(await readdir(join(directory, "nested"))).toEqual(["secrets.json.lock"]);
    });

    it("releases the lock when the write fails", async () => {
      const store = createFileSecretStore(filePath, {
        rename: () => Promise.reject(Object.assign(new Error("disk gone"), { code: "EIO" })),
      });

      await expect(store.set("key", SECRET)).rejects.toThrow(/disk gone/u);
      expect(await readdir(join(directory, "nested"))).toEqual([]);
    });
  });

  describe("rename retries", () => {
    const failingRename = (code: string, failures: number) => {
      let calls = 0;
      const fn = async (from: string, to: string) => {
        calls += 1;
        if (calls <= failures) {
          throw Object.assign(new Error(`${code}: busy`), { code });
        }
        await rename(from, to);
      };
      return { fn, calls: () => calls };
    };

    it.each(["EPERM", "EBUSY"])("retries a rename that fails with %s", async (code) => {
      const injected = failingRename(code, 2);
      const store = createFileSecretStore(filePath, { rename: injected.fn });

      await store.set("key", SECRET);

      expect(injected.calls()).toBe(3);
      expect(await store.get("key")).toBe(SECRET);
      expect(await readdir(join(directory, "nested"))).toEqual(["secrets.json"]);
    });

    it("gives up after a few tries and removes the temp file", async () => {
      const injected = failingRename("EBUSY", 100);
      const store = createFileSecretStore(filePath, { rename: injected.fn });

      await expect(store.set("key", SECRET)).rejects.toMatchObject({ code: "EBUSY" });
      expect(injected.calls()).toBeGreaterThan(1);
      expect(injected.calls()).toBeLessThan(10);
      expect(await readdir(join(directory, "nested"))).toEqual([]);
    });

    it("does not retry other errors", async () => {
      const injected = failingRename("EIO", 1);
      const store = createFileSecretStore(filePath, { rename: injected.fn });

      await expect(store.set("key", SECRET)).rejects.toMatchObject({ code: "EIO" });
      expect(injected.calls()).toBe(1);
    });
  });

  describe.skipIf(process.platform === "win32")("POSIX file checks", () => {
    it("tightens a looser mode to 0600 when a POSIX platform is given", async () => {
      await createFileSecretStore(filePath).set("key", SECRET);
      await chmod(filePath, 0o644);

      expect(await createFileSecretStore(filePath, { platform: "linux" }).get("key")).toBe(SECRET);
      expect((await stat(filePath)).mode & 0o777).toBe(0o600);
    });

    it("leaves the mode alone without a platform or on win32", async () => {
      await createFileSecretStore(filePath).set("key", SECRET);
      await chmod(filePath, 0o644);

      await createFileSecretStore(filePath).get("key");
      await createFileSecretStore(filePath, { platform: "win32" }).get("key");
      expect((await stat(filePath)).mode & 0o777).toBe(0o644);
    });

    it("refuses a symlinked secrets file for get, set and delete, naming the path", async () => {
      const target = join(directory, "elsewhere.json");
      await writeFile(target, JSON.stringify({ v: 1, secrets: { key: SECRET } }));
      await mkdir(join(directory, "nested"), { recursive: true });
      await symlink(target, filePath);
      const store = createFileSecretStore(filePath);

      for (const attempt of [
        () => store.get("key"),
        () => store.set("key", "value"),
        () => store.delete("key"),
      ]) {
        const error = await attempt().then(
          () => undefined,
          (rejection: unknown) => rejection,
        );
        expect(error).toBeInstanceOf(Error);
        expect((error as Error).message).toContain(filePath);
        expect((error as Error).message).toMatch(/symbolic link/u);
        expect((error as Error).message).not.toContain(SECRET);
      }
      expect(JSON.parse(await readFile(target, "utf8"))).toEqual({
        v: 1,
        secrets: { key: SECRET },
      });
      expect(await readdir(join(directory, "nested"))).toEqual(["secrets.json"]);
    });
  });
});
