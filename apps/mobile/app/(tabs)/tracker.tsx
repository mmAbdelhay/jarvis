// The Tracker: what waits for a yes, then the features with
// where each stands in every environment.
import type {
  Action,
  ActionPlan,
  ActivityEntry,
  MatrixRow,
  NeedsAttentionItem,
  Repository,
  RepositorySyncOverview,
  Workspace,
} from "@jarvis/core/tracker";
import { useRouter } from "expo-router";
import { useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  Text,
  TextInput,
  View,
} from "react-native";
import { OfflineGate } from "@/components/OfflineGate";
import { ScreenHeader } from "@/components/ScreenHeader";
import { PlanDetails } from "@/components/tracker/PlanSheet";
import {
  Button,
  Card,
  Chip,
  EnvStrip,
  Label,
  Tag,
  trackerStyles as styles,
} from "@/components/tracker/parts";
import { WidePanel } from "@/components/WidePanel";
import { WideShell } from "@/components/WideShell";
import { ltr } from "@/lib/bidi";
import { t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { useMachineId, useRpcClient } from "@/lib/rpc-context";
import { theme } from "@/lib/theme";
import { isThisPhone } from "@/lib/this-phone";
import { type Answer, actTracker, askTracker, failureText } from "@/lib/tracker-client";
import { failingChecks, kindKey, stateKey } from "@/lib/tracker-view";
import { useLayoutClass } from "@/lib/use-layout-class";
import { useTracker } from "@/lib/use-tracker";

type Screen = {
  workspaces: Workspace[];
  workspaceId: string | undefined;
  rows: MatrixRow[];
  attention: Set<string>;
  asks: { action: Action; plan: ActionPlan | undefined }[];
  repositories: Repository[];
  sync: RepositorySyncOverview[];
  activity: ActivityEntry[];
};

async function loadScreen(
  client: ReturnType<typeof useRpcClient>,
  chosen: string | undefined,
): Promise<Answer<Screen>> {
  const workspaces = await askTracker<Workspace[]>(client, "listWorkspaces");
  if (!workspaces.ok) return workspaces;
  const repositories = await askTracker<Repository[]>(client, "listRepositories");
  if (!repositories.ok) return repositories;
  // The first workspace with a repository, so an empty default one is not what opens.
  const workspaceId =
    chosen ??
    workspaces.value.find((one) => repositories.value.some((r) => r.workspaceId === one.id))?.id ??
    workspaces.value[0]?.id;
  const scope = workspaceId === undefined ? {} : { workspace: workspaceId };
  const [matrix, attention, waiting, sync, activity] = await Promise.all([
    askTracker<MatrixRow[]>(client, "getMatrix", [scope]),
    askTracker<NeedsAttentionItem[]>(client, "listNeedsAttention", [scope]),
    askTracker<Action[]>(client, "listActions", ["awaiting-approval"]),
    askTracker<RepositorySyncOverview[]>(client, "getAllSyncStatus"),
    askTracker<ActivityEntry[]>(client, "listActivity"),
  ]);
  if (!matrix.ok) return matrix;
  // An approval is shown with its plan: nobody says yes to what they cannot read.
  const asks = await Promise.all(
    (waiting.ok ? waiting.value : []).map(async (action) => {
      const plan = await askTracker<ActionPlan>(client, "getPlan", [action.planId]);
      return { action, plan: plan.ok ? plan.value : undefined };
    }),
  );
  return {
    ok: true,
    value: {
      workspaces: workspaces.value,
      workspaceId,
      rows: matrix.value,
      attention: new Set(
        (attention.ok ? attention.value : []).flatMap((item) => item.featureId ?? []),
      ),
      asks,
      repositories: repositories.value,
      sync: sync.ok ? sync.value : [],
      activity: activity.ok ? activity.value.slice(-8).reverse() : [],
    },
  };
}

export default function TrackerRoute() {
  const language = useLanguage();
  return (
    <OfflineGate title={t(language, "tracker.title")}>
      <TrackerScreen />
    </OfflineGate>
  );
}

function TrackerScreen() {
  const language = useLanguage();
  const router = useRouter();
  const client = useRpcClient();
  const onPhone = isThisPhone(useMachineId());
  const wide = useLayoutClass().kind === "wide";
  const [workspace, setWorkspace] = useState<string | undefined>(undefined);
  const [onlyAttention, setOnlyAttention] = useState(false);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const { data, failure, loading, reload } = useTracker(
    (rpc) => loadScreen(rpc, workspace),
    workspace ?? "",
  );

  const act = async (key: string, method: string, args: unknown[]) => {
    setBusy(key);
    setError(undefined);
    const answer = await actTracker(client, method, args);
    if (!answer.ok) setError(failureText(language, answer));
    // A lost connection reloads by itself; waiting for it here would keep the buttons off.
    if (answer.ok || answer.key === undefined) await reload();
    setBusy(undefined);
  };

  const title = t(language, "tracker.title");
  const needle = query.trim().toLowerCase();
  const rows = (data?.rows ?? []).filter(
    (row) =>
      (!onlyAttention || data?.attention.has(row.feature.id)) &&
      (needle === "" || `${row.feature.id} ${row.feature.title}`.toLowerCase().includes(needle)),
  );
  const attentionCount = (data?.rows ?? []).filter((row) =>
    data?.attention.has(row.feature.id),
  ).length;
  const syncedAt = data?.sync
    .flatMap((one) => one.status?.lastSuccessAt ?? [])
    .sort()
    .at(-1);
  const problems =
    data?.sync.filter(
      (one) => one.accountProblem !== undefined || one.status?.lastError !== undefined,
    ).length ?? 0;
  const repoLabel = (id: string) => data?.repositories.find((one) => one.id === id)?.label ?? "";
  const when = (iso: string) =>
    new Intl.DateTimeFormat(language, { dateStyle: "medium", timeStyle: "short" }).format(
      new Date(iso),
    );

  return (
    <WideShell>
      <WidePanel title={title}>
        <View style={styles.root}>
          {!wide && (
            <ScreenHeader
              title={title}
              size="page"
              trailing={
                <Button
                  label={t(language, "tracker.setup")}
                  onPress={() => router.push("/tracker/setup")}
                />
              }
            />
          )}
          <ScrollView
            contentContainerStyle={styles.content}
            keyboardShouldPersistTaps="handled"
            refreshControl={
              <RefreshControl
                refreshing={false}
                onRefresh={() => void reload()}
                tintColor={theme.colors.accent}
              />
            }
          >
            {failure !== undefined && (
              <Card warn>
                <Text style={styles.body}>
                  {failure.kind === "old"
                    ? t(language, "tracker.tooOld")
                    : failure.message || t(language, "tracker.loadFailed")}
                </Text>
                <Button label={t(language, "tracker.retry")} onPress={() => void reload()} />
              </Card>
            )}
            {loading && data === undefined && <ActivityIndicator color={theme.colors.accent} />}
            {error !== undefined && <Text style={styles.error}>{error}</Text>}
            {data !== undefined && data.repositories.length === 0 && (
              <Card>
                <Text style={styles.title}>{t(language, "tracker.setup.title")}</Text>
                <Text style={styles.body}>
                  {t(language, onPhone ? "tracker.setup.lead" : "tracker.setup.laptopLead")}
                </Text>
                {onPhone && (
                  <Button
                    tone="primary"
                    label={t(language, "tracker.setup")}
                    onPress={() => router.push("/tracker/setup")}
                  />
                )}
              </Card>
            )}
            {data?.asks.map(({ action, plan }) => (
              <Card warn key={action.actionId}>
                <Text style={styles.title}>
                  {t(
                    language,
                    action.requestedBy.type === "agent" ? "tracker.asks" : "tracker.waiting",
                  )}
                </Text>
                <Text style={styles.body}>
                  {[
                    t(language, kindKey(action.kind)),
                    plan?.target.featureId,
                    plan?.target.environment,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </Text>
                {plan !== undefined && <PlanDetails plan={plan} repositories={data.repositories} />}
                <View style={styles.row}>
                  <Button
                    grow
                    tone="primary"
                    label={t(language, "tracker.approve")}
                    // A teammate's branch is allowed by an override, which stays on the laptop.
                    disabled={busy !== undefined || plan === undefined || action.needsGuardOverride}
                    onPress={() => void act(action.actionId, "approveAction", [action.actionId])}
                  />
                  <Button
                    grow
                    tone="danger"
                    label={t(language, "tracker.reject")}
                    disabled={busy !== undefined}
                    onPress={() => void act(action.actionId, "rejectAction", [action.actionId])}
                  />
                </View>
              </Card>
            ))}
            {data !== undefined && data.repositories.length > 0 && (
              <>
                <View style={styles.row}>
                  <View style={styles.fill}>
                    <Text style={styles.meta}>
                      {syncedAt === undefined
                        ? t(language, "tracker.neverSynced")
                        : t(language, "tracker.synced", { when: when(syncedAt) })}
                    </Text>
                    {problems > 0 && (
                      <Text style={styles.warning}>
                        {t(language, "tracker.syncProblems", { n: problems })}
                      </Text>
                    )}
                  </View>
                  <Button
                    label={t(language, busy === "sync" ? "tracker.syncing" : "tracker.sync")}
                    disabled={busy !== undefined}
                    onPress={() => void act("sync", "refresh", [])}
                  />
                </View>
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={styles.row}
                  keyboardShouldPersistTaps="handled"
                >
                  <Chip
                    label={t(language, "tracker.all")}
                    on={!onlyAttention}
                    onPress={() => setOnlyAttention(false)}
                  />
                  <Chip
                    label={`${t(language, "tracker.attention")} ${attentionCount}`}
                    on={onlyAttention}
                    onPress={() => setOnlyAttention(true)}
                  />
                </ScrollView>
                {data.workspaces.length > 1 && (
                  <>
                    <Label text={t(language, "tracker.workspaces")} />
                    <View style={styles.wrap}>
                      {data.workspaces.map((one) => (
                        <Chip
                          key={one.id}
                          label={ltr(one.name)}
                          on={one.id === data.workspaceId}
                          onPress={() => setWorkspace(one.id)}
                        />
                      ))}
                    </View>
                  </>
                )}
                <TextInput
                  value={query}
                  onChangeText={setQuery}
                  placeholder={t(language, "tracker.search")}
                  accessibilityLabel={t(language, "tracker.search")}
                  placeholderTextColor={theme.colors.textDim}
                  autoCapitalize="none"
                  style={styles.input}
                />
                <Button
                  label={t(language, "tracker.newFeature")}
                  onPress={() =>
                    router.push({
                      pathname: "/tracker/new",
                      params: { workspace: data.workspaceId ?? "" },
                    })
                  }
                />
                {rows.length === 0 && (
                  <Text style={styles.meta}>{t(language, "tracker.empty")}</Text>
                )}
                {rows.map((row) => (
                  <Pressable
                    key={row.feature.id}
                    accessibilityRole="button"
                    onPress={() =>
                      router.push({ pathname: "/tracker/[id]", params: { id: row.feature.id } })
                    }
                  >
                    <Card>
                      <View style={styles.row}>
                        <View style={styles.fill}>
                          <Text style={styles.title}>{row.feature.title}</Text>
                          <Text style={styles.meta}>
                            {ltr(
                              `${row.feature.id} · ${row.feature.repositoryIds.map(repoLabel).join(", ")}`,
                            )}
                          </Text>
                        </View>
                        {failingChecks(row.status) && (
                          <Tag label={t(language, "tracker.checks.failing")} tone="bad" />
                        )}
                      </View>
                      {row.status !== null && <EnvStrip environments={row.status.environments} />}
                    </Card>
                  </Pressable>
                ))}
                <Label text={t(language, "tracker.recent")} />
                {data.activity.length === 0 && (
                  <Text style={styles.meta}>{t(language, "tracker.noActivity")}</Text>
                )}
                {data.activity.map((entry) => (
                  <View key={entry.id} style={styles.row}>
                    <View style={styles.fill}>
                      <Text style={styles.body}>
                        {entry.outcome?.summary ?? t(language, kindKey(entry.kind))}
                      </Text>
                      <Text style={styles.meta}>
                        {`${t(language, stateKey(entry.toState))} · ${when(entry.at)}`}
                      </Text>
                    </View>
                  </View>
                ))}
              </>
            )}
          </ScrollView>
        </View>
      </WidePanel>
    </WideShell>
  );
}
