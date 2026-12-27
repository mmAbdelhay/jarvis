// Memories between a laptop and This phone, over two small stand-ins that keep files.
import { beforeEach, describe, expect, it } from "vitest";
import { base64ToBytes, bytesToBase64 } from "./base64";
import { mergeIndex, syncMemories } from "./memory-sync";
import type { SecretsDeps } from "./secrets-sync";

const FOLDER = ".claude";
type Files = Map<string, string>;
let laptop: Files;
let phone: Files;
let base: Record<string, string>;
let level: "edit" | "read" | "live";
let copied: boolean;
/** What the laptop holds but leaves out, or undefined for one that does not say. */
let left: string[] | undefined;

const encode = (text: string) => bytesToBase64(new TextEncoder().encode(text));
const decode = (data: string) => new TextDecoder().decode(base64ToBytes(data));
// The content stands in for its hash.
const items = (files: Files) =>
  [...files].map(([path, sha256]) => ({ project: "shop", folder: FOLDER, path, sha256 }));

const deps: SecretsDeps = {
  sleep: async () => {},
  core: async (side) => ({
    call: async (channel: string, args: unknown[] = []) => {
      const files = side === "laptop" ? laptop : phone;
      const { path } = (args[0] ?? {}) as { path: string };
      const answer = (): object => {
        switch (channel) {
          case "memories:list": {
            const open = side === "laptop" ? level !== "live" : copied;
            const scope = [{ project: "shop", folder: FOLDER, write: level === "edit" }];
            if (!open) return { scope: [], items: [] };
            const out = side === "laptop" ? (left ?? []) : [];
            const given = items(files).filter(({ path }) => !out.includes(path));
            const skipped = out.map((name) => `shop: ${name}`);
            return { scope, items: given, ...(left === undefined ? {} : { skipped }) };
          }
          case "memories:read":
            return { sha256: files.get(path), data: encode(files.get(path) as string) };
          case "memories:write": {
            const [, data, expected] = args as [unknown, string | null, string | null];
            if ((files.get(path) ?? null) !== expected) return { result: "changed" };
            if (data === null) files.delete(path);
            else files.set(path, decode(data));
            return { result: "written" };
          }
          case "memories:base":
            return { base };
          default:
            base = args[1] as Record<string, string>;
            return {};
        }
      };
      return { ok: true as const, value: { ok: true, ...answer() } };
    },
  }),
};
const sync = () => syncMemories(deps, "lap");
const show = (files: Files) => Object.fromEntries(files);

beforeEach(async () => {
  laptop = new Map([
    ["MEMORY.md", "- [A](a.md)\n"],
    ["a.md", "one"],
  ]);
  phone = new Map();
  base = {};
  level = "edit";
  copied = true;
  left = undefined;
});

describe("syncMemories", () => {
  it("fills the phone, then does nothing", async () => {
    expect(await sync()).toBe(2);
    expect(show(phone)).toEqual(show(laptop));
    const before = JSON.stringify(base);
    await sync();
    expect(JSON.stringify(base)).toBe(before);
  });

  it("carries a change either way, and a new one from the phone", async () => {
    await sync();
    laptop.set("a.md", "two");
    phone.set("b.md", "من الهاتف");
    await sync();
    expect(phone.get("a.md")).toBe("two");
    expect(laptop.get("b.md")).toBe("من الهاتف");
    phone.set("a.md", "three");
    await sync();
    expect(laptop.get("a.md")).toBe("three");
  });

  it("keeps both when both changed, and joins the index", async () => {
    await sync();
    laptop.set("a.md", "laptop's");
    phone.set("a.md", "phone's");
    laptop.set("MEMORY.md", "- [A](a.md)\n- [L](l.md)\n");
    phone.set("MEMORY.md", "- [A](a.md)\n- [P](p.md)\n");
    await sync();
    expect(show(laptop)).toEqual({
      "MEMORY.md": "- [A](a.md)\n- [L](l.md)\n- [P](p.md)\n",
      "a.md": "laptop's",
      "a.phone.md": "phone's",
    });
    expect(show(phone)).toEqual(show(laptop));
    const settled = show(laptop);
    await sync();
    expect(show(laptop)).toEqual(settled);
  });

  it("keeps the first text when the same file is changed on both sides again", async () => {
    await sync();
    for (const round of ["1", "2", "3"]) {
      laptop.set("a.md", `laptop ${round}`);
      phone.set("a.md", `phone ${round}`);
      await sync();
    }
    expect(show(laptop)).toMatchObject({
      "a.md": "laptop 3",
      "a.phone.md": "phone 1",
      "a.phone-2.md": "phone 2",
      "a.phone-3.md": "phone 3",
    });
    expect(show(phone)).toEqual(show(laptop));
  });

  it("does not take a name the laptop holds but leaves out", async () => {
    left = [];
    await sync();
    laptop.set("a.phone.md", "very long");
    left = ["a.phone.md"];
    laptop.set("a.md", "laptop's");
    phone.set("a.md", "phone's");
    await sync();
    expect(show(laptop)).toMatchObject({ "a.phone.md": "very long", "a.phone-2.md": "phone's" });
    expect(show(phone)).toMatchObject({ "a.md": "laptop's", "a.phone-2.md": "phone's" });
  });

  it("keeps the phone's copy of what the laptop now leaves out", async () => {
    await sync();
    left = ["a.md"];
    laptop.set("a.md", "very long");
    await sync();
    expect(phone.get("a.md")).toBe("one");
    // It is given again: the change arrives, as if it had never been left out.
    left = [];
    await sync();
    expect(phone.get("a.md")).toBe("very long");
    laptop.delete("a.md");
    await sync();
    expect(phone.has("a.md")).toBe(false);
  });

  it("follows the laptop's deletion, and never the phone's", async () => {
    await sync();
    laptop.delete("a.md");
    await sync();
    expect(phone.has("a.md")).toBe(false);
    phone.clear();
    await sync();
    expect(laptop.has("MEMORY.md")).toBe(true);
    expect(show(phone)).toEqual(show(laptop));
  });

  it("sends nothing back from a Read only project", async () => {
    level = "read";
    await sync();
    phone.set("a.md", "changed here");
    phone.set("b.md", "new here");
    await sync();
    expect(show(laptop)).toEqual({ "MEMORY.md": "- [A](a.md)\n", "a.md": "one" });
    expect(phone.get("a.md")).toBe("changed here");
  });

  it("takes back what is no longer chosen, except what was changed here", async () => {
    await sync();
    phone.set("a.md", "changed here");
    level = "live";
    expect(await sync()).toBe(0);
    expect(show(phone)).toEqual({ "a.md": "changed here" });
    expect(laptop.size).toBe(2);
  });

  it("waits for the project to be copied", async () => {
    copied = false;
    expect(await sync()).toBe(0);
    expect(phone.size).toBe(0);
    copied = true;
    expect(await sync()).toBe(2);
  });
});

it("an index keeps one line for each file", () => {
  expect(mergeIndex("- [A](a.md) — new\n", "- [A](a.md) — old\n- [B](b.md)\n")).toBe(
    "- [A](a.md) — new\n- [B](b.md)\n",
  );
  expect(mergeIndex("", "- [B](b.md)\n")).toBe("- [B](b.md)\n");
});
