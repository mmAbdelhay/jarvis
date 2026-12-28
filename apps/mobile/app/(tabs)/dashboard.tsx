import { MoveWorkLink } from "@/components/WorkTransfers";
import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ActiveList } from "@/components/ActiveList";
import { ActiveTable } from "@/components/ActiveTable";
import { AwakeToggle } from "@/components/AwakeToggle";
import { NewSessionSheet } from "@/components/NewSessionSheet";
import { LockedPanel } from "@/components/OfflineGate";
import { ProjectToolRow } from "@/components/ProjectToolRow";
import { SyncRow } from "@/components/SyncRow";
import { ReviewsSection } from "@/components/ReviewsSection";
import { ThisPhoneAlertsCard } from "@/components/ThisPhoneAlertsCard";
import { TodosSection } from "@/components/TodosSection";
import { Icon } from "@/components/Icon";
import { IconButton } from "@/components/IconButton";
import { MachineSwitcherButton } from "@/components/MachineSwitcher";
import { MetricStrip } from "@/components/MetricStrip";
import { type AwakeStatus, createAwakeStore } from "@/lib/awake-store";
import { type ChangeCountsView, createChangeCountsStore } from "@/lib/change-counts";
import type { ConnectionView } from "@/lib/connection-store";
import { machinePillModel } from "@/lib/connection-pill";
import type { DashboardView } from "@/lib/dashboard-store";
import { createDashboardStore } from "@/lib/dashboard-store";
import { workingCount } from "@/lib/home-active";
import { createHomeStore, type HomeView } from "@/lib/home-store";
import { homeTopInsets } from "@/lib/home-insets";
import { answerPane, PANE_PREFIX, paneRoute } from "@/lib/pane-attention";
import { PROJECT_TOOLS, type ProjectTool, THIS_PHONE_TOOLS } from "@/lib/home-wide";
import { isThisPhone } from "@/lib/this-phone";
import { dialogs } from "@/lib/dialog";
import { STRINGS, t } from "@/lib/i18n";
import type { MessageKey } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { loadProjectChoices } from "@/lib/new-session";
import { ExpiryCard } from "@/components/ExpiryCard";
import { GetStarted, useStartSteps } from "@/components/PhoneEmptyProjects";
import { loadScreenMachine } from "@/lib/machine-store-instance";
import {
  createReviewsStore,
  type ReviewsState,
  reviewRoute,
  reviewsHomeModel,
} from "@/lib/reviews-store";
import { useConnectionStore, useMachineId, useRpcClient } from "@/lib/rpc-context";
import { createAppTodosStore } from "@/lib/todos-shared";
import { useOfflineLock } from "@/lib/use-offline-lock";
import type { TodosState } from "@/lib/todos-store";
import { useReconnectReload } from "@/lib/use-reconnect-reload";
import { usePhoneUpdateSelect } from "@/lib/phone-update-context";
import type { PhoneUpdateView } from "@/lib/phone-update-types";
import { openSession, sessionTarget } from "@/lib/session-nav";
import { answerPrompt } from "@/lib/session-prompt";
import { theme } from "@/lib/theme";
import type { Side } from "@/lib/transfer";
import { running } from "@/lib/where";
import { type WhereHere, useWhere } from "@/lib/where-context";
import { updateBannerText } from "@/lib/update-view";
import { useLayoutClass } from "@/lib/use-layout-class";
import { contentWidth, homeSideBySide } from "@/lib/wide-breakpoints";
import { WIDE_PANEL_MAX_WIDTH } from "@/lib/wide-panel";
import type { ProjectSummary } from "@/lib/dashboard-store";
import { HomeTop } from "@/screens/HomeTop";

function isMessageKey(value: string): value is MessageKey {
  return Object.hasOwn(STRINGS, value);
}

export default function DashboardScreen() {
  const language = useLanguage();
  const router = useRouter();
  const client = useRpcClient();
  const machineId = useMachineId();
  const connectionStore = useConnectionStore();
  const store = useMemo(() => createDashboardStore({ client }), [client]);
  const [view, setView] = useState<DashboardView>(store.get());
  const homeStore = useMemo(() => createHomeStore({ client }), [client]);
  const updateBanner = usePhoneUpdateSelect(
    useCallback((view: PhoneUpdateView) => updateBannerText(view, language), [language]),
  );
  const openUpdates = useCallback(() => {
    router.push({ pathname: "/settings", params: { section: "updates" } });
  }, [router]);
  const [home, setHome] = useState<HomeView>(homeStore.get());
  const countsStore = useMemo(() => createChangeCountsStore({ client }), [client]);
  const [counts, setCounts] = useState<ChangeCountsView>(countsStore.get());
  // REVIEWS above SESSIONS: the laptop's watched PRs, live via reviews:changed.
  const reviewsStore = useMemo(() => createReviewsStore({ client }), [client]);
  const [reviews, setReviews] = useState<ReviewsState>({});
  // TODOS next to REVIEWS: the laptop's Today points, live via todos:changed.
  const todosStore = useMemo(() => createAppTodosStore(client, machineId), [client, machineId]);
  const offlineLock = useOfflineLock();
  const [todos, setTodos] = useState<TodosState>({});
  useReconnectReload(() => void todosStore.load());
  // Keep awake: the laptop's stay-awake switch, live via awake:changed.
  const awakeStore = useMemo(() => createAwakeStore({ client }), [client]);
  const [awake, setAwake] = useState<{ status?: AwakeStatus; busy: boolean }>({ busy: false });
  const [connection, setConnection] = useState<ConnectionView>(connectionStore.get());
  // The paired computer's display name — read from the same
  // this-screen's-machine source `settings.tsx` uses (item 3):
  // there is no store dedicated to this, only the Settings screen's own
  // read, so the Dashboard's connection pill reads it directly rather than
  // standing up a second `SettingsStore` just for one field.
  const [laptopName, setLaptopName] = useState<string | undefined>(undefined);
  const [refreshing, setRefreshing] = useState(false);
  const [terminalBusy, setTerminalBusy] = useState(false);
  const [terminalError, setTerminalError] = useState<string | undefined>(undefined);
  // The New terminal / New session sheet (both layouts).
  const [sheet, setSheet] = useState<"session" | "terminal" | undefined>(undefined);
  const [choices, setChoices] = useState<ProjectSummary[] | null | undefined>(undefined);
  const insets = useSafeAreaInsets();
  // Wide: the WideShell top bar replaces the phone header (brand,
  // connection pill, History and Settings buttons) and the panels sit in a
  // grid; phone stacks headline, metrics, quick actions, Active, Projects.
  const layout = useLayoutClass();
  const wide = layout.kind === "wide";
  const { width } = useWindowDimensions();
  useFocusEffect(
    useCallback(() => {
      setView(store.get());
      const unsubscribe = store.subscribe(setView);
      store.focus();
      // A restart of this phone's Linux leaves the last scan's agents listed until it looks again.
      if (isThisPhone(machineId)) void client.call("sessions:refresh", []);
      setHome(homeStore.get());
      const unsubscribeHome = homeStore.subscribe(setHome);
      homeStore.focus();
      setCounts(countsStore.get());
      const unsubscribeCounts = countsStore.subscribe(setCounts);
      // The phone's ActiveList and the wide Active table both read the counts.
      countsStore.focus();
      const unsubscribeReviews = reviewsStore.subscribe(() =>
        setReviews({ ...reviewsStore.state }),
      );
      void reviewsStore.load();
      const unsubscribeTodos = todosStore.subscribe(() => setTodos({ ...todosStore.state }));
      void todosStore.load();
      const syncAwake = () =>
        setAwake({ status: awakeStore.state.status, busy: awakeStore.state.busy });
      const unsubscribeAwake = awakeStore.subscribe(syncAwake);
      void awakeStore.load();
      setConnection(connectionStore.get());
      const unsubscribeConnection = connectionStore.subscribe(setConnection);
      let cancelled = false;
      void loadScreenMachine(machineId).then(
        (loaded) => {
          if (!cancelled) setLaptopName(loaded?.record.laptopName);
        },
        // A failed read has its own route, _layout.tsx's connect to /pair:
        // the pill just stays without a name.
        () => console.warn("dashboard: reading this machine failed"),
      );
      return () => {
        unsubscribe();
        store.blur();
        unsubscribeHome();
        homeStore.blur();
        unsubscribeCounts();
        countsStore.blur();
        unsubscribeReviews();
        unsubscribeTodos();
        unsubscribeAwake();
        unsubscribeConnection();
        cancelled = true;
      };
    }, [
      client,
      store,
      homeStore,
      countsStore,
      reviewsStore,
      todosStore,
      awakeStore,
      connectionStore,
      machineId,
    ]),
  );
  // The sessions a question could be waiting in: Jarvis's own live ones.
  // A row found by the process scan has no terminal to answer through.
  const liveIds = view.sessions
    .filter(
      (session) =>
        session.origin !== "external" &&
        (session.state === "running" || session.state === "waiting"),
    )
    .map((session) => session.id);
  const liveKey = liveIds.join("\n");
  // biome-ignore lint/correctness/useExhaustiveDependencies: keyed by the id list's contents, not its identity.
  useEffect(() => {
    homeStore.setLiveSessions(liveIds);
  }, [homeStore, liveKey]);
  const refresh = useCallback(() => {
    setRefreshing(true);
    void store.refresh().finally(() => setRefreshing(false));
  }, [store]);
  const openProjectTerminal = useCallback(
    async (projectName: string): Promise<boolean> => {
      setTerminalError(undefined);
      setTerminalBusy(true);
      const outcome = await store.openTerminal(projectName);
      setTerminalBusy(false);
      if (outcome.ok) {
        router.push({
          pathname: "/terminal/[paneKey]",
          params: { paneKey: outcome.tabId, tabId: outcome.tabId },
        });
        return true;
      }
      setTerminalError(isMessageKey(outcome.text) ? t(language, outcome.text) : outcome.text);
      return false;
    },
    [store, router, language],
  );
  const where = useWhere();
  const there = running(where?.other?.sessions ?? []).length;
  const countsOf = (own: number) =>
    where?.other === undefined
      ? undefined
      : where.here === "laptop"
        ? { laptop: own, phone: there }
        : { laptop: there, phone: own };
  const pill = machinePillModel(connection, laptopName);
  const connected = connection.state === "open";
  const pillText = pill.label.kind === "name" ? pill.label.name : t(language, pill.label.key);
  const startThere = async (on: WhereHere, project: string): Promise<boolean> => {
    setTerminalError(undefined);
    setTerminalBusy(true);
    const outcome = await on.start(project);
    setTerminalBusy(false);
    if (!outcome.ok) {
      setTerminalError(isMessageKey(outcome.text) ? t(language, outcome.text) : outcome.text);
    }
    return outcome.ok;
  };
  const now = Date.now();
  const openSheet = useCallback(
    (mode: "session" | "terminal") => {
      setTerminalError(undefined);
      setChoices(undefined);
      setSheet(mode);
      void loadProjectChoices(client).then((loaded) =>
        setChoices(loaded.ok ? loaded.projects : null),
      );
    },
    [client],
  );
  const startSteps = useStartSteps(
    isThisPhone(machineId),
    view.loading ? undefined : view.projects,
  );
  // One project: New terminal skips the sheet and opens straight into it.
  const newTerminal = () => {
    const only = view.projects.length === 1 ? view.projects[0] : undefined;
    if (only !== undefined && where?.other === undefined) void openProjectTerminal(only.name);
    else openSheet("terminal");
  };
  const runTool = (project: string, tool: ProjectTool) => {
    const name = encodeURIComponent(project);
    // A terminal attaches on the laptop at once: ask first, so a mis-tap does nothing.
    if (tool === "terminal")
      dialogs.confirm({
        title: t(language, "home.terminalConfirm", { project }),
        cancelText: t(language, "common.cancel"),
        confirmText: t(language, "home.terminalOpen"),
        onConfirm: () => void openProjectTerminal(project),
      });
    else if (tool === "docker") router.push(`/docker/${name}`);
    else if (tool === "api") router.push(`/api/${name}`);
    else if (tool === "browser") router.push(`/phone-browser/${name}`);
    else router.push(`/sidecars/${name}`);
  };
  const content = contentWidth(width, layout.compact ? "rail" : "full");
  const inner = Math.min(content - 64, WIDE_PANEL_MAX_WIDTH);
  const openById = (id: string) =>
    id.startsWith(PANE_PREFIX)
      ? router.push(paneRoute(id.slice(PANE_PREFIX.length)))
      : openSession(router, sessionTarget(layout.kind, id, "elsewhere"));
  const answer = async (
    sessionId: string,
    index: number,
    label: string,
    digest: string | undefined,
  ) => {
    const outcome = sessionId.startsWith(PANE_PREFIX)
      ? await answerPane(client, sessionId.slice(PANE_PREFIX.length), index, label, digest)
      : await answerPrompt(client, sessionId, index, label);
    if (outcome === "answered") homeStore.dismiss(sessionId);
    return outcome;
  };
  // This phone's Linux has no laptop to keep awake.
  const awakeToggle = isThisPhone(machineId) ? null : (
    <AwakeToggle
      language={language}
      status={awake.status}
      busy={awake.busy}
      onToggle={() => void awakeStore.toggle()}
    />
  );
  // A fresh This phone: the steps still open, in one card.
  const addWork = <GetStarted steps={startSteps} />;
  // Its own "Sign in to GitHub" would say the same thing twice.
  const reviewsSection = !startSteps.includes("github") && (
    <ReviewsSection
      language={language}
      model={reviewsHomeModel({
        status: reviews.status,
        statusUnsupported: reviews.statusUnsupported === true,
        items: reviews.items,
      })}
      now={now}
      onOpen={(key) => router.push(reviewRoute(key))}
      onAll={() => router.push("/reviews")}
    />
  );
  const todosCard = (
    <TodosSection
      language={language}
      snapshot={todos.snapshot}
      now={new Date(now)}
      failed={todos.error?.code === "updateFailed"}
      offline={todos.offline === true}
      onOpen={(id) => router.push({ pathname: "/todos/[id]", params: { id } })}
      onCheck={(id) => void todosStore.setDone(id, true)}
      onAll={() => router.push("/todos")}
    />
  );
  // Cached titles: not drawn once the offline grace has passed.
  const todosSection =
    offlineLock === "locked" ? (
      <LockedPanel />
    ) : offlineLock === "open" ? (
      <>
        {todosCard}
        <SyncRow />
      </>
    ) : null;
  const tagsOf = (project: string): Side[] => {
    const sides = where?.sidesOf(project) ?? [];
    // It is listed here, so it is here, heard back or not.
    return where === undefined || sides.includes(where.here) ? sides : [where.here, ...sides];
  };
  const topInsets = homeTopInsets(wide, insets.top);
  return (
    <View style={styles.container}>
      {topInsets.backdrop > 0 && (
        <View style={{ height: topInsets.backdrop, backgroundColor: theme.colors.ground }} />
      )}
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[styles.content, wide && styles.contentWide]}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={refresh}
            tintColor={theme.colors.accent}
          />
        }
      >
        {!wide && (
          <View style={styles.header}>
            <View style={styles.brandGroup}>
              <View
                style={styles.brandMark}
                accessibilityElementsHidden
                importantForAccessibility="no"
              >
                <Icon name="brand" size={16} color={theme.colors.primaryText} />
              </View>
              <Text style={styles.brand}>Jarvis</Text>
            </View>
            <View style={styles.headerEnd}>
              <MachineSwitcherButton variant="pill" />
              <IconButton
                icon="settings"
                iconSize={18}
                label={t(language, "nav.settings")}
                onPress={() => router.push("/settings")}
              />
            </View>
          </View>
        )}
        <ExpiryCard />
        {wide ? (
          <View style={styles.homeTopWide}>
            <HomeTop
              language={language}
              home={home}
              sessions={view.sessions}
              liveCount={liveIds.length}
              side={where?.here}
              now={now}
              wide={{
                connection:
                  pill.label.kind === "name"
                    ? t(language, "home.connectedTo", { name: pill.label.name })
                    : pillText,
                metrics: view.metrics,
                content,
                inner,
                onNewTerminal: newTerminal,
                onNewSession: () => openSheet("session"),
              }}
              onAnswer={answer}
              onOpen={openById}
              updateBanner={updateBanner}
              onOpenUpdates={openUpdates}
            />
            <View style={[styles.lower, homeSideBySide(content) && styles.lowerRow]}>
              <View style={[styles.activeStack, homeSideBySide(content) && styles.activeCol]}>
                {awakeToggle}
                <ThisPhoneAlertsCard />
                {reviewsSection}
                {todosSection}
                <ActiveTable
                  connected={connected}
                  language={language}
                  sessions={view.sessions}
                  counts={counts}
                  onOpen={openById}
                  onAll={() => router.push("/sessions")}
                />
                {where?.other !== undefined && (
                  <ActiveList
                    connected={connected}
                    language={language}
                    sessions={view.sessions}
                    counts={counts}
                    now={now}
                    onOpen={openById}
                    onAll={() => router.push("/sessions")}
                    where={where}
                    onlyThere
                  />
                )}
              </View>
              <View style={[styles.projectsCol, homeSideBySide(content) && styles.projectsColRow]}>
                <Text style={styles.sectionTitle}>
                  {t(language, "dashboard.projects").toUpperCase()}
                </Text>
                <MoveWorkLink />
                {addWork}
                {view.projects.length === 0 && !isThisPhone(machineId) && (
                  <Text style={styles.empty}>
                    {t(language, connected ? "dashboard.noProjects" : "dashboard.whenConnected")}
                  </Text>
                )}
                {view.projects.map((project) => (
                  <ProjectToolRow
                    key={project.name}
                    language={language}
                    name={project.name}
                    tools={isThisPhone(machineId) ? THIS_PHONE_TOOLS : PROJECT_TOOLS}
                    disabled={connection.state !== "open" || terminalBusy ? ["terminal"] : []}
                    onTool={(tool) => runTool(project.name, tool)}
                    // Beside the sessions the column is narrow: the buttons would cut the name.
                    stacked={homeSideBySide(content)}
                    {...(where === undefined ? {} : { sides: tagsOf(project.name) })}
                  />
                ))}
                {terminalError !== undefined && sheet === undefined && (
                  <Text style={styles.error}>{terminalError}</Text>
                )}
              </View>
            </View>
          </View>
        ) : (
          <>
            {/* Phone: the headline counts the agents found outside Jarvis too —
              they are working, even though no question can come from them. */}
            <HomeTop
              language={language}
              home={home}
              sessions={view.sessions}
              liveCount={workingCount(view.sessions) + there}
              counts={countsOf(workingCount(view.sessions))}
              side={where?.here}
              now={now}
              wide={undefined}
              onAnswer={answer}
              onOpen={openById}
              updateBanner={updateBanner}
              onOpenUpdates={openUpdates}
            />
            <MetricStrip language={language} metrics={view.metrics} />
            <View style={styles.quickActions}>
              <Pressable
                accessibilityRole="button"
                onPress={() => openSheet("session")}
                style={[styles.quickAction, styles.quickActionPrimary]}
              >
                <Icon name="plus" size={16} color={theme.colors.primaryText} />
                <Text style={[styles.quickActionText, styles.quickActionPrimaryText]}>
                  {t(language, "home.newSession")}
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                disabled={terminalBusy}
                onPress={newTerminal}
                style={[styles.quickAction, terminalBusy && styles.quickActionBusy]}
              >
                <Icon name="terminal" size={16} color={theme.colors.text} />
                <Text style={styles.quickActionText}>{t(language, "home.newTerminal")}</Text>
              </Pressable>
            </View>
            {awakeToggle}
            <ThisPhoneAlertsCard />
            {reviewsSection}
            {todosSection}
            <ActiveList
              connected={connected}
              language={language}
              sessions={view.sessions}
              counts={counts}
              now={now}
              onOpen={openById}
              onAll={() => router.push("/sessions")}
              where={where}
            />
            <View style={styles.projectsCol}>
              <Text style={styles.sectionTitle}>
                {t(language, "dashboard.projects").toUpperCase()}
              </Text>
              <MoveWorkLink />
              {addWork}
              {view.projects.length === 0 && !isThisPhone(machineId) && (
                <Text style={styles.empty}>
                  {t(language, connected ? "dashboard.noProjects" : "dashboard.whenConnected")}
                </Text>
              )}
              {view.projects.map((project) => (
                <ProjectToolRow
                  key={project.name}
                  language={language}
                  name={project.name}
                  tools={isThisPhone(machineId) ? THIS_PHONE_TOOLS : PROJECT_TOOLS}
                  disabled={connection.state !== "open" || terminalBusy ? ["terminal"] : []}
                  onTool={(tool) => runTool(project.name, tool)}
                  {...(where === undefined ? {} : { sides: tagsOf(project.name) })}
                  stacked
                />
              ))}
              {terminalError !== undefined && sheet === undefined && (
                <Text style={styles.error}>{terminalError}</Text>
              )}
            </View>
          </>
        )}
        {view.error?.kind === "remote" && (
          <Text style={[styles.error, wide && styles.errorWide]}>{view.error.text}</Text>
        )}
        <NewSessionSheet
          language={language}
          visible={sheet !== undefined}
          mode={sheet}
          projects={choices}
          busy={terminalBusy}
          error={terminalError}
          where={where?.other === undefined ? undefined : where}
          onPick={(name, side) =>
            void (
              where !== undefined && side === where.there
                ? startThere(where, name)
                : openProjectTerminal(name)
            ).then((ok) => {
              if (ok) setSheet(undefined);
            })
          }
          onAskJarvis={() => {
            setSheet(undefined);
            router.push("/voice");
          }}
          onClose={() => setSheet(undefined)}
        />
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: theme.colors.ground },
  scroll: { flex: 1 },
  content: { paddingHorizontal: 20, paddingTop: 8, paddingBottom: 16, gap: 16 },
  contentWide: { paddingTop: 28, paddingHorizontal: 32, paddingBottom: 28 },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingTop: 18,
    paddingBottom: 10,
    // The content gap (16) already separates the header from the body; the
    // mockup's header-to-body distance is 10 + 6.
    marginBottom: -10,
  },
  brandGroup: { flexDirection: "row", alignItems: "center", gap: 10 },
  headerEnd: { flexShrink: 1, flexDirection: "row", alignItems: "center", gap: 8 },
  brandMark: {
    width: 30,
    height: 30,
    borderRadius: 9,
    backgroundColor: theme.colors.accent,
    alignItems: "center",
    justifyContent: "center",
  },
  brand: { ...theme.type.brand, color: theme.colors.text },
  error: { color: theme.colors.danger, fontFamily: theme.font.body, fontSize: 12 },
  // Wide: under the grid, inside the same centred 1180 measure.
  errorWide: { width: "100%", maxWidth: WIDE_PANEL_MAX_WIDTH, alignSelf: "center" },
  homeTopWide: { width: "100%", maxWidth: WIDE_PANEL_MAX_WIDTH, alignSelf: "center", gap: 22 },
  lower: { gap: 18 },
  lowerRow: { flexDirection: "row", alignItems: "flex-start" },
  activeStack: { gap: 18 },
  activeCol: { flex: 3, minWidth: 0 },
  projectsCol: { gap: 8, minWidth: 0 },
  projectsColRow: { flex: 2 },
  sectionTitle: { ...theme.type.sectionLabelLarge, color: theme.colors.textMuted },
  empty: { ...theme.type.body, color: theme.colors.textMuted },
  // Phone: New session (primary) and New terminal, side by side.
  quickActions: { flexDirection: "row", gap: 8 },
  quickAction: {
    flex: 1,
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingHorizontal: 12,
    borderRadius: theme.radius.control,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface,
  },
  quickActionPrimary: { borderWidth: 0, backgroundColor: theme.colors.accent },
  quickActionBusy: { opacity: 0.5 },
  quickActionText: { color: theme.colors.text, fontFamily: theme.font.bold, fontSize: 14 },
  quickActionPrimaryText: { color: theme.colors.primaryText },
});
