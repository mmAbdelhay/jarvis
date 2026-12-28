import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Platform,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { KeyboardRoom } from "@/components/KeyboardRoom";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { BranchCard } from "@/components/changes/BranchCard";
import { BranchSheet } from "@/components/changes/BranchSheet";
import { CommitFooter } from "@/components/changes/CommitFooter";
import { DiffModeToggle } from "@/components/changes/DiffModeToggle";
import { DiffView } from "@/components/changes/DiffView";
import { FileList } from "@/components/changes/FileList";
import { ScreenHeader } from "@/components/ScreenHeader";
import { SessionPickerSheet } from "@/components/SessionPickerSheet";
import {
  changesProject,
  changesSessions,
  defaultChangesSession,
  failedText,
  noticeText,
  isProjectGitId,
  projectGitId,
  projectNames,
  sessionIdToReopen,
  shouldClearDraft,
} from "@/lib/changes-screen";
import { loadDiffMode, setDiffMode, type DiffMode } from "@/lib/prefs";
import { filePrefsStore } from "@/lib/prefs-file";
import { createChangesStore, ENDED_SESSION_NOTICE, type ChangesState } from "@/lib/changes-store";
import { t } from "@/lib/i18n";
import { keyboardBottomPadding } from "@/lib/keyboard-offset";
import { GithubSignInAgain } from "@/components/PhoneEmptyProjects";
import { useLanguage } from "@/lib/language-context";
import { isOnThisPhone } from "@/lib/on-this-phone";
import { useRpcClient } from "@/lib/rpc-context";
import { findRow, isActiveRow, mergeSessions } from "@/lib/sessions-merge";
import { createSessionsStore, type SessionsView } from "@/lib/sessions-store";
import { theme } from "@/lib/theme";
import { useKeyboardHeight } from "@/lib/use-keyboard-height";
import { useLayoutClass } from "@/lib/use-layout-class";

/** Git changes: the full-screen `/changes` route on a phone (with the
 *  session a detail link names, else the most recent one), or an inline
 *  Workspace tab on a wide screen. On a phone the header's subtitle names
 *  the session and opens a picker; wide and embedded keep a chip strip. */
export function ChangesScreen(props: {
  sessionId: string | undefined;
  embedded: boolean;
  /** "split" (the wide /changes route): the files column beside the diff.
   *  Default "stack": the phone screen and the Workspace tab. */
  layout?: "stack" | "split";
  /** This phone: the project to start on. */
  project?: string;
}) {
  const language = useLanguage();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const keyboardHeight = useKeyboardHeight();
  // The wide panel and the Workspace tab carry their own titles.
  const wideLayout = useLayoutClass().kind === "wide";
  const split = props.layout === "split" && wideLayout;
  const phoneHeader = !props.embedded && !wideLayout;
  const client = useRpcClient();
  const routeSessionId = props.sessionId;
  const sessionsStore = useMemo(() => createSessionsStore({ client }), [client]);
  const changesStore = useMemo(() => createChangesStore({ client }), [client]);
  const [sessions, setSessions] = useState<SessionsView>(sessionsStore.get());
  const [changes, setChanges] = useState<ChangesState>(changesStore.get());
  const [connection, setConnection] = useState(client.state());
  const [refreshing, setRefreshing] = useState(false);
  const [message, setMessage] = useState("");
  const [branchesOpen, setBranchesOpen] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  // Fix round 2 (New Breakage 1): the route id from a session-detail link
  // is consumed once, not on every refocus — otherwise it would keep
  // overriding any session the user picks afterward for the life of this
  // screen instance. See sessionIdToReopen's doc comment.
  const [diffMode, setDiffModeState] = useState<DiffMode>("unified");
  const consumedRouteIdRef = useRef<string | undefined>(undefined);

  // The viewer's saved diff layout; a failing read keeps "unified".
  useEffect(() => {
    if (!split) return;
    const locale = Intl.DateTimeFormat().resolvedOptions().locale;
    loadDiffMode(filePrefsStore, locale)
      .then(setDiffModeState)
      .catch(() => undefined);
  }, [split]);

  function chooseDiffMode(mode: DiffMode): void {
    setDiffModeState(mode);
    const locale = Intl.DateTimeFormat().resolvedOptions().locale;
    setDiffMode(filePrefsStore, locale, mode).catch(() => undefined);
  }

  // Only sessions the laptop's own list holds: git:changes resolves a
  // session through that list, so a History-only or imported session would
  // answer "I don't know a session with that id".
  const merged = useMemo(() => mergeSessions(changesSessions(sessions), []), [sessions]);
  // A project's own changes, since the work is often done in a terminal: always
  // on This phone, in Workspace when the project has no session to show, and
  // wherever there is no session at all. A link that names a session still
  // opens that session.
  const byProject =
    routeSessionId === undefined &&
    (isOnThisPhone() || props.project !== undefined || (!sessions.loading && merged.length === 0));
  const [projects, setProjects] = useState<string[]>([]);
  const [listing, setListing] = useState<"loading" | "ready" | "failed">("loading");
  const [listAttempt, setListAttempt] = useState(0);
  const [picked, setPicked] = useState<string>();
  const project = byProject ? changesProject(projects, picked ?? props.project) : undefined;
  useFocusEffect(
    // biome-ignore lint/correctness/useExhaustiveDependencies: listAttempt is Retry asking for the list again
    useCallback(() => {
      if (!byProject || connection !== "open") return;
      let live = true;
      void client.call("projects:list", [], { whenNotOpen: "reject" }).then((result) => {
        if (!live) return;
        if (result.ok) setProjects(projectNames(result.value));
        setListing(result.ok ? "ready" : "failed");
      });
      return () => {
        live = false;
      };
    }, [byProject, client, connection, listAttempt]),
  );
  useEffect(() => {
    if (project === undefined) return;
    const id = projectGitId(project);
    if (changes.sessionId !== id) changesStore.open(id);
  }, [project, changes.sessionId, changesStore]);

  // Fix round 1 (Important 2): the store's own `sessionId` survives
  // `close()` — only its subscriptions and visible data are torn down — so
  // reopening it here (or a route id from a session-detail link, once)
  // restores the session, the body and pull-to-refresh on every refocus.
  useFocusEffect(
    useCallback(() => {
      const unSessions = sessionsStore.subscribe(setSessions);
      const unChanges = changesStore.subscribe(setChanges);
      const unConnection = client.onState((state) => setConnection(state));
      setConnection(client.state());
      sessionsStore.focus();
      const toOpen = sessionIdToReopen(
        changesStore.get(),
        routeSessionId,
        consumedRouteIdRef.current,
      );
      if (routeSessionId !== undefined) consumedRouteIdRef.current = routeSessionId;
      if (toOpen !== undefined) changesStore.open(toOpen);
      setSessions(sessionsStore.get());
      setChanges(changesStore.get());
      return () => {
        unSessions();
        unChanges();
        unConnection();
        sessionsStore.blur();
        changesStore.close();
      };
    }, [sessionsStore, changesStore, client, routeSessionId]),
  );

  const defaultId = useMemo(
    () =>
      defaultChangesSession(
        merged.filter(isActiveRow),
        merged.filter((row) => !isActiveRow(row)),
      ),
    [merged],
  );
  // No route id and nothing chosen yet: open the default session as soon as
  // the lists land, so the screen never sits on an empty picker.
  useEffect(() => {
    // A project shown only because no session was listed yet gives way to one.
    const unchosen = changes.sessionId === undefined || isProjectGitId(changes.sessionId);
    if (!byProject && unchosen && defaultId !== undefined) {
      changesStore.open(defaultId);
    }
  }, [byProject, changes.sessionId, defaultId, changesStore]);

  const refresh = useCallback(() => {
    setRefreshing(true);
    void sessionsStore.refresh();
    changesStore.refresh();
    setTimeout(() => setRefreshing(false), 250);
  }, [sessionsStore, changesStore]);

  const selectedFiles = changes.changes?.changes.files ?? [];
  const diff = changes.diff;
  const stagedCount = selectedFiles.filter((file) => file.staged).length;
  const selectedRow = findRow(merged, changes.sessionId);
  // Fix round 2 (New Breakage 2): also gate on a session being chosen —
  // Commit/Stage previously reached the store's mutation queue with no
  // session at all, which the store now guards but the button shouldn't
  // even invite.
  const disabled = changes.busy || connection !== "open" || changes.sessionId === undefined;

  async function commit(): Promise<void> {
    await changesStore.commit(message);
    if (shouldClearDraft(changesStore.get())) setMessage("");
  }

  const subtitle = byProject
    ? project
    : selectedRow === undefined
      ? undefined
      : (phoneHeader || split) && merged.length > 1
        ? `${selectedRow.summary} ▾`
        : selectedRow.summary;
  // Android: the root view already reserves the nav bar (NavBarInset).
  const footerBottom =
    phoneHeader && keyboardHeight === 0 && Platform.OS !== "android"
      ? Math.max(insets.bottom, 26)
      : 10;

  const statusBlock = (
    <>
      {!byProject && merged.length === 0 && !sessions.loading && (
        <View style={styles.emptyBlock}>
          <Text style={styles.empty}>{t(language, "changes.noOpenSessions")}</Text>
          <TouchableOpacity
            style={styles.emptyButton}
            accessibilityRole="button"
            onPress={() => router.push("/sessions")}
          >
            <Text style={styles.emptyButtonText}>{t(language, "changes.goToSessions")}</Text>
          </TouchableOpacity>
        </View>
      )}

      {/* No project to show yet: never a blank page. */}
      {byProject && project === undefined && listing !== "failed" && (
        <Text style={styles.empty}>
          {t(language, listing === "loading" ? "changes.loading" : "changes.noProjects")}
        </Text>
      )}
      {byProject && project === undefined && listing === "failed" && (
        <View style={styles.failedBlock}>
          <Text style={styles.error}>{t(language, "changes.projectsFailed")}</Text>
          <TouchableOpacity
            accessibilityRole="button"
            onPress={() => {
              setListing("loading");
              setListAttempt((attempt) => attempt + 1);
            }}
          >
            <Text style={styles.retry}>{t(language, "common.retry")}</Text>
          </TouchableOpacity>
        </View>
      )}

      {changes.phase === "loading" && (
        <Text style={styles.empty}>{t(language, "changes.loading")}</Text>
      )}

      {changes.phase === "failed" && (
        <View style={styles.failedBlock}>
          <Text selectable style={styles.error}>
            {failedText(changes, language)}
          </Text>
          <TouchableOpacity onPress={() => changesStore.refresh()}>
            <Text style={styles.retry}>{t(language, "common.retry")}</Text>
          </TouchableOpacity>
        </View>
      )}

      {changes.notice === ENDED_SESSION_NOTICE && (
        <Text style={styles.warning}>{t(language, "changes.endedWarning")}</Text>
      )}
      {changes.notice !== undefined &&
        changes.notice !== ENDED_SESSION_NOTICE &&
        changes.phase !== "failed" && (
          <Text selectable style={styles.error}>
            {noticeText(changes.notice, language)}
          </Text>
        )}
      {changes.stale && !changes.uncertain && changes.notice === undefined && (
        <Text style={styles.empty}>{t(language, "common.stale")}</Text>
      )}
      {changes.uncertain && <Text style={styles.warning}>{t(language, "changes.uncertain")}</Text>}
      {changes.notice?.includes("gh auth login") && <GithubSignInAgain />}
    </>
  );
  const cleanNote = changes.changes && selectedFiles.length === 0 && (
    <Text style={styles.empty}>{t(language, "changes.clean")}</Text>
  );
  const projectStrip = byProject && projects.length > 1 && (
    <ScrollView horizontal contentContainerStyle={styles.sessionStrip}>
      {projects.map((name) => (
        <TouchableOpacity
          key={name}
          accessibilityRole="button"
          accessibilityState={{ selected: name === project }}
          style={[styles.chip, name === project && styles.chipActive]}
          onPress={() => setPicked(name)}
        >
          <Text style={styles.chipText}>{name}</Text>
        </TouchableOpacity>
      ))}
    </ScrollView>
  );
  // Nothing to commit, nothing to type into.
  const commitShown = !byProject || selectedFiles.length > 0;
  const sheets = (
    <>
      <BranchSheet
        visible={branchesOpen}
        language={language}
        state={changes}
        store={changesStore}
        disabled={disabled}
        onClose={() => setBranchesOpen(false)}
      />
      <SessionPickerSheet
        visible={pickerOpen}
        rows={merged}
        selectedId={changes.sessionId}
        onSelect={(id) => changesStore.open(id)}
        onClose={() => setPickerOpen(false)}
      />
    </>
  );
  const refreshControl = (
    <RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={theme.colors.primary} />
  );
  const screenStyle = [
    styles.screen,
    { paddingBottom: keyboardBottomPadding(Platform.OS, keyboardHeight, insets.bottom) },
  ];

  if (split) {
    const openFile = diff && selectedFiles.find((file) => file.path === diff.path);
    return (
      <KeyboardRoom style={[screenStyle, styles.splitRow]}>
        <View style={styles.filesColumn}>
          <ScrollView
            style={styles.container}
            contentContainerStyle={styles.columnContent}
            refreshControl={refreshControl}
          >
            <View>
              <Text style={styles.wideTitle}>{t(language, "changes.title")}</Text>
              {subtitle !== undefined &&
                (merged.length > 1 ? (
                  <TouchableOpacity accessibilityRole="button" onPress={() => setPickerOpen(true)}>
                    <Text style={styles.wideSubtitle} numberOfLines={1}>
                      {subtitle}
                    </Text>
                  </TouchableOpacity>
                ) : (
                  <Text style={styles.wideSubtitle} numberOfLines={1}>
                    {subtitle}
                  </Text>
                ))}
            </View>
            {projectStrip}
            {statusBlock}
            <BranchCard
              language={language}
              state={changes}
              store={changesStore}
              disabled={disabled}
              showRepoPath={false}
              density="compact"
              onOpenBranches={() => setBranchesOpen(true)}
            />
            <FileList
              language={language}
              state={changes}
              store={changesStore}
              disabled={disabled}
              density="compact"
            />
            {cleanNote}
          </ScrollView>
          {commitShown && (
            <CommitFooter
              language={language}
              message={message}
              onChangeMessage={setMessage}
              stagedCount={stagedCount}
              disabled={disabled}
              bottomPadding={0}
              variant="column"
              onCommit={() => {
                void commit();
              }}
            />
          )}
        </View>
        <View style={styles.diffPane}>
          {diff && (
            <>
              <View style={styles.diffHeader}>
                <Text selectable style={styles.diffPath} numberOfLines={1}>
                  {diff.path}
                  {openFile !== undefined && openFile.insertions > 0 && (
                    <Text style={styles.added}> +{openFile.insertions}</Text>
                  )}
                  {openFile !== undefined && openFile.deletions > 0 && (
                    <Text style={styles.removed}> −{openFile.deletions}</Text>
                  )}
                </Text>
                <DiffModeToggle language={language} mode={diffMode} onChange={chooseDiffMode} />
              </View>
              <ScrollView style={styles.container}>
                <DiffView language={language} diff={diff} density="wide" mode={diffMode} />
              </ScrollView>
            </>
          )}
        </View>
        {sheets}
      </KeyboardRoom>
    );
  }

  return (
    <KeyboardRoom style={screenStyle}>
      {phoneHeader && (
        <ScreenHeader
          title={t(language, "changes.title")}
          size="page"
          bordered={false}
          onBack={router.back}
          {...(subtitle === undefined ? {} : { subtitle })}
          {...(!byProject && merged.length > 1
            ? { onSubtitlePress: () => setPickerOpen(true) }
            : {})}
        />
      )}
      <ScrollView
        style={styles.container}
        contentContainerStyle={styles.content}
        refreshControl={refreshControl}
      >
        {projectStrip}
        {!byProject && !phoneHeader && merged.length > 0 && (
          <ScrollView horizontal contentContainerStyle={styles.sessionStrip}>
            {merged.map((row) => (
              <TouchableOpacity
                key={row.id}
                style={[styles.chip, changes.sessionId === row.id && styles.chipActive]}
                onPress={() => changesStore.open(row.id)}
              >
                <Text style={styles.chipText}>{row.summary}</Text>
              </TouchableOpacity>
            ))}
          </ScrollView>
        )}
        {statusBlock}
        <BranchCard
          language={language}
          state={changes}
          store={changesStore}
          disabled={disabled}
          showRepoPath={!phoneHeader}
          onOpenBranches={() => setBranchesOpen(true)}
        />

        <FileList language={language} state={changes} store={changesStore} disabled={disabled} />

        {cleanNote}

        {diff && <DiffView language={language} diff={diff} />}
      </ScrollView>
      {commitShown && (
        <CommitFooter
          language={language}
          message={message}
          onChangeMessage={setMessage}
          stagedCount={stagedCount}
          disabled={disabled}
          bottomPadding={footerBottom}
          onCommit={() => {
            void commit();
          }}
        />
      )}
      {sheets}
    </KeyboardRoom>
  );
}

const styles = StyleSheet.create({
  emptyBlock: { gap: 12, paddingBottom: 8 },
  emptyButton: {
    minHeight: 48,
    alignSelf: "flex-start",
    justifyContent: "center",
    paddingHorizontal: 18,
    marginHorizontal: 16,
    borderRadius: 12,
    backgroundColor: theme.colors.accent,
  },
  emptyButtonText: { color: theme.colors.primaryText, fontFamily: theme.font.bold, fontSize: 14 },
  screen: { flex: 1, backgroundColor: theme.colors.background },
  container: { flex: 1, backgroundColor: theme.colors.background },
  content: { paddingHorizontal: 16, paddingBottom: 12, paddingTop: 4, gap: 12 },
  sessionStrip: { gap: theme.spacing.sm },
  chip: {
    minHeight: 36,
    justifyContent: "center",
    borderColor: theme.colors.border,
    borderWidth: 1,
    borderRadius: theme.radius.pill,
    paddingHorizontal: 14,
  },
  chipActive: { borderColor: theme.colors.accent, backgroundColor: theme.colors.accentSoft },
  chipText: { ...theme.type.chip, color: theme.colors.text, maxWidth: 220 },
  empty: { color: theme.colors.textMuted, fontFamily: theme.font.body },
  warning: { color: theme.colors.warning, fontFamily: theme.font.body },
  error: { color: theme.colors.danger, fontFamily: theme.font.body },
  splitRow: { flexDirection: "row" },
  filesColumn: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 360,
    maxWidth: 420,
    paddingVertical: 20,
    paddingHorizontal: 16,
    gap: 14,
    borderEndWidth: 1,
    borderEndColor: theme.colors.hairlineSoft,
  },
  columnContent: { gap: 14 },
  wideTitle: { ...theme.type.cardValue, color: theme.colors.text },
  wideSubtitle: { fontFamily: theme.font.body, fontSize: 13, color: theme.colors.textMuted },
  diffPane: { flex: 1, minWidth: 0, paddingVertical: 20, paddingHorizontal: 24, gap: 12 },
  diffHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: 10,
  },
  diffPath: { ...theme.type.mono, flexShrink: 1, fontSize: 14, color: theme.colors.text },
  added: { color: theme.colors.success },
  removed: { color: theme.colors.dangerText },
  failedBlock: { gap: theme.spacing.xs },
  retry: { color: theme.colors.accentText, fontFamily: theme.font.bold },
});
