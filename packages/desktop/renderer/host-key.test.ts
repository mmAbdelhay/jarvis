// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { type HostKeyInfo, mountHostKeys } from "./host-key.js";

describe("mountHostKeys", () => {
  it("replays a forwarded key as a keydown on the document", () => {
    let push: ((k: HostKeyInfo) => void) | undefined;
    mountHostKeys({ onHostKey: (cb) => (push = cb) });
    const seen = vi.fn();
    document.addEventListener("keydown", seen);
    push?.({ key: "A", meta: true, control: false, shift: true, alt: false });
    const e = seen.mock.calls[0]![0] as KeyboardEvent;
    expect([e.key, e.metaKey, e.shiftKey, e.ctrlKey]).toEqual(["A", true, true, false]);
    document.removeEventListener("keydown", seen);
  });
});
