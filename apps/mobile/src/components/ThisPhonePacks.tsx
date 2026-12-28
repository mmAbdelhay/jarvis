// The packs on This phone: what each is for, whether it is there, and adding it. A pack comes
// from beside the image's own address, or from a manifest and an archive the user picks.
import { useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { t } from "@/lib/i18n";
import { PACKS, type PackName } from "@/lib/jarvis-phone";
import { useLanguage } from "@/lib/language-context";
import { theme } from "@/lib/theme";
import { type PickedPack, findPack, pickImage, pickPackManifest } from "@/lib/this-phone-app";
import type { ThisPhoneController, ThisPhoneState } from "@/lib/this-phone-controller";
import { gigabytes, packState } from "@/lib/this-phone-view";

export function ThisPhonePacks(props: {
  controller: ThisPhoneController;
  state: ThisPhoneState;
  /** The adding one's progress, drawn under its row. */
  progress: React.ReactNode;
}) {
  const language = useLanguage();
  return (
    <View style={styles.card}>
      <Text style={styles.sectionTitle}>{t(language, "thisPhone.packs")}</Text>
      <Text style={styles.meta}>{t(language, "thisPhone.packsNote")}</Text>
      {PACKS.map((name) => (
        <Pack key={name} name={name} {...props} />
      ))}
    </View>
  );
}

function Pack({
  name,
  controller,
  state,
  progress,
}: {
  name: PackName;
  controller: ThisPhoneController;
  state: ThisPhoneState;
  progress: React.ReactNode;
}) {
  const language = useLanguage();
  const status = packState(state, name);
  const version = "version" in state.linux ? state.linux.version : null;
  const [found, setFound] = useState<(PickedPack & { source: string }) | undefined>(undefined);
  const [picked, setPicked] = useState<PickedPack | undefined>(undefined);
  const [picking, setPicking] = useState(false);
  const [bad, setBad] = useState(false);
  const wanted = status !== "installed" && version !== null;
  useEffect(() => {
    let gone = false;
    setFound(undefined);
    if (!wanted || version === null) return;
    void findPack(state.image, name, version).then((pack) => {
      if (!gone) setFound(pack);
    });
    return () => {
      gone = true;
    };
  }, [wanted, state.image, name, version]);

  const sized = found ?? picked;
  const idle = state.busy === undefined && state.linux.status !== "installing";

  return (
    <View style={styles.pack}>
      <View style={styles.row}>
        <Text style={styles.name}>{t(language, `thisPhone.pack.${name}`)}</Text>
        {status !== "installed" && status !== "adding" && (
          <Button
            label={t(language, status === "broken" ? "common.retry" : "thisPhone.add")}
            disabled={!idle}
            onPress={() => {
              if (found !== undefined) void controller.addPack(name, found);
              else setPicking((open) => !open);
            }}
          />
        )}
      </View>
      <Text style={styles.meta}>{t(language, `thisPhone.pack.${name}Use`)}</Text>
      <Text style={status === "broken" ? styles.error : styles.status}>
        {t(language, `thisPhone.packState.${status}`)}
      </Text>
      {status !== "installed" && sized?.bytes !== undefined && (
        <Text style={styles.meta}>
          {t(language, "thisPhone.packSize", {
            download: gigabytes(sized.bytes / 1024),
            installed: gigabytes(
              sized.unpackedBytes === undefined ? undefined : sized.unpackedBytes / 1024,
            ),
          })}
        </Text>
      )}
      {status === "adding" && progress}
      {picking && idle && wanted && (
        <View style={styles.picker}>
          <Text style={styles.meta}>{t(language, "thisPhone.packPick")}</Text>
          <Button
            label={t(language, "thisPhone.pickManifest")}
            onPress={() =>
              void pickPackManifest(name).then((manifest) => {
                if (manifest === undefined) return;
                setBad(manifest === "bad");
                setPicked(manifest === "bad" ? undefined : manifest);
              })
            }
          />
          {picked !== undefined && (
            <Button
              label={t(language, "thisPhone.pickArchive")}
              onPress={() =>
                void pickImage(picked).then((pack) => {
                  if (pack === undefined) return;
                  setPicking(false);
                  void controller.addPack(name, pack);
                })
              }
            />
          )}
          {bad && <Text style={styles.error}>{t(language, "thisPhone.badPackManifest")}</Text>}
        </View>
      )}
    </View>
  );
}

function Button(props: { label: string; onPress(): void; disabled?: boolean }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: props.disabled === true }}
      disabled={props.disabled}
      onPress={props.onPress}
      style={[styles.button, props.disabled === true && styles.disabled]}
    >
      <Text style={styles.buttonText}>{props.label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    gap: theme.spacing.sm,
    padding: theme.spacing.md,
    borderRadius: theme.radius.card,
    borderWidth: 1,
    borderColor: theme.colors.hairline,
    backgroundColor: theme.colors.surface,
  },
  sectionTitle: { color: theme.colors.textMuted, ...theme.type.sectionLabel },
  pack: {
    gap: theme.spacing.xs,
    paddingTop: theme.spacing.sm,
    borderTopWidth: 1,
    borderTopColor: theme.colors.hairline,
  },
  row: { flexDirection: "row", alignItems: "center", gap: theme.spacing.sm, minHeight: 44 },
  name: { flex: 1, color: theme.colors.text, ...theme.type.rowTitle },
  meta: { color: theme.colors.textMuted, ...theme.type.meta },
  status: { color: theme.colors.textSecondary, ...theme.type.chip },
  error: { color: theme.colors.danger, ...theme.type.meta },
  picker: { gap: theme.spacing.sm },
  button: {
    minHeight: 44,
    borderRadius: theme.radius.control,
    borderWidth: 1,
    borderColor: theme.colors.border,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: theme.spacing.md,
  },
  buttonText: { color: theme.colors.textSecondary, ...theme.type.button },
  disabled: { opacity: 0.5 },
});
