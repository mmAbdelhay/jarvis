import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { assemble, trimHeader, unpacked } from "./assemble.js";
import { fetchSource, SourceUnavailable } from "./fetch.js";
import type { Recipe, Source } from "./recipe.js";
import { padding, readTar, TAR_END, tarHeader } from "./tar.js";

/** A tar of "first" ("wanted") and "rest" (6 MB of zeros). */
const XZ =
  "/Td6WFoAAATm1rRGAgAhARYAAAB0L+Wj//9mAbNdADMaSqwMcdKjYVDBLsRgoGi1LO7+ONnm+OZhQBLS38/JUArheiHWGo37dRCqLmEC7dQdcXmvIM50+b4Hl8ZiUGbyn6XeAxq+BCeANlrpfdaYjgsKTy9X2bS6/Ec8og3fMvyBn1bHZP6IJwvMkCyKNKYopLY9lHVkHmH0zLEjC9huqpTCYvEb0I8EuAk+bxTIj/b+udiE33a1ZivqkaF9xAvLzM9ATpjR+1IrdM0eWyBC+d1TPfgpZAk7gMsqbN+1O/DEvS5fqg8+S2ZCkBMO/xCT+HF4WfgLzf+VKEYPqfx83vuaMC5WwI+F84OBwGXEJVP49ZE2MQWlsO5vwXBNRwzRkRGqrWAdus6xJxhcWYbpZlJYvul2rFnk5VsFCPnH2q38+1IrdM0eWyBC+d1TPfgpZAk7gMsqbN+1O/DEvS5fqg8+S2ZCkBMO/xCT+HF4WfgLzf+VKEYPqfx83vuaMC5WwI+F84OBwGXEJVP49ZE2MQWlsO5vwXBNRwzRkRGqrWAdus6xJxhcWYbpZlJYvul2rFnk5VsFCPnH2q38+1IrdM0eWyBC+d1TPfgpZAk7eLGQh5//EAErAOxzU6f9vq58MRqft40xbnCepyNf7CjLhdGVmIp+KpHyJ3X3GcAGmE2Y/div1ZAPxCVT+PWRNjEFpbDub8FwTUcM0ZERqq1gHbrOsScYXFmG6WZSWL7pdqxZ5OVbBQj5x9qt/PtSK3TNHlsgQvndUz34KWQJO4DLKmzftTvwxL0uX6oPPktmQpATDv8Qk/hxeFn4C83/lShGD6n8fN77mjAuVsCPhfODgcBlxCVT+PWRNjEFpbDub8FwTUcM0ZERqq1gHbrOsScYXFmG6WZSWL7pdqxZ5OVbBQj5x9qt/PtSK3TNHlsgQvndUz34KWQJO4DLKmzftTvwxL0uX6oPPktmQpATDv8Qk/hxeFn4C83/lShGD6n8fN77mjAuVsCPhfODgcBlxCVRDz+ym7mHAQUA7HNTp/2+rnwxGp+3jTFucJ6nI1/sKMuF0ZWYin4qkfIndfcZwAaYTZj92K/VkA/EJVP49ZE2MQWlsO5vwXBNRwzRkRGqrWAdus6xJxhcWYbpZlJYvul2rFnk5VsFCPnH2q38+1IrdM0eWyBC+d1TPfgpZAk7gMsqbN+1O/DEvS5fqg8+S2ZCkBMO/xCT+HF4WfgLzf+VKEYPqfx83vuaMC5WwI+F84OBwGXEJVP49ZE2MQWlsO5vwXBNRwzRkRGqrWAdus6xJxhcWYbpZlJYvul2rFnk5VsFCPnH2q38+1IrdM0eWyBC+d1TPfgpZAk7gMsqbN+1O/DEvS5fqg8+Szl3MqEAAACjnCwsVQJ/1QABiwiA8O4CogE88bHEZ/sCAAAAAARZWg==";

const sha = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");
const tar = (files: Record<string, Buffer>) =>
  Buffer.concat([
    ...Object.entries(files).flatMap(([path, body]) => [
      tarHeader({ path, type: "0", mode: 0o755, size: body.length, mtime: 1 }),
      body,
      padding(body.length),
    ]),
    TAR_END,
  ]);
async function* pieces(data: Buffer, size: number) {
  for (let at = 0; at < data.length; at += size) yield data.subarray(at, at + size);
}
async function readAll(data: Buffer, size = 700) {
  const out: Record<string, string> = {};
  for await (const entry of readTar(unpacked(pieces(data, size)))) {
    const body: Buffer[] = [];
    for await (const piece of entry.body) body.push(Buffer.from(piece));
    out[entry.name] = entry.type === "2" ? `-> ${entry.link}` : Buffer.concat(body).toString();
  }
  return out;
}

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "phone-image-"));
});
afterEach(() => rm(folder, { recursive: true, force: true }));

describe("tar", () => {
  it("reads back what it writes, long names included, whatever the chunks", async () => {
    const long = `${"deep/".repeat(40)}file`;
    const archive = tar({
      short: Buffer.from("one"),
      [long]: Buffer.from("two"),
      empty: Buffer.of(),
    });
    for (const size of [1, 511, 512, 100_000]) {
      expect(await readAll(archive, size)).toEqual({ short: "one", [long]: "two", empty: "" });
    }
  });

  it("goes on at the next file when one is left half read", async () => {
    const archive = tar({ big: Buffer.alloc(5_000, "x"), next: Buffer.from("here") });
    const names: string[] = [];
    for await (const entry of readTar(pieces(archive, 600))) {
      names.push(entry.name);
      for await (const _ of entry.body) break;
    }
    expect(names).toEqual(["big", "next"]);
  });

  it("refuses an archive that is cut short", async () => {
    const archive = tar({ big: Buffer.alloc(5_000, "x") }).subarray(0, 2_000);
    await expect(readAll(archive)).rejects.toThrow("cut short");
  });
});

describe("assemble", () => {
  const deb = (data: Buffer, control: Buffer) => {
    const part = (name: string, body: Buffer) => [
      Buffer.from(`${name.padEnd(48)}${String(body.length).padEnd(10)}\`\n`),
      body,
      Buffer.alloc(body.length % 2),
    ];
    return Buffer.concat([
      Buffer.from("!<arch>\n"),
      ...part("debian-binary", Buffer.from("2.0\n")),
      ...part("control.tar.gz", gzipSync(control)),
      ...part("data.tar.gz", gzipSync(data)),
    ]);
  };
  const elf = Buffer.alloc(300, 7);
  elf.write("\x7fELF\x02", 0, "latin1");

  async function setup() {
    const sources: [Source["kind"], Buffer][] = [
      [
        "deb",
        deb(tar({ "./usr/bin/tool": Buffer.from("tool") }), tar({ md5sums: Buffer.from("m") })),
      ],
      ["tar", gzipSync(tar({ "pkg/a": Buffer.from("shared"), "pkg/prog": elf }))],
      ["file", Buffer.from("one program")],
    ];
    const paths = await Promise.all(
      sources.map(async ([, body], at) => {
        await writeFile(join(folder, `s${at}`), body);
        return join(folder, `s${at}`);
      }),
    );
    const carried = join(folder, "carry");
    await writeFile(carried, gzipSync(tar({ abc: Buffer.from("ours") })));
    const file = (path: string, size: number, from: number, member: string) => ({
      path,
      size,
      from,
      member,
      mode: 0o644,
    });
    const recipe: Recipe = {
      format: 1,
      manifest: { name: "jarvis-phone-base", version: "1", arch: "arm64", entries: 9 },
      tar: { sha256: "", bytes: 0 },
      packedBytes: 1,
      mtime: 1,
      sources: sources.map(([kind, body], at) => ({
        kind,
        urls: [`https://example.test/${at}`],
        sha256: sha(body),
        bytes: body.length,
      })),
      folders: [["usr", 0o755]],
      files: [
        file("etc/ours", 4, -1, "abc"),
        file("usr/bin/tool", 4, 0, "usr/bin/tool"),
        file("var/md5", 1, 0, "control/md5sums"),
        file("one", 6, 1, "pkg/a"),
        file("two", 6, 1, "pkg/a"),
        { ...file("prog", 100, 1, "pkg/prog"), trim: true },
        file("bin/program", 11, 2, ""),
      ],
      links: [["bin/link", "program"]],
    };
    const o = { signal: new AbortController().signal, wrote: () => {} };
    const out = join(folder, "out.tar.gz");
    await assemble(
      recipe,
      { sources: paths, carried, out },
      {
        ...o,
        learn: (sum) => {
          recipe.tar.sha256 = sum;
        },
      },
    );
    return { recipe, paths: { sources: paths, carried, out }, o };
  }

  it("takes each file from where the recipe says", async () => {
    const { paths } = await setup();
    const { prog, ...rest } = await readAll(await readFile(paths.out));
    expect(rest).toEqual({
      "usr/": "",
      "etc/ours": "ours",
      "usr/bin/tool": "tool",
      "var/md5": "m",
      one: "shared",
      two: "shared",
      "bin/program": "one program",
      "bin/link": "-> program",
    });
    expect(prog).toHaveLength(100);
  });

  it("gives the same archive again and tells its checksum", async () => {
    const { recipe, paths, o } = await setup();
    const answer = await assemble(recipe, paths, o);
    const body = await readFile(paths.out);
    expect(answer).toEqual({ sha256: sha(body), bytes: body.length });
  });

  it("refuses a result that is not the tested one", async () => {
    const { recipe, paths, o } = await setup();
    await writeFile(paths.sources[2] as string, "bad program");
    await expect(assemble(recipe, paths, o)).rejects.toThrow("not the image that was tested");
  });

  // The xz library has room for four streams, and one that is left early keeps its place for good.
  it("takes one file each from more xz sources than can be open at once", async () => {
    const { recipe, paths, o } = await setup();
    const xz = join(folder, "xz");
    await writeFile(xz, Buffer.from(XZ, "base64"));
    const count = 6;
    recipe.sources = Array.from({ length: count }, () => ({ ...(recipe.sources[1] as Source) }));
    recipe.files = recipe.sources.map((_, from) => ({
      path: `one${from}`,
      size: 6,
      from,
      member: "first",
      mode: 0o644,
    }));
    const sources = recipe.sources.map(() => xz);
    await assemble(recipe, { ...paths, sources }, { ...o, learn: () => {} });
    expect(await readAll(await readFile(paths.out))).toMatchObject({ one5: "wanted" });
  });

  it("names a file its source does not have", async () => {
    const { recipe, paths, o } = await setup();
    recipe.files.push({ path: "x", size: 1, from: 1, member: "pkg/none", mode: 0o644 });
    await expect(assemble(recipe, paths, o)).rejects.toThrow("pkg/none");
  });

  it("only cuts 64-bit ELF files", () => {
    expect(() => trimHeader(Buffer.alloc(64))).toThrow("ELF");
  });
});

describe("fetchSource", () => {
  const body = Buffer.from("the right bytes");
  const source = (...urls: string[]): Source => ({
    kind: "file",
    urls,
    sha256: sha(body),
    bytes: body.length,
  });
  const bring = (wanted: Source, fetch: (url: string, init: RequestInit) => Promise<Response>) => {
    let got = 0;
    const done = fetchSource(wanted, folder, {
      fetch,
      signal: new AbortController().signal,
      waitMs: 0,
      got: (n) => {
        got += n;
      },
    });
    return done.then((path) => ({ path, got }));
  };

  it("uses the next address when one has something else, and counts only what is kept", async () => {
    const { path, got } = await bring(
      source("https://a.test/x", "https://b.test/x"),
      async (url) => new Response(url.includes("a.test") ? "the wrong bytes" : body),
    );
    expect(await readFile(path, "utf8")).toBe("the right bytes");
    expect(got).toBe(body.length);
    expect(await readdir(folder)).toEqual([source().sha256]);
  });

  it("does not download again what is here, unless it was changed on disk", async () => {
    const fetch = vi.fn(async () => new Response(body));
    const { path } = await bring(source("https://a.test/x"), fetch);
    await bring(source("https://a.test/x"), fetch);
    expect(fetch).toHaveBeenCalledTimes(1);
    await writeFile(path, "the wrong bytes");
    await bring(source("https://a.test/x"), fetch);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("stops at a server that sends more than expected", async () => {
    await expect(
      bring(source("https://a.test/x"), async () => new Response(Buffer.alloc(10_000))),
    ).rejects.toThrow("not the expected file");
  });

  it("tells a missing file from no connection", async () => {
    const gone = bring(
      source("https://a.test/tool.deb"),
      async () => new Response("", { status: 404 }),
    );
    await expect(gone).rejects.toMatchObject({ offline: false });
    const offline = bring(source("https://a.test/tool.deb"), async () => {
      throw new TypeError("fetch failed");
    });
    await expect(offline).rejects.toBeInstanceOf(SourceUnavailable);
    await expect(offline).rejects.toMatchObject({ offline: true });
  });

  it("asks a container registry for a token first", async () => {
    const digest = `sha256:${"a".repeat(64)}`;
    const asked: [string, unknown][] = [];
    await bring(source(`oci://hub.test/library/node@${digest}`), async (url, init) => {
      asked.push([url, init.headers]);
      if (url.startsWith("https://token.test")) return Response.json({ token: "t" });
      if (init.headers) return new Response(body);
      return new Response("", {
        status: 401,
        headers: {
          "www-authenticate": 'Bearer realm="https://token.test/",service="hub",scope="s"',
        },
      });
    });
    expect(asked).toEqual([
      [`https://hub.test/v2/library/node/blobs/${digest}`, undefined],
      ["https://token.test/?service=hub&scope=s", undefined],
      [`https://hub.test/v2/library/node/blobs/${digest}`, { authorization: "Bearer t" }],
    ]);
  });
});
