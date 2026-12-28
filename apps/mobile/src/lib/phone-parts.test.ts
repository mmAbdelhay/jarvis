import { describe, expect, it } from "vitest";
import { type PhoneParts, ownBusy, partRows, partsStep, readPhoneParts } from "./phone-parts";

const parts: PhoneParts = {
  key: "k",
  accepted: true,
  packs: ["php"],
  own: [{ package: { from: "apt", name: "jq" }, state: "installed" }],
};
const step = (over: Partial<PhoneParts>, installed: string[], adding?: string) => {
  const now = { ...parts, ...over };
  return partsStep(now, partRows(now, { installed, ...(adding === undefined ? {} : { adding }) }));
};

describe("parts chosen on the laptop", () => {
  it("reads only what it knows", () => {
    expect(
      readPhoneParts({
        key: "k",
        accepted: true,
        list: { packs: ["php", "odd"] },
        own: [...parts.own, { package: { from: "apt", name: "-x; rm" }, state: "waiting" }, null],
      }),
    ).toEqual({ ok: true, parts });
    expect(readPhoneParts(undefined).ok).toBe(false);
  });

  it("asks for a new list, and again when an update dropped the packs", () => {
    expect(step({ accepted: false }, [])).toBe("ask");
    expect(step({}, [])).toBe("packs");
    expect(step({}, ["php"])).toBe("done");
    expect(step({ packs: [], own: [] }, [])).toBe("none");
  });

  it("says when it works and when one failed", () => {
    expect(step({}, [], "php")).toBe("working");
    const own = (state: "waiting" | "failed") => [{ package: parts.own[0]!.package, state }];
    expect(step({ own: own("waiting") }, ["php"])).toBe("working");
    expect(ownBusy({ ...parts, own: own("waiting") })).toBe(true);
    expect(ownBusy({ ...parts, accepted: false, own: own("waiting") })).toBe(false);
    expect(step({ own: own("failed") }, ["php"])).toBe("failed");
  });
});
