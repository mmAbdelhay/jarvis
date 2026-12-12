// The message box (design screens 1 and 2): the input, a format bar above it when Aa is on, the
// toolbar under it — ＋ (photo, camera, file, video clip, Request), Aa, emoji, GIF, @, hold-to-
// record mic — and Send with ▾ for "Send later". The @ list floats above, upload progress sits
// on top, and an edit banner replaces the toolbar's context while editing.
import { useEffect, useMemo, useRef, useState } from "react";
import {
  AccessibilityInfo,
  Animated,
  Image,
  PanResponder,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { applyMention, mentionOptions, mentionQuery as agentMentionQuery } from "@/lib/chat-agent";
import { applyFormat, type Format } from "@/lib/chat-markup";
import { insertText } from "@/lib/chat-model";
import { scaledFont } from "@/lib/chat-text-size";
import { useChatTextScale } from "@/lib/use-chat-text-scale";
import { MAX_TEXT_BYTES, type ChatStore, type GifPick } from "@/lib/chat-store";
import type { UploadKind, UploadState } from "@/lib/chat-upload";
import type { PickedFile } from "@/lib/document-picker";
import { elapsed } from "@/lib/collab-ui";
import { selection, tap, warn } from "@/lib/haptics";
import { isRtl, type Language, t } from "@/lib/i18n";
import { useNativeVoiceRecorder } from "@/lib/native-voice-recorder";
import { formatBytes } from "@/lib/format";
import { theme } from "@/lib/theme";
import { useReduceMotion } from "@/lib/use-reduce-motion";
import { Icon } from "../Icon";
import { EmojiSheet } from "./EmojiSheet";
import { GifSheet } from "./GifSheet";
import { MenuSheet, type MenuRow } from "./MenuSheet";
import { ScheduleSheet } from "./ScheduleSheet";

export type ComposerProps = {
  language: Language;
  draft: string;
  setDraft(v: string): void;
  placeholder: string;
  sending: boolean;
  members: readonly string[];
  self?: string;
  store: Pick<ChatStore, "gifStatus" | "gifSearch">;
  onSend(): void;
  onSchedule(input: { sendAt?: number; whenOnline?: boolean }): void;
  onTyping(): void;
  onSendGif(g: GifPick): void;
  upload: UploadState;
  onAttach(kind: UploadKind): void;
  /** Whether the clipboard holds an image now (asked when the ＋ menu opens). */
  clipboardHasImage?(): Promise<boolean>;
  /** Sends the clipboard's image like a picked photo. */
  onPasteImage?(): void;
  /** The image pasted from the clipboard, waiting for Send (with or without text). */
  pasted?: PickedFile;
  onClearPasted?(): void;
  onVoice(file: PickedFile): void;
  onRetryUpload(): void;
  onCancelUpload(): void;
  onDismissUpload(): void;
  onRequest(): void;
  /** The other person of a 1:1: enables "when {name} is online". */
  onlineName?: string;
  editing?: boolean;
  onCancelEdit(): void;
  scheduledCount: number;
  onShowScheduled(): void;
  /** A note under the box (agent hints, errors). */
  note?: string;
  inputRef?: React.RefObject<TextInput | null>;
};

const FORMATS: {
  f: Format;
  label: string;
  key: Parameters<typeof t>[1];
  glyph?: string;
  icon?: Parameters<typeof Icon>[0]["name"];
}[] = [
  { f: "b", label: "B", key: "chat.fmt.bold" },
  { f: "i", label: "I", key: "chat.fmt.italic" },
  { f: "u", label: "U", key: "chat.fmt.underline" },
  { f: "s", label: "S", key: "chat.fmt.strike" },
  { f: "link", label: "", key: "chat.fmt.link", icon: "link" },
  { f: "ul", label: "", key: "chat.fmt.bullets", icon: "list" },
  { f: "ol", label: "", key: "chat.fmt.numbers", icon: "listOrdered" },
  { f: "quote", label: "", key: "chat.fmt.quote", icon: "quote" },
  { f: "code", label: "", key: "chat.fmt.code", icon: "code" },
];

const CANCEL_DX = 90;

export function Composer(props: ComposerProps) {
  const scale = useChatTextScale();
  const { language } = props;
  const rtl = isRtl(language);
  const reduce = useReduceMotion();
  const [fmtOn, setFmtOn] = useState(false);
  const [sel, setSel] = useState({ start: 0, end: 0 });
  // The selection is only forced after a toolbar edit; while typing the input owns it.
  const [forced, setForced] = useState<{ start: number; end: number } | undefined>();
  const [plus, setPlus] = useState(false);
  const [clipImage, setClipImage] = useState(false);
  const [sendMenu, setSendMenu] = useState(false);
  const [emoji, setEmoji] = useState(false);
  const [gif, setGif] = useState(false);
  const [later, setLater] = useState(false);
  const typedAt = useRef(0);

  const bytes = new TextEncoder().encode(props.draft).length;
  const empty = props.draft.trim() === "";
  const canSend =
    (!empty || props.pasted !== undefined) && !props.sending && bytes <= MAX_TEXT_BYTES;

  // ---- voice note: hold to record, slide toward the start to cancel, release to send ----
  const recorder = useNativeVoiceRecorder();
  const [rec, setRec] = useState<{ ms: number; cancel: boolean } | undefined>();
  // With a screen reader the hold gesture is unusable: the mic toggles start / send, plus discard.
  const [tapMode, setTapMode] = useState(false);
  useEffect(() => {
    let alive = true;
    AccessibilityInfo.isScreenReaderEnabled()
      .then((v) => alive && setTapMode(v))
      .catch(() => undefined);
    const sub = AccessibilityInfo.addEventListener("screenReaderChanged", setTapMode);
    return () => {
      alive = false;
      sub.remove();
    };
  }, []);
  const [recNote, setRecNote] = useState<string | undefined>();
  const recRef = useRef<{ active: boolean; cancel: boolean }>({ active: false, cancel: false });
  // True while the finger is down on the mic: set on grant, cleared on release or terminate.
  const held = useRef(false);
  const latest = useRef(props);
  latest.current = props;
  const pulse = useRef(new Animated.Value(1)).current;
  const recording = rec !== undefined;
  useEffect(() => {
    if (!recording || reduce) return;
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 0.3, duration: 600, useNativeDriver: true }),
        Animated.timing(pulse, { toValue: 1, duration: 600, useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [recording, reduce, pulse]);
  useEffect(() => {
    if (!recording) return;
    const timer = setInterval(
      () => setRec((r) => (r === undefined ? r : { ...r, ms: recorder.elapsedMs() })),
      250,
    );
    return () => clearInterval(timer);
  }, [recording, recorder]);

  const micPan = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: () => {
          held.current = true;
          void beginRef.current();
        },
        onPanResponderMove: (_e, g) => {
          if (!recRef.current.active) return;
          const cancel = (rtl ? g.dx : -g.dx) > CANCEL_DX;
          if (cancel !== recRef.current.cancel) {
            recRef.current.cancel = cancel;
            if (cancel) selection();
            setRec((r) => (r === undefined ? r : { ...r, cancel }));
          }
        },
        onPanResponderRelease: () => finishRef.current(),
        onPanResponderTerminate: () => finishRef.current(true),
      }),
    [rtl],
  );
  const finishRef = useRef<(forceCancel?: boolean) => void>(() => undefined);
  finishRef.current = finish;

  async function begin(): Promise<void> {
    const l = latest.current.language;
    setRecNote(undefined);
    let permission = await recorder.permission();
    if (permission !== "granted") permission = await recorder.requestPermission();
    if (permission !== "granted") {
      setRecNote(t(l, "chat.rec.denied"));
      return;
    }
    // Let go (or the permission dialog took the touch) while we were asking: no recording.
    if (!held.current || recRef.current.active) return;
    recRef.current = { active: true, cancel: false };
    try {
      await recorder.start();
    } catch {
      recRef.current = { active: false, cancel: false };
      setRecNote(t(l, "chat.rec.denied"));
      return;
    }
    if (!held.current) {
      // Released while the recorder was starting: discard it.
      recRef.current = { active: false, cancel: false };
      void recorder.stop().catch(() => undefined);
      return;
    }
    tap();
    setRec({ ms: 0, cancel: false });
  }
  const beginRef = useRef<() => Promise<void>>(async () => undefined);
  beginRef.current = begin;

  function finish(forceCancel = false): void {
    held.current = false;
    if (!recRef.current.active) return;
    const cancelled = forceCancel || recRef.current.cancel;
    if (cancelled) warn();
    recRef.current = { active: false, cancel: false };
    setRec(undefined);
    const l = latest.current.language;
    void recorder
      .stop()
      .then((r) => {
        if (r === undefined) return;
        if (cancelled) return;
        if (r.durationMs < 700) {
          setRecNote(t(l, "chat.rec.tooShort"));
          return;
        }
        latest.current.onVoice({
          uri: r.uri,
          name: `voice-${Date.now()}.m4a`,
          contentType: "audio/mp4",
          bytes: 0,
        });
      })
      .catch(() => undefined);
  }

  // ---- text handling ----
  const change = (v: string) => {
    setForced(undefined);
    props.setDraft(v);
    const now = Date.now();
    if (v !== "" && now - typedAt.current > 3000) {
      typedAt.current = now;
      props.onTyping();
    }
  };
  const apply = (f: Format) => {
    const e = applyFormat(props.draft, sel.start, sel.end, f);
    props.setDraft(e.value);
    setSel({ start: e.start, end: e.end });
    setForced({ start: e.start, end: e.end });
  };
  const insert = (text: string) => {
    const e = insertText(props.draft, sel.start, sel.end, text);
    props.setDraft(e.value);
    setSel({ start: e.start, end: e.end });
    setForced({ start: e.start, end: e.end });
  };

  const q = agentMentionQuery(props.draft);
  const options = q === undefined ? [] : mentionOptions(q, props.members, props.self);

  const plusRows: MenuRow[] = [
    {
      key: "photo",
      label: t(language, "chat.plus.photo"),
      icon: "image",
      onPress: () => props.onAttach("photo"),
    },
    {
      key: "camera",
      label: t(language, "chat.plus.camera"),
      icon: "camera",
      onPress: () => props.onAttach("camera"),
    },
    {
      key: "file",
      label: t(language, "chat.plus.file"),
      icon: "file",
      onPress: () => props.onAttach("file"),
    },
    {
      key: "video",
      label: t(language, "chat.plus.video"),
      icon: "video",
      onPress: () => props.onAttach("video"),
    },
    ...(clipImage && props.onPasteImage !== undefined
      ? [
          {
            key: "paste",
            label: t(language, "chat.plus.paste"),
            icon: "image" as const,
            onPress: () => props.onPasteImage?.(),
          },
        ]
      : []),
    {
      key: "request",
      label: t(language, "chat.plus.request"),
      icon: "robot",
      onPress: props.onRequest,
    },
  ];
  const sendRows: MenuRow[] = [
    {
      key: "later",
      label: t(language, "chat.later.title"),
      icon: "clock",
      onPress: () => setLater(true),
    },
  ];

  const up = props.upload;

  return (
    <View style={styles.root}>
      {props.pasted !== undefined && (
        <View style={styles.upload}>
          <Image source={{ uri: props.pasted.uri }} style={styles.pastedThumb} accessible={false} />
          <View style={styles.uploadText}>
            <Text style={styles.uploadName} numberOfLines={1}>
              {props.pasted.name}
            </Text>
            <Text style={styles.uploadMeta}>{formatBytes(props.pasted.bytes, language)}</Text>
          </View>
          <Pressable
            style={styles.uploadBtn}
            accessibilityRole="button"
            accessibilityLabel={t(language, "chat.att.removePasted")}
            onPress={props.onClearPasted}
          >
            <Icon name="close" size={18} color={theme.colors.text} />
          </Pressable>
        </View>
      )}
      {up.phase !== "idle" && (
        <View style={styles.upload} accessibilityLiveRegion="polite">
          {up.phase === "uploading" ? (
            <>
              <View style={styles.uploadText}>
                <Text style={styles.uploadName} numberOfLines={1}>
                  {up.name}
                </Text>
                <Text style={styles.uploadMeta}>
                  {up.total > 0
                    ? t(language, "chat.att.uploading", {
                        sent: formatBytes(up.sent, language),
                        total: formatBytes(up.total, language),
                      })
                    : t(language, "chat.att.loading")}
                </Text>
                <View
                  style={styles.track}
                  accessibilityRole="progressbar"
                  accessibilityLabel={t(language, "chat.att.progressA11y", {
                    percent: String(up.total > 0 ? Math.round((up.sent / up.total) * 100) : 0),
                  })}
                >
                  <View
                    style={[
                      styles.fill,
                      { width: `${up.total > 0 ? Math.min(100, (up.sent / up.total) * 100) : 5}%` },
                    ]}
                  />
                </View>
              </View>
              <Pressable
                style={styles.uploadBtn}
                accessibilityRole="button"
                accessibilityLabel={t(language, "chat.att.cancelUpload")}
                onPress={props.onCancelUpload}
              >
                <Icon name="close" size={18} color={theme.colors.text} />
              </Pressable>
            </>
          ) : (
            <>
              <Pressable
                style={styles.uploadText}
                accessibilityRole="button"
                onPress={props.onRetryUpload}
              >
                <Text style={styles.uploadFail}>
                  {up.reason === "tooBig"
                    ? t(language, "chat.att.tooBig")
                    : up.reason === "offline"
                      ? t(language, "chat.att.offline")
                      : up.reason === "denied"
                        ? t(language, "chat.att.denied")
                        : up.reason === "refused" && up.text !== undefined
                          ? up.text
                          : t(language, "chat.att.sendFailed", { name: up.name })}
                </Text>
              </Pressable>
              {up.reason !== "tooBig" && up.reason !== "denied" && (
                <Pressable
                  style={styles.uploadBtn}
                  accessibilityRole="button"
                  accessibilityLabel={t(language, "chat.retry")}
                  onPress={props.onRetryUpload}
                >
                  <Icon name="refresh" size={18} color={theme.colors.text} />
                </Pressable>
              )}
              <Pressable
                style={styles.uploadBtn}
                accessibilityRole="button"
                accessibilityLabel={t(language, "chat.sheet.close")}
                onPress={props.onDismissUpload}
              >
                <Icon name="close" size={18} color={theme.colors.text} />
              </Pressable>
            </>
          )}
        </View>
      )}

      {options.length > 0 && !recording && (
        <ScrollView
          horizontal
          keyboardShouldPersistTaps="always"
          style={styles.mentions}
          showsHorizontalScrollIndicator={false}
        >
          {options.map((o) => (
            <Pressable
              key={o}
              style={styles.mention}
              accessibilityRole="button"
              onPress={() => props.setDraft(applyMention(props.draft, o))}
            >
              {o.endsWith("-agent") && (
                <Icon name="robot" size={13} color={theme.colors.accentText} />
              )}
              <Text style={styles.mentionText}>@{o}</Text>
            </Pressable>
          ))}
        </ScrollView>
      )}

      {props.note !== undefined && (
        <Text style={styles.note} accessibilityLiveRegion="polite">
          {props.note}
        </Text>
      )}
      {recNote !== undefined && (
        <Text style={styles.note} accessibilityLiveRegion="polite">
          {recNote}
        </Text>
      )}

      <View style={styles.box}>
        {props.editing === true && (
          <View style={styles.editing}>
            <Icon name="pencil" size={14} color={theme.colors.accentText} />
            <Text style={styles.editingText}>{t(language, "chat.editing")}</Text>
            <Pressable
              style={styles.editingX}
              accessibilityRole="button"
              accessibilityLabel={t(language, "chat.editing.cancel")}
              onPress={props.onCancelEdit}
            >
              <Icon name="close" size={16} color={theme.colors.textMuted} />
            </Pressable>
          </View>
        )}

        {fmtOn && !recording && (
          <ScrollView
            horizontal
            keyboardShouldPersistTaps="always"
            showsHorizontalScrollIndicator={false}
            style={styles.fmtScroll}
            contentContainerStyle={styles.fmt}
          >
            {FORMATS.map((x) => (
              <Pressable
                key={x.f}
                style={styles.fmtBtn}
                accessibilityRole="button"
                accessibilityLabel={t(language, x.key)}
                onPress={() => apply(x.f)}
              >
                {x.icon !== undefined ? (
                  <Icon name={x.icon} size={17} color={theme.colors.textSecondary} />
                ) : (
                  <Text
                    style={[
                      styles.fmtText,
                      x.f === "b" && styles.fb,
                      x.f === "i" && styles.fi,
                      x.f === "u" && styles.fu,
                      x.f === "s" && styles.fs,
                    ]}
                  >
                    {x.label}
                  </Text>
                )}
              </Pressable>
            ))}
          </ScrollView>
        )}

        {props.scheduledCount > 0 && (
          <Pressable
            style={styles.chip}
            hitSlop={{ top: 6, bottom: 6 }}
            accessibilityRole="button"
            onPress={props.onShowScheduled}
          >
            <Icon name="clock" size={13} color={theme.colors.warning} />
            <Text style={styles.chipText}>
              {t(language, "chat.later.pending", { count: String(props.scheduledCount) })}
            </Text>
          </Pressable>
        )}
        {recording ? (
          <View style={styles.recBar} accessibilityLiveRegion="polite">
            <Animated.View style={[styles.recDot, { opacity: reduce ? 1 : pulse }]} />
            <Text
              style={styles.recTime}
              accessibilityLabel={t(language, "chat.rec.time", { time: elapsed(rec.ms) })}
            >
              {elapsed(rec.ms)}
            </Text>
            <Text style={[styles.recHint, rec.cancel && styles.recCancel]}>
              {rec.cancel ? t(language, "chat.rec.cancelNow") : t(language, "chat.rec.slide")}
            </Text>
            {tapMode && (
              <>
                <Pressable
                  style={styles.recBtn}
                  accessibilityRole="button"
                  accessibilityLabel={t(language, "chat.rec.discard")}
                  onPress={() => finishRef.current(true)}
                >
                  <Icon name="trash" size={20} color={theme.colors.danger} />
                </Pressable>
                <Pressable
                  style={styles.recBtn}
                  accessibilityRole="button"
                  accessibilityLabel={t(language, "chat.rec.stop")}
                  onPress={() => finishRef.current()}
                >
                  <Icon name="send" size={20} color={theme.colors.accent} />
                </Pressable>
              </>
            )}
          </View>
        ) : (
          <TextInput
            ref={props.inputRef}
            style={[styles.input, scaledFont({ fontSize: 15 }, scale)]}
            value={props.draft}
            onChangeText={change}
            {...(forced === undefined ? {} : { selection: forced })}
            onSelectionChange={(e) => {
              setSel(e.nativeEvent.selection);
              if (forced !== undefined) setForced(undefined);
            }}
            placeholder={props.placeholder}
            placeholderTextColor={theme.colors.textMuted}
            accessibilityLabel={t(language, "chat.composer.input")}
            multiline
            maxLength={MAX_TEXT_BYTES}
          />
        )}

        <View style={styles.tools}>
          <Pressable
            style={styles.tool}
            accessibilityRole="button"
            accessibilityLabel={t(language, "chat.composer.plus")}
            onPress={() => {
              setClipImage(false);
              void props.clipboardHasImage?.().then(setClipImage, () => undefined);
              setPlus(true);
            }}
          >
            <Icon name="plus" size={20} color={theme.colors.textSecondary} />
          </Pressable>
          <Pressable
            style={[styles.tool, fmtOn && styles.toolOn]}
            accessibilityRole="button"
            accessibilityState={{ selected: fmtOn }}
            accessibilityLabel={t(language, "chat.composer.format")}
            onPress={() => setFmtOn(!fmtOn)}
          >
            <Text style={[styles.aa, fmtOn && styles.aaOn]}>Aa</Text>
          </Pressable>
          <Pressable
            style={styles.tool}
            accessibilityRole="button"
            accessibilityLabel={t(language, "chat.composer.emoji")}
            onPress={() => setEmoji(true)}
          >
            <Icon name="smile" size={20} color={theme.colors.textSecondary} />
          </Pressable>
          <Pressable
            style={styles.tool}
            accessibilityRole="button"
            accessibilityLabel={t(language, "chat.composer.gif")}
            onPress={() => setGif(true)}
          >
            <Text style={styles.gifLabel}>GIF</Text>
          </Pressable>
          <Pressable
            style={styles.tool}
            accessibilityRole="button"
            accessibilityLabel={t(language, "chat.composer.mention")}
            onPress={() => insert("@")}
          >
            <Text style={styles.aa}>@</Text>
          </Pressable>
          {props.editing !== true && (
            <Pressable
              {...(tapMode ? {} : micPan.panHandlers)}
              style={[styles.tool, recording && styles.micOn]}
              accessibilityRole="button"
              accessibilityLabel={
                tapMode
                  ? t(language, recording ? "chat.rec.stop" : "chat.rec.start")
                  : t(language, "chat.composer.mic")
              }
              accessibilityHint={tapMode ? undefined : t(language, "chat.rec.hold")}
              onPress={
                tapMode
                  ? () => {
                      if (recRef.current.active) finishRef.current();
                      else {
                        held.current = true;
                        void beginRef.current();
                      }
                    }
                  : undefined
              }
            >
              <Icon
                name="mic"
                size={22}
                color={recording ? theme.colors.sendOn : theme.colors.textSecondary}
              />
            </Pressable>
          )}
          <View style={styles.spacer} />
          <View style={[styles.send, !canSend && styles.sendOff]}>
            <Pressable
              style={styles.sendMain}
              disabled={!canSend}
              accessibilityRole="button"
              accessibilityState={{ disabled: !canSend }}
              accessibilityLabel={t(language, "chat.send")}
              onPress={props.onSend}
            >
              <Icon name="send" size={20} color={theme.colors.sendOn} />
            </Pressable>
            {props.editing !== true && (
              <Pressable
                style={styles.sendMore}
                disabled={!canSend}
                accessibilityRole="button"
                accessibilityLabel={t(language, "chat.composer.sendMore")}
                onPress={() => setSendMenu(true)}
              >
                <Icon name="chevronDown" size={16} color={theme.colors.sendOn} />
              </Pressable>
            )}
          </View>
        </View>
      </View>

      <MenuSheet
        visible={plus}
        title={t(language, "chat.composer.plus")}
        rows={plusRows}
        onClose={() => setPlus(false)}
      />
      <MenuSheet
        visible={sendMenu}
        title={t(language, "chat.send")}
        rows={sendRows}
        onClose={() => setSendMenu(false)}
      />
      <EmojiSheet
        visible={emoji}
        language={language}
        onClose={() => setEmoji(false)}
        onPick={(e) => {
          insert(e);
          setEmoji(false);
        }}
      />
      <GifSheet
        visible={gif}
        language={language}
        store={props.store}
        onClose={() => setGif(false)}
        onPick={(g) => {
          setGif(false);
          props.onSendGif(g);
        }}
      />
      <ScheduleSheet
        visible={later}
        language={language}
        {...(props.onlineName === undefined ? {} : { onlineName: props.onlineName })}
        onClose={() => setLater(false)}
        onSchedule={props.onSchedule}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    backgroundColor: theme.colors.surfaceDim,
    borderTopWidth: 1,
    borderTopColor: theme.colors.hairline,
  },
  upload: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.hairline,
  },
  pastedThumb: { width: 44, height: 44, borderRadius: 8, backgroundColor: theme.colors.selected },
  uploadText: { flex: 1, minWidth: 0, gap: 3, minHeight: 44, justifyContent: "center" },
  uploadName: { color: theme.colors.text, fontFamily: theme.font.semibold, fontSize: 13 },
  uploadMeta: { color: theme.colors.textMuted, fontFamily: theme.font.body, fontSize: 12 },
  uploadFail: { color: theme.colors.dangerText, fontFamily: theme.font.body, fontSize: 13 },
  uploadBtn: { width: 48, height: 48, alignItems: "center", justifyContent: "center" },
  track: {
    height: 4,
    borderRadius: 2,
    backgroundColor: theme.colors.ringTrack,
    overflow: "hidden",
  },
  fill: { height: 4, backgroundColor: theme.colors.accent },
  mentions: { flexGrow: 0, paddingHorizontal: 10, paddingVertical: 4 },
  mention: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    minHeight: 44,
    paddingHorizontal: 12,
    marginEnd: 6,
    borderRadius: 999,
    backgroundColor: theme.colors.surfaceAlt,
  },
  mentionText: { color: theme.colors.text, fontFamily: theme.font.semibold, fontSize: 13 },
  note: {
    color: theme.colors.warning,
    fontFamily: theme.font.body,
    fontSize: 12.5,
    paddingHorizontal: 14,
    paddingVertical: 4,
  },
  box: { paddingHorizontal: 10, paddingTop: 8, paddingBottom: 6 },
  editing: { flexDirection: "row", alignItems: "center", gap: 6, paddingBottom: 6 },
  editingText: {
    flex: 1,
    color: theme.colors.accentText,
    fontFamily: theme.font.semibold,
    fontSize: 12.5,
  },
  editingX: { width: 48, height: 48, alignItems: "center", justifyContent: "center" },
  fmtScroll: { flexGrow: 0 },
  fmt: { flexDirection: "row", gap: 2, paddingBottom: 6 },
  fmtBtn: {
    width: 40,
    height: 44,
    borderRadius: 9,
    alignItems: "center",
    justifyContent: "center",
  },
  fmtText: { color: theme.colors.textSecondary, fontFamily: theme.font.bold, fontSize: 15 },
  fb: { fontFamily: theme.font.extrabold },
  fi: { fontStyle: "italic" },
  fu: { textDecorationLine: "underline" },
  fs: { textDecorationLine: "line-through" },
  input: {
    minHeight: 44,
    maxHeight: 132,
    borderRadius: 12,
    backgroundColor: theme.colors.surfaceAlt,
    borderWidth: 1,
    borderColor: theme.colors.border,
    color: theme.colors.text,
    fontFamily: theme.font.body,
    fontSize: 15,
    paddingHorizontal: 12,
    paddingVertical: 10,
    textAlignVertical: "top",
  },
  recBar: {
    minHeight: 44,
    borderRadius: 12,
    backgroundColor: theme.colors.surfaceAlt,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 14,
  },
  recDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: theme.colors.danger },
  recTime: { color: theme.colors.text, fontFamily: theme.font.mono, fontSize: 14 },
  recBtn: { width: 48, height: 48, alignItems: "center", justifyContent: "center" },
  recHint: {
    flex: 1,
    color: theme.colors.textMuted,
    fontFamily: theme.font.body,
    fontSize: 13,
    textAlign: "center",
  },
  recCancel: { color: theme.colors.danger, fontFamily: theme.font.bold },
  tools: { flexDirection: "row", alignItems: "center", gap: 2, marginTop: 6 },
  tool: { width: 42, height: 48, borderRadius: 11, alignItems: "center", justifyContent: "center" },
  toolOn: { backgroundColor: theme.colors.selected },
  aa: { color: theme.colors.textSecondary, fontFamily: theme.font.bold, fontSize: 15 },
  aaOn: { color: theme.colors.text },
  gifLabel: {
    color: theme.colors.textSecondary,
    fontFamily: theme.font.extrabold,
    fontSize: 11,
    letterSpacing: 0.5,
  },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    minHeight: 36,
    paddingHorizontal: 8,
    marginStart: 4,
    borderRadius: 10,
    backgroundColor: theme.colors.warningSurface,
  },
  chipText: { color: theme.colors.warningText, fontFamily: theme.font.semibold, fontSize: 11.5 },
  spacer: { flex: 1 },
  micOn: { backgroundColor: theme.colors.danger },
  send: {
    flexDirection: "row",
    height: 48,
    borderRadius: 14,
    backgroundColor: theme.colors.accent,
    overflow: "hidden",
  },
  sendOff: { opacity: 0.45 },
  sendMain: { width: 52, height: 48, alignItems: "center", justifyContent: "center" },
  sendMore: {
    width: 36,
    height: 48,
    alignItems: "center",
    justifyContent: "center",
    borderStartWidth: 1,
    borderStartColor: "rgba(0,0,0,0.2)",
  },
});
