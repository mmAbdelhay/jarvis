import { describe, expect, it } from "vitest";
import { bytesFromUuids } from "./random-from-uuid";

let n = 0;
const randomUUID = () => {
  n += 1;
  return `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
};

describe("bytesFromUuids", () => {
  it("answers the length asked for, different each time", () => {
    for (const length of [1, 24, 32, 70]) {
      expect(bytesFromUuids(length, randomUUID)).toHaveLength(length);
    }
    expect(bytesFromUuids(32, randomUUID)).not.toEqual(bytesFromUuids(32, randomUUID));
  });
  it("draws fresh randomness for every block", () => {
    let calls = 0;
    bytesFromUuids(64, () => {
      calls += 1;
      return randomUUID();
    });
    expect(calls).toBe(6);
  });
  it("refuses a source that is not answering uuids", () => {
    expect(() => bytesFromUuids(32, () => "")).toThrow();
  });
});
