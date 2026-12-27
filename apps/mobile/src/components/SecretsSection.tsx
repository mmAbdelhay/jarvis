// "Secrets" in Projects on this phone: how many arrived, when, what needs a choice, "Update now"
// and this phone's own SSH key. What may come is chosen on the laptop only.
import { useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import { Button, copyStyles as styles } from "@/components/copies/parts";
import { ltr } from "@/lib/bidi";
import { dialogs } from "@/lib/dialog";
import { type Language, t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import type { SecretsController } from "@/lib/secrets-controller";
import type { Conflict } from "@/lib/secrets-sync";
import { setupName } from "@/lib/setup-names";

function name(conflict: Conflict, language: Language): string {
  if (conflict.kind === "setup") {
    const { key, params } = setupName(conflict.target);
    return t(language, key, params === undefined ? undefined : { name: ltr(params.name) });
  }
  return ltr(
    conflict.project === undefined ? conflict.target : `${conflict.project}/${conflict.target}`,
  );
}

type Props = { secrets: SecretsController; laptopId: string };

function useSecrets({ secrets, laptopId }: Props) {
  const [view, setView] = useState(secrets.get());
  useEffect(() => {
    setView(secrets.get());
    const unsubscribe = secrets.subscribe(setView);
    void secrets.glance(laptopId);
    return unsubscribe;
  }, [secrets, laptopId]);
  return view;
}

function ConflictCard({
  conflict,
  secrets,
  laptopId,
  busy,
}: Props & { conflict: Conflict; busy: boolean }) {
  const language = useLanguage();
  const act = conflict.why === "removed" ? "secrets.delete" : "secrets.useLaptop";
  return (
    <View style={styles.card}>
      <Text style={styles.line}>
        {t(language, `secrets.${conflict.why}`, { name: name(conflict, language) })}
      </Text>
      <View style={styles.row}>
        <Button
          label={t(language, "secrets.keepPhone")}
          disabled={busy}
          onPress={() => void secrets.resolve(laptopId, conflict, "phone")}
        />
        <Button
          tone="danger"
          label={t(language, act)}
          disabled={busy}
          onPress={() =>
            dialogs.confirm({
              title: t(language, act),
              message: t(language, `${act}Ask`, { name: name(conflict, language) }),
              cancelText: t(language, "common.cancel"),
              confirmText: t(language, act),
              destructive: true,
              onConfirm: () => void secrets.resolve(laptopId, conflict, "laptop"),
            })
          }
        />
      </View>
    </View>
  );
}

/** "Get everything from the laptop": the setup of the accounts ticked there. */
export function EverythingCard({
  secrets,
  laptopId,
  onAccounts,
}: Props & { onAccounts?: () => void }) {
  const language = useLanguage();
  const view = useSecrets({ secrets, laptopId });
  const summary = view.byLaptop[laptopId];
  return (
    <View style={styles.card}>
      <Text style={styles.section}>{t(language, "setup.title")}</Text>
      {summary !== undefined && (
        <>
          <Text style={styles.line}>
            {summary.setupCount > 0
              ? t(language, "setup.count", { n: summary.setupCount })
              : t(language, "setup.none")}
          </Text>
          {summary.memories !== undefined && (
            <Text style={styles.line}>
              {summary.memories > 0
                ? t(language, "setup.memories", { n: summary.memories })
                : t(language, "setup.memoriesNone")}
            </Text>
          )}
          {summary.conflicts
            .filter((c) => c.kind === "setup")
            .map((conflict) => (
              <ConflictCard
                key={conflict.id}
                conflict={conflict}
                secrets={secrets}
                laptopId={laptopId}
                busy={view.busy}
              />
            ))}
        </>
      )}
      <Text style={styles.meta}>{t(language, "setup.everythingNote")}</Text>
      <Button
        tone="primary"
        label={t(language, view.busy ? "secrets.updating" : "setup.everything")}
        disabled={view.busy}
        onPress={() => void secrets.update(laptopId)}
      />
      {view.failed && <Text style={styles.error}>{t(language, "secrets.failed")}</Text>}
      {onAccounts !== undefined && (
        <Button label={t(language, "setup.accounts")} onPress={onAccounts} />
      )}
    </View>
  );
}

export function SecretsSection({ secrets, laptopId }: Props) {
  const language = useLanguage();
  const router = useRouter();
  const view = useSecrets({ secrets, laptopId });
  const [sshKey, setSshKey] = useState<string | null | undefined>(null);

  const summary = view.byLaptop[laptopId];
  return (
    <>
      <EverythingCard
        secrets={secrets}
        laptopId={laptopId}
        onAccounts={() => router.push("/accounts")}
      />
      <View style={styles.card}>
        <Text style={styles.section}>{t(language, "secrets.title")}</Text>
        <Text style={styles.meta}>{t(language, "secrets.explain")}</Text>
        {summary !== undefined && (
          <>
            <Text style={styles.line}>{t(language, "secrets.count", { n: summary.count })}</Text>
            <Text style={styles.meta}>
              {summary.updatedAt === null
                ? t(language, "secrets.never")
                : t(language, "secrets.updated", {
                    when: new Date(summary.updatedAt).toLocaleString(language),
                  })}
            </Text>
            {summary.signInOnPhone.map((login) => (
              <Text key={login} style={styles.line}>
                {t(language, "secrets.signIn", { login: ltr(login) })}
              </Text>
            ))}
            {summary.conflicts
              .filter((c) => c.kind !== "setup")
              .map((conflict) => (
                <ConflictCard
                  key={conflict.id}
                  conflict={conflict}
                  secrets={secrets}
                  laptopId={laptopId}
                  busy={view.busy}
                />
              ))}
          </>
        )}
        {view.failed && <Text style={styles.error}>{t(language, "secrets.failed")}</Text>}
        <Button
          label={t(language, view.busy ? "secrets.updating" : "secrets.update")}
          disabled={view.busy}
          onPress={() => void secrets.update(laptopId)}
        />
        <Button
          label={t(language, "secrets.sshKey")}
          onPress={() => void secrets.sshKey(laptopId).then(setSshKey)}
        />
        {sshKey === undefined && (
          <Text style={styles.error}>{t(language, "secrets.sshFailed")}</Text>
        )}
        {typeof sshKey === "string" && (
          <>
            <Text selectable style={[styles.path, { writingDirection: "ltr" }]}>
              {sshKey}
            </Text>
            <Text style={styles.meta}>{t(language, "secrets.sshHelp")}</Text>
          </>
        )}
        <Text style={styles.meta}>{t(language, "secrets.claude")}</Text>
      </View>
    </>
  );
}
