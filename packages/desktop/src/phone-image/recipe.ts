// A recipe says how to put one part of the phone's Linux together from its makers' own downloads,
// with no container and nothing run. It is written at release time from the image that was built
// and tested (packages/phone-image/recipe.mjs); the laptop only follows it.
import { gunzipSync } from "node:zlib";

/** `oci` is one layer of a public container image, named by its digest. */
export type Source = {
  kind: "tar" | "deb" | "file";
  /** Tried in order. Whatever answers must match `sha256`. */
  urls: string[];
  sha256: string;
  bytes: number;
};

/** A file is `size` bytes of `member` in source `from`; -1 is the archive shipped with the recipe. */
export type RecipeFile = {
  path: string;
  mode: number;
  size: number;
  from: number;
  member: string;
  /** An ELF program cut after its last loaded byte: debug symbols are most of some downloads. */
  trim?: true;
};

export type Recipe = {
  format: 1;
  /** What the phone's installer is told, with the checksum of the finished archive added. */
  manifest: { name: string; version: string; arch: "arm64"; entries: number } & Record<
    string,
    unknown
  >;
  /** The archive before compression: the same on every machine. */
  tar: { sha256: string; bytes: number };
  /** About what it is once packed: laptops do not all pack to the same byte. */
  packedBytes: number;
  mtime: number;
  sources: Source[];
  folders: [path: string, mode: number][];
  files: RecipeFile[];
  links: [path: string, target: string][];
};

export function readRecipe(packed: Buffer): Recipe {
  const recipe = JSON.parse(gunzipSync(packed).toString("utf8")) as Recipe;
  if (recipe.format !== 1) throw new Error("This recipe is from a newer Jarvis");
  return recipe;
}
