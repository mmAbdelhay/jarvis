import { beforeEach, describe, expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({
  authenticateAsync: vi.fn(),
  cancelAuthenticate: vi.fn(async () => undefined),
  getEnrolledLevelAsync: vi.fn(),
  SecurityLevel: { NONE: 0 },
}));
vi.mock("expo-local-authentication", () => native);

import { createDeviceAuth } from "./device-auth";

beforeEach(() => {
  native.authenticateAsync.mockReset();
  native.cancelAuthenticate.mockClear();
});

describe("authenticate", () => {
  it("clears a prompt Android lost and asks again", async () => {
    native.authenticateAsync
      .mockResolvedValueOnce({ success: false, error: "app_cancel" })
      .mockResolvedValueOnce({ success: true });
    await expect(createDeviceAuth(() => "Unlock", "android").authenticate()).resolves.toBe(true);
    expect(native.cancelAuthenticate).toHaveBeenCalledTimes(1);
  });

  it("asks again once only", async () => {
    native.authenticateAsync.mockResolvedValue({ success: false, error: "app_cancel" });
    await expect(createDeviceAuth(() => "Unlock", "android").authenticate()).resolves.toBe(false);
    expect(native.authenticateAsync).toHaveBeenCalledTimes(2);
  });

  it("takes the user's own cancel as the answer", async () => {
    native.authenticateAsync.mockResolvedValue({ success: false, error: "user_cancel" });
    await expect(createDeviceAuth(() => "Unlock", "android").authenticate()).resolves.toBe(false);
    expect(native.authenticateAsync).toHaveBeenCalledTimes(1);
  });

  it("leaves iOS alone, where app_cancel means the app went away", async () => {
    native.authenticateAsync.mockResolvedValue({ success: false, error: "app_cancel" });
    await expect(createDeviceAuth(() => "Unlock", "ios").authenticate()).resolves.toBe(false);
    expect(native.authenticateAsync).toHaveBeenCalledTimes(1);
  });
});
