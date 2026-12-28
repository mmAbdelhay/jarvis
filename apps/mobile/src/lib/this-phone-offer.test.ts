import { describe, expect, it } from "vitest";
import { OFFER_AFTER_MS, downSince, offerFor } from "./this-phone-offer";
import { THIS_PHONE_ID } from "./this-phone";

const laptop = "10.0.0.1_7717";
const down = {
  activeId: laptop,
  now: OFFER_AFTER_MS + 100,
  since: 100,
  phoneReady: true,
  returnTo: undefined,
  returnOnline: false,
  dismissed: false,
};

describe("how long the laptop has been unreachable", () => {
  it("counts from the first failure and through the retries", () => {
    const first = downSince(undefined, "reconnecting", 5);
    expect(first).toBe(5);
    expect(downSince(first, "connecting", 8)).toBe(5);
    expect(downSince(first, "authenticating", 9)).toBe(5);
    expect(downSince(first, "closed", 10)).toBe(5);
  });

  it("ends when the laptop answers, locked or open", () => {
    expect(downSince(5, "open", 9)).toBeUndefined();
    expect(downSince(5, "locked", 9)).toBeUndefined();
  });

  it("does not start on a first connect, nor on a refusal", () => {
    expect(downSince(undefined, "connecting", 1)).toBeUndefined();
    expect(downSince(5, "unpaired", 9)).toBeUndefined();
  });
});

describe("the offer", () => {
  it("offers This phone after a while, and only when it is ready", () => {
    expect(offerFor(down)).toBe("switch");
    expect(offerFor({ ...down, now: down.now - 1 })).toBeUndefined();
    expect(offerFor({ ...down, phoneReady: false })).toBeUndefined();
    expect(offerFor({ ...down, dismissed: true })).toBeUndefined();
    expect(offerFor({ ...down, since: undefined })).toBeUndefined();
  });

  it("offers the way back only once the laptop answers", () => {
    const onPhone = { ...down, activeId: THIS_PHONE_ID, since: undefined, returnTo: laptop };
    expect(offerFor(onPhone)).toBeUndefined();
    expect(offerFor({ ...onPhone, returnOnline: true })).toBe("back");
    expect(offerFor({ ...onPhone, returnOnline: true, dismissed: true })).toBeUndefined();
    expect(offerFor({ ...onPhone, returnTo: undefined, returnOnline: true })).toBeUndefined();
  });

  it("never offers This phone while on it, or with no machine", () => {
    expect(offerFor({ ...down, activeId: THIS_PHONE_ID })).toBeUndefined();
    expect(offerFor({ ...down, activeId: null })).toBeUndefined();
  });
});
