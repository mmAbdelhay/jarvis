// A labeled navigation row: an icon in a tinted tile, a title and a one-line description, and a
// chevron that points the way the language reads. A 48 dp+ target, one accessible element.
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Icon } from "@/components/Icon";
import type { IconName } from "@/lib/icon-paths";
import { isRtl } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { theme } from "@/lib/theme";

export function NavRow(props: {
  icon: IconName;
  title: string;
  description: string;
  onPress(): void;
  /** A count shown at the end (the Inbox). */
  badge?: string;
}) {
  const rtl = isRtl(useLanguage());
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${props.title}. ${props.description}`}
      onPress={props.onPress}
      style={({ pressed }) => [styles.row, pressed && styles.pressed]}
    >
      <View style={styles.tile}>
        <Icon name={props.icon} size={22} color={theme.colors.accentText} />
      </View>
      <View style={styles.text}>
        <Text style={styles.title}>{props.title}</Text>
        <Text style={styles.description}>{props.description}</Text>
      </View>
      {props.badge !== undefined && <Text style={styles.badge}>{props.badge}</Text>}
      <Text style={styles.chevron} importantForAccessibility="no">
        {rtl ? "‹" : "›"}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: 72,
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    padding: 14,
    borderRadius: 16,
    backgroundColor: theme.colors.surface,
    borderWidth: 1,
    borderColor: theme.colors.hairline,
  },
  pressed: { backgroundColor: theme.colors.surfaceAlt },
  tile: {
    width: 44,
    height: 44,
    borderRadius: 12,
    backgroundColor: theme.colors.accentSoft,
    alignItems: "center",
    justifyContent: "center",
  },
  text: { flex: 1, minWidth: 0, gap: 2 },
  title: { color: theme.colors.text, fontFamily: theme.font.bold, fontSize: 15 },
  description: { color: theme.colors.textMuted, fontFamily: theme.font.body, fontSize: 13 },
  badge: {
    minWidth: 22,
    height: 22,
    borderRadius: 11,
    overflow: "hidden",
    textAlign: "center",
    lineHeight: 22,
    paddingHorizontal: 6,
    backgroundColor: theme.colors.warning,
    color: theme.colors.ground,
    fontFamily: theme.font.bold,
    fontSize: 12,
  },
  chevron: { color: theme.colors.textDim, fontSize: 26 },
});
