import { describe, expect, it } from "vitest";
import { alertPolicy, createOnlineWatch, pushKindOf } from "./collab-alerts.js";

describe("alertPolicy", () => {
  it("a fix-room milestone follows the message status rules, without the message sound", () => {
    expect(alertPolicy("fix-room", "available", true)).toEqual({
      show: true,
      sound: false,
      push: true,
    });
    expect(alertPolicy("fix-room", "busy", true)).toEqual({
      show: true,
      sound: false,
      push: false,
    });
    expect(alertPolicy("fix-room", "dnd", true).show).toBe(false);
    expect(pushKindOf("fix-room")).toBeUndefined();
  });
  it("rings calls whatever the status (the call service already declines under DND)", () => {
    expect(alertPolicy("call", "busy", false)).toEqual({ show: true, sound: false, push: true });
    expect(alertPolicy("call-end", "dnd", true).show).toBe(true);
  });
  it("Busy: messages shown without sound or push; DND: nothing", () => {
    expect(alertPolicy("message", "busy", true)).toEqual({ show: true, sound: false, push: false });
    expect(alertPolicy("message", "dnd", true)).toEqual({ show: false, sound: false, push: false });
    expect(alertPolicy("missed-call", "dnd", true).show).toBe(false);
  });
  it("Appear offline and Available: normal; the sounds toggle only silences", () => {
    expect(alertPolicy("message", "offline", true)).toEqual({
      show: true,
      sound: true,
      push: true,
    });
    expect(alertPolicy("message", "available", false).sound).toBe(false);
    expect(alertPolicy("missed-call", "available", true).sound).toBe(false);
  });
});

describe("createOnlineWatch", () => {
  it("fires once when the person comes online, and forgets non-contacts", () => {
    const w = createOnlineWatch();
    w.set("Gaber", true);
    w.set("sara", true);
    expect(w.presence({ gaber: "offline" }, () => true)).toEqual([]);
    expect(w.presence({ gaber: "online" }, () => true)).toEqual(["gaber"]);
    expect(w.presence({ gaber: "online" }, () => true)).toEqual([]);
    // sara was removed or blocked: the watch goes without firing.
    expect(w.presence({ sara: "online" }, () => false)).toEqual([]);
    expect(w.has("sara")).toBe(false);
    w.set("x", true);
    w.set("x", false);
    expect(w.has("x")).toBe(false);
  });
});

describe("pushKindOf", () => {
  it("tags a chat message push so the phone's message-sound switch can silence it", () => {
    expect(pushKindOf("message")).toBe("chat");
    expect(pushKindOf("call")).toBe("call");
    expect(pushKindOf("missed-call")).toBeUndefined();
    expect(pushKindOf("other")).toBeUndefined();
  });
});
