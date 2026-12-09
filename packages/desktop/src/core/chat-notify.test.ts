import { describe, expect, it } from "vitest";
import { chatNotification } from "./chat-notify.js";

describe("chatNotification", () => {
  const on = { previews: true, pushDetails: true };
  it("shows the name and preview", () => {
    expect(
      chatNotification("gaber", { name: "Mohamed Gaber", preview: "iknow" }, "message", on),
    ).toEqual({
      body: "Mohamed Gaber: iknow",
      pushBody: "Mohamed Gaber: iknow",
    });
    expect(chatNotification("gaber", { preview: "🎤 Voice message" }, "file", on).body).toBe(
      "@gaber: 🎤 Voice message",
    );
    expect(chatNotification("gaber", { name: "G", preview: "look" }, "mention", on).body).toBe(
      "G mentioned you: look",
    );
  });
  it("keeps the fixed line with previews off, and on a phone without details", () => {
    expect(
      chatNotification("gaber", { name: "G", preview: "secret" }, "message", {
        previews: false,
        pushDetails: true,
      }),
    ).toEqual({ body: "@gaber sent you a message", pushBody: "@gaber sent you a message" });
    expect(
      chatNotification("gaber", { name: "G", preview: "secret" }, "message", {
        previews: true,
        pushDetails: false,
      }),
    ).toEqual({ body: "G: secret", pushBody: "@gaber sent you a message" });
    expect(chatNotification("gaber", undefined, "file", on).body).toBe(
      "@gaber wants to send you a file",
    );
  });
});
