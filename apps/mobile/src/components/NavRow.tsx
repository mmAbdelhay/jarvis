// A labeled navigation row: an icon in a tinted tile, a title and a one-line description, and a
// chevron that points the way the language reads. A 48 dp+ target, one accessible element.
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Icon } from "@/components/Icon";
import type { IconName } from "@/lib/icon-paths";
import { theme } from "@/lib/theme";

export function NavRow(props: {
  icon: IconName;
  title: string;
  description: string;
  onPress(): void;
  /** A count shown at the end (the Inbox). */
  badge?: string;
}) {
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
      {props.badge !== undefined && (
        <Text style={styles.badge} maxFontSizeMultiplier={1.3}>
          {props.badge}
        </Text>
      )}
      <Icon name="chevronEnd" size={20} color={theme.colors.textDim} />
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
    minHeight: 22,
    borderRadius: 11,
    overflow: "hidden",
    textAlign: "center",
    paddingVertical: 2,
    paddingHorizontal: 6,
    backgroundColor: theme.colors.warning,
    color: theme.colors.ground,
    fontFamily: theme.font.bold,
    fontSize: 12,
  },
});
