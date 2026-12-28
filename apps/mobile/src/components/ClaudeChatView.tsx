import * as Clipboard from "expo-clipboard";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { FlatList, Pressable, StyleSheet, Text, View } from "react-native";
import { ChatToolRow } from "@/components/ChatToolRow";
import { ClaudePromptCard } from "@/components/ClaudePromptCard";
import { ClaudeStatusStrip } from "@/components/ClaudeStatusStrip";
import { Icon } from "@/components/Icon";
import { TerminalLatestPill } from "@/components/TerminalNavBar";
import { type FeedItem, chatFeed, linkParts, sameFeedItem } from "@/lib/claude-chat";
import { pendingTool } from "@/lib/claude-controls";
import { type ChatBlock, type ChatInline, parseChatText } from "@/lib/chat-text";
import { type Language, t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { theme } from "@/lib/theme";
import type { ClaudeView } from "@jarvis/wire";

type Claude = Extract<ClaudeView, { kind: "claude" }>;

/**
 * The Chat tab of a terminal pane running Claude Code: the status strip,
 * the transcript newest at the bottom (an inverted list), and Claude's
 * pending question. Everything Claude wrote is shown as written, left to
 * right whatever the app's language; links open only over https.
 */
export function ClaudeChatView(props: {
  language: Language;
  view: Claude;
  sessionUsed?: number;
  weekUsed?: number;
  answering: boolean;
  disabled: boolean;
  onMode(): void;
  onAnswer(index: number, label: string): void;
  onOpenLink(url: string): void;
  /** The phone: no strip here and no spinner row (both sit above the text box). */
  compact?: boolean;
  /** Kept mounted behind Term, so the place read to is still there. */
  hidden?: boolean;
}) {
  const list = useRef<FlatList<FeedItem>>(null);
  const [away, setAway] = useState(false);
  const feed = useMemo(
    () => chatFeed(props.view).filter((item) => !props.compact || item.kind !== "working"),
    [props.view, props.compact],
  );
  return (
    <View style={[styles.container, props.hidden === true && styles.hidden]}>
      {props.compact !== true && (
        <ClaudeStatusStrip
          language={props.language}
          mode={props.view.mode}
          model={props.view.model}
          sessionUsed={props.sessionUsed}
          weekUsed={props.weekUsed}
          disabled={props.disabled}
          asking={props.view.prompt !== undefined}
          onMode={props.onMode}
        />
      )}
      {feed.length === 0 ? (
        <View style={styles.feed}>
          <Text style={styles.empty}>{t(props.language, "claude.empty")}</Text>
        </View>
      ) : (
        <View style={styles.feed}>
          <FlatList
            ref={list}
            inverted
            // Inverted: offset 0 is the newest end.
            onScroll={(event) => setAway(event.nativeEvent.contentOffset.y > 200)}
            scrollEventThrottle={100}
            style={styles.feed}
            contentContainerStyle={styles.feedContent}
            data={feed}
            keyExtractor={(item) => item.key}
            renderItem={({ item }) => <FeedRow item={item} onOpenLink={props.onOpenLink} />}
            keyboardShouldPersistTaps="handled"
          />
          {away && (
            <TerminalLatestPill
              language={props.language}
              compact
              onPress={() => list.current?.scrollToOffset({ offset: 0, animated: true })}
            />
          )}
        </View>
      )}
      {props.view.prompt !== undefined && (
        <ClaudePromptCard
          language={props.language}
          prompt={props.view.prompt}
          tool={pendingTool(props.view)}
          answering={props.answering || props.disabled}
          onAnswer={props.onAnswer}
        />
      )}
    </View>
  );
}

/** The header's Chat | Term switch, shown while Claude runs in the pane. */
export function ClaudeTabToggle(props: {
  language: Language;
  tab: "chat" | "term";
  onChange(tab: "chat" | "term"): void;
}) {
  return (
    <View
      style={styles.toggle}
      accessibilityRole="tablist"
      accessibilityLabel={t(props.language, "claude.viewToggle")}
    >
      {(["chat", "term"] as const).map((tab) => {
        const on = props.tab === tab;
        return (
          <Pressable
            key={tab}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            onPress={() => props.onChange(tab)}
            // 36-high segments: the slop makes each a 44-dp target.
            hitSlop={{ top: 4, bottom: 4 }}
            style={[styles.toggleItem, on && styles.toggleOn]}
          >
            <Text style={[styles.toggleText, on && styles.toggleTextOn]}>
              {t(props.language, tab === "chat" ? "claude.chat" : "claude.term")}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

// Memoised on content: each view rebuilds the feed's objects, and an
// unchanged reply must not be re-parsed.
const FeedRow = memo(
  function FeedRow(props: { item: FeedItem; onOpenLink(url: string): void }) {
    return <FeedRowBody {...props} />;
  },
  (prev, next) => prev.onOpenLink === next.onOpenLink && sameFeedItem(prev.item, next.item),
);

function FeedRowBody(props: { item: FeedItem; onOpenLink(url: string): void }) {
  const { item } = props;
  switch (item.kind) {
    case "user":
      return (
        <View style={styles.row}>
          <View style={styles.you}>
            <Text style={styles.youText} selectable>
              {item.text}
            </Text>
          </View>
        </View>
      );
    case "tool":
      return (
        <View style={styles.row}>
          <ChatToolRow tool={item.tool} />
        </View>
      );
    case "working":
      return (
        <View style={styles.row}>
          <Text style={styles.working} numberOfLines={2}>
            {item.text}
          </Text>
        </View>
      );
    case "text":
      return (
        <View style={[styles.row, styles.text]}>
          {parseChatText(item.text).map((block, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: blocks are positional within one reply.
            <Block key={index} block={block} onOpenLink={props.onOpenLink} />
          ))}
        </View>
      );
  }
}

function Block(props: { block: ChatBlock; onOpenLink(url: string): void }) {
  const { block } = props;
  if (block.kind === "codeBlock") return <CodeBlock text={block.text} diff={block.diff} />;
  if (block.kind === "rule") return <View style={styles.rule} />;
  if (block.kind === "heading") {
    return (
      <Text style={styles.heading} selectable accessibilityRole="header">
        {block.inlines.map((inline) => ("text" in inline ? inline.text : "")).join("")}
      </Text>
    );
  }
  if (block.kind === "list") {
    return (
      <View style={styles.list}>
        {block.items.map((item, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: list items are positional.
          <View key={index} style={styles.listItem}>
            <Text style={styles.marker}>{item.marker}</Text>
            <Inlines inlines={item.inlines} onOpenLink={props.onOpenLink} />
          </View>
        ))}
      </View>
    );
  }
  return <Inlines inlines={block.inlines} onOpenLink={props.onOpenLink} />;
}

// "+++" and "---" name the files; they are not changes.
function diffStyle(line: string) {
  if (/^\+(?!\+\+)/.test(line)) return styles.added;
  if (/^-(?!--)/.test(line)) return styles.removed;
  return undefined;
}

function CodeBlock(props: { text: string; diff?: boolean }) {
  const language = useLanguage();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  const label = t(language, copied ? "chat.copied" : "chat.copy");
  return (
    <View style={styles.codeBox}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        onPress={() => {
          void Clipboard.setStringAsync(props.text).then(() => setCopied(true));
        }}
        style={styles.copy}
      >
        <Icon name={copied ? "check" : "copy"} size={14} color={theme.colors.textMuted} />
        <Text style={styles.copyText}>{label}</Text>
      </Pressable>
      <Text style={styles.codeBlock} selectable>
        {props.diff
          ? props.text.split("\n").map((line, index) => (
              <Text
                // biome-ignore lint/suspicious/noArrayIndexKey: diff lines are positional.
                key={index}
                style={diffStyle(line)}
              >
                {index > 0 ? `\n${line}` : line}
              </Text>
            ))
          : props.text}
      </Text>
    </View>
  );
}

function Inlines(props: { inlines: ChatInline[]; onOpenLink(url: string): void }) {
  return (
    <Text style={styles.para} selectable>
      {props.inlines.map((inline, index) => {
        const key = String(index);
        switch (inline.kind) {
          case "text":
            return <Text key={key}>{inline.text}</Text>;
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
          case "link": {
            const parts = linkParts(inline.text, inline.url);
            return (
              <Text
                key={key}
                accessibilityRole="link"
                style={styles.link}
                onPress={() => props.onOpenLink(inline.url)}
              >
                {parts.text}
                {parts.host !== undefined && <Text style={styles.host}> ({parts.host})</Text>}
              </Text>
            );
          }
          default:
            return null;
        }
      })}
    </Text>
  );
}

const styles = StyleSheet.create({
  toggle: {
    height: 36,
    flexDirection: "row",
    borderWidth: 1,
    borderColor: theme.colors.hairline,
    borderRadius: theme.radius.sm,
    overflow: "hidden",
  },
  toggleItem: { minWidth: 44, paddingHorizontal: 10, justifyContent: "center" },
  toggleOn: { backgroundColor: theme.colors.claudeBubble },
  toggleText: { fontFamily: theme.font.semibold, fontSize: 12, color: theme.colors.textMuted },
  toggleTextOn: { color: theme.colors.text },
  container: { flex: 1, backgroundColor: theme.colors.ground },
  feed: { flex: 1, direction: "ltr" },
  feedContent: { paddingHorizontal: 14, paddingTop: 8, paddingBottom: 14 },
  // A readable line on the widest screens.
  row: { paddingVertical: 6, width: "100%", maxWidth: 720, alignSelf: "center" },
  you: {
    alignSelf: "flex-end",
    maxWidth: "82%",
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderWidth: 1,
    borderColor: theme.colors.claudeBubbleBorder,
    backgroundColor: theme.colors.claudeBubble,
    borderTopStartRadius: 16,
    borderTopEndRadius: 16,
    borderBottomStartRadius: 16,
    borderBottomEndRadius: 4,
  },
  youText: { fontFamily: theme.font.body, fontSize: 15, lineHeight: 21, color: theme.colors.text },
  text: { gap: 8 },
  para: {
    fontFamily: theme.font.body,
    fontSize: 15,
    lineHeight: 22,
    color: theme.colors.transcriptText,
  },
  bold: { fontFamily: theme.font.bold, color: theme.colors.text },
  rule: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: theme.colors.hairline,
    marginVertical: 8,
  },
  heading: { fontFamily: theme.font.bold, color: theme.colors.text, fontSize: 15, marginTop: 6 },
  code: {
    fontFamily: theme.font.mono,
    fontSize: 13,
    color: theme.colors.textSecondary,
    backgroundColor: theme.colors.surfaceAlt,
  },
  hidden: { display: "none" },
  codeBox: {
    backgroundColor: theme.colors.terminalGround,
    borderWidth: 1,
    borderColor: theme.colors.hairline,
    borderRadius: theme.radius.small,
  },
  copy: {
    alignSelf: "flex-end",
    minHeight: 44,
    minWidth: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingHorizontal: 10,
    marginBottom: -12,
  },
  copyText: { fontFamily: theme.font.body, fontSize: 12, color: theme.colors.textMuted },
  added: { color: theme.colors.successText },
  removed: { color: theme.colors.dangerText },
  codeBlock: {
    fontFamily: theme.font.mono,
    fontSize: 13,
    lineHeight: 19,
    color: theme.colors.transcriptText,
    paddingHorizontal: 10,
    paddingVertical: 8,
    writingDirection: "ltr",
  },
  link: { color: theme.colors.accent, textDecorationLine: "underline" },
  host: { color: theme.colors.textMuted, textDecorationLine: "none" },
  list: { gap: 4 },
  listItem: { flexDirection: "row", gap: 8 },
  marker: {
    minWidth: 18,
    fontFamily: theme.font.semibold,
    fontSize: 15,
    lineHeight: 22,
    color: theme.colors.textMuted,
  },
  working: { fontFamily: theme.font.mono, fontSize: 13, color: theme.colors.claudeWorking },
  empty: {
    ...theme.type.meta,
    color: theme.colors.textDim,
    textAlign: "center",
    paddingVertical: 24,
    marginTop: "auto",
  },
});
