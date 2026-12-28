import { PhoneTodoAdmin } from "@/components/PhoneTodoAdmin";
import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useMemo, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Icon } from "@/components/Icon";
import { OfflineGate } from "@/components/OfflineGate";
import { ScreenHeader } from "@/components/ScreenHeader";
import { Sheet } from "@/components/Sheet";
import { SyncRow } from "@/components/SyncRow";
import { OfflineLine, PendingRow, SyncDroppedLine, TodoRow } from "@/components/TodoParts";
import { WidePanel } from "@/components/WidePanel";
import { WideShell } from "@/components/WideShell";
import { t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { useMachineId, useRpcClient } from "@/lib/rpc-context";
import { openSharedCount } from "@/lib/task-share-model";
import { theme } from "@/lib/theme";
import { createAppTodosStore } from "@/lib/todos-shared";
import type { TodosState } from "@/lib/todos-store";
import {
  childrenByParent,
  listItems,
  listPills,
  parseSearchQuery,
  rowModel,
  type SharedGroupKey,
  sharedItems,
  type TodoSectionKey,
  todosSubtitle,
} from "@/lib/todos-view";
import { useLayoutClass } from "@/lib/use-layout-class";
import { useReconnectReload } from "@/lib/use-reconnect-reload";

const SECTION_COPY = {
  overdue: "todos.section.overdue",
  today: "todos.section.today",
  doing: "todos.section.doing",
  blocked: "todos.section.blocked",
  upcoming: "todos.section.upcoming",
  noDate: "todos.section.noDate",
} as const satisfies Record<TodoSectionKey, string>;

const GROUP_COPY = {
  open: "task.groupOpen",
  done: "task.done",
  stopped: "task.stoppedSharing",
} as const satisfies Record<SharedGroupKey, string>;

// The laptop's Todos: Overdue / Today / Doing / Blocked / Upcoming, or one
// flat list while a project pill or a search is active. A row opens the
// point; the + button is the quick add.
export default function TodosRoute() {
  const language = useLanguage();
  return (
    <OfflineGate title={t(language, "todos.title")}>
      <TodosScreen />
    </OfflineGate>
  );
}

function TodosScreen() {
  const language = useLanguage();
  const router = useRouter();
  const client = useRpcClient();
  const insets = useSafeAreaInsets();
  const wide = useLayoutClass().kind === "wide";
  const machineId = useMachineId();
  const store = useMemo(() => createAppTodosStore(client, machineId), [client, machineId]);
  const [state, setState] = useState<TodosState>({ ...store.state });
  const [refreshing, setRefreshing] = useState(false);
  const [listId, setListId] = useState<string | undefined>(undefined);
  // The Shared pill: only shared points, in place of a project's.
  const [shared, setShared] = useState(false);
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  useFocusEffect(
    useCallback(() => {
      const unsubscribe = store.subscribe(() => setState({ ...store.state }));
      void store.load();
      return unsubscribe;
    }, [store]),
  );
  useReconnectReload(() => void store.load());
  const refresh = useCallback(() => {
    setRefreshing(true);
    void store.load().finally(() => setRefreshing(false));
  }, [store]);
  const snapshot = state.snapshot;
  const now = new Date();
  const search = useMemo(() => parseSearchQuery(query), [query]);
  const list = useMemo(
    () =>
      snapshot === undefined
        ? { items: [], expand: new Set<string>() }
        : shared
          ? sharedItems(snapshot, search)
          : listItems(snapshot, { listId, search }),
    [snapshot, listId, search, shared],
  );
  const children = useMemo(() => childrenByParent(snapshot?.points ?? []), [snapshot]);
  const byId = useMemo(() => new Map((snapshot?.points ?? []).map((p) => [p.id, p])), [snapshot]);
  const toggle = (id: string) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const check = (id: string, done: boolean) => void store.setDone(id, done);
  const openPoint = (id: string) => router.push({ pathname: "/todos/[id]", params: { id } });
  const renderRow = (id: string, searchExpand: ReadonlySet<string>) => {
    const point = byId.get(id);
    if (point === undefined) return null;
    const subs = children.get(id) ?? [];
    return (
      <TodoRow
        language={language}
        row={rowModel(point, subs, now, language, snapshot?.shares[id])}
        subtasks={subs.map((sub) => rowModel(sub, children.get(sub.id) ?? [], now, language))}
        expanded={expanded.has(id) || searchExpand.has(id)}
        onToggle={() => toggle(id)}
        onOpen={openPoint}
        onCheck={check}
      />
    );
  };
  const submitAdd = async () => {
    const sent = draft.trim();
    if (busy || sent.length === 0) return;
    setBusy(true);
    const ok = await store.quickAdd(sent, listId);
    setBusy(false);
    if (ok) {
      // Text typed while the save was in flight stays.
      setDraft((current) => (current.trim() === sent ? "" : current));
      setAdding(false);
    }
  };
  const openAdd = () => {
    store.clearError();
    setAdding(true);
  };
  const title = t(language, "todos.title");
  const unavailable = snapshot?.unavailable === true;
  const errorCode = state.error?.code;
  const refreshControl = (
    <RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={theme.colors.accent} />
  );
  const waiting = (state.pending?.points ?? []).filter((p) => p.parentId === undefined);
  const header =
    snapshot === undefined || unavailable ? null : (
      <View style={styles.header}>
        {state.offline === true && <OfflineLine language={language} />}
        <SyncRow />
        {state.notice !== undefined && (
          <SyncDroppedLine
            language={language}
            count={state.notice.count}
            onDismiss={store.clearNotice}
          />
        )}
        {waiting.length > 0 && (
          <View style={styles.waiting}>
            <Text style={styles.label}>
              {t(language, "todos.waiting").toUpperCase()} · {waiting.length}
            </Text>
            {waiting.map((p) => (
              <PendingRow
                key={p.id}
                language={language}
                title={p.title}
                done={p.status === "done"}
                onCheck={() => void store.setDone(p.id, p.status !== "done")}
              />
            ))}
          </View>
        )}
        <PhoneTodoAdmin lists={snapshot.lists} onChanged={() => void store.load()} />
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.pills}
          accessibilityLabel={t(language, "todos.lists")}
          keyboardShouldPersistTaps="handled"
        >
          <Pill
            label={t(language, "todos.all")}
            on={listId === undefined && !shared}
            onPress={() => {
              setListId(undefined);
              setShared(false);
            }}
          />
          {Object.keys(snapshot.shares).length > 0 && (
            <Pill
              label={`${t(language, "task.shared")} ${openSharedCount(snapshot.points, snapshot.shares)}`}
              on={shared}
              onPress={() => {
                setListId(undefined);
                setShared(true);
              }}
            />
          )}
          {listPills(snapshot).map((pill) => (
            <Pill
              key={pill.id}
              label={pill.name}
              on={listId === pill.id && !shared}
              onPress={() => {
                setListId(pill.id);
                setShared(false);
              }}
            />
          ))}
        </ScrollView>
        <View style={styles.search}>
          <Icon name="search" size={16} color={theme.colors.textDim} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder={t(language, "todos.searchPlaceholder")}
            placeholderTextColor={theme.colors.textDim}
            accessibilityLabel={t(language, "todos.searchLabel")}
            autoCapitalize="none"
            autoCorrect={false}
            style={styles.searchInput}
          />
        </View>
        {errorCode === "loadFailed" && (
          <Text style={styles.error}>{t(language, "todos.loadFailed")}</Text>
        )}
        {errorCode === "updateFailed" && (
          <Text style={styles.error}>{t(language, "todos.updateFailed")}</Text>
        )}
      </View>
    );
  return (
    <WideShell>
      <WidePanel title={title}>
        <View style={styles.root}>
          {!wide && (
            <ScreenHeader
              title={title}
              subtitle={
                snapshot === undefined || unavailable
                  ? undefined
                  : todosSubtitle(language, snapshot.counts)
              }
              size="page"
              bordered={false}
              onBack={router.canGoBack() ? router.back : undefined}
            />
          )}
          {(snapshot === undefined || unavailable) && (
            <ScrollView contentContainerStyle={styles.content} refreshControl={refreshControl}>
              {snapshot === undefined && errorCode === "loadFailed" && (
                <>
                  <Text style={styles.error}>{t(language, "todos.loadFailed")}</Text>
                  <Pressable accessibilityRole="button" onPress={refresh} style={styles.retry}>
                    <Text style={styles.retryText}>{t(language, "todos.retry")}</Text>
                  </Pressable>
                </>
              )}
              {snapshot === undefined && errorCode !== "loadFailed" && (
                <ActivityIndicator color={theme.colors.accent} />
              )}
              {unavailable && <Text style={styles.empty}>{t(language, "todos.unavailable")}</Text>}
            </ScrollView>
          )}
          {snapshot !== undefined && !unavailable && (
            <FlatList
              data={list.items}
              keyExtractor={(item) => item.key}
              contentContainerStyle={[styles.content, { paddingBottom: 96 + insets.bottom }]}
              keyboardShouldPersistTaps="handled"
              refreshControl={refreshControl}
              extraData={expanded}
              ListHeaderComponent={header}
              ListEmptyComponent={<Text style={styles.empty}>{t(language, "todos.empty")}</Text>}
              ItemSeparatorComponent={Gap}
              renderItem={({ item }) =>
                item.kind === "label" ? (
                  <Text style={styles.label}>
                    {t(language, SECTION_COPY[item.section]).toUpperCase()} · {item.count}
                  </Text>
                ) : item.kind === "group" ? (
                  <Text style={styles.label}>
                    {t(language, GROUP_COPY[item.group]).toUpperCase()} · {item.count}
                  </Text>
                ) : (
                  renderRow(item.id, list.expand)
                )
              }
            />
          )}
          {snapshot !== undefined && !unavailable && !shared && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t(language, "todos.addButton")}
              onPress={openAdd}
              style={[styles.fab, { bottom: theme.spacing.lg + insets.bottom }]}
            >
              <Icon name="plus" size={22} color={theme.colors.primaryText} />
            </Pressable>
          )}
        </View>
        <Sheet
          visible={adding}
          onClose={() => setAdding(false)}
          title={t(language, "todos.addTitle")}
        >
          <View style={styles.sheetBody}>
            <TextInput
              value={draft}
              onChangeText={(text) => {
                setDraft(text);
                if (errorCode === "addFailed") store.clearError();
              }}
              placeholder={t(language, "todos.addPlaceholder")}
              placeholderTextColor={theme.colors.textDim}
              accessibilityLabel={t(language, "todos.addLabel")}
              autoFocus
              returnKeyType="done"
              blurOnSubmit
              style={styles.input}
              onSubmitEditing={() => void submitAdd()}
            />
            <Text style={styles.hint}>{t(language, "todos.addHint")}</Text>
            {errorCode === "addFailed" && (
              <Text style={styles.error}>{t(language, "todos.addFailed")}</Text>
            )}
            <Pressable
              accessibilityRole="button"
              disabled={busy || draft.trim().length === 0}
              onPress={() => void submitAdd()}
              style={[styles.submit, (busy || draft.trim().length === 0) && styles.disabled]}
            >
              <Text style={styles.submitText}>{t(language, "todos.addSubmit")}</Text>
            </Pressable>
          </View>
        </Sheet>
      </WidePanel>
    </WideShell>
  );
}

function Gap() {
  return <View style={styles.gap} />;
}

function Pill(props: { label: string; on: boolean; onPress(): void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: props.on }}
      onPress={props.onPress}
      style={[styles.pill, props.on && styles.pillOn]}
    >
      <Text style={[styles.pillText, props.on && styles.pillTextOn]} numberOfLines={1}>
        {props.label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: theme.colors.ground },
  content: { paddingHorizontal: theme.spacing.gutter, paddingTop: theme.spacing.sm },
  header: { gap: theme.spacing.sm, paddingBottom: theme.spacing.sm },
  gap: { height: theme.spacing.sm },
  waiting: { gap: theme.spacing.sm },
  error: { ...theme.type.body, color: theme.colors.danger },
  empty: { ...theme.type.body, color: theme.colors.textMuted },
  retry: {
    alignSelf: "flex-start",
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: theme.spacing.lg,
    marginTop: theme.spacing.sm,
    borderRadius: theme.radius.control,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surfaceAlt,
  },
  retryText: { ...theme.type.button, color: theme.colors.accentText },
  pills: { gap: theme.spacing.sm, paddingVertical: 2 },
  pill: {
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: theme.spacing.md,
    borderRadius: theme.radius.pill,
    backgroundColor: theme.colors.surfaceAlt,
  },
  pillOn: { backgroundColor: theme.colors.accent },
  pillText: { ...theme.type.chip, color: theme.colors.textSecondary },
  pillTextOn: { ...theme.type.chipSelected, color: theme.colors.primaryText },
  search: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: theme.spacing.md,
    minHeight: 44,
    borderRadius: theme.radius.lg,
    borderWidth: 1,
    borderColor: theme.colors.hairline,
    backgroundColor: theme.colors.surface,
  },
  searchInput: {
    flex: 1,
    color: theme.colors.text,
    ...theme.type.body,
    writingDirection: "auto",
    textAlign: "auto",
  },
  label: { ...theme.type.sectionLabel, color: theme.colors.textMuted, marginTop: 6 },
  fab: {
    position: "absolute",
    end: theme.spacing.lg,
    width: 56,
    height: 56,
    borderRadius: theme.radius.full,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.colors.accent,
  },
  sheetBody: { gap: 10, paddingBottom: theme.spacing.sm },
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
    writingDirection: "auto",
    textAlign: "auto",
  },
  hint: { ...theme.type.mono, color: theme.colors.textDim },
  submit: {
    minHeight: 46,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: theme.radius.lg,
    backgroundColor: theme.colors.accent,
  },
  disabled: { opacity: 0.5 },
  submitText: { ...theme.type.button, color: theme.colors.primaryText },
});
