import { describe, expect, it } from "vitest";
// @ts-expect-error a plain script with no types
import { MARKER, scan } from "./check-public.mjs";

// Built at run time, so this file holds nothing the check would report.
const join = (...parts: string[]) => parts.join("");
const kinds = (text: string, words: string[] = []) =>
  (scan(text, words) as { kind: string }[]).map((f) => f.kind);

describe("check-public", () => {
  it("finds tokens and key blocks, and never prints the value", () => {
    const token = join("gh", "p_", "a1B2".repeat(9));
    expect(kinds(`x = "${token}"`)).toEqual(["github-token"]);
    expect(JSON.stringify(scan(token))).not.toContain(token);
    const key = join("-----BEGIN ", "PRIVATE KEY-----\n", "A".repeat(64));
    expect(kinds(key)).toEqual(["private-key"]);
    expect(kinds(join("-----BEGIN ", "PRIVATE KEY-----"))).toEqual([]);
  });

  it("finds a home folder with a user name, not an invented one", () => {
    expect(kinds(join("/Us", "ers/jsmith99/code"))).toEqual(["home-path"]);
    expect(kinds(join("C:\\Us", "ers\\jsmith99\\code"))).toEqual(["home-path"]);
    expect(kinds("/Users/dev/code and /home/alex/code")).toEqual([]);
  });

  it("finds private words without printing them", () => {
    const hits = scan("We work for Initech.", ["initech"]);
    expect(kinds("We work for Initech.", ["initech"])).toEqual(["private-word #1"]);
    expect(JSON.stringify(hits).toLowerCase()).not.toContain("initech");
  });

  it("allows a marked fake", () => {
    const token = join("gh", "p_", "z".repeat(36));
    expect(kinds(`// ${MARKER}\n${token}`)).toEqual([]);
    expect(kinds(`${token} // ${MARKER}`)).toEqual([]);
    expect(kinds(`// ${MARKER}\n\n${token}`)).toEqual(["github-token"]);
  });
});
