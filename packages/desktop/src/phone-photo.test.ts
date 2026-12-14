import { describe, expect, it, vi } from "vitest";
import { CHANNEL_POLICY, isRemoteAllowed } from "./remote-policy.js";
import { createPhonePhotos } from "./phone-photo.js";

const DATA = "data:image/png;base64,AAAA";
function setup(over: { get?: (url: string) => Promise<string | undefined> } = {}) {
  const get = vi.fn(over.get ?? (async () => DATA));
  const photos = createPhonePhotos({
    cache: { get },
    self: () => "Me",
    contacts: () => [
      { login: "alice", state: "active" },
      { login: "pending-pete", state: "pending" },
    ],
  });
  return { get, photos };
}

describe("collab:photo policy", () => {
  it("is a remote read", () => {
    expect(CHANNEL_POLICY["collab:photo"]).toBe("remote");
    expect(isRemoteAllowed("collab:photo")).toBe(true);
  });
});

describe("phone photos", () => {
  it("serves an active contact's cached photo with a revision", async () => {
    const t = setup();
    const r = await t.photos.get("Alice", undefined);
    expect(r?.data).toBe(DATA);
    expect(r?.rev).toMatch(/^[0-9a-f]{16}$/);
    expect(t.get).toHaveBeenCalledWith("https://avatars.githubusercontent.com/alice");
  });
  it("passes a forced ask (the phone retrying after a failure) to the cache", async () => {
    const t = setup();
    await t.photos.get("alice", undefined, true);
    expect(t.get).toHaveBeenCalledWith("https://avatars.githubusercontent.com/alice", true);
  });
  it("serves me, but never a pending contact or a stranger (nothing is fetched)", async () => {
    const t = setup();
    expect((await t.photos.get("me", undefined))?.data).toBe(DATA);
    expect(await t.photos.get("pending-pete", undefined)).toBeNull();
    expect(await t.photos.get("stranger", undefined)).toBeNull();
    expect(await t.photos.get("../etc", undefined)).toBeNull();
    expect(t.get).toHaveBeenCalledTimes(1);
  });
  it("sends only the revision while the phone's copy is current, and the photo again when it changed", async () => {
    let data = DATA;
    const t = setup({ get: async () => data });
    const first = await t.photos.get("alice", undefined);
    expect(await t.photos.get("alice", first?.rev)).toEqual({ rev: first?.rev });
    data = "data:image/png;base64,BBBB";
    const next = await t.photos.get("alice", first?.rev);
    expect(next?.data).toBe(data);
    expect(next?.rev).not.toBe(first?.rev);
  });
  it("a failed fetch or a throwing source is null (initials stay)", async () => {
    expect(await setup({ get: async () => undefined }).photos.get("alice", undefined)).toBeNull();
    const boom = setup({
      get: async () => {
        throw new Error("offline");
      },
    });
    expect(await boom.photos.get("alice", undefined)).toBeNull();
  });
});
