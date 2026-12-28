// The Workspace screen (M9 Task 7): the laptop's open tabs, by project,
// plus the phone's own entry points into each project's content. All
// decision logic — parsing, generation guards, URL validation — lives in
// workspace-store.ts; this file is layout and navigation only, the same
// split sidecars/[project].tsx and docker/[project].tsx already follow.
//
// Controller ruling (a): M11's sidecar route is already merged, so
// Editor/Database/Cluster rows here link straight to the existing
// `/sidecars/[project]` screen rather than rendering a placeholder.
// Controller ruling (c): a phone never rearranges the laptop's own tabs —
// no reorder, activate or split. The owner's 2026-10-03 exceptions are
// rename and close on a laptop tab row (lib/laptop-actions.ts); every
// other row opens the phone's own route/browser or reads a row that
// already exists.
import { useFocusEffect, useIsFocused, useLocalSearchParams, useRouter } from "expo-router";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Linking,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from "react-native";
import type { MobileWorkspaceTab } from "@jarvis/wire";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ProjectAccessLine } from "@/components/ProjectAccessLine";
import { PhoneProjectsLink } from "@/components/WorkTransfers";
import { ActionSheet } from "@/components/ActionSheet";
import { AttentionCards } from "@/components/AttentionCards";
import { type GridItem, ToolGrid } from "@/components/ToolGrid";
import { WorkspaceSessions } from "@/components/WorkspaceSessions";
import { gridTools } from "@/lib/tool-grid";
import { FileList } from "@/components/FileList";
import { MachineSwitcherButton } from "@/components/MachineSwitcher";
import { MachineHeading, MachineTag, SIDE_COLOR } from "@/components/MachineTag";
import { Icon } from "@/components/Icon";
import { SegmentTabs } from "@/components/SegmentTabs";
import { IconButton } from "@/components/IconButton";
import { RenameField } from "@/components/RenameField";
import { dialogs } from "@/lib/dialog";
import { t } from "@/lib/i18n";
import { platformRtl } from "@/lib/platform-rtl";
import type { Language } from "@/lib/i18n";
import {
  closeLaptopTab,
  isMessageKey,
  noticeText,
  renameLaptopTab,
  titleProblemKey,
  validateTabTitle,
} from "@/lib/laptop-actions";
import { useLanguage } from "@/lib/language-context";
import { useMachineId, useRpcClient } from "@/lib/rpc-context";
import { isThisPhone } from "@/lib/this-phone";
import { splitLayout } from "@/lib/session-nav";
import { sessionRouteId } from "@/lib/session-screen";
import { openTerminal } from "@/lib/terminal-open";
import { theme } from "@/lib/theme";
import type { Side } from "@/lib/transfer";
import { type WhereHere, asOf, useWhere } from "@/lib/where-context";
import { usePhoneBack } from "@/lib/use-phone-back";
import { useLayoutClass } from "@/lib/use-layout-class";
import {
  contentWidth,
  workspaceShowsFilesAside,
  workspaceShowsPlanDock,
} from "@/lib/wide-breakpoints";
import type { WorkspaceProjectView, WorkspaceView } from "@/lib/workspace-store";
import { laptopTabRoute } from "@/lib/workspace-tabs";
import type { WorkspaceStripTab, WorkspaceTabItem } from "@/lib/workspace-tabs";
import {
  activeTab,
  openToolsWith,
  toolProjectOf,
  withTool,
  type WorkspaceOpenTool,
  openWorkspaceTab,
  tabStatusDot,
  terminalPaneFor,
  toolTabId,
  withoutTool,
  workspaceHostKey,
  workspaceLayout,
  workspaceTabsAll,
  workspaceTabsFrom,
  workspaceTarget,
} from "@/lib/workspace-tabs";
import { ApiScreen } from "@/screens/ApiScreen";
import { ChangesScreen } from "@/screens/ChangesScreen";
import { DockerScreen } from "@/screens/DockerScreen";
import { TerminalPane } from "@/screens/TerminalPane";
import {
  ProjectPicker,
  TOOLS,
  type WorkspaceTool,
  WorkspaceTabStrip,
} from "@/screens/WorkspaceTools";
import {
  defaultWorkspaceProject,
  filesPaneFor,
  requestedWorkspaceProject,
  tabRowModel,
  terminalNames,
} from "@/lib/workspace-rows";
import {
  createWorkspaceStore,
  listChatNames,
  resolveChatUrl,
  safeExternalUrl,
} from "@/lib/workspace-store";

export default function WorkspaceScreen() {
  const language = useLanguage();
  const router = useRouter();
  const machineId = useMachineId();
  const client = useRpcClient();
  const store = useMemo(() => createWorkspaceStore({ client }), [client]);
  const [view, setView] = useState<WorkspaceView>(store.get());
  const [refreshing, setRefreshing] = useState(false);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const [chatNames, setChatNames] = useState<{ project: string; names: string[] } | undefined>(
    undefined,
  );
  const [chatBusy, setChatBusy] = useState(false);
  const [terminalBusy, setTerminalBusy] = useState(false);
  // The tab being renamed on the laptop, and why its last save failed.
  const [renaming, setRenaming] = useState<
    { id: string; title: string; there?: boolean } | undefined
  >(undefined);
  const where = useWhere();
  const chipSides = (name: string): Side[] => {
    const sides = where?.sidesOf(name) ?? [];
    const listed = view.projects.some((candidate) => candidate.name === name);
    // Listed here, so it is here, heard back or not.
    return where === undefined || !listed || sides.includes(where.here)
      ? sides
      : [where.here, ...sides];
  };
  const [renameError, setRenameError] = useState<string | undefined>(undefined);
  const [renameBusy, setRenameBusy] = useState(false);
  const [openTools, setOpenTools] = useState<WorkspaceOpenTool[]>([]);
  const [tabSheet, setTabSheet] = useState(false);
  // Wide "+": a project step first when there is more than one, then the tool.
  const [plus, setPlus] = useState<
    { step: "project" } | { step: "tool"; project: string } | undefined
  >(undefined);
  // The tab whose long-press menu (Rename, Close) is open.
  const [tabActions, setTabActions] = useState<WorkspaceStripTab | undefined>(undefined);
  const windowWidth = useWindowDimensions().width;
  const insets = useSafeAreaInsets();
  const { kind } = useLayoutClass();
  const wide = kind === "wide";
  const sideContent = contentWidth(windowWidth, "rail");
  const filesAside = wide && workspaceShowsFilesAside(sideContent);
  const planDock = wide && workspaceShowsPlanDock(sideContent);
  const params = useLocalSearchParams<{
    tab?: string;
    pane?: string;
    project?: string;
    /** Beta 6: "changes" opens the Changes section (what /changes leads to on a phone). */
    section?: string;
    /** With section=changes: the session whose changes to show. */
    session?: string;
  }>();
  const sectionParam = sessionRouteId(params.section);
  const changesSession = sessionRouteId(params.session);
  const [section, setSection] = useState<"files" | "changes">(
    sectionParam === "changes" ? "changes" : "files",
  );
  useEffect(() => {
    if (sectionParam === "changes" || sectionParam === "files") setSection(sectionParam);
  }, [sectionParam]);
  const tabParam = sessionRouteId(params.tab);
  const paneParam = sessionRouteId(params.pane);
  const projectParam = sessionRouteId(params.project);
  const split = splitLayout({ language, platformRtl: platformRtl(language) });

  useFocusEffect(
    useCallback(() => {
      setView(store.get());
      const unsubscribe = store.subscribe(setView);
      store.open();
      return () => {
        unsubscribe();
        store.close();
      };
    }, [store]),
  );

  const handleRefresh = useCallback(() => {
    setRefreshing(true);
    store.refresh();
    setTimeout(() => setRefreshing(false), 250);
  }, [store]);

  function selectProject(name: string): void {
    setChatNames(undefined);
    setNotice(undefined);
    store.selectProject(name);
    // The tab param names the old project's tab: drop it, or the effect
    // below would switch straight back to that project.
    if (tabParam !== undefined) router.setParams({ tab: undefined, pane: undefined });
  }

  async function openExternal(url: string): Promise<void> {
    const safe = safeExternalUrl(url);
    if (safe === undefined) {
      setNotice(t(language, "workspace.unsafeUrl"));
      return;
    }
    try {
      await Linking.openURL(safe);
    } catch {
      setNotice(t(language, "workspace.openFailed"));
    }
  }

  const wantedPane = useRef<string | undefined>(undefined);
  useEffect(() => {
    const tabId = wantedPane.current;
    if (tabId === undefined || view.panesTabId !== tabId) return;
    wantedPane.current = undefined;
    const [only, ...more] = view.panes;
    if (only !== undefined && more.length === 0) openPane(tabId, only.paneKey);
  });

  function openTab(project: string, tab: MobileWorkspaceTab): void {
    if (tab.kind === "terminal") {
      // This phone: a tab with one pane opens it, with no list in between.
      if (isThisPhone(machineId)) wantedPane.current = tab.id;
      store.readPanes(tab.id);
      return;
    }
    if (tab.kind === "web" || tab.kind === "chat") {
      void openExternal(tab.url);
      return;
    }
    // Room, sidecars, Docker and API each have a phone route (one per project, or the Rooms screen).
    const route = laptopTabRoute(project, tab.kind);
    if (route !== undefined) router.push(route);
  }

  async function openChat(project: string, name: string): Promise<void> {
    setChatBusy(true);
    const url = await resolveChatUrl(client, project, name);
    setChatBusy(false);
    if (url === undefined) {
      setNotice(t(language, "workspace.openFailed"));
      return;
    }
    void openExternal(url);
  }

  async function loadChatNames(project: string): Promise<void> {
    setChatBusy(true);
    const names = await listChatNames(client, project);
    setChatBusy(false);
    setChatNames({ project, names });
  }

  function openPane(tabId: string, paneKey: string): void {
    router.push({ pathname: "/terminal/[paneKey]", params: { paneKey, tabId } });
  }

  // "New terminal" (OPEN ON THE LAPTOP header): opens a tab, not read here
  // — ruling (c)'s own "workspace-store.ts never calls a tab-mutating
  // channel" stays true; this goes through terminal-open.ts, the same
  // shared call the Dashboard's Terminal tile uses, straight from the
  // screen. A freshly opened tab's main pane key is its own tab id. A phone
  // pushes the pane; a wide screen selects its tab in place.
  async function handleNewTerminal(project: string): Promise<void> {
    setNotice(undefined);
    setTerminalBusy(true);
    const outcome = await openTerminal(client, project);
    setTerminalBusy(false);
    if (outcome.ok) {
      openWorkspaceTab(
        router,
        workspaceTarget(kind, { id: outcome.tabId, kind: "terminal", paneKey: outcome.tabId }),
      );
      return;
    }
    setNotice(outcome.text);
  }

  const selected = view.projects.find((p) => p.name === view.selectedProject);
  const panesForSelectedTerminal =
    selected !== undefined && view.panesTabId !== undefined ? view.panes : undefined;

  // Wide (and a phone that inherited a tab from a rotation): the tab strip
  // and the active tab's inline content.
  const tools = openToolsWith(openTools, tabParam, view.selectedProject ?? "");
  // Wide: every project's tabs in one strip (each tool open here keeps the
  // project it was opened for). A phone-sized window keeps the selected one's.
  const stripTabs = workspaceTabsAll(view.projects, tools, language);
  const tabs: readonly WorkspaceTabItem[] = wide
    ? stripTabs
    : workspaceTabsFrom({ tabs: selected?.tabs ?? [] }, tools, language);
  const activeId = wide
    ? activeTab(tabs, tabParam)
    : tabs.some((tab) => tab.inline && tab.id === tabParam)
      ? tabParam
      : undefined;
  const active = tabs.find((tab) => tab.id === activeId);
  const activeTerminal = active?.kind === "terminal" ? active.id : undefined;
  const paneKey =
    activeTerminal === undefined
      ? undefined
      : terminalPaneFor({
          tabId: activeTerminal,
          panes: view.panes,
          panesTabId: view.panesTabId,
          pane: paneParam,
        });
  // The active tab's own project (the selection follows it a render later).
  const project =
    (wide ? stripTabs.find((tab) => tab.id === activeId)?.project : undefined) ??
    toolProjectOf(tools, activeId) ??
    view.selectedProject ??
    "";
  // The inline content's React key: the pane, or the tab and project,
  // never the layout, so crossing the breakpoint keeps it mounted.
  const layout = workspaceLayout(kind, workspaceHostKey(active, paneKey, project));
  const backToList = useCallback(
    () => router.setParams({ tab: undefined, pane: undefined }),
    [router],
  );
  // Android's hardware Back on an inherited tab returns to the list, like
  // the back chip.
  usePhoneBack(layout.showBack, backToList);

  // A tab param from another project (a redirected deep link) selects
  // that project.
  const owner = view.projects.find((p) => p.tabs.some((tab) => tab.id === tabParam))?.name;
  useEffect(() => {
    if (owner !== undefined && owner !== view.selectedProject) store.selectProject(owner);
  }, [owner, view.selectedProject, store]);

  // Nothing chosen yet: open on a project, as the redesign does, rather
  // than on a bare row of chips.
  const fallbackProject = defaultWorkspaceProject(view.projects, view.selectedProject);
  useEffect(() => {
    if (owner === undefined && fallbackProject !== undefined) store.selectProject(fallbackProject);
  }, [owner, fallbackProject, store]);

  // A project param (the session's Files tab) selects that project once,
  // then is dropped so later picks are not overridden.
  const requestedProject = requestedWorkspaceProject(
    view.projects,
    projectParam,
    view.selectedProject,
  );
  useEffect(() => {
    if (requestedProject !== undefined) store.selectProject(requestedProject);
    if (projectParam !== undefined && !view.loading) router.setParams({ project: undefined });
  }, [requestedProject, projectParam, view.loading, store, router]);

  // Wide with no tab param: make the first tab the explicit selection, so
  // a rotation to the phone layout keeps showing it (and its one attach).
  // Only while focused: `setParams` acts on the focused route, and this
  // tab stays mounted behind the others.
  const focused = useIsFocused();
  useEffect(() => {
    if (focused && wide && tabParam === undefined && activeId !== undefined) {
      router.setParams({ tab: activeId, pane: undefined });
    }
  }, [focused, wide, tabParam, activeId, router]);

  // The active terminal tab's pane inventory.
  useEffect(() => {
    if (focused && activeTerminal !== undefined) store.readPanes(activeTerminal);
  }, [focused, activeTerminal, store]);

  function selectTab(tab: WorkspaceTabItem & { project?: string }): void {
    if (!tab.inline) {
      // A web page, chat or sidecar: exactly what the phone's row does.
      const owning = tab.project ?? selected?.name;
      const laptopTab = view.projects
        .find((candidate) => candidate.name === owning)
        ?.tabs.find((candidate) => candidate.id === tab.id);
      if (owning !== undefined && laptopTab !== undefined) openTab(owning, laptopTab);
      return;
    }
    openWorkspaceTab(
      router,
      workspaceTarget(kind, { id: tab.id, kind: tab.kind, project: tab.project ?? project }),
    );
  }

  function closeTab(tab: WorkspaceTabItem): void {
    setOpenTools(withoutTool(tools, tab.id));
    if (tab.id === activeId) router.setParams({ tab: undefined, pane: undefined });
  }

  function startRename(id: string, title: string, there = false): void {
    setRenameError(undefined);
    setRenaming(renaming?.id === id ? undefined : { id, title, there });
  }

  async function submitRename(title: string): Promise<void> {
    if (renaming === undefined) return;
    setRenameBusy(true);
    setRenameError(undefined);
    const on = renaming.there === true ? (where?.client ?? client) : client;
    const outcome = await renameLaptopTab(on, renaming.id, title);
    setRenameBusy(false);
    if (outcome.ok) {
      setRenaming(undefined);
      if (renaming.there === true) void where?.transfers.where.look();
      store.refresh();
    } else {
      setRenameError(noticeText(language, outcome.text));
    }
  }

  // The confirm dialog outlives this render: its callback reads the tab being
  // renamed and the open tab as they are when the user confirms.
  const current = useRef({ renaming, tabParam });
  current.current = { renaming, tabParam };

  function confirmCloseLaptopTab(id: string, title: string, there = false): void {
    const on = there ? (where?.client ?? client) : client;
    dialogs.confirm({
      title: t(language, "workspace.closeConfirmTitle"),
      message: t(language, "workspace.closeConfirmMessage", { title }),
      confirmText: t(language, "workspace.closeConfirm"),
      cancelText: t(language, "common.cancel"),
      destructive: true,
      onConfirm: () => {
        void closeLaptopTab(on, id).then((outcome) => {
          if (!outcome.ok) {
            setNotice(outcome.text);
            return;
          }
          if (current.current.renaming?.id === id) setRenaming(undefined);
          if (id === current.current.tabParam)
            router.setParams({ tab: undefined, pane: undefined });
          if (there) void where?.transfers.where.look();
          store.refresh();
        });
      },
    });
  }

  const renameField =
    renaming === undefined ? null : (
      <RenameField
        key={renaming.id}
        language={language}
        initial={renaming.title}
        label={t(language, "workspace.renameLabel")}
        problem={(draft) => {
          const problem = validateTabTitle(draft);
          return problem === undefined ? undefined : titleProblemKey(problem);
        }}
        error={renameError}
        busy={renameBusy}
        onCancel={() => setRenaming(undefined)}
        onSubmit={(draft) => void submitRename(draft)}
      />
    );

  const offered = (tool: WorkspaceTool) =>
    tool !== "changes" && (tool !== "browser" || isThisPhone(machineId));

  const toolItems = (target?: string): GridItem[] =>
    gridTools(
      TOOLS.filter(({ tool }) => offered(tool)),
      isThisPhone(machineId),
    ).map(({ tool, label, icon, unavailable }) => ({
      key: tool,
      label: t(language, tool === "terminal" ? "workspace.newTerminal" : label),
      icon,
      ...(unavailable ? { reason: t(language, "workspace.notOnPhone") } : {}),
      onPress: () => pickTool(tool, target),
    }));

  // `target` is the wide "+" sheet's chosen project; the phone's sheet acts
  // on the selected one.
  function pickTool(tool: WorkspaceTool, target?: string): void {
    const name = target ?? selected?.name;
    if (name === undefined) return;
    if (name !== selected?.name) selectProject(name);
    if (tool === "terminal") {
      void handleNewTerminal(name);
      return;
    }
    if (tool === "browser") {
      router.push(`/phone-browser/${encodeURIComponent(name)}`);
      return;
    }
    if (tool === "chat") {
      void loadChatNames(name);
      return;
    }
    if (tool === "editor" || tool === "database" || tool === "cluster") {
      // Sidecars keep their own screen: a new browser tab on web, the
      // sidecar view on native.
      router.push(`/sidecars/${encodeURIComponent(name)}?tool=${tool}`);
      return;
    }
    setOpenTools(withTool(tools, tool, name));
    selectTab({
      id: toolTabId(tool),
      kind: tool,
      inline: true,
      title: "",
      closable: true,
      project: name,
    });
  }

  const errorText =
    view.error === undefined
      ? undefined
      : view.error.kind === "remote"
        ? view.error.text
        : t(language, "workspace.loadFailed");

  const statusLines = (
    <>
      {view.stale && <Text style={styles.warning}>{t(language, "common.stale")}</Text>}
      {view.liveUpdatesUnsupported && (
        <Text style={styles.warning}>{t(language, "workspace.subscribeUnsupported")}</Text>
      )}
      {errorText !== undefined && <Text style={styles.error}>{errorText}</Text>}
    </>
  );

  const list = (
    <ScrollView
      style={styles.container}
      contentContainerStyle={[styles.content, { paddingTop: insets.top + 18 }]}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={handleRefresh}
          tintColor={theme.colors.primary}
        />
      }
    >
      <View style={styles.titleRow}>
        <Text style={[styles.title, styles.titleFill]} numberOfLines={1}>
          {t(language, "workspace.title")}
        </Text>
        {where !== undefined && <MachineSwitcherButton variant="pill" />}
        <TouchableOpacity
          style={[styles.addTab, (selected === undefined || terminalBusy) && styles.addTabOff]}
          disabled={selected === undefined || terminalBusy}
          onPress={() => setTabSheet(true)}
          accessibilityRole="button"
          accessibilityLabel={t(language, "workspace.addTabTitle")}
        >
          <Icon name="plus" size={16} color={theme.colors.text} />
          <Text style={styles.addTabText}>
            {terminalBusy
              ? t(language, "workspace.openingTerminal")
              : t(language, "workspace.addTab")}
          </Text>
        </TouchableOpacity>
      </View>
      {!wide && <SectionSwitch section={section} language={language} onPick={setSection} />}
      {view.loading && view.projects.length === 0 && (
        <View style={styles.center}>
          <ActivityIndicator
            color={theme.colors.primary}
            accessibilityLabel={t(language, "workspace.loading")}
          />
        </View>
      )}

      {statusLines}
      <AttentionCards />

      {view.projects.length === 0 && !view.loading ? (
        <Text style={styles.empty}>{t(language, "dashboard.noProjects")}</Text>
      ) : (
        <ProjectPicker
          projects={view.projects}
          selected={view.selectedProject}
          onSelect={selectProject}
          sidesOf={where === undefined ? undefined : chipSides}
          elsewhere={(where?.other?.projects ?? []).filter(
            (name) => !view.projects.some((candidate) => candidate.name === name),
          )}
          onElsewhere={(name) => where?.openProject(name)}
        />
      )}

      {selected !== undefined && (
        <ProjectSection
          project={selected}
          language={language}
          client={client}
          panes={panesForSelectedTerminal}
          panesTabId={view.panesTabId}
          chatNames={chatNames?.names}
          chatBusy={chatBusy}
          notice={notice}
          onOpenTab={(tab) => openTab(selected.name, tab)}
          renamingId={renaming?.id}
          renameField={renameField}
          onRenameTab={(tab) => startRename(tab.id, tab.title)}
          onCloseLaptopTab={(tab) => confirmCloseLaptopTab(tab.id, tab.title)}
          onOpenPane={openPane}
          onOpenChat={(name) => void openChat(chatNames?.project ?? selected.name, name)}
          where={where}
          onRenameThere={(tab) => startRename(tab.id, tab.title, true)}
          onCloseThere={(tab) => confirmCloseLaptopTab(tab.id, tab.title, true)}
        />
      )}
      {selected !== undefined && <WorkspaceSessions project={selected.name} />}
      {selected !== undefined && <ProjectAccessLine project={selected.name} />}
      <PhoneProjectsLink />
    </ScrollView>
  );

  // Phone: Changes is a section of Workspace (the bottom bar stays), [Files | Changes].
  if (!wide && section === "changes") {
    return (
      <View style={styles.root}>
        <View style={[styles.sectionTop, { paddingTop: insets.top + 18 }]}>
          <Text style={[styles.title, styles.titleGap]}>{t(language, "workspace.title")}</Text>
          <SectionSwitch section={section} language={language} onPick={setSection} />
        </View>
        <ChangesScreen
          sessionId={changesSession}
          embedded
          project={view.selectedProject ?? undefined}
        />
      </View>
    );
  }

  return (
    // One tree for both layouts: the inline content sits in the same slot
    // whether the wide header or the phone's back chip is above it, so
    // crossing the breakpoint never remounts it (Review Focus 2).
    <View style={styles.root}>
      <View style={[styles.column, wide && styles.columnWide]}>
        {layout.showTools && (
          // Mirrored like the top bar: the reading direction, never a
          // reversed row (native already forces RTL).
          <View style={{ direction: split.direction }}>
            <WorkspaceTabStrip
              language={language}
              tabs={stripTabs}
              activeId={activeId}
              exitedIds={
                new Set(
                  stripTabs
                    .filter((tab) => tabStatusDot(tab, view.panes, view.panesTabId) === "exited")
                    .map((tab) => tab.id),
                )
              }
              plusDisabled={view.projects.length === 0 || terminalBusy}
              onPlus={() =>
                setPlus(
                  view.projects.length > 1
                    ? { step: "project" }
                    : selected === undefined
                      ? undefined
                      : { step: "tool", project: selected.name },
                )
              }
              onSelectTab={selectTab}
              onCloseTab={closeTab}
              onTabActions={(tab) => setTabActions(tab)}
              onCloseLaptopTab={(tab) => confirmCloseLaptopTab(tab.id, tab.title)}
              chatNames={chatNames?.names}
              chatBusy={chatBusy}
              onOpenChat={(name) => {
                const owner = chatNames?.project ?? selected?.name;
                if (owner !== undefined) void openChat(owner, name);
              }}
              panes={
                activeTerminal !== undefined && view.panesTabId === activeTerminal
                  ? view.panes.map((pane) => pane.paneKey)
                  : []
              }
              activePane={paneKey}
              onSelectPane={(pane) => {
                if (activeTerminal === undefined) return;
                openWorkspaceTab(
                  router,
                  workspaceTarget(kind, { id: activeTerminal, kind: "terminal", paneKey: pane }),
                );
              }}
            />
            {(renameField !== null ||
              view.stale ||
              view.liveUpdatesUnsupported ||
              errorText !== undefined ||
              notice !== undefined) && (
              <View style={styles.wideNotices}>
                {renameField}
                {statusLines}
                {notice !== undefined && (
                  <Text selectable style={styles.error}>
                    {isMessageKey(notice) ? t(language, notice) : notice}
                  </Text>
                )}
              </View>
            )}
          </View>
        )}
        {layout.showBack && (
          <TouchableOpacity
            style={[styles.back, { paddingTop: insets.top + 10 }]}
            onPress={backToList}
            accessibilityRole="button"
          >
            <View style={styles.backRow}>
              <Icon name="back" size={18} color={theme.colors.primary} />
              <Text style={styles.backText}>{t(language, "workspace.back")}</Text>
            </View>
          </TouchableOpacity>
        )}
        {layout.showList && list}
        {layout.paneKey !== undefined && active !== undefined && (
          <View style={[styles.paneHost, { direction: split.paneDirection }]}>
            <InlineTab
              key={layout.paneKey}
              tab={active}
              paneKey={paneKey}
              project={project}
              language={language}
              filesAside={filesAside}
              planDock={planDock}
            />
          </View>
        )}
        <ToolGrid
          visible={tabSheet}
          title={t(language, "workspace.addTabTitle")}
          items={toolItems()}
          onClose={() => setTabSheet(false)}
        />
        <ActionSheet
          visible={plus?.step === "project"}
          title={t(language, "workspace.newTabProject")}
          actions={view.projects.map((candidate) => ({
            key: candidate.name,
            // Server-originated text: shown verbatim.
            label: candidate.name,
            onPress: () => setPlus({ step: "tool", project: candidate.name }),
          }))}
          onClose={() => setPlus((now) => (now?.step === "project" ? undefined : now))}
        />
        <ToolGrid
          visible={plus?.step === "tool"}
          title={t(language, "workspace.newTab")}
          items={plus?.step === "tool" ? toolItems(plus.project) : []}
          onClose={() => setPlus(undefined)}
        />
        <ActionSheet
          visible={tabActions !== undefined}
          title={tabActions?.label ?? ""}
          actions={
            tabActions === undefined
              ? []
              : [
                  {
                    key: "rename",
                    label: t(language, "workspace.rename"),
                    onPress: () => startRename(tabActions.id, tabActions.title),
                  },
                  {
                    key: "close",
                    label: t(language, "workspace.closeConfirm"),
                    onPress: () => confirmCloseLaptopTab(tabActions.id, tabActions.title),
                  },
                ]
          }
          onClose={() => setTabActions(undefined)}
        />
        {layout.showEmpty && (
          <View style={styles.emptyPane}>
            <Text style={styles.empty}>
              {view.loading && view.projects.length === 0
                ? t(language, "workspace.loading")
                : view.projects.length === 0
                  ? t(language, "dashboard.noProjects")
                  : t(language, "workspace.pickTab")}
            </Text>
          </View>
        )}
      </View>
    </View>
  );
}

/** Workspace's two sections on a phone: the project's files and tabs, or its git changes. */
function SectionSwitch(props: {
  section: "files" | "changes";
  language: Language;
  onPick(section: "files" | "changes"): void;
}) {
  return (
    <SegmentTabs
      tall
      label={t(props.language, "workspace.sections")}
      tabs={(
        [
          ["files", t(props.language, "workspace.sectionFiles")],
          ["changes", t(props.language, "nav.changes")],
        ] as const
      ).map(([value, label]) => ({
        key: value,
        label,
        selected: props.section === value,
        onPress: () => props.onPick(value),
      }))}
    />
  );
}

/** The active tab's content, inline. A terminal tab waits for its pane
 *  inventory before it mounts the pane (and its one attach). */
function InlineTab(props: {
  tab: WorkspaceTabItem;
  paneKey: string | undefined;
  project: string;
  language: Language;
  filesAside: boolean;
  planDock: boolean;
}) {
  const { tab } = props;
  if (tab.kind === "terminal") {
    if (props.paneKey === undefined) {
      return <Text style={styles.status}>{t(props.language, "session.attaching")}</Text>;
    }
    return (
      <TerminalPane
        paneKey={props.paneKey}
        tabId={tab.id}
        embedded
        project={props.project}
        filesAside={props.filesAside}
        planDock={props.planDock}
      />
    );
  }
  if (tab.kind === "docker") return <DockerScreen project={props.project} />;
  if (tab.kind === "api") return <ApiScreen project={props.project} />;
  return <ChangesScreen sessionId={undefined} embedded project={props.project} />;
}

function ProjectSection(props: {
  project: WorkspaceProjectView;
  language: Language;
  client: ReturnType<typeof useRpcClient>;
  panes: { paneKey: string; exited: boolean }[] | undefined;
  panesTabId: string | undefined;
  chatNames: string[] | undefined;
  chatBusy: boolean;
  notice: string | undefined;
  onOpenTab: (tab: MobileWorkspaceTab) => void;
  renamingId: string | undefined;
  renameField: ReactNode;
  onRenameTab: (tab: MobileWorkspaceTab) => void;
  onCloseLaptopTab: (tab: MobileWorkspaceTab) => void;
  onOpenPane: (tabId: string, paneKey: string) => void;
  onOpenChat: (name: string) => void;
  /** Two machines: what the other one has open in this project too. */
  where: WhereHere | undefined;
  onRenameThere: (tab: MobileWorkspaceTab) => void;
  onCloseThere: (tab: MobileWorkspaceTab) => void;
}) {
  const { language, where } = props;
  const names = terminalNames(props.project.tabs, language);
  const heading = (side: Side) =>
    t(language, side === "laptop" ? "where.openLaptop" : "where.openPhone");
  const other = where?.other;
  const theirs = other?.tabs.filter((tab) => tab.project === props.project.name) ?? [];
  const theirNames = terminalNames(theirs, language);
  const filesPane = filesPaneFor(props.project.tabs);
  return (
    <View style={styles.section}>
      {props.notice !== undefined && (
        <Text selectable style={styles.error}>
          {isMessageKey(props.notice) ? t(language, props.notice) : props.notice}
        </Text>
      )}

      <View style={styles.tabs}>
        {where === undefined ? (
          <Text style={styles.sectionTitle}>{t(language, "workspace.openOnLaptop")}</Text>
        ) : (
          <MachineHeading side={where.here} text={heading(where.here)} />
        )}
        {props.project.tabs.length === 0 ? (
          <Text style={styles.empty}>{t(language, "workspace.noTabs")}</Text>
        ) : (
          props.project.tabs.map((tab) => {
            const model = tabRowModel(
              tab,
              language,
              props.panesTabId === tab.id && props.panes !== undefined
                ? props.panes.length
                : undefined,
            );
            return (
              <View key={tab.id}>
                <View style={styles.row}>
                  <TouchableOpacity
                    style={styles.rowMain}
                    onPress={() => props.onOpenTab(tab)}
                    accessibilityRole="button"
                  >
                    <Icon
                      name={model.icon}
                      size={18}
                      color={
                        model.tone === "accent"
                          ? theme.colors.accent
                          : model.tone === "success"
                            ? theme.colors.success
                            : theme.colors.textMuted
                      }
                    />
                    <View style={styles.rowText}>
                      <Text style={styles.rowLabel} numberOfLines={1}>
                        {(where === undefined ? undefined : names.get(tab.id)) ?? model.title}
                      </Text>
                      <Text style={styles.rowSub} numberOfLines={1}>
                        {model.subtitle}
                      </Text>
                    </View>
                  </TouchableOpacity>
                  <IconButton
                    icon="pencil"
                    size={40}
                    iconSize={16}
                    color={theme.colors.textMuted}
                    label={t(language, "workspace.renameTab", { title: tab.title })}
                    onPress={() => props.onRenameTab(tab)}
                  />
                  <IconButton
                    icon="close"
                    size={40}
                    iconSize={16}
                    color={theme.colors.textMuted}
                    label={t(language, "workspace.closeTab", { title: tab.title })}
                    onPress={() => props.onCloseLaptopTab(tab)}
                  />
                </View>
                {props.renamingId === tab.id && props.renameField}
                {tab.kind === "terminal" && props.panesTabId === tab.id && (
                  <View style={styles.paneList}>
                    <Text style={styles.sectionTitle}>{t(language, "workspace.panes.title")}</Text>
                    {props.panes === undefined || props.panes.length === 0 ? (
                      <Text style={styles.empty}>{t(language, "workspace.panes.empty")}</Text>
                    ) : (
                      props.panes.map((pane) => (
                        <TouchableOpacity
                          key={pane.paneKey}
                          style={styles.paneRow}
                          onPress={() => props.onOpenPane(tab.id, pane.paneKey)}
                          accessibilityRole="button"
                        >
                          <Text style={styles.paneLabel}>{pane.paneKey}</Text>
                          <Text style={styles.rowSub}>
                            {t(
                              language,
                              pane.exited ? "workspace.panes.exited" : "workspace.panes.live",
                            )}
                          </Text>
                        </TouchableOpacity>
                      ))
                    )}
                  </View>
                )}
              </View>
            );
          })
        )}
      </View>

      {where !== undefined && other?.projects.includes(props.project.name) === true && (
        <View style={styles.tabs}>
          <MachineHeading
            side={where.there}
            text={heading(where.there)}
            note={asOf(language, where)}
          />
          {theirs.length === 0 && (
            <Text style={styles.empty}>{t(language, "where.nothingOpen")}</Text>
          )}
          {theirs.map((tab) => {
            const model = tabRowModel(tab, language);
            return (
              <View key={tab.id}>
                <View style={styles.row}>
                  <TouchableOpacity
                    style={styles.rowMain}
                    onPress={() =>
                      tab.kind === "terminal"
                        ? where.openTab(tab.id)
                        : where.openProject(props.project.name)
                    }
                    accessibilityRole="button"
                  >
                    <Icon name={model.icon} size={18} color={SIDE_COLOR[where.there]} />
                    <View style={styles.rowText}>
                      <Text style={styles.rowLabel} numberOfLines={1}>
                        {theirNames.get(tab.id) ?? model.title}
                      </Text>
                    </View>
                  </TouchableOpacity>
                  {!where.old && (
                    <>
                      <IconButton
                        icon="pencil"
                        size={40}
                        iconSize={16}
                        color={theme.colors.textMuted}
                        label={t(language, "workspace.renameTab", { title: tab.title })}
                        onPress={() => props.onRenameThere(tab)}
                      />
                      <IconButton
                        icon="close"
                        size={40}
                        iconSize={16}
                        color={theme.colors.textMuted}
                        label={t(language, "workspace.closeTab", { title: tab.title })}
                        onPress={() => props.onCloseThere(tab)}
                      />
                    </>
                  )}
                </View>
                {props.renamingId === tab.id && props.renameField}
              </View>
            );
          })}
        </View>
      )}

      {props.chatNames !== undefined && (
        <View style={styles.tabs}>
          {props.chatNames.length === 0 ? (
            <Text style={styles.empty}>{t(language, "workspace.chatUnavailable")}</Text>
          ) : (
            props.chatNames.map((name) => (
              <TouchableOpacity
                key={name}
                style={styles.chatRow}
                disabled={props.chatBusy}
                onPress={() => props.onOpenChat(name)}
                accessibilityRole="button"
              >
                {/* Server-originated text: shown verbatim. */}
                <Text style={styles.rowLabel}>{name}</Text>
              </TouchableOpacity>
            ))
          )}
        </View>
      )}

      <View style={styles.tabs}>
        <View style={styles.filesHead}>
          <Text style={styles.sectionTitle}>{t(language, "workspace.files")}</Text>
          {where !== undefined && <MachineTag side={where.here} plain />}
        </View>
        {filesPane === undefined ? (
          <Text style={styles.empty}>{t(language, "workspace.filesNeedTerminal")}</Text>
        ) : (
          <FileList
            key={`${props.project.name}:${filesPane}`}
            client={props.client}
            paneKey={filesPane}
            language={language}
          />
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: theme.colors.background },
  titleGap: { marginBottom: 12 },
  titleFill: { flex: 1, minWidth: 0 },
  filesHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  sectionTop: { paddingHorizontal: 16, paddingBottom: 8 },
  sectionBar: {
    flexDirection: "row",
    gap: 4,
    padding: 3,
    borderRadius: 12,
    backgroundColor: theme.colors.surfaceAlt,
    marginBottom: 12,
  },
  sectionBtn: {
    flex: 1,
    minHeight: 44,
    borderRadius: 9,
    alignItems: "center",
    justifyContent: "center",
  },
  sectionOn: { backgroundColor: theme.colors.selected },
  sectionText: { color: theme.colors.textMuted, fontFamily: theme.font.semibold, fontSize: 14 },
  sectionTextOn: { color: theme.colors.text },
  // The desktop's content measure; a phone is narrower than it anyway.
  column: { flex: 1, width: "100%", maxWidth: 1180, alignSelf: "center" },
  // The wide Workspace uses the whole content width: the tab strip, the
  // Files tree, the terminal and the plan dock run edge to edge.
  columnWide: { maxWidth: "100%" },
  wideNotices: { paddingHorizontal: 20, paddingVertical: 8, gap: 8 },
  paneHost: { flex: 1, minHeight: 0 },
  emptyPane: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24 },
  back: { paddingHorizontal: 14, paddingBottom: 10, backgroundColor: theme.colors.ground },
  backRow: { flexDirection: "row", alignItems: "center", gap: 4, minHeight: 48 },
  backText: { color: theme.colors.primary, fontFamily: theme.font.semibold, fontSize: 14 },
  status: { color: theme.colors.warning, padding: theme.spacing.sm },
  container: { flex: 1, backgroundColor: theme.colors.background },
  content: { paddingHorizontal: 20, paddingTop: 8, paddingBottom: 20, gap: 14 },
  titleRow: {
    gap: 10,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  title: { ...theme.type.display, color: theme.colors.text },
  addTab: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 14,
    borderRadius: theme.radius.control,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface,
  },
  addTabOff: { opacity: 0.45 },
  addTabText: { ...theme.type.button, color: theme.colors.text },
  center: { alignItems: "center", padding: theme.spacing.lg },
  section: { gap: theme.spacing.md },
  sectionTitle: { ...theme.type.sectionLabel, color: theme.colors.textDim },
  tabs: { gap: 6 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 10,
    paddingStart: 12,
    paddingEnd: 6,
    borderRadius: theme.radius.card,
    borderWidth: 1,
    borderColor: theme.colors.hairline,
    backgroundColor: theme.colors.surface,
  },
  rowMain: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 10 },
  rowText: { flex: 1, minWidth: 0 },
  rowLabel: { ...theme.type.rowTitle, color: theme.colors.text },
  rowSub: { ...theme.type.meta, color: theme.colors.textMuted },
  chatRow: {
    minHeight: 46,
    justifyContent: "center",
    paddingHorizontal: 12,
    borderRadius: theme.radius.card,
    borderWidth: 1,
    borderColor: theme.colors.hairline,
    backgroundColor: theme.colors.surface,
  },
  paneList: { paddingStart: theme.spacing.md, gap: theme.spacing.sm, marginTop: theme.spacing.sm },
  paneRow: {
    backgroundColor: theme.colors.surfaceAlt,
    borderRadius: theme.radius.sm,
    padding: theme.spacing.sm,
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  paneLabel: { ...theme.type.mono, color: theme.colors.text },
  empty: { color: theme.colors.textMuted, fontSize: theme.font.size.sm },
  warning: { color: theme.colors.warning, fontSize: theme.font.size.sm },
  error: { color: theme.colors.danger, fontSize: theme.font.size.sm },
});
