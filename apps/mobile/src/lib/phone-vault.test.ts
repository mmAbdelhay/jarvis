import { describe, expect, it } from "vitest";
import { vaultHarness } from "./fake-vault";

const KEY = "jarvis.m.A_1.atrest";
const SECRET = "Call the lawyer about the lease";
const sealedNames = (files: Map<string, string>) =>
  [...files.keys()].filter((n) => /\.(a|b)\.sealed$/.test(n)).sort();
const asideNames = (files: Map<string, string>) =>
  [...files.keys()].filter((n) => /\.aside-\d+\.sealed$/.test(n));

async function written(text = SECRET) {
  const h = vaultHarness();
  await h.vault().cacheFor("A_1").write(text);
  return h;
}

describe("sealed cache", () => {
  it("keeps no plain text on disk and reads it back after a restart", async () => {
    const h = await written();
    expect([...h.disk.files.values()].join()).not.toContain("lawyer");
    expect(h.keychain.values.get(KEY)).toMatch(/^[0-9a-f]{64}$/);
    expect(await h.vault().cacheFor("A_1").read()).toBe(SECRET);
  });

  it("uses a key per machine, and one machine's file does not open as another's", async () => {
    const h = await written();
    await h.vault().cacheFor("B_1").write("b");
    expect(h.keychain.values.get("jarvis.m.B_1.atrest")).not.toBe(h.keychain.values.get(KEY));
    const [name] = sealedNames(h.disk.files).filter((n) => n.includes("A_1"));
    h.keychain.values.set("jarvis.m.B_1.atrest", h.keychain.values.get(KEY) as string);
    for (const n of sealedNames(h.disk.files)) if (n.includes("B_1")) h.disk.files.delete(n);
    h.disk.files.set(
      (name as string).replace("A_1", "B_1"),
      h.disk.files.get(name as string) as string,
    );
    expect(await h.vault().cacheFor("B_1").read()).toBeUndefined();
  });

  it("reads nothing, and makes no key, for a machine with no files", async () => {
    const h = vaultHarness();
    expect(await h.vault().cacheFor("A_1").read()).toBeUndefined();
    expect(h.keychain.values.size).toBe(0);
    expect(h.disk.files.size).toBe(0);
  });

  it("keeps the previous text when a write is cut short", async () => {
    const h = vaultHarness();
    const file = h.vault().cacheFor("A_1");
    await file.write("one");
    await file.write("two");
    h.disk.torn.next = true;
    await expect(file.write("three")).rejects.toThrow();
    expect(await h.vault().cacheFor("A_1").read()).toBe("two");
  });

  it("does not overwrite the good copy with the write after a failed one", async () => {
    const h = vaultHarness();
    const file = h.vault().cacheFor("A_1");
    await file.write("one");
    h.disk.torn.next = true;
    await expect(file.write("two")).rejects.toThrow();
    h.disk.torn.next = true;
    await expect(file.write("three")).rejects.toThrow();
    expect(await h.vault().cacheFor("A_1").read()).toBe("one");
  });
});

describe("secure storage trouble", () => {
  it("is unavailable, changing nothing, when the key cannot be read", async () => {
    const h = await written();
    const before = new Map(h.disk.files);
    const key = h.keychain.values.get(KEY);
    h.keychain.broken.get = true;
    const file = h.vault().cacheFor("A_1");
    await expect(file.read()).rejects.toThrow("unavailable");
    await expect(file.write("replacement")).rejects.toThrow("unavailable");
    expect(h.disk.files).toEqual(before);
    h.keychain.broken.get = false;
    expect(h.keychain.values.get(KEY)).toBe(key);
    expect(await file.read()).toBe(SECRET);
  });

  it("does not write over files when the key read fails after a good load", async () => {
    const h = vaultHarness();
    const file = h.vault().cacheFor("A_1");
    await file.write("one");
    const before = new Map(h.disk.files);
    h.keychain.broken.get = true;
    await expect(file.write("two")).rejects.toThrow("unavailable");
    expect(h.disk.files).toEqual(before);
  });

  it("is unavailable when a file cannot be read", async () => {
    const h = await written();
    const [name] = sealedNames(h.disk.files);
    h.disk.failing.add(`read:${name}`);
    await expect(h.vault().cacheFor("A_1").read()).rejects.toThrow("unavailable");
    expect(asideNames(h.disk.files)).toEqual([]);
  });

  it("sets the file aside and starts empty when its key is gone", async () => {
    const h = await written();
    const [name] = sealedNames(h.disk.files);
    const sealed = h.disk.files.get(name as string);
    h.keychain.values.delete(KEY);
    const file = h.vault().cacheFor("A_1");
    expect(await file.read()).toBeUndefined();
    expect(sealedNames(h.disk.files)).toEqual([]);
    expect(asideNames(h.disk.files).map((n) => h.disk.files.get(n))).toEqual([sealed]);
    await file.write("fresh");
    expect(asideNames(h.disk.files)).toHaveLength(1);
    expect(await h.vault().cacheFor("A_1").read()).toBe("fresh");
  });

  it("sets aside a file that fails authentication", async () => {
    const h = await written();
    const [name] = sealedNames(h.disk.files);
    const envelope = JSON.parse(h.disk.files.get(name as string) as string);
    h.disk.files.set(name as string, JSON.stringify({ ...envelope, g: envelope.g + 1 }));
    expect(await h.vault().cacheFor("A_1").read()).toBeUndefined();
    expect(asideNames(h.disk.files)).toHaveLength(1);
  });

  it("leaves a file alone when it cannot be set aside", async () => {
    const h = await written();
    const [name] = sealedNames(h.disk.files);
    h.keychain.values.delete(KEY);
    h.disk.failing.add(`write:todos-cache-A_1.aside-1.sealed`);
    await expect(h.vault().cacheFor("A_1").read()).rejects.toThrow("unavailable");
    expect(h.disk.files.has(name as string)).toBe(true);
  });

  it("does not overwrite a newer format", async () => {
    const h = await written();
    const [name] = sealedNames(h.disk.files);
    const envelope = JSON.parse(h.disk.files.get(name as string) as string);
    h.disk.files.set(name as string, JSON.stringify({ ...envelope, v: 2 }));
    const before = new Map(h.disk.files);
    const file = h.vault().cacheFor("A_1");
    await expect(file.read()).rejects.toThrow("unavailable");
    await expect(file.write("x")).rejects.toThrow("unavailable");
    expect(h.disk.files).toEqual(before);
  });
});

describe("migrating the plain cache", () => {
  function plain() {
    const h = vaultHarness();
    h.disk.files.set(h.plainName("A_1"), SECRET);
    return h;
  }

  it("seals it once, then deletes the plain file", async () => {
    const h = plain();
    expect(await h.vault().cacheFor("A_1").read()).toBe(SECRET);
    expect(h.disk.files.has(h.plainName("A_1"))).toBe(false);
    expect([...h.disk.files.values()].join()).not.toContain("lawyer");
    expect(await h.vault().cacheFor("A_1").read()).toBe(SECRET);
  });

  it.each([
    ["the sealed write fails", "write:todos-cache-A_1.a.sealed"],
    ["the read back fails", "read:todos-cache-A_1.a.sealed"],
    ["the plain delete fails", "remove:todos-cache-A_1.json"],
  ])("keeps a readable copy when %s", async (_name, failure) => {
    const h = plain();
    h.disk.failing.add(failure);
    expect(await h.vault().cacheFor("A_1").read()).toBe(SECRET);
    expect(h.disk.files.get(h.plainName("A_1"))).toBe(SECRET);
    h.disk.failing.clear();
    expect(await h.vault().cacheFor("A_1").read()).toBe(SECRET);
    expect(h.disk.files.has(h.plainName("A_1"))).toBe(false);
  });

  it("survives a crash halfway through the sealed write", async () => {
    const h = plain();
    h.disk.torn.next = true;
    await h.vault().cacheFor("A_1").read();
    expect(h.disk.files.get(h.plainName("A_1"))).toBe(SECRET);
    expect(await h.vault().cacheFor("A_1").read()).toBe(SECRET);
    expect(h.disk.files.has(h.plainName("A_1"))).toBe(false);
  });

  it("keeps the plain file while the key cannot be stored", async () => {
    const h = plain();
    h.keychain.broken.set = true;
    expect(await h.vault().cacheFor("A_1").read()).toBe(SECRET);
    expect(h.disk.files.get(h.plainName("A_1"))).toBe(SECRET);
  });

  it("starts the offline grace of a phone that had a cache before there was one", async () => {
    const h = plain();
    const vault = h.vault();
    await vault.cacheFor("A_1").read();
    expect(await vault.grace.check("A_1")).toBe("open");
  });
});

describe("wipe", () => {
  async function full() {
    const h = await written();
    const vault = h.vault();
    await vault.cacheFor("A_1").write("again");
    await vault.grace.contact("A_1");
    h.disk.files.set("todos-cache-A_1.aside-1.sealed", "old");
    h.disk.files.set(h.plainName("A_1"), SECRET);
    await h.vault().cacheFor("B_1").write("other");
    return h;
  }
  const ofA = (h: Awaited<ReturnType<typeof full>>) => [
    ...[...h.disk.files.keys()].filter((n) => n.includes("A_1")),
    ...[...h.keychain.values.keys()].filter((n) => n.includes("A_1")),
  ];

  it("removes the files, the set-aside files, the key and the grace record", async () => {
    const h = await full();
    await h.vault().cacheFor("A_1").remove?.();
    expect(ofA(h)).toEqual([]);
    expect(await h.vault().cacheFor("B_1").read()).toBe("other");
  });

  it("ignores writes made by the removed file afterwards", async () => {
    const h = await full();
    const file = h.vault().cacheFor("A_1");
    await file.remove?.();
    await file.write("late");
    expect(ofA(h)).toEqual([]);
  });

  it("finishes at the next start after being interrupted", async () => {
    const h = await full();
    h.keychain.broken.delete = true;
    await expect(h.vault().cacheFor("A_1").remove?.()).rejects.toThrow();
    h.keychain.broken.delete = false;
    await h.vault().resumeWipes();
    expect(ofA(h)).toEqual([]);
  });

  it("finishes a marked wipe the app died before starting", async () => {
    const h = await full();
    await h.vault().markForWipe("A_1");
    await h.vault().resumeWipes();
    expect(ofA(h)).toEqual([]);
  });

  it("finishes a pending wipe before the same machine is used again", async () => {
    const h = await full();
    await h.vault().markForWipe("A_1");
    const file = h.vault().cacheFor("A_1");
    expect(await file.read()).toBeUndefined();
    await file.write("new pairing");
    await h.vault().resumeWipes();
    expect(await h.vault().cacheFor("A_1").read()).toBe("new pairing");
  });

  it("does nothing for a mark that was cancelled", async () => {
    const h = await full();
    await h.vault().markForWipe("A_1");
    await h.vault().cancelWipe("A_1");
    await h.vault().resumeWipes();
    expect(await h.vault().cacheFor("A_1").read()).toBe("again");
  });
});

describe("data kept for a new pairing", () => {
  const record = (fingerprint: string) => ({ fingerprint, host: "a", port: 1 });

  async function kept() {
    const h = await written();
    h.disk.files.set("todos-cache-A_1.aside-1.sealed", "old");
    const vault = h.vault();
    await vault.grace.contact("A_1");
    await vault.keepFor("A_1", record("laptop-one"));
    return h;
  }

  it("is there again when the same laptop is paired", async () => {
    const h = await kept();
    let dropped = false;
    await h.vault().adopt("A_1", record("laptop-one"), async () => {
      dropped = true;
    });
    expect(dropped).toBe(false);
    expect(await h.vault().cacheFor("A_1").read()).toBe(SECRET);
    expect(await h.vault().grace.check("A_1")).toBe("open");
    expect(h.keychain.values.has("jarvis.m.A_1.owner")).toBe(false);
  });

  it("is set aside, not handed over, when another laptop takes the address", async () => {
    const h = await kept();
    let dropped = false;
    await h.vault().adopt("A_1", record("laptop-two"), async () => {
      dropped = true;
    });
    expect(dropped).toBe(true);
    expect(await h.vault().cacheFor("A_1").read()).toBeUndefined();
    expect(asideNames(h.disk.files)).toHaveLength(2);
    expect(await h.vault().grace.check("A_1")).toBe("locked");
  });

  it("seals a plain cache before keeping it", async () => {
    const h = vaultHarness();
    h.disk.files.set(h.plainName("A_1"), SECRET);
    await h.vault().keepFor("A_1", record("laptop-one"));
    expect(h.disk.files.has(h.plainName("A_1"))).toBe(false);
  });

  it("goes entirely with a wipe", async () => {
    const h = await kept();
    await h.vault().cacheFor("A_1").remove?.();
    expect([...h.keychain.values.keys()]).toEqual([]);
    expect([...h.disk.files.keys()]).toEqual([]);
  });

  it("is left as it is for a pairing with nothing kept", async () => {
    const h = await written();
    await h.vault().adopt("A_1", record("laptop-two"), async () => undefined);
    expect(await h.vault().cacheFor("A_1").read()).toBe(SECRET);
  });
});

describe("data kept from a pairing that never completed", () => {
  const laptop = { fingerprint: "fp", host: "10.0.0.2", name: "mac.tail.ts.net" };

  it("is listed with the computer's name until it is deleted", async () => {
    const h = await written();
    await h.vault().keepFor("A_1", laptop);
    expect(await h.vault().kept()).toEqual([{ id: "A_1", name: "mac.tail.ts.net" }]);
    await h.vault().cacheFor("A_1").remove?.();
    expect(await h.vault().kept()).toEqual([]);
    expect([...h.disk.files.keys()]).toEqual([]);
    expect([...h.keychain.values.keys()]).toEqual([]);
  });

  it("is no longer listed once that address is paired again", async () => {
    const h = await written();
    await h.vault().keepFor("A_1", laptop);
    await h.vault().adopt("A_1", laptop, async () => undefined);
    expect(await h.vault().kept()).toEqual([]);
  });

  it("lists nothing where nothing was cached", async () => {
    const h = vaultHarness();
    await h.vault().keepFor("A_1", laptop);
    expect(await h.vault().kept()).toEqual([]);
  });
});
