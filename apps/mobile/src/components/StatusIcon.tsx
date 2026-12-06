// A status dot with its glyph (design/collab/beta2/statuses.html): an 18 dp circle in lists, 14
// to 16 dp on an avatar, ringed in the background colour. Appear offline is an empty ring with
// a cross (the grey ring keeps 5:1 against the ground, a filled grey dot did not).
import { StyleSheet, View } from "react-native";
import { Icon } from "@/components/Icon";
import { statusGlyph, type ShownStatus, statusTone, type StatusTone } from "@/lib/status-model";
import { theme } from "@/lib/theme";

export const toneColor = (tone: StatusTone): string =>
  tone === "good"
    ? theme.colors.success
    : tone === "warn"
      ? theme.colors.warning
      : tone === "bad"
        ? theme.colors.danger
        : tone === "call"
          ? theme.colors.accent
          : tone === "ooo"
            ? theme.colors.ooo
            : theme.colors.textDim;

export function StatusIcon(props: {
  status: ShownStatus;
  size?: number;
  /** The ring: the colour behind the dot. */
  ring?: string;
}) {
  const size = props.size ?? 18;
  const tone = statusTone(props.status);
  const glyph = statusGlyph(props.status);
  const color = toneColor(tone);
  const offline = props.status === "offline";
  const ring = props.ring ?? theme.colors.ground;
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[
        styles.dot,
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          borderColor: offline ? color : ring,
          borderWidth: offline ? 2 : Math.max(2, Math.round(size / 7)),
          backgroundColor: offline ? ring : color,
        },
      ]}
    >
      {glyph !== undefined && (
        <Icon
          name={glyph}
          size={Math.round(size * 0.6)}
          strokeWidth={3}
          color={offline ? color : theme.colors.ground}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({ dot: { alignItems: "center", justifyContent: "center" } });
