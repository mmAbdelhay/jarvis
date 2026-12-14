import { describe, expect, it } from "vitest";
import { parseQuickAdd } from "./quick-add.js";

const WED = new Date(2026, 11, 9);

describe("parseQuickAdd", () => {
  it("extracts every token and strips all but @word from the title", () => {
    expect(parseQuickAdd("Fix token refresh #Payments !p1 due fri @sara-k", WED)).toEqual({
      title: "Fix token refresh @sara-k",
      project: "Payments",
      priority: 1,
      due: "2026-12-11",
      mention: "sara-k",
    });
  });
  it("leaves @word in the title while still reporting the mention", () => {
    expect(parseQuickAdd("Bump @types/node", WED)).toEqual({
      title: "Bump @types/node",
      mention: "types/node",
    });
  });
  it("resolves the same weekday to next week", () => {
    expect(parseQuickAdd("due wed", WED).due).toBe("2026-12-16");
  });
  it("resolves today, tomorrow and explicit dates", () => {
    expect(parseQuickAdd("a due today", WED).due).toBe("2026-12-09");
    expect(parseQuickAdd("a due tomorrow", WED).due).toBe("2026-12-10");
    expect(parseQuickAdd("a due 2027-01-05", WED).due).toBe("2027-01-05");
  });
  it("crosses a month boundary", () => {
    expect(parseQuickAdd("a due mon", new Date(2026, 11, 30)).due).toBe("2027-01-04");
  });
  it("keeps unknown tokens in the title", () => {
    expect(parseQuickAdd("ship it !p9 due someday", WED)).toEqual({
      title: "ship it !p9 due someday",
    });
  });
  it("keeps the spacing inside the title as typed", () => {
    expect(parseQuickAdd("a  b #jarvis", WED).title).toBe("a  b");
    expect(parseQuickAdd("a  b !p2   c due fri  d", WED).title).toBe("a  b   c  d");
    expect(parseQuickAdd("#x a  b", WED).title).toBe("a  b");
  });
  it("leaves a plain title alone", () => {
    expect(parseQuickAdd("  just a title ", WED)).toEqual({ title: "just a title" });
  });
});

describe("parseQuickAdd tags", () => {
  it("lifts +tags out of the title, lowercased, sorted, beside the other tokens", () => {
    const r = parseQuickAdd("Fix login #Payments +auth +Mobile !p1", WED);
    expect(r.tags).toEqual(["auth", "mobile"]);
    expect(r.title).toBe("Fix login");
    expect(r.project).toBe("Payments");
    expect(r.priority).toBe(1);
  });
  it("leaves a + that is not a tag in the title", () => {
    expect(parseQuickAdd("C++ parser", WED)).toEqual({ title: "C++ parser" });
    expect(parseQuickAdd("a + b", WED)).toEqual({ title: "a + b" });
    expect(parseQuickAdd(`x +${"a".repeat(33)}`, WED).tags).toBeUndefined();
  });
  it("does not take numbers or phone numbers as tags", () => {
    expect(parseQuickAdd("Vote +1 on PR", WED)).toEqual({ title: "Vote +1 on PR" });
    expect(parseQuickAdd("Call +201234567890", WED)).toEqual({ title: "Call +201234567890" });
    expect(parseQuickAdd("a +- b", WED)).toEqual({ title: "a +- b" });
  });
  it("takes a tag followed by punctuation and keeps the punctuation", () => {
    expect(parseQuickAdd("Fix login +auth, now", WED)).toEqual({
      title: "Fix login, now",
      tags: ["auth"],
    });
    expect(parseQuickAdd("+auth, fix login", WED)).toEqual({
      title: "fix login",
      tags: ["auth"],
    });
    expect(parseQuickAdd("done +release.", WED)).toEqual({ title: "done.", tags: ["release"] });
  });
  it("normalises a tag to NFC", () => {
    const r = parseQuickAdd("x +عاجِل", WED);
    expect(r.tags).toEqual(["عاجِل".normalize("NFC")]);
    expect(r.title).toBe("x");
    expect(parseQuickAdd("x +é", WED).tags).toEqual(["é"]);
  });
  it("reads Arabic tags", () => {
    expect(parseQuickAdd("+عاجل مراجعة", WED)).toEqual({ title: "مراجعة", tags: ["عاجل"] });
  });
  it("dedupes and throws on more than 10 tags", () => {
    expect(parseQuickAdd("x +a +A", WED).tags).toEqual(["a"]);
    const eleven = Array.from({ length: 11 }, (_, i) => `+t${i}`).join(" ");
    expect(() => parseQuickAdd(`x ${eleven}`, WED)).toThrow(/at most 10 tags/);
  });
});
