// The API client's network settings, editable on This phone.
import { useEffect, useState } from "react";
import { Text, TextInput, View } from "react-native";
import { Button, Chip, trackerStyles as styles } from "@/components/tracker/parts";
import { t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { useRpcClient } from "@/lib/rpc-context";
import { sendNow } from "@/lib/tracker-client";

export type ApiNetworkSettings = {
  proxyUrl: string;
  verifyCertificate: boolean;
  timeoutMs: number;
};

export function PhoneApiSettings(props: {
  project: string;
  settings: ApiNetworkSettings;
  onSaved(): void;
}) {
  const language = useLanguage();
  const client = useRpcClient();
  const [draft, setDraft] = useState(props.settings);
  const [note, setNote] = useState<string | undefined>(undefined);
  useEffect(() => setDraft(props.settings), [props.settings]);
  const save = async () => {
    const reply = await sendNow(client, "api:saveSettings", [props.project, draft]);
    const ok = reply.ok && (reply.value as { ok?: unknown } | null)?.ok !== false;
    setNote(t(language, ok ? "tracker.setup.saved" : (reply.key ?? "people.manage.failed")));
    if (ok) props.onSaved();
  };
  return (
    <View style={{ gap: 8 }}>
      <Text style={styles.meta}>{t(language, "api.phone.proxy")}</Text>
      <TextInput
        value={draft.proxyUrl}
        onChangeText={(proxyUrl) => setDraft({ ...draft, proxyUrl })}
        accessibilityLabel={t(language, "api.phone.proxy")}
        autoCapitalize="none"
        autoCorrect={false}
        style={[styles.input, { writingDirection: "ltr" }]}
      />
      <Text style={styles.meta}>{t(language, "api.phone.timeout")}</Text>
      <TextInput
        value={String(draft.timeoutMs)}
        onChangeText={(value) =>
          setDraft({ ...draft, timeoutMs: Number(value.replace(/\D/g, "")) })
        }
        accessibilityLabel={t(language, "api.phone.timeout")}
        keyboardType="number-pad"
        style={[styles.input, { writingDirection: "ltr" }]}
      />
      <View style={styles.wrap}>
        <Chip
          label={t(language, "api.phone.verify")}
          on={draft.verifyCertificate}
          onPress={() => setDraft({ ...draft, verifyCertificate: !draft.verifyCertificate })}
        />
      </View>
      <Button
        tone="primary"
        label={t(language, "todos.manage.save")}
        disabled={draft.timeoutMs < 1}
        onPress={() => void save()}
      />
      {note !== undefined && <Text style={styles.meta}>{note}</Text>}
    </View>
  );
}
