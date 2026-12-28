import { describe, expect, it } from "vitest";
import { formatSize } from "./copy-format";
import { THIS_PHONE_STRINGS } from "./i18n-this-phone";
import { gigabytes } from "./this-phone-view";

const isolated = /^\u2066.*\u2069$/;

describe("Latin values in Arabic", () => {
  it("isolates every size", () => {
    expect(gigabytes(1_572_864)).toMatch(isolated);
    expect(formatSize(5 * 1024 * 1024)).toMatch(isolated);
  });

  it("isolates versions and names where the Arabic text takes them", () => {
    for (const [key, { ar }] of Object.entries(THIS_PHONE_STRINGS)) {
      for (const match of ar.matchAll(/(.?)\{(version|project|name|when)\}(.?)/g)) {
        expect([key, "\u2066\u2068".includes(match[1] || "-"), match[3]]).toEqual([
          key,
          true,
          "\u2069",
        ]);
      }
    }
  });
});
