import { StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { theme } from "@/lib/theme";

export type SegmentTab = {
  key: string;
  label: string;
  /** A short count beside the label ("5", "3/7"); omitted when none. */
  badge?: string;
  /** Green for a count of new work (Changes), grey for progress (Plan). */
  badgeTone?: "success" | "muted";
  selected: boolean;
  onPress(): void;
};

/**
 * A row of equal segments, the selected one raised: the session screen's
 * Live / Changes / Plan / Transcript switch. A segment that opens another
 * screen is still a segment here — the row is how a session's views are
 * reached, whichever of them happen to be separate screens.
 */
export function SegmentTabs(props: {
  tabs: SegmentTab[];
  label: string;
  compact?: boolean;
  /** 48 dp targets (Material/HIG minimum) instead of the compact 36. */
  tall?: boolean;
  /** "inline" (wide header): intrinsic widths, the count in the label's own colour. */
  variant?: "grid" | "inline";
}) {
  const inline = props.variant === "inline";
  return (
    <View
      style={[styles.row, inline && styles.rowInline]}
      accessibilityRole="tablist"
      accessibilityLabel={props.label}
    >
      {props.tabs.map((tab) => (
        <TouchableOpacity
          key={tab.key}
          accessibilityRole="tab"
          accessibilityState={{ selected: tab.selected }}
          onPress={tab.onPress}
          style={[
            styles.tab,
            props.compact && styles.tabCompact,
            props.tall && styles.tabTall,
            inline && styles.tabInline,
            tab.selected && styles.tabOn,
          ]}
        >
          <Text style={[styles.label, tab.selected && styles.labelOn]} numberOfLines={1}>
            {tab.label}
            {tab.badge !== undefined && (
              <Text
                style={
                  inline
                    ? undefined
                    : [styles.badge, tab.badgeTone === "muted" && styles.badgeMuted]
                }
              >
                {" "}
                {tab.badge}
              </Text>
            )}
          </Text>
        </TouchableOpacity>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    gap: 4,
    padding: 4,
    borderRadius: theme.radius.control,
    backgroundColor: theme.colors.surface,
  },
  // Not `flex: 1`: on a device that would win over tabInline's "auto".
  tab: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 0,
    minHeight: 36,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 4,
    borderRadius: 9,
  },
  tabCompact: { minHeight: 34 },
  tabTall: { minHeight: 48 },
  rowInline: { alignSelf: "flex-start", backgroundColor: theme.colors.surface },
  tabInline: {
    flexGrow: 0,
    flexShrink: 0,
    flexBasis: "auto",
    minHeight: 34,
    paddingHorizontal: 14,
  },
  tabOn: { backgroundColor: theme.colors.selected },
  label: { color: theme.colors.textMuted, fontFamily: theme.font.semibold, fontSize: 13 },
  labelOn: { color: theme.colors.text, fontFamily: theme.font.bold },
  badge: { color: theme.colors.success, fontFamily: theme.font.semibold, fontSize: 11 },
  badgeMuted: { color: theme.colors.textMuted },
});
