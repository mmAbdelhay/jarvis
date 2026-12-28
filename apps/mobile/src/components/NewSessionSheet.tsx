import { useEffect, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { Sheet } from "@/components/Sheet";
import { Icon } from "@/components/Icon";
import { IconButton } from "@/components/IconButton";
import { SIDE_COLOR, SIDE_ICON } from "@/components/MachineTag";
import type { ProjectSummary } from "@/lib/dashboard-store";
import { type Language, t } from "@/lib/i18n";
import { theme } from "@/lib/theme";
import type { Side } from "@/lib/transfer";
import type { WhereHere } from "@/lib/where-context";

/**
 * The "New" sheet: pick a project to open a terminal in, or ask Jarvis.
 * `projects` is undefined while loading and null when the list failed.
 */
export function NewSessionSheet(props: {
  language: Language;
  visible: boolean;
  projects: ProjectSummary[] | null | undefined;
  busy: boolean;
  error: string | undefined;
  onPick(project: string, side?: Side): void;
  onAskJarvis(): void;
  onClose(): void;
  /** Two machines: the project is picked first, then where it runs. */
  where?: WhereHere | undefined;
  /** "terminal": titled "New terminal", with no Ask-Jarvis row. */
  mode?: "session" | "terminal";
}) {
  const terminal = props.mode === "terminal";
  const { language, where } = props;
  const [picked, setPicked] = useState<string | undefined>(undefined);
  const [wanted, setWanted] = useState<Side | undefined>(undefined);
  const { visible } = props;
  useEffect(() => {
    if (!visible) return;
    setPicked(undefined);
    setWanted(undefined);
  }, [visible]);
  const names = props.projects?.map((project) => project.name) ?? [];
  const elsewhere = where?.old === false ? (where.other?.projects ?? []) : [];
  const listed =
    where === undefined || props.projects == null
      ? names
      : [...names, ...elsewhere.filter((name) => !names.includes(name))];
  const project = picked ?? listed[0];
  const runs = (side: Side) =>
    project !== undefined && (side === where?.here ? names : elsewhere).includes(project);
  // Where the work on it is, unless it was said otherwise or cannot be.
  const usual = project === undefined ? undefined : where?.sidesOf(project)[0];
  const side = [wanted, usual, where?.here, where?.there].find(
    (candidate): candidate is Side => candidate !== undefined && runs(candidate),
  );
  return (
    <Sheet visible={props.visible} onClose={props.onClose}>
      <View style={styles.header}>
        <View style={styles.titles}>
          <Text style={styles.title}>
            {t(language, terminal ? "home.newTerminal" : "sessions.newTitle")}
          </Text>
          <Text style={styles.hint}>{t(language, "sessions.newHint")}</Text>
        </View>
        <IconButton
          icon="close"
          size={40}
          label={t(language, "common.cancel")}
          onPress={props.onClose}
        />
      </View>
      <ScrollView contentContainerStyle={styles.list}>
        {props.projects === undefined && (
          <Text style={styles.note}>{t(language, "files.loading")}</Text>
        )}
        {props.projects === null && (
          <Text style={styles.note}>{t(language, "common.loadFailed")}</Text>
        )}
        {props.projects?.length === 0 && (
          <Text style={styles.note}>{t(language, "sessions.newNoProjects")}</Text>
        )}
        {listed.map((name) => (
          <Pressable
            key={name}
            accessibilityRole={where === undefined ? "button" : "radio"}
            {...(where === undefined ? {} : { accessibilityState: { checked: name === project } })}
            disabled={props.busy}
            onPress={() => (where === undefined ? props.onPick(name) : setPicked(name))}
            style={[styles.row, styles.pick, props.busy && styles.dim]}
          >
            <Text style={[styles.name, styles.fill]} numberOfLines={1}>
              {name}
            </Text>
            {where !== undefined && name === project && (
              <Icon name="check" size={16} color={theme.colors.accent} />
            )}
          </Pressable>
        ))}
        {where !== undefined && side !== undefined && project !== undefined && (
          <>
            <Text style={styles.runsOn}>{t(language, "where.runsOn")}</Text>
            <View style={styles.sides} accessibilityRole="radiogroup">
              {(["laptop", "phone"] as const).map((option) => (
                <Pressable
                  key={option}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: option === side, disabled: !runs(option) }}
                  disabled={props.busy || !runs(option)}
                  onPress={() => setWanted(option)}
                  style={[
                    styles.side,
                    option === side && styles.sideOn,
                    !runs(option) && styles.dim,
                  ]}
                >
                  <Icon name={SIDE_ICON[option]} size={16} color={SIDE_COLOR[option]} />
                  <Text style={styles.name}>
                    {t(language, option === "phone" ? "thisPhone.title" : "where.laptop")}
                  </Text>
                </Pressable>
              ))}
            </View>
            <Text style={styles.hint}>
              {t(language, side === "phone" ? "where.runsOnPhone" : "where.runsOnLaptop")}
            </Text>
            <Pressable
              accessibilityRole="button"
              disabled={props.busy}
              onPress={() => props.onPick(project, side)}
              style={[styles.start, props.busy && styles.dim]}
            >
              <Text style={styles.startText}>
                {t(language, terminal ? "where.startTerminal" : "where.start")}
              </Text>
            </Pressable>
          </>
        )}
        {!terminal && (
          <Pressable
            accessibilityRole="button"
            disabled={props.busy}
            onPress={props.onAskJarvis}
            style={[styles.row, styles.ask, props.busy && styles.dim]}
          >
            <Text style={styles.askText}>{t(language, "sessions.newAskJarvis")}</Text>
          </Pressable>
        )}
        {props.error !== undefined && (
          <Text selectable style={styles.error}>
            {props.error}
          </Text>
        )}
      </ScrollView>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 16,
    paddingTop: 10,
  },
  titles: { flex: 1, minWidth: 0 },
  title: { ...theme.type.headerTitle, color: theme.colors.text },
  hint: { ...theme.type.meta, color: theme.colors.textMuted },
  list: { padding: 16, gap: 8 },
  note: { ...theme.type.body, color: theme.colors.textMuted },
  row: {
    minHeight: 48,
    justifyContent: "center",
    paddingHorizontal: 14,
    borderRadius: theme.radius.card,
    borderWidth: 1,
    borderColor: theme.colors.hairline,
    backgroundColor: theme.colors.surface,
  },
  name: { ...theme.type.rowTitle, color: theme.colors.text },
  pick: { flexDirection: "row", alignItems: "center", justifyContent: "flex-start", gap: 8 },
  fill: { flex: 1 },
  runsOn: { ...theme.type.meta, color: theme.colors.textSecondary, marginTop: 4 },
  sides: {
    flexDirection: "row",
    gap: 4,
    padding: 3,
    borderRadius: theme.radius.control,
    backgroundColor: theme.colors.surfaceAlt,
  },
  side: {
    flex: 1,
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    borderRadius: 9,
  },
  sideOn: { backgroundColor: theme.colors.selected },
  start: {
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: theme.radius.control,
    backgroundColor: theme.colors.accent,
  },
  startText: { ...theme.type.button, color: theme.colors.primaryText },
  ask: { borderColor: theme.colors.accentBorder, backgroundColor: theme.colors.accentSoft },
  askText: { ...theme.type.button, color: theme.colors.accentText },
  dim: { opacity: 0.5 },
  error: { ...theme.type.meta, color: theme.colors.danger },
});
