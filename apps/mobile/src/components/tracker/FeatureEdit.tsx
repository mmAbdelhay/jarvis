// Rename or archive a feature.
import { useState } from "react";
import { TextInput, View } from "react-native";
import { Button, trackerStyles as styles } from "@/components/tracker/parts";
import { dialogs } from "@/lib/dialog";
import { t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";

export function FeatureEdit(props: {
  featureId: string;
  title: string;
  busy: boolean;
  /** Whether it was saved. */
  onRename(title: string): Promise<boolean>;
  onArchive(): void;
}) {
  const language = useLanguage();
  const [draft, setDraft] = useState<string | undefined>(undefined);
  if (draft === undefined) {
    return (
      <View style={styles.row}>
        <Button grow label={t(language, "tracker.rename")} onPress={() => setDraft(props.title)} />
        <Button
          grow
          tone="danger"
          label={t(language, "tracker.archive")}
          disabled={props.busy}
          onPress={() =>
            dialogs.confirm({
              title: t(language, "tracker.archive"),
              message: `${props.featureId} ${props.title}`,
              cancelText: t(language, "tracker.cancel"),
              confirmText: t(language, "tracker.archive"),
              destructive: true,
              onConfirm: props.onArchive,
            })
          }
        />
      </View>
    );
  }
  return (
    <View style={{ gap: 8 }}>
      <TextInput
        value={draft}
        onChangeText={setDraft}
        accessibilityLabel={t(language, "tracker.titleField")}
        style={styles.input}
      />
      <View style={styles.row}>
        <Button
          grow
          tone="primary"
          label={t(language, "todos.manage.save")}
          disabled={props.busy || draft.trim() === ""}
          onPress={() =>
            // What was typed stays until it is saved.
            void props.onRename(draft.trim()).then((saved) => {
              if (saved) setDraft(undefined);
            })
          }
        />
        <Button grow label={t(language, "tracker.cancel")} onPress={() => setDraft(undefined)} />
      </View>
    </View>
  );
}
