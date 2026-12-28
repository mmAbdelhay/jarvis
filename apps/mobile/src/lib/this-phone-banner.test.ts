import { CLOSE } from "@jarvis/wire";
import { describe, expect, it } from "vitest";
import { bannerModel } from "./banner-model";

describe("This phone's banner", () => {
  it("offers to pair again without speaking of a computer", () => {
    const refused = { state: "unpaired" as const, stale: true, closeCode: CLOSE.unauthorized };
    expect(bannerModel(refused, false, true)).toEqual({
      key: "thisPhone.banner.pairAgain",
      pairAgain: true,
    });
    expect(bannerModel(refused)).toEqual({ key: "conn.refused", pairAgain: true });
  });

  it("names what Linux is doing instead of reconnecting", () => {
    const wait = "thisPhone.state.installing" as const;
    expect(bannerModel({ state: "reconnecting", stale: true }, false, true, wait)).toEqual({
      key: wait,
      pairAgain: false,
    });
    expect(bannerModel({ state: "reconnecting", stale: true }, false, false, wait)?.key).toBe(
      "conn.reconnecting",
    );
    expect(bannerModel({ state: "open", stale: false }, false, true, wait)).toBeUndefined();
  });

  it("is otherwise the usual one", () => {
    expect(bannerModel({ state: "reconnecting", stale: true }, false, true)).toEqual({
      key: "conn.reconnecting",
      pairAgain: false,
    });
  });
});
