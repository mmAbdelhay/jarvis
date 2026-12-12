// A message's markup (bold, italic, underline, strike, code, lists, quotes, links, @mentions)
// as React Native text. The parser is the laptop's (chat-markup.ts); only links it checked
// (http/https, no credentials) are tappable, and a mention of me is highlighted.
import { Linking, StyleSheet, Text, View } from "react-native";
import { type Block, type Inline, parseMarkup } from "@/lib/chat-markup";
import { scaledFont } from "@/lib/chat-text-size";
import { useChatTextScale } from "@/lib/use-chat-text-scale";
import { t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { theme } from "@/lib/theme";

function Inlines(props: {
  nodes: readonly Inline[];
  self?: string;
  onMention?(login: string): void;
}) {
  const language = useLanguage();
  return (
    <>
      {props.nodes.map((n, i) => {
        const key = `${n.t}${i}`;
        switch (n.t) {
          case "text":
            return n.v;
          case "b":
            return (
              <Text key={key} style={styles.bold}>
                <Inlines nodes={n.c} {...(props.self === undefined ? {} : { self: props.self })} />
              </Text>
            );
          case "i":
            return (
              <Text key={key} style={styles.italic}>
                <Inlines nodes={n.c} {...(props.self === undefined ? {} : { self: props.self })} />
              </Text>
            );
          case "u":
            return (
              <Text key={key} style={styles.underline}>
                <Inlines nodes={n.c} {...(props.self === undefined ? {} : { self: props.self })} />
              </Text>
            );
          case "s":
            return (
              <Text key={key} style={styles.strike}>
                <Inlines nodes={n.c} {...(props.self === undefined ? {} : { self: props.self })} />
              </Text>
            );
          case "code":
            return (
              <Text key={key} style={styles.code}>
                {n.v}
              </Text>
            );
          case "link":
            return (
              <Text
                key={key}
                style={styles.link}
                accessibilityRole="link"
                accessibilityHint={t(language, "chat.openLink")}
                onPress={() => void Linking.openURL(n.href).catch(() => undefined)}
              >
                <Inlines nodes={n.c} {...(props.self === undefined ? {} : { self: props.self })} />
              </Text>
            );
          case "mention":
            return (
              <Text
                key={key}
                style={[
                  styles.mention,
                  props.self !== undefined &&
                    n.login.toLowerCase() === props.self.toLowerCase() &&
                    styles.mentionSelf,
                ]}
              >
                @{n.login}
              </Text>
            );
          default:
            return null;
        }
      })}
    </>
  );
}

function BlockView(props: { block: Block; self?: string; scale: number }) {
  const { block } = props;
  const text = scaledFont({ fontSize: 14.5, lineHeight: 21 }, props.scale);
  const mono = scaledFont({ fontSize: 12.5, lineHeight: 18 }, props.scale);
  const self = props.self === undefined ? {} : { self: props.self };
  switch (block.t) {
    case "p":
      return (
        <Text selectable style={[styles.text, text]}>
          {block.lines.map((line, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: lines are positional and static.
            <Text key={i}>
              <Inlines nodes={line} {...self} />
              {i < block.lines.length - 1 ? "\n" : ""}
            </Text>
          ))}
        </Text>
      );
    case "pre":
      return (
        <View style={styles.pre}>
          <Text selectable style={[styles.preText, mono]}>
            {block.v}
          </Text>
        </View>
      );
    case "quote":
      return (
        <View style={styles.quote}>
          <Text selectable style={[styles.text, text, styles.quoteText]}>
            {block.lines.map((line, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: lines are positional and static.
              <Text key={i}>
                <Inlines nodes={line} {...self} />
                {i < block.lines.length - 1 ? "\n" : ""}
              </Text>
            ))}
          </Text>
        </View>
      );
    case "ul":
    case "ol":
      return (
        <View style={styles.list}>
          {block.items.map((item, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: items are positional and static.
            <View key={i} style={styles.item}>
              <Text style={[styles.marker, text]}>
                {block.t === "ul" ? "•" : `${block.start + i}.`}
              </Text>
              <Text selectable style={[styles.text, text, styles.itemText]}>
                <Inlines nodes={item} {...self} />
              </Text>
            </View>
          ))}
        </View>
      );
  }
}

export function MarkupText(props: { text: string; self?: string }) {
  const scale = useChatTextScale();
  const blocks = parseMarkup(props.text.trim());
  const self = props.self === undefined ? {} : { self: props.self };
  return (
    <View style={styles.root}>
      {blocks.map((b, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: blocks are positional and static.
        <BlockView key={i} block={b} scale={scale} {...self} />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { gap: 4 },
  text: { color: theme.colors.text, fontFamily: theme.font.body, fontSize: 14.5, lineHeight: 21 },
  bold: { fontFamily: theme.font.bold },
  italic: { fontStyle: "italic" },
  underline: { textDecorationLine: "underline" },
  strike: { textDecorationLine: "line-through" },
  code: {
    fontFamily: theme.font.mono,
    fontSize: 13,
    color: theme.colors.chatCode,
    backgroundColor: theme.colors.codeGround,
  },
  link: { color: theme.colors.link, textDecorationLine: "underline" },
  mention: { color: theme.colors.accentText, fontFamily: theme.font.bold },
  mentionSelf: { backgroundColor: theme.colors.accentSoft },
  pre: {
    backgroundColor: theme.colors.codeGround,
    borderRadius: 10,
    padding: 10,
    borderWidth: 1,
    borderColor: theme.colors.hairline,
  },
  preText: {
    color: theme.colors.chatCode,
    fontFamily: theme.font.mono,
    fontSize: 12.5,
    lineHeight: 18,
    writingDirection: "ltr",
  },
  quote: {
    borderStartWidth: 3,
    borderStartColor: theme.colors.accentBorder,
    paddingStart: 9,
  },
  quoteText: { color: theme.colors.textSecondary },
  list: { gap: 2 },
  item: { flexDirection: "row", gap: 7 },
  marker: {
    color: theme.colors.textMuted,
    fontFamily: theme.font.body,
    fontSize: 14.5,
    lineHeight: 21,
    minWidth: 16,
  },
  itemText: { flex: 1 },
});
