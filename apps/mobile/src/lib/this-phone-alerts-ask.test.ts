import { describe, expect, it } from "vitest";
import { alertsAsk } from "./this-phone-alerts-ask";

describe("alertsAsk", () => {
  it("asks for notifications first, then for the battery, then nothing", () => {
    expect(alertsAsk("undetermined", true, false)).toBe("allow");
    expect(alertsAsk("denied", true, true)).toBe("allow");
    expect(alertsAsk("granted", true, false)).toBe("battery");
    expect(alertsAsk("granted", true, true)).toBeUndefined();
  });
  it("still asks when Android allows them but Jarvis's own switch is off", () => {
    expect(alertsAsk("granted", false, true)).toBe("allow");
    expect(alertsAsk("granted", false, false)).toBe("allow");
  });
  it("sends a blocked permission to Android's settings, which is the only way back", () => {
    expect(alertsAsk("blocked", true, false)).toBe("settings");
  });
  it("says nothing before it knows, and nothing about a battery it cannot read", () => {
    expect(alertsAsk(undefined, true, false)).toBeUndefined();
    expect(alertsAsk("granted", true, undefined)).toBeUndefined();
  });
});
