// The conversation header (design screens 1 and 1b): back, photo with the presence dot (only
// there), the name on one line (ellipsis), one status line — the custom status text, or
// "typing…" in the accent colour — then Call, Video and ⋯ (40dp looks, 48dp touch targets).
// Tapping the name or photo opens the profile.
import { useRef } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { HeaderStatus } from "@/lib/chat-model";
import { type Language, t } from "@/lib/i18n";
import { theme } from "@/lib/theme";
import { Avatar } from "../Avatar";
import { Icon } from "../Icon";

export function ChatHeader(props: {
  language: Language;
  title: string;
  status: HeaderStatus;
  /** A 1:1: the contact's login, photo and presence; undefined in a group. */
  peer?: string;
  peerName?: string;
  online?: boolean;
  canCall: boolean;
  muted: boolean;
  onBack(): void;
  onProfile(): void;
  onCall(kind: "audio" | "video"): void;
  onMore(anchor: Anchor): void;
}) {
  const { language } = props;
  return (
    <View style={styles.root}>
      <Pressable
        style={styles.back}
        onPress={props.onBack}
        accessibilityRole="button"
        accessibilityLabel={t(language, "chat.back")}
      >
        <Icon name="back" size={22} color={theme.colors.text} />
      </Pressable>
      <Pressable
        style={styles.who}
        onPress={props.onProfile}
        accessibilityRole="button"
        accessibilityLabel={t(language, "chat.profile.open", { name: props.title })}
      >
        {props.peer !== undefined && (
          <Avatar
            login={props.peer}
            {...(props.peerName === undefined ? {} : { name: props.peerName })}
            size={34}
            {...(props.online === undefined ? {} : { online: props.online })}
            ring={theme.colors.ground}
            photo
          />
        )}
        <View style={styles.text}>
          <View style={styles.nameRow}>
            <Text style={styles.name} numberOfLines={1} maxFontSizeMultiplier={1.3}>
              {props.title}
            </Text>
            {props.muted && <Icon name="bellOff" size={14} color={theme.colors.textMuted} />}
          </View>
          <Text
            style={[styles.sub, props.status.kind === "typing" && styles.typing]}
            numberOfLines={1}
            maxFontSizeMultiplier={1.3}
            accessibilityLiveRegion={props.status.kind === "typing" ? "polite" : "none"}
          >
            {props.status.text}
          </Text>
        </View>
      </Pressable>
      {props.peer !== undefined && (
        <>
          <HeaderButton
            icon="phone"
            label={t(language, "chat.voiceCall")}
            hint={
              props.canCall ? undefined : t(language, "chat.callNeedsAccept", { name: props.title })
            }
            onPress={() => props.onCall("audio")}
          />
          <HeaderButton
            icon="video"
            label={t(language, "chat.videoCall")}
            hint={
              props.canCall ? undefined : t(language, "chat.callNeedsAccept", { name: props.title })
            }
            onPress={() => props.onCall("video")}
          />
        </>
      )}
      <HeaderButton
        icon="more"
        label={t(language, "chat.more")}
        onPress={() => undefined}
        onAnchor={props.onMore}
      />
    </View>
  );
}

export type Anchor = { x: number; y: number; width: number; height: number };

function HeaderButton(props: {
  /** Called with the button's window rectangle instead of onPress: a popover anchors to it. */
  onAnchor?: (a: Anchor) => void;
  icon: "phone" | "video" | "more";
  label: string;
  hint?: string;
  onPress(): void;
}) {
  const ref = useRef<View>(null);
  return (
    <Pressable
      ref={ref}
      style={({ pressed }) => [styles.btnHit, pressed && styles.pressed]}
      disabled={props.hint !== undefined}
      onPress={() => {
        if (props.onAnchor === undefined) props.onPress();
        else
          ref.current?.measureInWindow((x, y, width, height) =>
            props.onAnchor?.({ x, y, width, height }),
          );
      }}
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityState={{ disabled: props.hint !== undefined }}
      {...(props.hint === undefined ? {} : { accessibilityHint: props.hint })}
    >
      <View style={[styles.btn, props.hint !== undefined && styles.disabled]}>
        <Icon
          name={props.icon}
          size={props.icon === "phone" ? 19 : 21}
          color={theme.colors.textSecondary}
        />
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: {
    flexDirection: "row",
    alignItems: "center",
    paddingStart: 2,
    paddingEnd: 4,
    paddingVertical: 4,
    minHeight: 56,
    backgroundColor: theme.colors.ground,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.hairline,
  },
  back: { width: 48, height: 48, alignItems: "center", justifyContent: "center" },
  who: { flex: 1, minWidth: 0, minHeight: 48, flexDirection: "row", alignItems: "center", gap: 10 },
  text: { flex: 1, minWidth: 0 },
  nameRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  name: {
    flexShrink: 1,
    color: theme.colors.text,
    fontFamily: theme.font.bold,
    fontSize: 15,
    lineHeight: 20,
  },
  sub: { color: theme.colors.textMuted, fontFamily: theme.font.body, fontSize: 12, lineHeight: 16 },
  typing: { color: theme.colors.accentText },
  btnHit: { width: 48, height: 48, alignItems: "center", justifyContent: "center" },
  btn: { width: 40, height: 40, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  pressed: { backgroundColor: theme.colors.selected, borderRadius: 14 },
  disabled: { opacity: 0.4 },
});
