import { afterEach, describe, expect, it, vi } from "vitest";
import { applyChatLocal } from "./chat-local-apply";
import {
  chatTextScale,
  onChatTextScaleChange,
  scaledFont,
  setChatTextSize,
} from "./chat-text-size";

afterEach(() => setChatTextSize("default"));

describe("chat text size", () => {
  it("multiplies the chat's fonts by the chosen size", () => {
    expect(chatTextScale()).toBe(1);
    setChatTextSize("larger");
    expect(chatTextScale()).toBe(1.3);
    expect(scaledFont({ fontSize: 14.5, lineHeight: 21 })).toEqual({
      fontSize: 19,
      lineHeight: 27.5,
    });
    setChatTextSize("small");
    expect(scaledFont({ fontSize: 15 })).toEqual({ fontSize: 13.5 });
  });

  it("tells listeners only about a real change", () => {
    const seen = vi.fn();
    const off = onChatTextScaleChange(seen);
    setChatTextSize("default");
    expect(seen).not.toHaveBeenCalled();
    setChatTextSize("large");
    expect(seen).toHaveBeenCalledTimes(1);
    off();
    setChatTextSize("small");
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it("follows the chat-local file", () => {
    applyChatLocal({ recent: [], muted: [], textSize: "large" });
    expect(chatTextScale()).toBe(1.15);
    applyChatLocal({ recent: [], muted: [] });
    expect(chatTextScale()).toBe(1);
  });
});
