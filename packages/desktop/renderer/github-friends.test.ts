// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  DiscoveryEvent,
  GithubPeople,
  GithubPersonRow,
} from "../src/core/collab-discovery.js";
import { type AddPerson, mountAddPerson } from "./add-person.js";

const flush = async (): Promise<void> => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};

const row = (login: string, over: Partial<GithubPersonRow> = {}): GithubPersonRow => ({
  login,
  follower: true,
  following: false,
  jarvis: "no",
  ...over,
});

const people = (rows: GithubPersonRow[], over: Partial<GithubPeople> = {}): GithubPeople => ({
  state: "ready",
  people: rows,
  followers: rows.filter((r) => r.follower).length,
  following: rows.filter((r) => r.following).length,
  checked: 0,
  total: 0,
  ...over,
});

const READY = people([
  row("bob", { following: true, jarvis: "yes" }),
  row("sara", { jarvis: "yes", contact: "pending-outgoing" }),
  row("karim", { jarvis: "yes", contact: "active" }),
  row("omar-dev"),
  row("lina", { following: true }),
  row("zed", { follower: false, following: true, jarvis: "yes" }),
]);

function build(snapshot: GithubPeople = READY) {
  let push: ((e: DiscoveryEvent) => void) | undefined;
  const api = {
    collabCreateInvite: vi.fn(async () => ({ uri: "jarvis://invite#abc.def", exp: 1 })),
    collabPreviewInvite: vi.fn(),
    collabAcceptInvite: vi.fn(),
    collabGithubPeople: vi.fn(async () => snapshot),
    collabGithubConnect: vi.fn(async ({ login }: { login: string }) => ({
      ok: true as const,
      contact: { login, displayLogin: login, state: "pending-outgoing" },
    })),
    onCollabGithub: vi.fn((cb: (e: DiscoveryEvent) => void) => {
      push = cb;
    }),
  };
  return { api, push: (e: DiscoveryEvent) => push?.(e) };
}

const opened: AddPerson[] = [];
const dialog = (): HTMLElement => document.querySelector(".addp") as HTMLElement;
const panel = (): HTMLElement => document.getElementById("addp-panel-github") as HTMLElement;
const rowOf = (login: string): HTMLElement => {
  const found = [...panel().querySelectorAll<HTMLElement>(".ghf-row")].find(
    (r) => r.querySelector(".ghf-n1")?.textContent === `@${login}`,
  );
  if (!found) throw new Error(`no row @${login}`);
  return found;
};
const sections = (): string[] =>
  [...panel().querySelectorAll(".ghf-sec")].map((s) => s.textContent ?? "");

describe("Add person → From GitHub", () => {
  let writeText: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    document.body.innerHTML = '<button id="nav-people"></button>';
    (window as unknown as { jarvis: unknown }).jarvis = {
      setWorkspaceVisible: () => Promise.resolve(),
    };
    writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  });
  afterEach(() => {
    for (const ap of opened.splice(0)) ap.close();
    (window as unknown as { jarvis: unknown }).jarvis = undefined;
  });
  const open = async (h = build(), focus?: "create" | "paste", onMessage = vi.fn()) => {
    const ap = mountAddPerson(h.api as never, { onMessage });
    opened.push(ap);
    ap.open(focus);
    await flush();
    return { ap, ...h, onMessage };
  };

  it("has two tabs, From GitHub first and selected; the invite tab holds today's content", async () => {
    const { api } = await open();
    const tabs = [...dialog().querySelectorAll<HTMLElement>('[role="tab"]')];
    expect(tabs.map((t) => t.textContent)).toEqual(["From GitHub", "Invite link"]);
    expect(tabs[0]?.getAttribute("aria-selected")).toBe("true");
    expect(dialog().querySelector('[role="tablist"]')).not.toBeNull();
    expect(panel().hidden).toBe(false);
    expect((document.getElementById("addp-panel-invite") as HTMLElement).hidden).toBe(true);
    expect(panel().getAttribute("aria-labelledby")).toBe("addp-tab-github");
    expect(api.collabGithubPeople).toHaveBeenCalledTimes(1);
    expect(document.activeElement?.classList.contains("ghf-search-input")).toBe(true);

    tabs[0]?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    expect(tabs[1]?.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(tabs[1]);
    expect(panel().hidden).toBe(true);
    expect(api.collabCreateInvite).not.toHaveBeenCalled();
  });

  it("opening for create or paste goes straight to the Invite link tab", async () => {
    const { api } = await open(build(), "paste");
    expect(document.getElementById("addp-tab-invite")?.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(document.getElementById("addp-paste"));
    expect(api.collabGithubPeople).not.toHaveBeenCalled();
  });

  it("splits followers into On Jarvis and Not on Jarvis yet, with counts and row states", async () => {
    await open();
    expect(sections()).toEqual(["On Jarvis3", "Not on Jarvis yet2"]);
    const seg = [...panel().querySelectorAll<HTMLElement>('.ghf-seg [role="radio"]')];
    expect(seg.map((b) => b.textContent)).toEqual(["Followers5", "Following3"]);
    expect(seg[0]?.getAttribute("aria-checked")).toBe("true");

    expect(rowOf("bob").textContent).toContain("Follows you · you follow");
    expect(rowOf("bob").querySelector(".ghf-pill--on")?.textContent).toBe("On Jarvis");
    expect(rowOf("bob").querySelector(".ghf-j")).not.toBeNull();
    expect(rowOf("bob").querySelector("button")?.textContent).toBe("Connect");
    expect(rowOf("sara").querySelector(".ghf-state")?.textContent).toBe("Request sent");
    expect(rowOf("karim").querySelector(".ghf-pill--ok")?.textContent).toBe("Connected");
    expect(rowOf("karim").querySelector("button")?.textContent).toBe("Message");
    expect(rowOf("omar-dev").querySelector("button")?.textContent).toBe("Copy invite link");
    expect(rowOf("omar-dev").querySelector(".ghf-n1 bdi")?.textContent).toBe("@omar-dev");
    expect(panel().textContent).toContain("Nothing is shared until they do.");

    seg[1]?.click();
    expect(sections()).toEqual(["On Jarvis2", "Not on Jarvis yet1"]);
    expect(rowOf("zed").textContent).toContain("You follow");
  });

  it("searches by login", async () => {
    await open();
    const input = panel().querySelector("input") as HTMLInputElement;
    expect(input.placeholder).toBe("Search your followers and following");
    input.value = "OM";
    input.dispatchEvent(new Event("input"));
    expect(sections()).toEqual(["Not on Jarvis yet1"]);
    input.value = "nobody";
    input.dispatchEvent(new Event("input"));
    expect(panel().textContent).toContain("Nobody matches that search.");
  });

  it("Connect sends the request and the row says Request sent", async () => {
    const { api } = await open();
    (rowOf("bob").querySelector("button") as HTMLButtonElement).click();
    await flush();
    expect(api.collabGithubConnect).toHaveBeenCalledWith({ login: "bob" });
    expect(rowOf("bob").querySelector(".ghf-state")?.textContent).toBe("Request sent");
  });

  it("a refused Connect says why", async () => {
    const h = build();
    h.api.collabGithubConnect = vi.fn(async () => ({
      ok: false as const,
      reason: "not-on-jarvis" as const,
    })) as never;
    await open(h);
    (rowOf("bob").querySelector("button") as HTMLButtonElement).click();
    await flush();
    expect(panel().querySelector('[role="alert"]')?.textContent).toBe(
      "They're no longer on Jarvis.",
    );
  });

  it("Copy invite link makes an invite and copies it", async () => {
    const { api } = await open();
    (rowOf("omar-dev").querySelector("button") as HTMLButtonElement).click();
    await flush();
    expect(api.collabCreateInvite).toHaveBeenCalledWith({ ttlDays: 7 });
    expect(writeText).toHaveBeenCalledWith("jarvis://invite#abc.def");
    expect(rowOf("omar-dev").querySelector("button")?.textContent).toBe("Copied");
  });

  it("rows not checked yet are not called 'Not on Jarvis yet'", async () => {
    const h = build(
      people([row("bob", { jarvis: "yes" }), row("omar"), row("lina", { jarvis: "unknown" })], {
        error: "rate-limited",
      }),
    );
    await open(h);
    expect(sections()).toEqual(["On Jarvis1", "Not on Jarvis yet1", "Not checked yet1"]);
  });

  it("copying the same row twice reuses its invite; another row gets its own", async () => {
    const h = build();
    let n = 0;
    h.api.collabCreateInvite = vi.fn(async () => ({ uri: `jarvis://invite#${++n}`, exp: 1 }));
    await open(h);
    (rowOf("omar-dev").querySelector("button") as HTMLButtonElement).click();
    await flush();
    (rowOf("omar-dev").querySelector("button") as HTMLButtonElement).click();
    await flush();
    (rowOf("lina").querySelector("button") as HTMLButtonElement).click();
    await flush();
    expect(h.api.collabCreateInvite).toHaveBeenCalledTimes(2);
    expect(writeText.mock.calls.map((c) => c[0])).toEqual([
      "jarvis://invite#1",
      "jarvis://invite#1",
      "jarvis://invite#2",
    ]);
  });

  it("Message opens the conversation and closes the dialog", async () => {
    const { ap, onMessage } = await open();
    (rowOf("karim").querySelector("button") as HTMLButtonElement).click();
    expect(onMessage).toHaveBeenCalledWith("karim");
    expect(ap.isOpen()).toBe(false);
  });

  it("shows loading, then 'Checking who's on Jarvis…' while cards are checked", async () => {
    const h = build(people([], { state: "loading" }));
    await open(h);
    expect(panel().textContent).toContain("Loading your followers and following…");
    h.push({
      type: "people",
      people: people([row("bob"), row("omar")], { state: "checking", total: 2 }),
    });
    expect(panel().querySelector(".ghf-checking")?.textContent).toBe("Checking who's on Jarvis…");
    expect(panel().querySelector(".ghf-checking")?.getAttribute("role")).toBe("status");
    h.push({ type: "people", people: people([row("bob", { jarvis: "yes" }), row("omar")]) });
    expect(panel().querySelector(".ghf-checking")).toBeNull();
    expect(sections()).toEqual(["On Jarvis1", "Not on Jarvis yet1"]);
  });

  it("signed out, GitHub failing, and a spent rate limit each say so", async () => {
    const h = build(people([], { state: "signed-out" }));
    await open(h);
    expect(panel().textContent).toContain("Sign in with GitHub to see your followers");
    h.push({ type: "people", people: people([], { state: "error", error: "github" }) });
    expect(panel().textContent).toContain("Couldn't reach GitHub.");
    (panel().querySelector('[data-k="ghf-retry"]') as HTMLButtonElement).click();
    expect(h.api.collabGithubPeople).toHaveBeenLastCalledWith({ refresh: true });
    h.push({
      type: "people",
      people: people([row("bob", { jarvis: "unknown" })], { error: "rate-limited" }),
    });
    expect(panel().textContent).toContain("GitHub's rate limit was reached");
  });

  it("logins from GitHub are text, never markup", async () => {
    const h = build(people([row("<img src=x onerror=alert(1)>")]));
    await open(h);
    expect(panel().querySelector("img")).toBeNull();
  });
});
