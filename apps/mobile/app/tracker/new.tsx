// A new feature from branches that are in none yet.
import type {
  FeatureKind,
  FeatureSummary,
  Repository,
  UnassignedBranch,
} from "@jarvis/core/tracker";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { ScrollView, Text, TextInput, View } from "react-native";
import { OfflineGate } from "@/components/OfflineGate";
import { ScreenHeader } from "@/components/ScreenHeader";
import { Button, Card, Chip, Label, trackerStyles as styles } from "@/components/tracker/parts";
import { WidePanel } from "@/components/WidePanel";
import { WideShell } from "@/components/WideShell";
import { ltr } from "@/lib/bidi";
import { t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { useRpcClient } from "@/lib/rpc-context";
import { theme } from "@/lib/theme";
import { actTracker, askTracker, failureText } from "@/lib/tracker-client";
import { useTracker } from "@/lib/use-tracker";

const KINDS = [
  ["feature", "tracker.kindFeature"],
  ["bug", "tracker.kindBug"],
  ["hotfix", "tracker.kindHotfix"],
] as const;

export default function NewFeatureRoute() {
  const language = useLanguage();
  return (
    <OfflineGate title={t(language, "tracker.newFeature")}>
      <NewFeature />
    </OfflineGate>
  );
}

function NewFeature() {
  const language = useLanguage();
  const router = useRouter();
  const client = useRpcClient();
  const { workspace } = useLocalSearchParams<{ workspace?: string }>();
  const workspaceId = typeof workspace === "string" && workspace !== "" ? workspace : undefined;
  const [title, setTitle] = useState("");
  const [kind, setKind] = useState<FeatureKind>("feature");
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const { data, failure, reload } = useTracker(async (rpc) => {
    const [branches, repositories] = await Promise.all([
      askTracker<UnassignedBranch[]>(
        rpc,
        "listUnassigned",
        workspaceId === undefined ? [] : [{ workspace: workspaceId }],
      ),
      askTracker<Repository[]>(rpc, "listRepositories"),
    ]);
    if (!branches.ok) return branches;
    if (!repositories.ok) return repositories;
    return { ok: true, value: { branches: branches.value, repositories: repositories.value } };
  }, workspaceId ?? "");

  const create = async () => {
    setBusy(true);
    setError(undefined);
    const answer = await actTracker<FeatureSummary>(client, "createFeature", [
      {
        title: title.trim(),
        kind,
        ...(workspaceId === undefined ? {} : { workspaceId }),
        ...(picked.size === 0 ? {} : { members: [...picked].map((member) => ({ member })) }),
      },
    ]);
    setBusy(false);
    if (answer.ok) {
      router.replace({ pathname: "/tracker/[id]", params: { id: answer.value.id } });
    } else {
      setError(failureText(language, answer));
    }
  };

  const heading = t(language, "tracker.newFeature");
  return (
    <WideShell>
      <WidePanel title={heading}>
        <View style={styles.root}>
          <ScreenHeader
            title={heading}
            onBack={router.canGoBack() ? router.back : () => router.replace("/tracker")}
          />
          <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
            <TextInput
              value={title}
              onChangeText={setTitle}
              placeholder={t(language, "tracker.titleField")}
              accessibilityLabel={t(language, "tracker.titleField")}
              placeholderTextColor={theme.colors.textDim}
              style={styles.input}
            />
            <View style={styles.wrap}>
              {KINDS.map(([value, label]) => (
                <Chip
                  key={value}
                  label={t(language, label)}
                  on={kind === value}
                  onPress={() => setKind(value)}
                />
              ))}
            </View>
            <Label text={t(language, "tracker.pickBranches")} />
            {failure !== undefined && (
              <Card warn>
                <Text style={styles.body}>{failureText(language, failure)}</Text>
                <Button label={t(language, "tracker.retry")} onPress={() => void reload()} />
              </Card>
            )}
            {data?.branches.length === 0 && (
              <Text style={styles.meta}>{t(language, "tracker.noUnassigned")}</Text>
            )}
            {data?.branches.map(({ branch }) => {
              const repo =
                data.repositories.find((one) => one.id === branch.repositoryId)?.label ?? "";
              const reference = `${repo}:${branch.name}`;
              return (
                <Chip
                  key={reference}
                  label={ltr(reference)}
                  on={picked.has(reference)}
                  onPress={() =>
                    setPicked((current) => {
                      const next = new Set(current);
                      if (!next.delete(reference)) next.add(reference);
                      return next;
                    })
                  }
                />
              );
            })}
            {error !== undefined && <Text style={styles.error}>{error}</Text>}
            <Button
              tone="primary"
              label={t(language, "tracker.create")}
              disabled={busy || title.trim() === ""}
              onPress={() => void create()}
            />
          </ScrollView>
        </View>
      </WidePanel>
    </WideShell>
  );
}
