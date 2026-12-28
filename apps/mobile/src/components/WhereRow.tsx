// Under a chat's or a terminal's header: the machine it runs on, and the way to take it to the
// other one. Nothing where there is only one machine.
import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { MachineTag } from "@/components/MachineTag";
import { MoveSheet } from "@/components/copies/MoveSheet";
import { t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { theme } from "@/lib/theme";
import { mayMove } from "@/lib/where";
import { useWhere } from "@/lib/where-context";

export function WhereRow(props: { project: string | null | undefined }) {
  const { project } = props;
  const where = useWhere();
  const language = useLanguage();
  const [moving, setMoving] = useState(false);
  if (where === undefined) return null;
  const { laptop } = where.view;
  const may =
    typeof project === "string" &&
    laptop !== undefined &&
    mayMove(where.view, project, where.there);
  return (
    <View style={styles.row}>
      {/* The tag aligns itself to the start; the box keeps it in the middle of the row. */}
      <View>
        <MachineTag side={where.here} />
      </View>
      {may && (
        <Pressable accessibilityRole="button" onPress={() => setMoving(true)} style={styles.move}>
          <Text style={styles.moveText}>
            {t(language, where.there === "phone" ? "move.toPhone" : "move.toLaptop")}
          </Text>
        </Pressable>
      )}
      {may && moving && (
        <MoveSheet
          transfers={where.transfers}
          laptop={laptop as Parameters<typeof MoveSheet>[0]["laptop"]}
          projects={[project]}
          to={where.there}
          onClose={() => setMoving(false)}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    minHeight: 44,
    paddingHorizontal: 16,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.hairline,
    backgroundColor: theme.colors.ground,
  },
  move: { minHeight: 44, justifyContent: "center" },
  moveText: { color: theme.colors.accentText, fontFamily: theme.font.semibold, fontSize: 13 },
});
