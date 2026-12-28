// Which machine something is on: the laptop is blue, this phone is amber, everywhere.
import { StyleSheet, Text, View } from "react-native";
import { Icon } from "@/components/Icon";
import { t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { theme } from "@/lib/theme";
import type { Side } from "@/lib/transfer";

export const SIDE_ICON = { laptop: "laptop", phone: "smartphone" } as const;
export const SIDE_COLOR: Record<Side, string> = {
  laptop: theme.colors.accentText,
  phone: theme.colors.phoneText,
};
const GROUND: Record<Side, string> = {
  laptop: theme.colors.accentSoft,
  phone: theme.colors.phoneSoft,
};

/** `plain`: the icon and the word with no ground, for a row's own line. */
export function MachineTag(props: { side: Side; name?: string; plain?: boolean }) {
  const { side, plain } = props;
  const language = useLanguage();
  const name = props.name ?? t(language, side === "phone" ? "thisPhone.title" : "where.laptop");
  return (
    <View
      accessible
      accessibilityLabel={name}
      style={[styles.tag, plain === true ? styles.plain : { backgroundColor: GROUND[side] }]}
    >
      <Icon name={SIDE_ICON[side]} size={plain === true ? 12 : 14} color={SIDE_COLOR[side]} />
      <Text style={[styles.text, { color: SIDE_COLOR[side] }]} numberOfLines={1}>
        {name}
      </Text>
    </View>
  );
}

/** From one machine to the other. */
export function MoveArrow(props: { from: Side; laptop?: string }) {
  const { from, laptop } = props;
  const to: Side = from === "laptop" ? "phone" : "laptop";
  const name = (side: Side) =>
    side === "laptop" && laptop !== undefined ? { name: laptop } : undefined;
  return (
    <View style={styles.arrow}>
      <MachineTag side={from} {...name(from)} />
      <Icon name="arrowRight" size={14} color={theme.colors.textMuted} />
      <MachineTag side={to} {...name(to)} />
    </View>
  );
}

/** Icons alone, for a chip or a card: the words are in its label. */
export function MachineIcons(props: { sides: readonly Side[]; color?: string }) {
  return (
    <View style={styles.icons} accessibilityElementsHidden importantForAccessibility="no">
      {props.sides.map((side) => (
        <Icon key={side} name={SIDE_ICON[side]} size={14} color={props.color ?? SIDE_COLOR[side]} />
      ))}
    </View>
  );
}

/** "ON THE LAPTOP", over what is there. */
export function MachineHeading(props: { side: Side; text: string; note?: string | undefined }) {
  return (
    <View style={styles.heading}>
      <Icon name={SIDE_ICON[props.side]} size={14} color={SIDE_COLOR[props.side]} />
      <Text
        accessibilityRole="header"
        style={[styles.headingText, { color: SIDE_COLOR[props.side] }]}
      >
        {props.text}
      </Text>
      {props.note !== undefined && <Text style={styles.note}>{props.note}</Text>}
    </View>
  );
}

const styles = StyleSheet.create({
  tag: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    flexShrink: 1,
    gap: 6,
    minHeight: 28,
    paddingHorizontal: 10,
    borderRadius: theme.radius.full,
  },
  plain: { minHeight: 0, paddingHorizontal: 0, gap: 4, flexShrink: 0 },
  text: { fontFamily: theme.font.semibold, fontSize: 12, flexShrink: 1 },
  arrow: { flexDirection: "row", alignItems: "center", gap: 8 },
  icons: { flexDirection: "row", gap: 6 },
  heading: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 6 },
  headingText: { ...theme.type.sectionLabel, flexShrink: 1 },
  note: { ...theme.type.meta, color: theme.colors.textDim, marginStart: "auto" },
});
