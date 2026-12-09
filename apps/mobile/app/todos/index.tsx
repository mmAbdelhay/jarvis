import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useMemo, useState } from "react";
import {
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
import { ScreenHeader } from "@/components/ScreenHeader";
import { Sheet } from "@/components/Sheet";
import { TodoRow } from "@/components/TodoParts";
import { WidePanel } from "@/components/WidePanel";
import { WideShell } from "@/components/WideShell";
import { t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { useRpcClient } from "@/lib/rpc-context";
import { theme } from "@/lib/theme";
import { createTodosStore, type TodosState } from "@/lib/todos-store";
import {
  buildSections,
  childrenByParent,
  filteredList,
  filterActive,
  listPills,
  parseSearchQuery,
  rowModel,
  type TodoSectionKey,
  todosSubtitle,
} from "@/lib/todos-view";
import { useLayoutClass } from "@/lib/use-layout-class";

const SECTION_COPY = {
  overdue: "todos.section.overdue",
  today: "todos.section.today",
  doing: "todos.section.doing",
  blocked: "todos.section.blocked",
  upcoming: "todos.section.upcoming",
} as const satisfies Record<TodoSectionKey, string>;

// The laptop's Todos: Overdue / Today / Doing / Blocked / Upcoming, or one
// flat list while a project pill or a search is active. A row opens the
// point; the + button is the quick add.
export default function TodosRoute() {
  const language = useLanguage();
  const router = useRouter();
  const client = useRpcClient();
  const insets = useSafeAreaInsets();
  const wide = useLayoutClass().kind === "wide";
  const store = useMemo(() => createTodosStore({ client }), [client]);
  const [state, setState] = useState<TodosState>({ ...store.state });
  const [refreshing, setRefreshing] = useState(false);
  const [listId, setListId] = useState<string | undefined>(undefined);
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
  const refresh = useCallback(() => {
    setRefreshing(true);
    void store.load().finally(() => setRefreshing(false));
  }, [store]);
  const snapshot = state.snapshot;
  const now = new Date();
  const filter = { listId, search: parseSearchQuery(query) };
  const flat = snapshot !== undefined && filterActive(filter);
  const children = useMemo(() => childrenByParent(snapshot?.points ?? []), [snapshot]);
  const filtered = snapshot !== undefined && flat ? filteredList(snapshot, filter) : undefined;
  const toggle = (id: string) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const check = (id: string, done: boolean) => void store.setDone(id, done);
  const openPoint = (id: string) => router.push({ pathname: "/todos/[id]", params: { id } });
  const renderRow = (id: string, searchExpand?: ReadonlySet<string>) => {
    const point = snapshot?.points.find((p) => p.id === id);
    if (point === undefined) return null;
    const subs = children.get(id) ?? [];
    return (
      <TodoRow
        key={id}
        language={language}
        row={rowModel(point, subs, now, language)}
        subtasks={subs.map((sub) => rowModel(sub, children.get(sub.id) ?? [], now, language))}
        expanded={expanded.has(id) || searchExpand?.has(id) === true}
        onToggle={() => toggle(id)}
        onOpen={openPoint}
        onCheck={check}
      />
    );
  };
  const submitAdd = async () => {
    if (busy || draft.trim().length === 0) return;
    setBusy(true);
    const ok = await store.quickAdd(draft, listId);
    setBusy(false);
    if (ok) {
      setDraft("");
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
          <ScrollView
            contentContainerStyle={[styles.content, { paddingBottom: 96 + insets.bottom }]}
            keyboardShouldPersistTaps="handled"
            refreshControl={
              <RefreshControl
                refreshing={refreshing}
                onRefresh={refresh}
                tintColor={theme.colors.accent}
              />
            }
          >
            {snapshot === undefined && errorCode === "loadFailed" && (
              <Text style={styles.error}>{t(language, "todos.loadFailed")}</Text>
            )}
            {unavailable && <Text style={styles.empty}>{t(language, "todos.unavailable")}</Text>}
            {snapshot !== undefined && !unavailable && (
              <>
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={styles.pills}
                  accessibilityLabel={t(language, "todos.lists")}
                >
                  <Pill
                    label={t(language, "todos.all")}
                    on={listId === undefined}
                    onPress={() => setListId(undefined)}
                  />
                  {listPills(snapshot).map((pill) => (
                    <Pill
                      key={pill.id}
                      label={pill.name}
                      on={listId === pill.id}
                      onPress={() => setListId(pill.id)}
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
                {filtered !== undefined ? (
                  <View style={styles.group}>
                    {filtered.points.length === 0 && (
                      <Text style={styles.empty}>{t(language, "todos.empty")}</Text>
                    )}
                    {filtered.points.map((p) => renderRow(p.id, filtered.expand))}
                  </View>
                ) : (
                  <>
                    {buildSections(snapshot).length === 0 && (
                      <Text style={styles.empty}>{t(language, "todos.empty")}</Text>
                    )}
                    {buildSections(snapshot).map((section) => (
                      <View key={section.key} style={styles.group}>
                        <Text style={styles.label}>
                          {t(language, SECTION_COPY[section.key]).toUpperCase()} ·{" "}
                          {section.points.length}
                        </Text>
                        {section.points.map((p) => renderRow(p.id))}
                      </View>
                    ))}
                  </>
                )}
              </>
            )}
          </ScrollView>
          {snapshot !== undefined && !unavailable && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t(language, "todos.addButton")}
              onPress={openAdd}
              style={[styles.fab, { bottom: 20 + insets.bottom }]}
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
              multiline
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
  content: { paddingHorizontal: 20, paddingTop: 8, gap: 12 },
  error: { ...theme.type.body, color: theme.colors.danger },
  empty: { ...theme.type.body, color: theme.colors.textMuted },
  pills: { gap: 8, paddingVertical: 2 },
  pill: {
    minHeight: 36,
    justifyContent: "center",
    paddingHorizontal: 14,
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
    paddingHorizontal: 14,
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
    fontSize: 15,
    writingDirection: "auto",
    textAlign: "auto",
  },
  group: { gap: 8 },
  label: { ...theme.type.sectionLabel, color: theme.colors.textMuted, marginTop: 6 },
  fab: {
    position: "absolute",
    end: 20,
    width: 56,
    height: 56,
    borderRadius: theme.radius.full,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.colors.accent,
  },
  sheetBody: { gap: 10, paddingBottom: 8 },
  input: {
    minHeight: 46,
    maxHeight: 140,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: theme.radius.lg,
    borderWidth: 1,
    borderColor: theme.colors.hairline,
    backgroundColor: theme.colors.surface,
    color: theme.colors.text,
    ...theme.type.body,
    fontSize: 15,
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
