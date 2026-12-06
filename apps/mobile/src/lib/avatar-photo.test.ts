import { describe, expect, it } from "vitest";
import { avatarPhotoUrl } from "./collab-ui";

describe("avatarPhotoUrl", () => {
  it("is GitHub's avatar for a login on a device, nothing on the web or for a non-login", () => {
    expect(avatarPhotoUrl("mmabdelhay", "android")).toBe(
      "https://avatars.githubusercontent.com/mmabdelhay?s=96",
    );
    expect(avatarPhotoUrl("mmabdelhay", "web")).toBeUndefined();
    expect(avatarPhotoUrl("../evil", "android")).toBeUndefined();
  });
});
