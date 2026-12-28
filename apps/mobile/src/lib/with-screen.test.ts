import { describe, expect, it, vi } from "vitest";
import type { AuthSession } from "./auth-session";
import { createWithScreen } from "./with-screen";

function session() {
  const listeners = new Set<() => void>();
  const box = {
    locked: false,
    lock: vi.fn(),
    unlockWithStoredRefresh: vi.fn(async () => "unlocked" as const),
    get: () => ({ lockedLocally: box.locked }),
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    setLocked(next: boolean) {
      box.locked = next;
      for (const listener of listeners) listener();
    },
  };
  return box;
}
const as = (box: ReturnType<typeof session>) => box as unknown as AuthSession;

function world() {
  const phone = session();
  const laptop = session();
  const screen = { on: phone, state: "open" as "open" | "locked", moved: () => {} };
  const together = createWithScreen({
    current: () => ({ client: { state: () => screen.state }, authSession: as(screen.on) }),
    subscribe(listener) {
      screen.moved = listener;
      return () => {};
    },
  });
  return { phone, laptop, screen, together };
}

describe("one check for both machines", () => {
  it("opens the other with its saved login while the screen is unlocked", async () => {
    const { laptop, together } = world();
    expect(await together.unlock(as(laptop))).toBe("unlocked");
    expect(laptop.unlockWithStoredRefresh).toHaveBeenCalledWith({ checked: true });
  });

  it("never does while the screen is locked or not signed in", async () => {
    const { phone, laptop, screen, together } = world();
    phone.locked = true;
    expect(await together.unlock(as(laptop))).toBe("cancelled");
    phone.locked = false;
    screen.state = "locked";
    expect(await together.unlock(as(laptop))).toBe("cancelled");
    expect(laptop.unlockWithStoredRefresh).not.toHaveBeenCalled();
  });

  it("locks the other the moment the screen locks, also after a switch", async () => {
    const { phone, laptop, screen, together } = world();
    await together.unlock(as(laptop));
    phone.setLocked(true);
    expect(laptop.lock).toHaveBeenCalledTimes(1);

    phone.setLocked(false);
    await together.unlock(as(laptop));
    const third = session();
    screen.on = third;
    screen.moved();
    expect(laptop.lock).toHaveBeenCalledTimes(1);
    third.setLocked(true);
    expect(laptop.lock).toHaveBeenCalledTimes(2);
  });

  it("does not leave the other open when the screen locked meanwhile", async () => {
    const { phone, laptop, together } = world();
    laptop.unlockWithStoredRefresh.mockImplementation(async () => {
      phone.setLocked(true);
      return "unlocked" as const;
    });
    expect(await together.unlock(as(laptop))).toBe("cancelled");
    expect(laptop.lock).toHaveBeenCalled();
  });
});
