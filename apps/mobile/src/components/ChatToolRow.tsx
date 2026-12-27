import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { ChatDiff } from "@/components/ChatDiff";
import { Icon } from "@/components/Icon";
import { toolState } from "@/lib/claude-status";
import type { IconName } from "@/lib/icon-paths";
import { t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { theme } from "@/lib/theme";
import type { ChatTool } from "@jarvis/wire";

const TOOL_ICONS: Readonly<Record<string, IconName>> = {
  Edit: "pencil",
  MultiEdit: "pencil",
  Write: "pencil",
  NotebookEdit: "pencil",
  Bash: "terminal",
  Read: "file",
  Glob: "search",
  Grep: "search",
  WebFetch: "external",
  WebSearch: "search",
};

/** One tool Claude ran: its name, what it touched, and how it stands. A tap
 *  opens the whole command and its output. A file change is a card with its
 *  lines showing. Names and paths are Claude's own. */
export function ChatToolRow(props: { tool: ChatTool }) {
  const { tool } = props;
  const language = useLanguage();
  // A command's own edits get a card of their own under its row.
  const edited = tool.changed !== undefined && tool.diff !== undefined;
  const change = tool.diff !== undefined && !edited;
  const [open, setOpen] = useState(change);
  const state = toolState(tool);
  const full = tool.command ?? tool.target;
  const expandable = full !== undefined || change || tool.result !== undefined;
  const failed = state === "failed";
  return (
    <View style={styles.stack}>
      <View style={styles.box}>
        <Pressable
          accessibilityRole={expandable ? "button" : undefined}
          accessibilityState={expandable ? { expanded: open } : undefined}
          disabled={!expandable}
          onPress={() => setOpen((value) => !value)}
          style={styles.row}
        >
          <Icon
            name={TOOL_ICONS[tool.name] ?? "file"}
            size={16}
            color={failed ? theme.colors.dangerText : theme.colors.textMuted}
          />
          <Text style={styles.name}>{tool.name}</Text>
          <Text style={styles.label} numberOfLines={1}>
            {tool.target ?? ""}
          </Text>
          {!edited && tool.added !== undefined && tool.added > 0 && (
            <Text style={styles.added}>+{tool.added}</Text>
          )}
          {!edited && tool.removed !== undefined && tool.removed > 0 && (
            <Text style={styles.removed}>−{tool.removed}</Text>
          )}
          {state !== undefined && (
            <Text style={[styles.state, failed && styles.removed]}>
              {t(language, `chat.tool.${state}`)}
            </Text>
          )}
          {expandable && (
            <Icon
              name={open ? "chevronUp" : "chevronDown"}
              size={14}
              color={theme.colors.textMuted}
            />
          )}
        </Pressable>
        {open && (
          <View style={styles.details}>
            {!change && full !== undefined && (
              <Text style={styles.command} selectable>
                {full}
              </Text>
            )}
            {change && tool.diff !== undefined && <ChatDiff lines={tool.diff} />}
            {change && tool.diffCut === true && (
              <Text style={styles.state}>{t(language, "chat.moreLines")}</Text>
            )}
            {!change && tool.result !== undefined && (
              <Text style={[styles.command, styles.output]} selectable>
                {tool.result}
              </Text>
            )}
          </View>
        )}
      </View>
      {edited && tool.diff !== undefined && (
        <View style={styles.box}>
          <View style={styles.row}>
            <Icon name="pencil" size={16} color={theme.colors.textMuted} />
            <Text style={styles.label} numberOfLines={1}>
              {t(language, "chat.updated", { file: tool.changed ?? "" })}
            </Text>
            <Text style={styles.added}>+{tool.added ?? 0}</Text>
            {(tool.removed ?? 0) > 0 && <Text style={styles.removed}>−{tool.removed}</Text>}
          </View>
          <View style={styles.details}>
            <ChatDiff lines={tool.diff} />
            {tool.diffCut === true && (
              <Text style={styles.state}>{t(language, "chat.moreLines")}</Text>
            )}
          </View>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  stack: { gap: 6 },
  box: {
    borderWidth: 1,
    borderColor: theme.colors.hairline,
    borderRadius: theme.radius.md,
    backgroundColor: theme.colors.surface,
  },
  row: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
  },
  details: { paddingHorizontal: 8, paddingBottom: 8, gap: 6 },
  command: {
    fontFamily: theme.font.mono,
    fontSize: 12,
    lineHeight: 17,
    color: theme.colors.transcriptText,
    writingDirection: "ltr",
  },
  output: {
    color: theme.colors.textMuted,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.hairline,
    paddingTop: 6,
  },
  name: { fontFamily: theme.font.bold, fontSize: 13, color: theme.colors.text },
  label: {
    flex: 1,
    minWidth: 0,
    fontFamily: theme.font.mono,
    fontSize: 12,
    color: theme.colors.textSecondary,
  },
  state: { fontFamily: theme.font.body, fontSize: 11, color: theme.colors.textMuted },
  added: { fontFamily: theme.font.monoSemibold, fontSize: 12, color: theme.colors.successText },
  removed: { fontFamily: theme.font.monoSemibold, fontSize: 12, color: theme.colors.dangerText },
});
