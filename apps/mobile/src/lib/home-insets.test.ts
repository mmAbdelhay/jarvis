import { describe, expect, it } from "vitest";
import { homeTopInsets } from "./home-insets";

describe("homeTopInsets", () => {
  it("phone: the inset is a fixed backdrop, not scrolling padding (PH-2)", () => {
    expect(homeTopInsets(false, 24)).toEqual({ backdrop: 24, contentTop: 0 });
    expect(homeTopInsets(true, 24)).toEqual({ backdrop: 0, contentTop: 0 });
    expect(homeTopInsets(false, 0)).toEqual({ backdrop: 0, contentTop: 0 });
  });
});
