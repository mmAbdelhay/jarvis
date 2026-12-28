// One feature: the environment matrix per repository, its pull requests and
// their checks, its branches, holds, and the send (plan, show, confirm).
import type {
  FeatureDetail,
  FeatureStatusReport,
  OpenSuggestion,
  Repository,
  UnassignedBranch,
} from "@jarvis/core/tracker";
import { FailingChecks } from "@/components/tracker/FailingChecks";
import { FeatureEdit } from "@/components/tracker/FeatureEdit";
import { dialogs } from "@/lib/dialog";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { ActivityIndicator, Linking, ScrollView, Text, View } from "react-native";
import { OfflineGate } from "@/components/OfflineGate";
import { ScreenHeader } from "@/components/ScreenHeader";
import { Sheet } from "@/components/Sheet";
import { PlanSheet } from "@/components/tracker/PlanSheet";
import {
  Button,
  Card,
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
import { useRpcClient } from "@/lib/rpc-context";
import { theme } from "@/lib/theme";
import { type Answer, actTracker, askTracker, failureText } from "@/lib/tracker-client";
import { checksKey, checksOf, envKey, failingChecks, nextEnvironment } from "@/lib/tracker-view";
import { useTracker } from "@/lib/use-tracker";

type Screen = {
  detail: FeatureDetail;
  report: FeatureStatusReport;
  repositories: Repository[];
  suggested: OpenSuggestion[];
};

async function loadFeature(
  client: ReturnType<typeof useRpcClient>,
  id: string,
): Promise<Answer<Screen>> {
  const [detail, report, repositories] = await Promise.all([
    askTracker<FeatureDetail>(client, "getFeature", [id]),
    askTracker<FeatureStatusReport>(client, "getFeatureStatus", [id]),
    askTracker<Repository[]>(client, "listRepositories"),
  ]);
  if (!detail.ok) return detail;
  if (!report.ok) return report;
  if (!repositories.ok) return repositories;
  // Branches the Tracker thinks belong to this feature.
  const branches = await askTracker<UnassignedBranch[]>(client, "listUnassigned", [
    { workspace: detail.value.workspaceId },
  ]);
  const suggested = (branches.ok ? branches.value : []).flatMap((one) =>
    one.suggestions.filter((suggestion) => suggestion.targetFeatureId === id),
  );
  return {
    ok: true,
    value: {
      detail: detail.value,
      report: report.value,
      repositories: repositories.value,
      suggested,
    },
  };
}

export default function FeatureRoute() {
  const language = useLanguage();
  return (
    <OfflineGate title={t(language, "tracker.title")}>
      <FeatureScreen />
    </OfflineGate>
  );
}

function FeatureScreen() {
  const language = useLanguage();
  const router = useRouter();
  const client = useRpcClient();
  const { id } = useLocalSearchParams<{ id: string }>();
  const featureId = typeof id === "string" ? id : "";
  const [sending, setSending] = useState<string | undefined>(undefined);
  const [linking, setLinking] = useState<UnassignedBranch[] | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const { data, failure, reload } = useTracker((rpc) => loadFeature(rpc, featureId), featureId);

  const act = async (method: string, args: unknown[]) => {
    setBusy(true);
    setError(undefined);
    const answer = await actTracker(client, method, args);
    if (!answer.ok) setError(failureText(language, answer));
    // A lost connection reloads by itself; waiting for it here would keep the buttons off.
    if (answer.ok || answer.key === undefined) await reload();
    setBusy(false);
    return answer.ok;
  };

  const repoLabel = (repositoryId: string) =>
    data?.repositories.find((one) => one.id === repositoryId)?.label ?? "";
  const fullName = (repositoryId: string) => {
    const found = data?.repositories.find((one) => one.id === repositoryId);
    return found === undefined ? "" : `${found.owner}/${found.name}`;
  };
  const environments = data?.report.status.environments ?? [];
  const next = data === undefined ? undefined : nextEnvironment(data.report.status);

  const openLink = async () => {
    if (data === undefined) return;
    const answer = await askTracker<UnassignedBranch[]>(client, "listUnassigned", [
      { workspace: data.detail.workspaceId },
    ]);
    if (answer.ok) setLinking(answer.value);
    else setError(answer.message || t(language, "tracker.loadFailed"));
  };

  return (
    <WideShell>
      <WidePanel title={data?.detail.title ?? t(language, "tracker.title")}>
        <View style={styles.root}>
          <ScreenHeader
            title={data?.detail.title ?? t(language, "tracker.title")}
            subtitle={ltr(featureId)}
            onBack={router.canGoBack() ? router.back : () => router.replace("/tracker")}
          />
          <ScrollView contentContainerStyle={styles.content}>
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
            {data === undefined && failure === undefined && (
              <ActivityIndicator color={theme.colors.accent} />
            )}
            {error !== undefined && <Text style={styles.error}>{error}</Text>}
            {data !== undefined && (
              <>
                <EnvStrip environments={environments} />
                <FeatureEdit
                  featureId={featureId}
                  title={data.detail.title}
                  busy={busy}
                  onRename={(title) => act("updateFeature", [featureId, { title }])}
                  onArchive={() =>
                    void act("archiveFeature", [featureId]).then((done) => {
                      if (done) router.replace("/tracker");
                    })
                  }
                />
                <Label text={t(language, "tracker.environments")} />
                {data.report.status.repositoryIds.map((repositoryId) => (
                  <Card key={repositoryId}>
                    <Text style={styles.title}>{ltr(repoLabel(repositoryId))}</Text>
                    {environments.map((environment) => {
                      const cell = environment.repositories.find(
                        (one) => one.repositoryId === repositoryId,
                      );
                      if (cell === undefined) return null;
                      return (
                        <View key={environment.environment} style={styles.row}>
                          <View style={styles.fill}>
                            <Text style={styles.body}>{ltr(cell.environment)}</Text>
                            {cell.environmentBranch !== cell.environment && (
                              <Text style={styles.mono}>{ltr(cell.environmentBranch)}</Text>
                            )}
                            {cell.flags.map((flag) => (
                              <Text key={flag} style={styles.warning}>
                                {t(language, `tracker.flag.${flag}`)}
                              </Text>
                            ))}
                          </View>
                          <Text style={styles.meta}>{t(language, envKey(cell.status))}</Text>
                        </View>
                      );
                    })}
                  </Card>
                ))}
                {environments.map((environment) => {
                  const held = environment.status === "held";
                  if (environment.status === "in" || environment.status === "not-targeted") {
                    return null;
                  }
                  return (
                    <View key={environment.environment} style={styles.row}>
                      <Text style={[styles.body, styles.fill]}>{ltr(environment.environment)}</Text>
                      <Button
                        label={t(language, held ? "tracker.release" : "tracker.hold")}
                        accessibilityLabel={`${t(language, held ? "tracker.release" : "tracker.hold")} ${environment.environment}`}
                        disabled={busy}
                        onPress={() =>
                          void act(held ? "releaseHold" : "setHold", [
                            featureId,
                            environment.environment,
                          ])
                        }
                      />
                    </View>
                  );
                })}
                {next === undefined ? (
                  <Text style={styles.meta}>{t(language, "tracker.inAll")}</Text>
                ) : (
                  <>
                    {/* The core plans a send with failing checks, so the phone offers it too. */}
                    {failingChecks(data.report.status) && (
                      <Text style={styles.warning}>{t(language, "tracker.checksWarning")}</Text>
                    )}
                    <Button
                      tone="primary"
                      label={t(language, "tracker.sendTo", { env: ltr(next) })}
                      disabled={busy}
                      onPress={() => setSending(next)}
                    />
                  </>
                )}

                <Label text={t(language, "tracker.checks")} />
                {data.detail.pullRequests.length === 0 && (
                  <Text style={styles.meta}>{t(language, "tracker.noPulls")}</Text>
                )}
                {data.detail.pullRequests.map((pull) => {
                  const checks = checksOf(pull);
                  return (
                    <Card key={`${pull.repositoryId}-${pull.number}`}>
                      <Text style={styles.title}>{pull.title}</Text>
                      <Text style={styles.meta}>
                        {ltr(`${repoLabel(pull.repositoryId)} #${pull.number} → ${pull.baseRef}`)}
                      </Text>
                      {checks === "failing" && (
                        <FailingChecks
                          repositoryId={pull.repositoryId}
                          repository={fullName(pull.repositoryId)}
                          number={pull.number}
                          branch={pull.headRef}
                          onRerun={() => void reload()}
                        />
                      )}
                      <View style={styles.row}>
                        <View style={styles.fill}>
                          <Tag
                            label={t(language, checksKey(checks))}
                            tone={
                              checks === "passing" ? "good" : checks === "failing" ? "bad" : "dim"
                            }
                          />
                        </View>
                        <Button label="GitHub" onPress={() => void Linking.openURL(pull.url)} />
                      </View>
                    </Card>
                  );
                })}

                <Label text={t(language, "tracker.branches")} />
                {data.detail.members.map((member) => {
                  const reference = `${repoLabel(member.repositoryId)}:${member.branchName}`;
                  return (
                    <View key={reference} style={styles.row}>
                      <View style={styles.fill}>
                        <Text style={styles.mono}>{ltr(member.branchName)}</Text>
                        <Text style={styles.meta}>{ltr(repoLabel(member.repositoryId))}</Text>
                      </View>
                      <Button
                        label={t(language, "tracker.unlink")}
                        disabled={busy}
                        onPress={() =>
                          dialogs.confirm({
                            title: t(language, "tracker.unlink"),
                            message: t(language, "tracker.unlinkAsk", {
                              branch: ltr(member.branchName),
                            }),
                            cancelText: t(language, "tracker.cancel"),
                            confirmText: t(language, "tracker.unlink"),
                            destructive: true,
                            onConfirm: () => void act("unlink", [reference, featureId]),
                          })
                        }
                      />
                    </View>
                  );
                })}
                {data.suggested.map((suggestion) => (
                  <Card key={suggestion.id}>
                    <Text style={styles.meta}>{t(language, "tracker.suggested")}</Text>
                    <Text style={styles.mono}>
                      {ltr(`${repoLabel(suggestion.repositoryId)}:${suggestion.branchName}`)}
                    </Text>
                    <Text style={styles.body}>{suggestion.detail}</Text>
                    <View style={styles.row}>
                      <Button
                        grow
                        label={t(language, "tracker.accept")}
                        disabled={busy}
                        onPress={() => void act("acceptSuggestion", [suggestion.id])}
                      />
                      <Button
                        grow
                        label={t(language, "tracker.dismiss")}
                        disabled={busy}
                        onPress={() => void act("dismissSuggestion", [suggestion.id])}
                      />
                    </View>
                  </Card>
                ))}
                <Button
                  label={t(language, "tracker.linkBranch")}
                  disabled={busy}
                  onPress={() => void openLink()}
                />
              </>
            )}
          </ScrollView>
        </View>
        <Sheet
          visible={linking !== undefined}
          onClose={() => setLinking(undefined)}
          title={t(language, "tracker.linkBranch")}
          tall
        >
          <View style={{ gap: theme.spacing.sm }}>
            {linking?.length === 0 && (
              <Text style={styles.meta}>{t(language, "tracker.noUnassigned")}</Text>
            )}
            {linking?.map(({ branch }) => {
              const reference = `${repoLabel(branch.repositoryId)}:${branch.name}`;
              return (
                <Button
                  key={reference}
                  label={ltr(reference)}
                  disabled={busy}
                  onPress={() => {
                    setLinking(undefined);
                    void act("link", [reference, featureId, "main"]);
                  }}
                />
              );
            })}
          </View>
        </Sheet>
        <PlanSheet
          featureId={featureId}
          environment={sending}
          warning={
            data !== undefined && failingChecks(data.report.status)
              ? t(language, "tracker.checksWarning")
              : undefined
          }
          repositories={data?.repositories ?? []}
          onClose={() => {
            setSending(undefined);
            void reload();
          }}
        />
      </WidePanel>
    </WideShell>
  );
}
