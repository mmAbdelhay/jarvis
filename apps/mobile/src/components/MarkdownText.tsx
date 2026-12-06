// Light markdown for read-only text (session transcripts): bold, inline code, https links,
// bullet and numbered lists, headings, rules and fenced code, instead of raw `**` and `---`.
// Everything is shown as written otherwise; links open only over https (chat-text.ts).
import { Linking, StyleSheet, Text, View } from "react-native";
import { type ChatBlock, type ChatInline, parseChatText } from "@/lib/chat-text";
import { withLrmPrefixes } from "@/lib/history-screen";
import type { Language } from "@/lib/i18n";
import { theme } from "@/lib/theme";

export function MarkdownText(props: { text: string; language: Language }) {
  const blocks = parseChatText(props.text);
  return (
    <View style={styles.root}>
      {blocks.map((block, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: blocks are positional within one entry.
        <Block key={index} block={block} language={props.language} />
      ))}
    </View>
  );
}

const lrm = (text: string, language: Language) => withLrmPrefixes(text, language);

function Block(props: { block: ChatBlock; language: Language }) {
  const { block, language } = props;
  switch (block.kind) {
    case "rule":
      return <View style={styles.rule} accessibilityRole="none" />;
    case "codeBlock":
      return (
        <Text selectable style={styles.codeBlock}>
          {block.text}
        </Text>
      );
    case "heading":
      return (
        <Text selectable accessibilityRole="header" style={styles.heading}>
          <Inlines inlines={block.inlines} language={language} />
        </Text>
      );
    case "list":
      return (
        <View style={styles.list}>
          {block.items.map((item, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: list items are positional.
            <View key={index} style={styles.listItem}>
              <Text style={styles.marker}>{item.marker}</Text>
              <Text selectable style={styles.para}>
                <Inlines inlines={item.inlines} language={language} />
              </Text>
            </View>
          ))}
        </View>
      );
    case "para":
      return (
        <Text selectable style={styles.para}>
          <Inlines inlines={block.inlines} language={language} />
        </Text>
      );
  }
}

function Inlines(props: { inlines: ChatInline[]; language: Language }) {
  return (
    <>
      {props.inlines.map((inline, index) => {
        const key = String(index);
        switch (inline.kind) {
          case "text":
            return <Text key={key}>{lrm(inline.text, props.language)}</Text>;
          case "bold":
            return (
              <Text key={key} style={styles.bold}>
                {inline.text}
              </Text>
            );
          case "code":
            return (
              <Text key={key} style={styles.code}>
                {inline.text}
              </Text>
            );
          case "link":
            return (
              <Text
                key={key}
                accessibilityRole="link"
                style={styles.link}
                onPress={() => void Linking.openURL(inline.url)}
              >
                {inline.text}
              </Text>
            );
          default:
            return null;
        }
      })}
    </>
  );
}

const styles = StyleSheet.create({
  root: { gap: 8 },
  para: { color: theme.colors.text, fontFamily: theme.font.body, fontSize: 15, lineHeight: 22 },
  bold: { fontFamily: theme.font.bold },
  heading: { color: theme.colors.text, fontFamily: theme.font.bold, fontSize: 16, marginTop: 4 },
  rule: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: theme.colors.border,
    marginVertical: 6,
  },
  code: {
    fontFamily: theme.font.mono,
    fontSize: 13,
    color: theme.colors.textSecondary,
    backgroundColor: theme.colors.surfaceAlt,
  },
  codeBlock: {
    fontFamily: theme.font.mono,
    fontSize: 13,
    lineHeight: 19,
    color: theme.colors.transcriptText,
    backgroundColor: theme.colors.terminalGround,
    borderWidth: 1,
    borderColor: theme.colors.hairline,
    borderRadius: theme.radius.sm,
    paddingHorizontal: 10,
    paddingVertical: 8,
    writingDirection: "ltr",
  },
  link: { color: theme.colors.link, textDecorationLine: "underline" },
  list: { gap: 4 },
  listItem: { flexDirection: "row", gap: 8 },
  marker: {
    minWidth: 18,
    fontFamily: theme.font.semibold,
    fontSize: 15,
    lineHeight: 22,
    color: theme.colors.textMuted,
  },
});
