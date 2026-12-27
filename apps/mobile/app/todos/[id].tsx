import { PhoneTodoAdmin } from "@/components/PhoneTodoAdmin";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { OfflineGate } from "@/components/OfflineGate";
import { ScreenHeader } from "@/components/ScreenHeader";
import { SegmentTabs } from "@/components/SegmentTabs";
import {
  MemberSheet,
  OwnerRows,
  ShareButtons,
  ShareSheet,
  SourceRow,
  ThreadLines,
} from "@/components/TodoShare";
import {
  badgeTone,
  checkLabel,
  dueChipTone,
  OfflineLine,
  PendingRow,
  priorityTone,
  SyncDroppedLine,
  TodoCheck,
  TodoChip,
} from "@/components/TodoParts";
import { useWidePanelTitle, WidePanel } from "@/components/WidePanel";
import { WideShell } from "@/components/WideShell";
import { t } from "@/lib/i18n";
import { keyboardAvoidingBehavior, keyboardBottomPadding } from "@/lib/keyboard-offset";
import { useLanguage } from "@/lib/language-context";
import { useMachineId, useRpcClient } from "@/lib/rpc-context";
import {
  assignOptions,
  controlsFor,
  failureText,
  isReadOnly,
  isSharedSub,
  ownerOptions,
  pickConversation,
  refusalOf,
  type ShareDraft,
  type ShareTargets,
  shareArgs,
  shareFor,
  shareOf,
  shareOutcome,
  withAssignee,
} from "@/lib/task-share-model";
import { theme } from "@/lib/theme";
import { createAppTodosStore } from "@/lib/todos-shared";
import type { PointDetailView, TodosState } from "@/lib/todos-store";
import {
  canAddSubtask,
  commentTime,
  dueView,
  listName,
  pointIdFromParam,
  STATUS_ORDER,
  sessionLine,
  shareBadges,
  subtaskProgress,
} from "@/lib/todos-view";
import { useKeyboardHeight } from "@/lib/use-keyboard-height";
import { useLayoutClass } from "@/lib/use-layout-class";
import { useReconnectReload } from "@/lib/use-reconnect-reload";

// One point: status, chips, notes, sub-tasks with progress, linked sessions
// and the thread with a pinned composer. The store's open point is closed
// again when the screen loses focus.
export default function TodoPointRoute() {
  const language = useLanguage();
  return (
    <OfflineGate title={t(language, "todos.title")}>
      <TodoPointScreen />
    </OfflineGate>
  );
}

function TodoPointScreen() {
  const id = pointIdFromParam(useLocalSearchParams().id);
  const language = useLanguage();
  const router = useRouter();
  const client = useRpcClient();
  const insets = useSafeAreaInsets();
  const keyboardHeight = useKeyboardHeight();
  const wide = useLayoutClass().kind === "wide";
  const machineId = useMachineId();
  const store = useMemo(() => createAppTodosStore(client, machineId), [client, machineId]);
  const [state, setState] = useState<TodosState>({ ...store.state });
  const [subtask, setSubtask] = useState("");
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState<"subtask" | "comment" | undefined>(undefined);
  const [refreshing, setRefreshing] = useState(false);
  const [sheet, setSheet] = useState<"share" | "assign" | "owner" | undefined>(undefined);
  const [targets, setTargets] = useState<ShareTargets | undefined>(undefined);
  const [draft, setDraft] = useState<ShareDraft>({ conv: "", assignee: "", owner: "me" });
  const [deep, setDeep] = useState(false);
  const [shareError, setShareError] = useState<string | undefined>(undefined);
  const [locked, setLocked] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [confirmingStop, setConfirmingStop] = useState(false);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const lastDetail = useRef<PointDetailView | undefined>(undefined);
  const reload = useCallback(() => {
    void store.load();
    if (id !== undefined) void store.openPoint(id);
  }, [store, id]);
  const refresh = useCallback(() => {
    setRefreshing(true);
    void Promise.all([store.load(), id === undefined ? undefined : store.openPoint(id)]).finally(
      () => setRefreshing(false),
    );
  }, [store, id]);
  useFocusEffect(
    useCallback(() => {
      const unsubscribe = store.subscribe(() => setState({ ...store.state }));
      void store.load();
      if (id !== undefined) void store.openPoint(id);
      return () => {
        unsubscribe();
        store.closePoint();
      };
    }, [store, id]),
  );
  useReconnectReload(reload);
  const errorCode = state.error?.code;
  const unavailable = state.snapshot?.unavailable === true;
  // Keep the last detail of this point while a refocus reloads it, so the
  // screen does not flash empty (closePoint on blur drops the store's copy).
  const fresh = state.detail?.point.id === id ? state.detail : undefined;
  if (fresh !== undefined) lastDetail.current = fresh;
  if (lastDetail.current !== undefined && lastDetail.current.point.id !== id) {
    lastDetail.current = undefined;
  }
  if (errorCode === "notFound") lastDetail.current = undefined;
  const detail = unavailable ? undefined : (fresh ?? lastDetail.current);
  const point = detail?.point;
  const missing =
    !unavailable && (id === undefined || (detail === undefined && errorCode === "notFound"));
  const loadFailed = !unavailable && detail === undefined && errorCode === "loadFailed";
  const loading = !unavailable && detail === undefined && !missing && !loadFailed;
  useWidePanelTitle(point?.title);
  const goBack = () => (router.canGoBack() ? router.back() : router.replace("/todos"));
  const addSubtask = async () => {
    const sent = subtask.trim();
    if (busy !== undefined || point === undefined || sent.length === 0) return;
    setBusy("subtask");
    const ok = await store.addSubtask(point.id, point.listId, sent);
    setBusy(undefined);
    // Text typed while the save was in flight stays.
    if (ok) setSubtask((current) => (current.trim() === sent ? "" : current));
  };
  const send = async () => {
    const sent = comment.trim();
    if (busy !== undefined || point === undefined || sent.length === 0) return;
    setBusy("comment");
    const ok = await store.comment(point.id, sent);
    setBusy(undefined);
    if (ok) setComment((current) => (current.trim() === sent ? "" : current));
  };
  const snapshot = state.snapshot;
  const shares = snapshot?.shares ?? {};
  const self = snapshot?.self;
  const share = point === undefined ? undefined : shareOf(shares, point.id);
  const controls = point === undefined ? undefined : controlsFor(point, share);
  // A sub-task of a stopped mirror is read-only too.
  const readOnly =
    point === undefined ? false : isReadOnly(shareFor(shares, snapshot?.points ?? [], point));
  const source = point === undefined ? undefined : snapshot?.sources[point.id];
  const loadTargets = async (): Promise<ShareTargets | undefined> => {
    if (point === undefined) return undefined;
    setNotice(undefined);
    const result = await store.shareTargets(point.id);
    if (!result.ok) {
      setNotice(failureText(result, language));
      return undefined;
    }
    setTargets(result.targets);
    return result.targets;
  };
  const openShare = async () => {
    const loaded = await loadTargets();
    if (loaded === undefined) return;
    const first = loaded.convs[0];
    setDraft(
      first === undefined
        ? { conv: "", assignee: "", owner: "me" }
        : pickConversation(loaded, first.conv),
    );
    setDeep(false);
    setShareError(undefined);
    setLocked(false);
    setSheet("share");
  };
  const pickConv = (conv: string) => {
    if (targets === undefined) return;
    setDraft(pickConversation(targets, conv));
    setDeep(false);
    setShareError(undefined);
    setLocked(false);
  };
  const submitShare = async () => {
    if (point === undefined || sharing || locked || draft.conv === "") return;
    setSharing(true);
    const result = await store.share({ ...shareArgs(point.id, draft, deep) });
    setSharing(false);
    if (result.ok) {
      setSheet(undefined);
      setNotice(undefined);
      return;
    }
    if (result.reason === "offline") {
      setShareError(failureText(result, language));
      return;
    }
    const outcome = shareOutcome(refusalOf(result.text ?? "", language), deep);
    if (outcome.kind === "confirmDeep") {
      setDeep(true);
      setShareError(undefined);
    } else {
      setShareError(outcome.text === "" ? failureText(result, language) : outcome.text);
      setLocked(outcome.locked);
    }
  };
  const openPicker = async (kind: "assign" | "owner") => {
    if ((await loadTargets()) !== undefined) setSheet(kind);
  };
  const runShareAction = async (run: () => ReturnType<typeof store.assign>): Promise<void> => {
    setSheet(undefined);
    const result = await run();
    setNotice(result.ok ? undefined : failureText(result, language));
  };
  const stopSharing = async () => {
    if (point === undefined) return;
    setConfirmingStop(false);
    await runShareAction(() => store.unshare(point.id));
  };
  const thread = share === undefined ? (detail?.comments ?? []) : (detail?.thread ?? []);
  const now = new Date();
  const pendingChildren = (state.pending?.points ?? []).filter((p) => p.parentId === id);
  const pendingComments = (state.pending?.comments ?? []).filter((c) => c.pointId === id);
  const progress = subtaskProgress(detail?.children ?? []);
  const due = point === undefined ? undefined : dueView(point.due, now, language);
  const crumb = point === undefined ? "" : listName(state.snapshot, point.listId);
  // A shared point's sub-tasks are one level deep, and a stopped mirror is read-only.
  const showSubtaskInput =
    !readOnly &&
    (point === undefined ||
      state.snapshot === undefined ||
      (canAddSubtask(state.snapshot.points, point.id) && !isSharedSub(shares, point)));
  const backButton = (
    <Pressable accessibilityRole="button" onPress={goBack} style={styles.back}>
      <Text style={styles.backText}>{t(language, "common.back")}</Text>
    </Pressable>
  );
  return (
    <WideShell>
      <WidePanel title={t(language, "todos.title")}>
        <KeyboardAvoidingView
          style={[
            styles.root,
            { paddingBottom: keyboardBottomPadding(Platform.OS, keyboardHeight, insets.bottom) },
          ]}
          behavior={keyboardAvoidingBehavior(Platform.OS)}
        >
          {!wide && (
            <ScreenHeader title={t(language, "todos.title")} bordered={false} onBack={goBack} />
          )}
          <ScrollView
            contentContainerStyle={styles.content}
            keyboardShouldPersistTaps="handled"
            refreshControl={
              <RefreshControl
                refreshing={refreshing}
                onRefresh={refresh}
                tintColor={theme.colors.accent}
              />
            }
          >
            {unavailable && (
              <View style={styles.missing}>
                <Text style={styles.empty}>{t(language, "todos.unavailable")}</Text>
                {backButton}
              </View>
            )}
            {missing && (
              <View style={styles.missing}>
                <Text style={styles.empty}>{t(language, "todos.notFound")}</Text>
                {backButton}
              </View>
            )}
            {loadFailed && !missing && (
              <View style={styles.missing}>
                <Text style={styles.error}>{t(language, "todos.loadFailed")}</Text>
                <Pressable accessibilityRole="button" onPress={refresh} style={styles.back}>
                  <Text style={styles.backText}>{t(language, "todos.retry")}</Text>
                </Pressable>
                {backButton}
              </View>
            )}
            {loading && <ActivityIndicator color={theme.colors.accent} />}
            {state.offline === true && <OfflineLine language={language} />}
            {state.notice !== undefined && (
              <SyncDroppedLine
                language={language}
                count={state.notice.count}
                onDismiss={store.clearNotice}
              />
            )}
            {point !== undefined && detail !== undefined && (
              <>
                {crumb !== "" && <Text style={styles.crumb}>{crumb}</Text>}
                <View style={styles.titleRow}>
                  <TodoCheck
                    done={point.status === "done"}
                    size={28}
                    label={checkLabel(language, point.status === "done", point.title)}
                    onPress={() => {
                      if (!readOnly) void store.setDone(point.id, point.status !== "done");
                    }}
                  />
                  <Text style={[styles.title, point.status === "done" && styles.titleDone]}>
                    {point.title}
                  </Text>
                </View>
                <SegmentTabs
                  label={t(language, "todos.statusLabel")}
                  tall
                  tabs={STATUS_ORDER.map((status) => ({
                    key: status,
                    label: t(language, `todos.status.${status}`),
                    selected: point.status === status,
                    onPress: () => {
                      if (!readOnly && point.status !== status)
                        void store.setStatus(point.id, status);
                    },
                  }))}
                />
                {errorCode === "updateFailed" && (
                  <Text style={styles.error}>{t(language, "todos.updateFailed")}</Text>
                )}
                <View style={styles.chips}>
                  {shareBadges(share, language).map((badge) => (
                    <TodoChip key={badge.kind} label={badge.label} tone={badgeTone(badge.kind)} />
                  ))}
                  <TodoChip
                    label={t(language, "todos.priority", { n: point.priority })}
                    tone={priorityTone(point.priority)}
                  />
                  {due !== undefined && <TodoChip label={due.label} tone={dueChipTone(due.tone)} />}
                  {point.tags.map((tag) => (
                    <TodoChip key={tag} label={tag} tone="accent" />
                  ))}
                </View>
                {readOnly && <Text style={styles.empty}>{t(language, "task.stoppedNote")}</Text>}
                {share !== undefined && (
                  <OwnerRows
                    language={language}
                    share={share}
                    self={self}
                    canAssign={controls?.canAssign === true}
                    onAssign={() => void openPicker("assign")}
                  />
                )}
                {source !== undefined && (
                  <SourceRow
                    language={language}
                    onOpen={() =>
                      router.push({
                        pathname: "/chat",
                        params: { conv: source.conv, at: source.messageId },
                      })
                    }
                  />
                )}
                {controls !== undefined && (
                  <ShareButtons
                    language={language}
                    controls={controls}
                    confirmingStop={confirmingStop}
                    onShare={() => void openShare()}
                    onMakeOwner={() => void openPicker("owner")}
                    onAskStop={() => setConfirmingStop(true)}
                    onCancelStop={() => setConfirmingStop(false)}
                    onStop={() => void stopSharing()}
                  />
                )}
                {notice !== undefined && <Text style={styles.error}>{notice}</Text>}
                {!readOnly && (
                  <PhoneTodoAdmin
                    pointId={point.id}
                    linked={detail.sessions}
                    comments={share === undefined ? detail.comments : []}
                    onChanged={reload}
                    onDeleted={goBack}
                  />
                )}
                {point.notes !== undefined && point.notes !== "" && (
                  <View style={styles.block}>
                    <Text style={styles.label}>{t(language, "todos.notes").toUpperCase()}</Text>
                    <Text style={styles.body}>{point.notes}</Text>
                  </View>
                )}
                <View style={styles.block}>
                  <Text style={styles.label}>
                    {t(language, "todos.subtasks").toUpperCase()}
                    {progress !== undefined ? ` · ${progress.text}` : ""}
                  </Text>
                  {progress !== undefined && (
                    <View style={styles.track}>
                      <View style={[styles.fill, { width: `${progress.fraction * 100}%` }]} />
                    </View>
                  )}
                  {detail.children.map((child) => (
                    <View key={child.id} style={styles.subRow}>
                      <TodoCheck
                        done={child.status === "done"}
                        size={20}
                        label={checkLabel(language, child.status === "done", child.title)}
                        onPress={() => void store.setDone(child.id, child.status !== "done")}
                      />
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={child.title}
                        onPress={() =>
                          router.push({ pathname: "/todos/[id]", params: { id: child.id } })
                        }
                        style={styles.subBody}
                      >
                        <Text style={[styles.body, child.status === "done" && styles.titleDone]}>
                          {child.title}
                        </Text>
                        {child.tags.length > 0 && (
                          <View style={styles.chips}>
                            {child.tags.map((tag) => (
                              <TodoChip key={tag} label={tag} tone="accent" />
                            ))}
                          </View>
                        )}
                      </Pressable>
                    </View>
                  ))}
                  {pendingChildren.map((child) => (
                    <PendingRow
                      key={child.id}
                      language={language}
                      title={child.title}
                      done={child.status === "done"}
                      size={20}
                      onCheck={() => void store.setDone(child.id, child.status !== "done")}
                    />
                  ))}
                  {showSubtaskInput && (
                    <TextInput
                      value={subtask}
                      onChangeText={(text) => {
                        setSubtask(text);
                        if (errorCode === "addFailed") store.clearError();
                      }}
                      onSubmitEditing={() => void addSubtask()}
                      returnKeyType="done"
                      placeholder={t(language, "todos.subtaskPlaceholder")}
                      placeholderTextColor={theme.colors.textDim}
                      accessibilityLabel={t(language, "todos.subtaskLabel")}
                      style={styles.input}
                    />
                  )}
                  {errorCode === "addFailed" && (
                    <Text style={styles.error}>{t(language, "todos.addFailed")}</Text>
                  )}
                </View>
                {detail.sessions.length > 0 && (
                  <View style={styles.block}>
                    <Text style={styles.label}>{t(language, "todos.sessions").toUpperCase()}</Text>
                    {detail.sessions.map((session) => (
                      <Text key={session.sessionId} style={styles.session}>
                        {sessionLine(session)}
                      </Text>
                    ))}
                  </View>
                )}
                <View style={styles.block}>
                  <Text style={styles.label}>
                    {t(language, "todos.thread").toUpperCase()} · {thread.length}
                  </Text>
                  {thread.length === 0 && pendingComments.length === 0 && (
                    <Text style={styles.empty}>{t(language, "todos.noComments")}</Text>
                  )}
                  {share !== undefined ? (
                    <ThreadLines
                      language={language}
                      lines={detail.thread ?? []}
                      self={self}
                      now={now}
                    />
                  ) : (
                    detail.comments.map((c) => (
                      <View key={c.id} style={styles.comment}>
                        <Text style={styles.meta}>
                          {c.author} · {commentTime(c.at, now, language)}
                        </Text>
                        <Text style={styles.body}>{c.text}</Text>
                      </View>
                    ))
                  )}
                  {pendingComments.map((c) => (
                    <View key={c.opId} style={styles.comment}>
                      <Text style={styles.meta}>
                        {t(language, "todos.me")} · {t(language, "todos.pending")}
                      </Text>
                      <Text style={styles.body}>{c.text}</Text>
                    </View>
                  ))}
                </View>
                {share !== undefined && detail.comments.length > 0 && (
                  <View style={styles.block}>
                    <Text style={styles.label}>
                      {t(language, "task.privateNotes").toUpperCase()}
                    </Text>
                    <Text style={styles.meta}>{t(language, "task.privateHint")}</Text>
                    {detail.comments.map((c) => (
                      <View key={c.id} style={styles.comment}>
                        <Text style={styles.meta}>{commentTime(c.at, now, language)}</Text>
                        <Text style={styles.body}>{c.text}</Text>
                      </View>
                    ))}
                  </View>
                )}
              </>
            )}
          </ScrollView>
          {point !== undefined && detail !== undefined && !readOnly && (
            <View
              style={[
                styles.composer,
                // Same rule as chat's composer: clear the Android nav bar
                // when the keyboard is closed (edge-to-edge draws under it).
                { paddingBottom: 12 + (wide || keyboardHeight > 0 ? 0 : insets.bottom) },
              ]}
            >
              {errorCode === "commentFailed" && (
                <Text style={styles.error}>{t(language, "todos.commentFailed")}</Text>
              )}
              <View style={styles.composerRow}>
                <TextInput
                  value={comment}
                  onChangeText={(text) => {
                    setComment(text);
                    if (errorCode === "commentFailed") store.clearError();
                  }}
                  placeholder={t(
                    language,
                    share === undefined ? "todos.commentPlaceholder" : "task.replyInThread",
                  )}
                  placeholderTextColor={theme.colors.textDim}
                  accessibilityLabel={t(language, "todos.commentLabel")}
                  style={[styles.input, styles.commentInput]}
                  multiline
                />
                <Pressable
                  accessibilityRole="button"
                  disabled={busy !== undefined || comment.trim().length === 0}
                  onPress={() => void send()}
                  style={[
                    styles.send,
                    (busy !== undefined || comment.trim().length === 0) && styles.disabled,
                  ]}
                >
                  <Text style={styles.sendText}>{t(language, "todos.send")}</Text>
                </Pressable>
              </View>
            </View>
          )}
        </KeyboardAvoidingView>
        {point !== undefined && (
          <ShareSheet
            visible={sheet === "share"}
            language={language}
            title={point.title}
            targets={targets}
            draft={draft}
            deep={deep}
            error={shareError}
            locked={locked}
            busy={sharing}
            onConv={pickConv}
            onAssignee={(login) => {
              setDraft((d) => withAssignee(d, login));
              setShareError(undefined);
            }}
            onOwner={(owner) => setDraft((d) => ({ ...d, owner }))}
            onShare={() => void submitShare()}
            onClose={() => setSheet(undefined)}
          />
        )}
        {share !== undefined && point !== undefined && (
          <MemberSheet
            visible={sheet === "assign" || sheet === "owner"}
            language={language}
            title={t(language, sheet === "owner" ? "task.makeOwnerPick" : "task.assignTo")}
            members={
              sheet === "owner" ? ownerOptions(targets, share, self) : assignOptions(targets, share)
            }
            {...(share.assignee === undefined ? {} : { current: share.assignee })}
            withNobody={sheet !== "owner"}
            onPick={(login) => {
              if (sheet === "owner") {
                if (login !== null) void runShareAction(() => store.makeOwner(point.id, login));
              } else void runShareAction(() => store.assign(point.id, login));
            }}
            onClose={() => setSheet(undefined)}
          />
        )}
      </WidePanel>
    </WideShell>
  );
}

const userText = { writingDirection: "auto", textAlign: "auto" } as const;

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: theme.colors.ground },
  content: {
    paddingHorizontal: theme.spacing.gutter,
    paddingTop: theme.spacing.sm,
    paddingBottom: theme.spacing.lg,
    gap: theme.spacing.md,
  },
  crumb: { ...theme.type.meta, color: theme.colors.textMuted, ...userText },
  empty: { ...theme.type.body, color: theme.colors.textMuted },
  error: { ...theme.type.body, color: theme.colors.danger },
  missing: { gap: 14, alignItems: "flex-start" },
  back: {
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: 18,
    borderRadius: theme.radius.control,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surfaceAlt,
  },
  backText: { ...theme.type.button, color: theme.colors.accentText },
  titleRow: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  title: {
    flex: 1,
    minWidth: 0,
    ...theme.type.display,
    fontSize: 22,
    lineHeight: 28,
    color: theme.colors.text,
    ...userText,
  },
  titleDone: { color: theme.colors.textDim, textDecorationLine: "line-through" },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  block: { gap: 8 },
  label: { ...theme.type.sectionLabel, color: theme.colors.textMuted },
  body: { ...theme.type.body, color: theme.colors.text, lineHeight: 21, ...userText },
  track: {
    height: 6,
    borderRadius: theme.radius.full,
    backgroundColor: theme.colors.ringTrack,
    overflow: "hidden",
  },
  fill: { height: 6, backgroundColor: theme.colors.success },
  subRow: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  subBody: { flex: 1, minWidth: 0, gap: 6 },
  session: { ...theme.type.mono, color: theme.colors.accentText },
  comment: {
    gap: 4,
    padding: 12,
    borderRadius: theme.radius.md,
    backgroundColor: theme.colors.surface,
  },
  meta: { ...theme.type.meta, color: theme.colors.textMuted },
  input: {
    minHeight: 46,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: theme.radius.lg,
    borderWidth: 1,
    borderColor: theme.colors.hairline,
    backgroundColor: theme.colors.surface,
    color: theme.colors.text,
    ...theme.type.body,
    fontSize: 15,
    ...userText,
  },
  commentInput: { flex: 1, maxHeight: 140 },
  composer: {
    gap: 6,
    paddingHorizontal: 20,
    paddingTop: 12,
    paddingBottom: 12,
    borderTopWidth: 1,
    borderTopColor: theme.colors.hairline,
    backgroundColor: theme.colors.ground,
  },
  composerRow: { flexDirection: "row", alignItems: "flex-end", gap: 10 },
  send: {
    minHeight: 46,
    justifyContent: "center",
    paddingHorizontal: 18,
    borderRadius: theme.radius.lg,
    backgroundColor: theme.colors.accent,
  },
  disabled: { opacity: 0.5 },
  sendText: { ...theme.type.button, color: theme.colors.primaryText },
});
