// A contact's profile (tap the name in the header): photo, name, @login, status and presence,
// and the three things you do from here — voice call, video call, Request to his agent.
import { Pressable, StyleSheet, Text, View } from "react-native";
import { type Language, t } from "@/lib/i18n";
import { theme } from "@/lib/theme";
import { Avatar } from "../Avatar";
import { Icon } from "../Icon";
import { afterSheet, Sheet } from "../Sheet";

export function ProfileSheet(props: {
  visible: boolean;
  language: Language;
  login: string;
  name?: string;
  presence: string;
  status?: string;
  canCall: boolean;
  onCall(kind: "audio" | "video"): void;
  onRequest(): void;
  onClose(): void;
}) {
  const { language } = props;
  const act = (run: () => void) => () => {
    props.onClose();
    afterSheet(run);
  };
  return (
    <Sheet visible={props.visible} onClose={props.onClose}>
      <View style={styles.head}>
        <Avatar
          login={props.login}
          {...(props.name === undefined ? {} : { name: props.name })}
          size={72}
          photo
          ring={theme.colors.raised}
        />
        <Text style={styles.name} numberOfLines={2} accessibilityRole="header">
          {props.name ?? `@${props.login}`}
        </Text>
        <Text style={styles.login}>@{props.login}</Text>
        {props.status !== undefined && <Text style={styles.status}>{props.status}</Text>}
        <Text style={styles.presence}>{props.presence}</Text>
      </View>
      <View style={styles.actions}>
        <Action
          icon="phone"
          label={t(language, "chat.voiceCall")}
          disabled={!props.canCall}
          onPress={act(() => props.onCall("audio"))}
        />
        <Action
          icon="video"
          label={t(language, "chat.videoCall")}
          disabled={!props.canCall}
          onPress={act(() => props.onCall("video"))}
        />
        <Action
          icon="robot"
          label={t(language, "chat.plus.request")}
          onPress={act(props.onRequest)}
        />
      </View>
    </Sheet>
  );
}

function Action(props: {
  icon: "phone" | "video" | "robot";
  label: string;
  disabled?: boolean;
  onPress(): void;
}) {
  return (
    <Pressable
      style={[styles.action, props.disabled === true && styles.off]}
      disabled={props.disabled === true}
      accessibilityRole="button"
      accessibilityState={{ disabled: props.disabled === true }}
      onPress={props.onPress}
    >
      <Icon name={props.icon} size={22} color={theme.colors.text} />
      <Text style={styles.actionText}>{props.label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  head: { alignItems: "center", gap: 4, paddingVertical: 8 },
  name: {
    color: theme.colors.text,
    fontFamily: theme.font.extrabold,
    fontSize: 19,
    marginTop: 8,
    textAlign: "center",
  },
  login: { color: theme.colors.textMuted, fontFamily: theme.font.body, fontSize: 13 },
  status: {
    color: theme.colors.textSecondary,
    fontFamily: theme.font.body,
    fontSize: 14,
    marginTop: 4,
    textAlign: "center",
  },
  presence: { color: theme.colors.textMuted, fontFamily: theme.font.body, fontSize: 12.5 },
  actions: { flexDirection: "row", gap: 10, marginTop: 12 },
  action: {
    flex: 1,
    minHeight: 72,
    borderRadius: 14,
    backgroundColor: theme.colors.surfaceAlt,
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  off: { opacity: 0.4 },
  actionText: { color: theme.colors.text, fontFamily: theme.font.semibold, fontSize: 12 },
});
