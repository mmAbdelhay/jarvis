// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearAfterAt, localInputValue, parseLocalInput } from "./status-dialog.js";
import {
  contactDisplay,
  contactLine,
  initStatusStore,
  myStatus,
  onStatusChange,
  renderOooBanner,
  resetStatusStore,
  statusDot,
  statusIcon,
} from "./status-ui.js";

const flush = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
};

function mount(contacts: Record<string, unknown>, mine: Record<string, unknown> = {}) {
  let push: ((u: unknown) => void) | undefined;
  const snap = {
    mine: { chosen: "available", shown: "available", ...mine },
    contacts,
  };
  const api = {
    statusGet: vi.fn(async () => snap),
    statusSet: vi.fn(async () => snap),
    onStatus: vi.fn((cb: (u: unknown) => void) => {
      push = cb;
    }),
  };
  initStatusStore(api as never);
  return { api, push: (u: unknown) => push?.(u) };
}

afterEach(() => {
  resetStatusStore();
  document.body.innerHTML = "";
});

describe("dots and icons", () => {
  it("label every dot, so the colour is never the only signal", () => {
    const cases: Array<[Parameters<typeof statusDot>[0], string]> = [
      ["available", "Available"],
      ["busy", "Busy"],
      ["dnd", "Do not disturb"],
      ["brb", "Be right back"],
      ["away", "Away"],
      ["offline", "Offline"],
      ["ooo", "Out of office"],
      ["in-call", "In a call"],
      ["online", "Online"],
    ];
    for (const [d, label] of cases) {
      const dot = statusDot(d);
      expect(dot.getAttribute("aria-label")).toBe(label);
      expect(dot.getAttribute("role")).toBe("img");
      expect(dot.classList.contains(`status-ic--${d}`)).toBe(true);
    }
  });

  it("menu icons are decorative and carry the design's glyphs", () => {
    expect(statusIcon("ooo").getAttribute("aria-hidden")).toBe("true");
    expect(statusIcon("ooo").querySelector("path")?.getAttribute("d")).toBe(
      "M5 12h14M13 6l6 6-6 6",
    );
    expect(statusIcon("busy").querySelector("svg")).toBeNull();
    expect(statusIcon("offline").querySelector("path")?.getAttribute("d")).toBe(
      "M8 8l8 8M16 8l-8 8",
    );
  });
});

describe("contacts' statuses", () => {
  it("a contact on an older Jarvis is plain online; offline is offline whatever it sent", async () => {
    mount({ sara: { status: "busy", message: { text: "In a meeting until 15:00" } } });
    await flush();
    expect(contactDisplay("Sara", true)).toBe("busy");
    expect(contactDisplay("sara", false)).toBe("offline");
    expect(contactDisplay("karim", true)).toBe("online");
    expect(contactLine("sara", true)).toBe("Busy · In a meeting until 15:00");
    expect(contactLine("sara", false)).toBeUndefined();
    expect(contactLine("karim", true)).toBeUndefined();
  });

  it("an expired message is not shown", async () => {
    mount({ sara: { status: "busy", message: { text: "old" }, until: Date.now() - 1 } });
    await flush();
    expect(contactLine("sara", true)).toBe("Busy");
  });

  it("follows pushes and tells the views", async () => {
    const { push } = mount({});
    await flush();
    const seen = vi.fn();
    onStatusChange(seen);
    push({ mine: { chosen: "busy", shown: "busy" }, contacts: { bob: { status: "brb" } } });
    expect(seen).toHaveBeenCalled();
    expect(myStatus()?.chosen).toBe("busy");
    expect(contactDisplay("bob", true)).toBe("brb");
  });
});

describe("the out-of-office banner", () => {
  it("names the person and the end, quotes the message as text, and says messages arrive", async () => {
    const until = new Date(2027, 11, 7, 9, 0).getTime();
    mount({
      muhammad: {
        status: "ooo",
        message: { emoji: "🌴", text: "Back on <b>Sunday</b>" },
        until,
      },
    });
    await flush();
    const host = document.createElement("div");
    renderOooBanner(host, "muhammad", "Muhammad", true);
    expect(host.hidden).toBe(false);
    expect(host.getAttribute("role")).toBe("note");
    expect(host.querySelector("b")?.textContent).toContain("Muhammad is out of office until");
    expect(host.querySelector("b bdi")?.textContent).toBe("Muhammad");
    expect(host.textContent).toContain("“Back on <b>Sunday</b>”");
    expect(host.querySelectorAll("b").length).toBe(1);
    expect(host.textContent).toContain("Messages still arrive.");
  });

  it("is hidden for any other status, or when the person is offline", async () => {
    mount({ bob: { status: "busy" }, sara: { status: "ooo" } });
    await flush();
    const host = document.createElement("div");
    renderOooBanner(host, "bob", "Bob", true);
    expect(host.hidden).toBe(true);
    renderOooBanner(host, "sara", "Sara", false);
    expect(host.hidden).toBe(true);
    renderOooBanner(host, "sara", "Sara", true);
    expect(host.hidden).toBe(false);
    expect(host.textContent).toContain("Sara is out of office. Messages still arrive.");
  });
});

describe("clear after", () => {
  const now = new Date(2026, 11, 3, 14, 30); // a Thursday

  it("1 hour, today, this week (Saturday night), a pick, never", () => {
    expect(clearAfterAt("hour", now)).toBe(now.getTime() + 3_600_000);
    expect(new Date(clearAfterAt("today", now) ?? 0).getHours()).toBe(23);
    const week = new Date(clearAfterAt("week", now) ?? 0);
    expect(week.getDay()).toBe(6);
    expect(week.getDate()).toBe(5);
    expect(clearAfterAt("pick", now, 42)).toBe(42);
    expect(clearAfterAt("never", now)).toBeUndefined();
  });

  it("reads and writes datetime-local values in local time", () => {
    const t = new Date(2026, 11, 7, 9, 0).getTime();
    expect(localInputValue(t)).toBe("2026-12-07T09:00");
    expect(parseLocalInput("2026-12-07T09:00")).toBe(t);
    expect(parseLocalInput("tomorrow")).toBeUndefined();
  });
});
