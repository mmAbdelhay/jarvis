import type { MobileWorkspaceTab } from "@jarvis/wire";
import { describe, expect, it, vi } from "vitest";
import type { RpcClient } from "./rpc-client";
import { createFakeClock } from "./clock";
import { createTerminalStream } from "./terminal-stream";
import {
  activeTab,
  laptopTabRoute,
  openToolsWith,
  openWorkspaceTab,
  terminalTargetFromElsewhere,
  terminalPaneFor,
  toolProjectOf,
  toolTabId,
  withTool,
  withoutTool,
  workspaceHostKey,
  workspaceLayout,
  workspaceRedirectFor,
  tabStatusDot,
  tabLabel,
  workspaceTabsAll,
  workspaceTabsFrom,
  workspaceTarget,
  type WorkspaceToolKind,
} from "./workspace-tabs";

const ot = (kind: WorkspaceToolKind, project = "acme") => ({ kind, project });

function tab(id: string, kind: MobileWorkspaceTab["kind"], title: string): MobileWorkspaceTab {
  return {
    id,
    project: "acme",
    url: "",
    kind,
    title,
    loading: false,
    canGoBack: false,
    canGoForward: false,
    error: undefined,
    hasPlayingVideo: false,
    pageFullscreen: false,
    suspended: false,
  };
}

const SNAPSHOT = {
  tabs: [
    tab("t2", "terminal", "zsh"),
    tab("w1", "web", "Docs"),
    tab("d1", "docker", "Docker"),
    tab("e1", "editor", "Editor"),
    tab("t1", "terminal", "server"),
    tab("a1", "api", "API"),
  ],
};

describe("workspaceTabsFrom", () => {
  it("keeps the snapshot's own order, then the open tools", () => {
    const tabs = workspaceTabsFrom(SNAPSHOT, [ot("changes"), ot("docker")], "en");
    expect(tabs.map((t) => t.id)).toEqual([
      "t2",
      "w1",
      "d1",
      "e1",
      "t1",
      "a1",
      "tool:changes",
      "tool:docker",
    ]);
    expect(tabs.map((t) => t.kind)).toEqual([
      "terminal",
      "web",
      "docker",
      "editor",
      "terminal",
      "api",
      "changes",
      "docker",
    ]);
  });

  it("lists every laptop tab the phone lists; only terminal/docker/api and tools are inline", () => {
    const all = (
      ["web", "editor", "database", "terminal", "api", "cluster", "docker", "chat"] as const
    ).map((kind, i) => tab(`x${i}`, kind, kind));
    const tabs = workspaceTabsFrom({ tabs: all }, [], "en");
    expect(tabs.map((t) => t.id)).toEqual(all.map((t) => t.id));
    expect(tabs.filter((t) => t.inline).map((t) => t.kind)).toEqual(["terminal", "api", "docker"]);
  });

  it("titles laptop tabs verbatim and tools from the strings table", () => {
    const tabs = workspaceTabsFrom(SNAPSHOT, [ot("changes"), ot("api")], "en");
    expect(tabs.find((t) => t.id === "t2")?.title).toBe("zsh");
    expect(tabs.find((t) => t.id === "tool:changes")?.title).toBe("Changes");
    expect(tabs.find((t) => t.id === "tool:api")?.title).toBe("API");
    const ar = workspaceTabsFrom(SNAPSHOT, [ot("changes")], "ar");
    expect(ar.find((t) => t.id === "tool:changes")?.title).not.toBe("Changes");
  });

  it("marks only tools as closable", () => {
    const tabs = workspaceTabsFrom({ tabs: [] }, [ot("api")], "en");
    expect(tabs).toHaveLength(1);
    expect(tabs[0]?.closable).toBe(true);
    expect(workspaceTabsFrom(SNAPSHOT, [], "en").every((t) => !t.closable)).toBe(true);
  });
});

describe("open tools", () => {
  it("adds the tool the tab param names, once, for the given project", () => {
    expect(openToolsWith([], "tool:docker", "acme")).toEqual([ot("docker", "acme")]);
    expect(openToolsWith([ot("docker", "web")], "tool:docker", "acme")).toEqual([
      ot("docker", "web"),
    ]);
    expect(openToolsWith([ot("api")], "t1", "acme")).toEqual([ot("api")]);
    expect(openToolsWith([ot("api")], "tool:bogus", "acme")).toEqual([ot("api")]);
    expect(openToolsWith([ot("api")], undefined, "acme")).toEqual([ot("api")]);
  });

  it("closes a tool", () => {
    expect(withoutTool([ot("api"), ot("docker")], "tool:api")).toEqual([ot("docker")]);
    expect(toolTabId("changes")).toBe("tool:changes");
  });

  it("opens a tool for a project and re-points the same kind", () => {
    expect(withTool([], "docker", "a")).toEqual([ot("docker", "a")]);
    expect(withTool([ot("docker", "a"), ot("api", "a")], "docker", "b")).toEqual([
      ot("docker", "b"),
      ot("api", "a"),
    ]);
  });

  it("reports the project a tool was opened for", () => {
    const open = [ot("docker", "a"), ot("api", "b")];
    expect(toolProjectOf(open, "tool:api")).toBe("b");
    expect(toolProjectOf(open, "tool:changes")).toBeUndefined();
    expect(toolProjectOf(open, "t1")).toBeUndefined();
  });
});

describe("activeTab", () => {
  const tabs = workspaceTabsFrom(SNAPSHOT, [], "en");
  it("is the param when it names a tab", () => {
    expect(activeTab(tabs, "t1")).toBe("t1");
  });
  it("falls back to the first tab for a missing param", () => {
    expect(activeTab(tabs, undefined)).toBe("t2");
  });
  it("falls back to the first tab for an unknown param", () => {
    expect(activeTab(tabs, "nope")).toBe("t2");
  });
  it("never selects a tab that opens elsewhere (web, chat, sidecars)", () => {
    expect(activeTab(tabs, "w1")).toBe("t2");
    const external = workspaceTabsFrom({ tabs: [tab("w1", "web", "Docs")] }, [], "en");
    expect(activeTab(external, undefined)).toBeUndefined();
  });
  it("is undefined with no tabs", () => {
    expect(activeTab([], "t1")).toBeUndefined();
  });
});

describe("workspaceTarget", () => {
  it("pushes the full-screen route on a phone", () => {
    expect(workspaceTarget("phone", { id: "t1", kind: "terminal", paneKey: "t1:p2" })).toEqual({
      action: "push",
      href: "/terminal/[paneKey]",
      params: { paneKey: "t1:p2", tabId: "t1" },
    });
    expect(
      workspaceTarget("phone", { id: "tool:docker", kind: "docker", project: "acme" }),
    ).toEqual({ action: "push", href: "/docker/[project]", params: { project: "acme" } });
    expect(workspaceTarget("phone", { id: "a1", kind: "api", project: "acme" })).toEqual({
      action: "push",
      href: "/api/[project]",
      params: { project: "acme" },
    });
    expect(workspaceTarget("phone", { id: "tool:changes", kind: "changes" })).toEqual({
      action: "push",
      href: "/changes",
      params: {},
    });
  });

  it("selects the tab in place on a wide screen", () => {
    expect(workspaceTarget("wide", { id: "t1", kind: "terminal", paneKey: "t1:p2" })).toEqual({
      action: "setParams",
      params: { tab: "t1", pane: "t1:p2" },
    });
    expect(workspaceTarget("wide", { id: "tool:docker", kind: "docker", project: "acme" })).toEqual(
      { action: "setParams", params: { tab: "tool:docker", pane: undefined } },
    );
  });

  it("runs each target through the matching router call", () => {
    const router = { push: vi.fn(), setParams: vi.fn() };
    openWorkspaceTab(router, workspaceTarget("phone", { id: "tool:changes", kind: "changes" }));
    openWorkspaceTab(router, workspaceTarget("wide", { id: "t1", kind: "terminal" }));
    expect(router.push).toHaveBeenCalledWith({ pathname: "/changes", params: {} });
    expect(router.setParams).toHaveBeenCalledWith({ tab: "t1", pane: undefined });
  });
});

// Resume lives on History and the session screen, not on Workspace: a wide
// screen's in-place setParams would land on the screen the button is on.
describe("terminalTargetFromElsewhere", () => {
  it("pushes the terminal route, which a wide screen redirects to its workspace tab", () => {
    expect(terminalTargetFromElsewhere("tab-3")).toEqual({
      action: "push",
      href: "/terminal/[paneKey]",
      params: { paneKey: "tab-3", tabId: "tab-3" },
    });
  });
});

describe("workspaceRedirectFor", () => {
  it("sends a wide terminal route to its workspace tab and pane", () => {
    expect(workspaceRedirectFor("wide", "t1", "t1:p2")).toBe("/workspace?tab=t1&pane=t1%3Ap2");
    expect(workspaceRedirectFor("wide", undefined, "t1")).toBe("/workspace?tab=t1&pane=t1");
    expect(workspaceRedirectFor("wide", undefined, undefined)).toBe("/workspace");
  });
  it("never redirects a phone", () => {
    expect(workspaceRedirectFor("phone", "t1", "t1")).toBeUndefined();
  });
});

describe("terminalPaneFor", () => {
  const panes = [
    { paneKey: "t1", exited: false },
    { paneKey: "t1:p2", exited: false },
  ];
  it("waits for the tab's own pane inventory", () => {
    expect(terminalPaneFor({ tabId: "t1", panes, panesTabId: "t9" })).toBeUndefined();
  });
  it("prefers the pane param, then the tab's main pane, then the first", () => {
    expect(terminalPaneFor({ tabId: "t1", panes, panesTabId: "t1", pane: "t1:p2" })).toBe("t1:p2");
    expect(terminalPaneFor({ tabId: "t1", panes, panesTabId: "t1", pane: "gone" })).toBe("t1");
    expect(
      terminalPaneFor({ tabId: "t1", panes: [panes[1]!], panesTabId: "t1", pane: undefined }),
    ).toBe("t1:p2");
    expect(terminalPaneFor({ tabId: "t1", panes: [], panesTabId: "t1" })).toBeUndefined();
  });
});

describe("workspaceLayout", () => {
  it("wide: tools and strip over the active pane", () => {
    expect(workspaceLayout("wide", "t1")).toEqual({
      showTools: true,
      showBack: false,
      showList: false,
      paneKey: "t1",
      showEmpty: false,
    });
    expect(workspaceLayout("wide", undefined).showEmpty).toBe(true);
  });
  it("phone: the list, or an inherited tab with a way back", () => {
    expect(workspaceLayout("phone", undefined)).toEqual({
      showTools: false,
      showBack: false,
      showList: true,
      paneKey: undefined,
      showEmpty: false,
    });
    expect(workspaceLayout("phone", "t1")).toMatchObject({ showBack: true, paneKey: "t1" });
  });
});

describe("workspaceHostKey", () => {
  const tabs = workspaceTabsFrom(SNAPSHOT, [ot("docker")], "en");
  const find = (id: string) => tabs.find((t) => t.id === id);
  it("is the pane for a terminal, a placeholder until its inventory is read", () => {
    expect(workspaceHostKey(find("t1"), "t1:p2", "acme")).toBe("t1:p2");
    expect(workspaceHostKey(find("t1"), undefined, "acme")).toBe("loading:t1");
  });
  it("is the tab and project for a tool, and nothing for no tab or an external one", () => {
    expect(workspaceHostKey(find("tool:docker"), undefined, "acme")).toBe("tool:docker@acme");
    expect(workspaceHostKey(find("w1"), undefined, "acme")).toBeUndefined();
    expect(workspaceHostKey(undefined, undefined, "acme")).toBeUndefined();
  });
});

// Review Focus 2: crossing the breakpoint keeps the same pty. The screen
// mounts the active pane under a host whose React key is
// `workspaceLayout(kind, workspaceHostKey(...)).paneKey`, and the pane
// attaches on mount. This
// drives that rule with the real terminal stream over a fake rpc: the
// host re-attaches only when the key changes, as React does.
describe("RF2: attach count across the breakpoint", () => {
  function fakeClient() {
    const attaches: string[] = [];
    const client = {
      call: (channel: string, args: unknown[]) => {
        if (channel === "terminal:snapshot") attaches.push(String(args[0]));
        return new Promise(() => {});
      },
      subscribe: () => ({ ok: true, value: undefined }),
      unsubscribe: () => {},
      onPush: () => () => {},
      onState: () => () => {},
      state: () => "open",
    } as unknown as RpcClient;
    return { client, attaches };
  }

  function paneHost(client: RpcClient) {
    let mounted: { key: string; close(): void } | undefined;
    return (key: string | undefined) => {
      if (mounted?.key === key) return;
      mounted?.close();
      mounted = undefined;
      if (key === undefined) return;
      const stream = createTerminalStream({
        client,
        paneKey: key,
        clock: createFakeClock(),
        log: () => {},
      });
      stream.open({ write: () => {}, reset: () => {} });
      mounted = { key, close: () => stream.close() };
    };
  }

  it("wide → phone → wide attaches once per paneKey", () => {
    const { client, attaches } = fakeClient();
    const render = paneHost(client);
    const tabs = workspaceTabsFrom(SNAPSHOT, [], "en");
    const panes = [{ paneKey: "t1", exited: false }];
    for (const kind of ["wide", "phone", "wide"] as const) {
      const activeId = activeTab(tabs, "t1");
      const active = tabs.find((t) => t.id === activeId);
      const paneKey = terminalPaneFor({ tabId: "t1", panes, panesTabId: "t1" });
      expect(activeId).toBe("t1");
      const key = workspaceLayout(kind, workspaceHostKey(active, paneKey, "acme")).paneKey;
      // The loading placeholder never attaches; only a pane key does.
      render(key?.startsWith("loading:") ? undefined : key);
    }
    expect(attaches).toEqual(["t1"]);
  });

  it("switching tabs attaches the new pane (the control)", () => {
    const { client, attaches } = fakeClient();
    const render = paneHost(client);
    render(workspaceLayout("wide", "t1").paneKey);
    render(workspaceLayout("wide", "t2").paneKey);
    expect(attaches).toEqual(["t1", "t2"]);
  });
});

describe("laptopTabRoute", () => {
  it("opens the Rooms screen for a Room tab, not nothing", () => {
    expect(laptopTabRoute("acme", "room")).toBe("/rooms");
  });
  it("routes sidecars, Docker and API per project, and leaves terminal/web/chat to other paths", () => {
    expect(laptopTabRoute("a b", "editor")).toBe("/sidecars/a%20b");
    expect(laptopTabRoute("a", "cluster")).toBe("/sidecars/a");
    expect(laptopTabRoute("a", "docker")).toBe("/docker/a");
    expect(laptopTabRoute("a", "api")).toBe("/api/a");
    expect(laptopTabRoute("a", "terminal")).toBeUndefined();
    expect(laptopTabRoute("a", "web")).toBeUndefined();
  });
});

describe("workspaceTabsAll", () => {
  const other = (id: string, kind: MobileWorkspaceTab["kind"], title: string) => ({
    ...tab(id, kind, title),
    project: "web",
  });
  const projects = [
    { name: "acme", tabs: [tab("t1", "terminal", "server"), tab("w1", "web", "Docs")] },
    { name: "web", tabs: [other("t9", "terminal", "zsh")] },
  ];

  it("lists every project's tabs as 'project · title': project order, then tab order, tools last", () => {
    const tabs = workspaceTabsAll(projects, [ot("docker", "web")], "en");
    expect(tabs.map((t) => t.label)).toEqual([
      "acme · server",
      "acme · Docs",
      "web · zsh",
      "web · Docker",
    ]);
    expect(tabs.map((t) => t.project)).toEqual(["acme", "acme", "web", "web"]);
    expect(tabs[3]).toMatchObject({ id: "tool:docker", closable: true });
  });

  it("labels each tool by its own project, not the selected one", () => {
    const tabs = workspaceTabsAll(projects, [ot("docker", "acme"), ot("api", "web")], "en");
    expect(tabs.slice(3).map((t) => [t.label, t.project])).toEqual([
      ["acme · Docker", "acme"],
      ["web · API", "web"],
    ]);
  });

  it("numbers tabs that would read the same", () => {
    const same = [
      { name: "app", tabs: ["a", "b"].map((id) => tab(id, "terminal", "app — Terminal")) },
    ];
    expect(workspaceTabsAll(same, [], "en").map((t) => t.label)).toEqual([
      "app · Terminal",
      "app · Terminal 2",
    ]);
  });

  it("keeps non-inline tabs unselectable across projects", () => {
    const tabs = workspaceTabsAll(projects, [], "en");
    expect(activeTab(tabs, "w1")).toBe("t1");
    expect(activeTab(tabs, "t9")).toBe("t9");
  });
});

describe("tabStatusDot", () => {
  const exited = [{ paneKey: "t1", exited: true }];
  it("marks a terminal tab whose panes include an exited one", () => {
    expect(tabStatusDot({ id: "t1", kind: "terminal" }, exited, "t1")).toBe("exited");
  });
  it("draws nothing for live panes, other tabs or unread panes", () => {
    expect(
      tabStatusDot({ id: "t1", kind: "terminal" }, [{ paneKey: "t1", exited: false }], "t1"),
    ).toBeUndefined();
    expect(tabStatusDot({ id: "t2", kind: "terminal" }, exited, "t1")).toBeUndefined();
    expect(tabStatusDot({ id: "d1", kind: "docker" }, exited, "d1")).toBeUndefined();
  });
});

describe("tabLabel", () => {
  it("says the project once", () => {
    expect(tabLabel("app", "app — Terminal · app")).toBe("app · Terminal");
    expect(tabLabel("app", "npm run dev")).toBe("app · npm run dev");
    expect(tabLabel("app", "app")).toBe("app");
  });
});
