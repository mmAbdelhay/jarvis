// One message: grouped bubbles (mine end-aligned, theirs start-aligned), the sender label in a
// group chat, the content by kind (deleted, attachment, agent reply, GIF, formatted text),
// reactions under it, the "N replies" link, the time, and the gestures: long-press (haptic) for
// the action sheet, swipe toward the reading end to quote-reply.
import { useTimeFormat } from "@/lib/use-time-format";
import { scaledFont } from "@/lib/chat-text-size";
import { useChatTextScale } from "@/lib/use-chat-text-scale";
import { memo, useMemo, useRef } from "react";
import { Animated, Image, PanResponder, Pressable, StyleSheet, Text, View } from "react-native";
import { agentChipText, parseAgentReply } from "@/lib/chat-agent";
import { gifSize, parseGifLine } from "@/lib/chat-gif";
import { hideMarkerLines } from "@/lib/chat-markup";
import type { AttachmentView } from "@/lib/chat-model";
import { threadSummary } from "@/lib/chat-model";
import type { MediaCache } from "@/lib/chat-media";
import type { ChatMessage, PushRequest } from "@/lib/chat-store";
import { hhmm } from "@/lib/collab-ui";
import { medium, tap as haptic } from "@/lib/haptics";
import { isRtl, type Language, t } from "@/lib/i18n";
import { theme } from "@/lib/theme";
import type { WorkSent } from "@/lib/work-store";
import { Avatar } from "../Avatar";
import { Icon } from "../Icon";
import { AttachmentCard } from "./AttachmentCard";
import { MarkupText } from "./MarkupText";
import { PrLine, PrMarkerChip, PrOffer } from "./PrBadges";
import { TaskCard, TaskLine } from "./TaskCard";
import { isTrackedPr, type PushResult } from "@/lib/pr-model";
import { RoomMarkerLine } from "./RoomMarkerLine";

export type BubbleProps = {
  message: ChatMessage;
  language: Language;
  self?: string;
  /** Show @login above the first message of a group (group chats). */
  showSender: boolean;
  first: boolean;
  last: boolean;
  highlighted: boolean;
  attachment?: AttachmentView;
  cache: MediaCache;
  busy: boolean;
  /** The message an agent reply answers, for its quote. */
  asked?: ChatMessage;
  /** My request that asked someone's agent, and whether it was answered. */
  request?: { sent: WorkSent; answered: boolean };
  /** Inside a thread there is no "N replies" link. */
  inThread: boolean;
  onOpenThread(id: string): void;
  onToggleReaction(id: string, emoji: string): void;
  onLongPress(m: ChatMessage): void;
  onReply(m: ChatMessage): void;
  onAccept(xfer: string): void;
  onDecline(xfer: string): void;
  /** Tracks (or stops tracking) the PR thread whose first message this is. */
  onTrackPr(root: string, on: boolean): void;
  /** Opens a shared task's point in Todos. */
  onOpenTask?(pointId: string): void;
  /** A fix-room marker line: the request it is about while it is the one waiting, what became
   *  of it, and the decisions (the thread screen supplies these). */
  room?: {
    pending?: PushRequest;
    result?: PushResult;
    head?: string;
    onDecide(id: string, push: boolean): void;
    onFixed?(): void;
  };
};

const SWIPE_TRIGGER = 56;

function BubbleImpl(props: BubbleProps) {
  const scale = useChatTextScale();
  useTimeFormat();
  const { message: m, language } = props;
  const rtl = isRtl(language);
  const x = useRef(new Animated.Value(0)).current;
  // Latest props for the responder, which is created once.
  const latest = useRef(props);
  latest.current = props;

  const pan = useMemo(
    () =>
      PanResponder.create({
        // Not from the screen's own edge: the system back swipe starts there.
        onMoveShouldSetPanResponder: (_e, g) =>
          Math.abs(g.dx) > 14 && Math.abs(g.dx) > Math.abs(g.dy) * 2 && g.x0 > 28,
        onPanResponderMove: (_e, g) => {
          // Only toward the reading end (right in LTR, left in RTL), a little way.
          const toward = rtl ? -g.dx : g.dx;
          x.setValue(Math.max(0, Math.min(toward, 72)) * (rtl ? -1 : 1));
        },
        onPanResponderRelease: (_e, g) => {
          const toward = rtl ? -g.dx : g.dx;
          if (toward >= SWIPE_TRIGGER) {
            medium();
            latest.current.onReply(latest.current.message);
          }
          Animated.spring(x, { toValue: 0, useNativeDriver: true, bounciness: 0 }).start();
        },
        onPanResponderTerminate: () => {
          Animated.spring(x, { toValue: 0, useNativeDriver: true, bounciness: 0 }).start();
        },
      }),
    [rtl, x],
  );

  // Marker lines (jarvis-<kind>:<value>) are never shown.
  const visible = hideMarkerLines(m.text);
  const agentReply = m.deleted ? undefined : parseAgentReply(visible);
  const gif = m.deleted || agentReply !== undefined ? undefined : parseGifLine(visible);
  const summary = props.inThread ? undefined : threadSummary(m, language);
  const name = m.mine ? t(language, "chat.message.mine") : `@${m.from}`;
  const label = t(language, "chat.message.a11y", { name, time: hhmm(m.at) });

  // A routine change of a shared task is one dim line, not a bubble.
  if (m.taskLine !== undefined && !m.deleted) {
    return <TaskLine text={visible} quiet={m.taskLine.quiet} />;
  }

  // A fix-room line: routine ones are one muted line, milestones carry a bar.
  if (m.roomMarker !== undefined && !m.deleted) {
    return (
      <RoomMarkerLine
        marker={m.roomMarker}
        text={visible}
        at={m.at}
        language={language}
        {...(m.roomMarker.pushId === undefined ? {} : { pushId: m.roomMarker.pushId })}
        {...(props.room?.pending === undefined ? {} : { pending: props.room.pending })}
        {...(props.room?.result === undefined ? {} : { result: props.room.result })}
        {...(props.room?.head === undefined ? {} : { head: props.room.head })}
        {...(props.room === undefined ? {} : { onDecide: props.room.onDecide })}
        {...(props.room?.onFixed === undefined ? {} : { onFixed: props.room.onFixed })}
      />
    );
  }

  let body: React.ReactNode;
  if (m.deleted) {
    body = (
      <Text style={[styles.deleted, scaledFont({ fontSize: 13.5 }, scale)]}>
        {t(language, "chat.deleted")}
      </Text>
    );
  } else if (m.prMarker !== undefined) {
    body = <PrMarkerChip kind={m.prMarker} language={language} />;
  } else if (m.task !== undefined) {
    body = (
      <TaskCard
        task={m.task}
        language={language}
        self={props.self}
        {...(props.onOpenTask === undefined ? {} : { onOpen: props.onOpenTask })}
      />
    );
  } else if (props.attachment !== undefined) {
    body = (
      <AttachmentCard
        view={props.attachment}
        message={m}
        language={language}
        cache={props.cache}
        busy={props.busy}
        onAccept={props.onAccept}
        onDecline={props.onDecline}
        onLongPress={() => {
          haptic();
          props.onLongPress(m);
        }}
      />
    );
  } else if (agentReply !== undefined) {
    body = (
      <View>
        <View style={styles.agentHead}>
          <Icon name="robot" size={14} color={theme.colors.chatAgentText} />
          <Text style={styles.agentWho}>{t(language, "chat.agentOf", { login: m.from })}</Text>
        </View>
        {props.asked !== undefined && !props.asked.deleted && (
          <Text style={styles.agentQuote} numberOfLines={3}>
            {props.asked.text}
          </Text>
        )}
        <MarkupText
          text={agentReply.reply}
          {...(props.self === undefined ? {} : { self: props.self })}
        />
      </View>
    );
  } else if (gif !== undefined) {
    body = (
      <Image
        source={{ uri: gif.url }}
        style={[styles.gif, gifSize(gif, 240)]}
        resizeMode="cover"
        accessibilityLabel={t(language, "chat.gif")}
      />
    );
  } else {
    body = (
      <MarkupText text={visible} {...(props.self === undefined ? {} : { self: props.self })} />
    );
  }

  const isAgent = agentReply !== undefined;
  return (
    <View
      style={[
        styles.wrap,
        m.mine ? styles.wrapMine : styles.wrapTheirs,
        props.first ? styles.gapFirst : styles.gapTight,
      ]}
    >
      {props.showSender && !m.mine && props.first && !isAgent && (
        <Text style={styles.sender}>@{m.from}</Text>
      )}
      <Animated.View
        style={{ transform: [{ translateX: x }], maxWidth: "86%" }}
        {...pan.panHandlers}
      >
        <Pressable
          accessible
          accessibilityLabel={label}
          accessibilityHint={t(language, "chat.sheet.title")}
          accessibilityActions={[
            { name: "longpress", label: t(language, "chat.sheet.title") },
            { name: "reply", label: t(language, "chat.reply.quote") },
          ]}
          onAccessibilityAction={(e) =>
            e.nativeEvent.actionName === "reply" ? props.onReply(m) : props.onLongPress(m)
          }
          android_ripple={{ color: theme.colors.selected }}
          delayLongPress={320}
          onLongPress={() => {
            haptic();
            props.onLongPress(m);
          }}
          style={({ pressed }) => [
            styles.bubble,
            pressed && styles.pressed,
            m.mine ? styles.mine : styles.theirs,
            isAgent && styles.agent,
            m.mine && props.last && styles.tailMine,
            !m.mine && props.last && styles.tailTheirs,
            props.highlighted && styles.highlight,
            props.attachment?.kind === "image" && styles.noPad,
          ]}
        >
          {m.pinned === true && (
            <View style={styles.pinRow}>
              <Icon name="pin" size={11} color={theme.colors.warning} />
              <Text style={styles.pinText}>{t(language, "chat.pinnedFlag")}</Text>
            </View>
          )}
          {body}
          {m.edited && !m.deleted && (
            <Text style={styles.edited}>{t(language, "chat.edited")}</Text>
          )}
        </Pressable>
      </Animated.View>

      {m.reactions.length > 0 && !m.deleted && (
        <View style={[styles.reactions, m.mine && styles.reactionsMine]}>
          {m.reactions.map((r) => (
            <Pressable
              key={r.emoji}
              style={[styles.reaction, r.mine && styles.reactionMine]}
              accessibilityRole="button"
              accessibilityState={{ selected: r.mine }}
              accessibilityLabel={t(language, "chat.reaction.a11y", {
                emoji: r.emoji,
                count: String(r.count),
              })}
              hitSlop={10}
              onPress={() => props.onToggleReaction(m.id, r.emoji)}
            >
              <Text style={styles.reactionText}>
                {r.emoji} {r.count}
              </Text>
            </Pressable>
          ))}
        </View>
      )}

      {m.pr !== undefined && !m.deleted && !props.inThread && isTrackedPr(m.pr) && (
        <PrLine pr={m.pr} language={language} />
      )}
      {m.pr !== undefined &&
        !m.deleted &&
        !props.inThread &&
        (m.pr.mode === "offered" ||
          (m.mine && (m.pr.mode === "none" || m.pr.mode === "stopped"))) &&
        (m.pr.mode === "offered" ? (
          <PrOffer pr={m.pr} language={language} onTrack={(on) => props.onTrackPr(m.id, on)} />
        ) : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t(language, "chat.sheet.trackPr")}
            style={styles.trackBtn}
            onPress={() => props.onTrackPr(m.id, true)}
          >
            <Text style={styles.trackText}>{t(language, "chat.sheet.trackPr")}</Text>
          </Pressable>
        ))}

      {summary !== undefined && (
        <Pressable
          style={styles.thread}
          accessibilityRole="link"
          accessibilityLabel={`${summary}. ${t(language, "chat.reply.open")}`}
          onPress={() => props.onOpenThread(m.id)}
        >
          {m.repliers?.length ? (
            <Avatar
              login={m.repliers[m.repliers.length - 1] as string}
              size={24}
              ring={theme.colors.ground}
            />
          ) : null}
          <Text style={[styles.threadText, scaledFont({ fontSize: 12 }, scale)]}>{summary}</Text>
          {m.threadUnread !== undefined && (
            <Text
              style={styles.threadNew}
              accessibilityLabel={t(language, "threads.unreadA11y", {
                count: String(m.threadUnread),
              })}
            >
              {m.threadUnread > 99 ? "99+" : String(m.threadUnread)}
            </Text>
          )}
        </Pressable>
      )}

      {props.request !== undefined && (
        <Text
          style={[
            styles.chip,
            (props.request.sent.state === "refused" || props.request.sent.state === "no-answer") &&
              styles.chipBad,
          ]}
        >
          {agentChipText(props.request.sent, props.request.answered, language)}
        </Text>
      )}

      {props.last && !m.deleted && (
        <Text style={[styles.meta, scaledFont({ fontSize: 10.5 }, scale)]}>{hhmm(m.at)}</Text>
      )}
    </View>
  );
}

export const MessageBubble = memo(BubbleImpl);

const styles = StyleSheet.create({
  wrap: { maxWidth: "100%" },
  trackBtn: {
    minHeight: 36,
    marginTop: 6,
    paddingHorizontal: 12,
    borderRadius: 8,
    justifyContent: "center",
    backgroundColor: theme.colors.accent,
  },
  trackText: { color: theme.colors.primaryText, fontFamily: theme.font.semibold, fontSize: 12.5 },
  wrapMine: { alignItems: "flex-end" },
  wrapTheirs: { alignItems: "flex-start" },
  gapFirst: { marginTop: 8 },
  gapTight: { marginTop: 2 },
  sender: {
    color: theme.colors.textMuted,
    fontFamily: theme.font.semibold,
    fontSize: 11.5,
    marginBottom: 2,
    marginStart: 6,
  },
  bubble: {
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 16,
    minHeight: 36,
    justifyContent: "center",
  },
  noPad: { padding: 4 },
  mine: { backgroundColor: theme.colors.chatMine },
  theirs: { backgroundColor: theme.colors.surfaceAlt },
  tailMine: { borderBottomEndRadius: 5 },
  tailTheirs: { borderBottomStartRadius: 5 },
  agent: {
    backgroundColor: theme.colors.chatAgentGround,
    borderWidth: 1,
    borderColor: theme.colors.chatAgentBorder,
  },
  pressed: { opacity: 0.88 },
  highlight: { borderWidth: 2, borderColor: theme.colors.warning },
  deleted: {
    color: theme.colors.textMuted,
    fontFamily: theme.font.body,
    fontStyle: "italic",
    fontSize: 13.5,
  },
  edited: {
    color: theme.colors.textMuted,
    fontFamily: theme.font.body,
    fontSize: 11,
    marginTop: 2,
  },
  gif: { borderRadius: 12, backgroundColor: theme.colors.surface },
  agentHead: { flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 3 },
  agentWho: { color: theme.colors.chatAgentText, fontFamily: theme.font.extrabold, fontSize: 11.5 },
  agentQuote: {
    color: theme.colors.textMuted,
    fontFamily: theme.font.body,
    fontSize: 12,
    marginBottom: 4,
    borderStartWidth: 2,
    borderStartColor: theme.colors.chatAgentBorder,
    paddingStart: 8,
  },
  pinRow: { flexDirection: "row", alignItems: "center", gap: 4, marginBottom: 3 },
  pinText: { color: theme.colors.warning, fontFamily: theme.font.semibold, fontSize: 10.5 },
  reactions: { flexDirection: "row", flexWrap: "wrap", gap: 4, marginTop: 3 },
  reactionsMine: { justifyContent: "flex-end" },
  reaction: {
    minHeight: 28,
    minWidth: 44,
    alignItems: "center",
    paddingHorizontal: 8,
    borderRadius: 11,
    backgroundColor: theme.colors.surfaceAlt,
    borderWidth: 1,
    borderColor: theme.colors.border,
    justifyContent: "center",
  },
  reactionMine: {
    backgroundColor: theme.colors.accentSoft,
    borderColor: theme.colors.reactionMineBorder,
  },
  reactionText: { color: theme.colors.text, fontFamily: theme.font.semibold, fontSize: 12 },
  thread: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 4,
  },
  threadNew: {
    minWidth: 20,
    minHeight: 20,
    borderRadius: 10,
    overflow: "hidden",
    backgroundColor: theme.colors.text,
    color: theme.colors.ground,
    fontFamily: theme.font.bold,
    fontSize: 11,
    textAlign: "center",
    paddingVertical: 1,
    paddingHorizontal: 5,
  },
  threadText: { color: theme.colors.accentText, fontFamily: theme.font.bold, fontSize: 12 },
  chip: {
    color: theme.colors.warning,
    fontFamily: theme.font.body,
    fontSize: 11.5,
    marginTop: 3,
    marginHorizontal: 4,
  },
  chipBad: { color: theme.colors.danger },
  meta: {
    color: theme.colors.textDim,
    fontFamily: theme.font.mono,
    fontSize: 10.5,
    marginTop: 2,
    marginHorizontal: 4,
  },
});
