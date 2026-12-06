// A chat attachment shown by what it is: a photo or GIF as a picture, a voice note as a play row,
// a video clip as a card, anything else as a file card with its state. A failed or interrupted
// transfer keeps the shape of what it was (an empty picture frame, a voice row) and says why in
// words, instead of a bare "failed: interrupted".
import { useAudioPlayer, useAudioPlayerStatus } from "expo-audio";
import { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { Platform } from "react-native";
import type { AttachmentView } from "@/lib/chat-model";
import { canPlayAudio, type MediaCache, type MediaResult } from "@/lib/chat-media";
import { formatSize, type ChatMessage, type Transfer } from "@/lib/chat-store";
import { transferLine } from "@/lib/chat-view";
import { elapsed } from "@/lib/collab-ui";
import { type Language, t } from "@/lib/i18n";
import { theme } from "@/lib/theme";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Icon } from "../Icon";
import { DirModal } from "../DirModal";

type Props = {
  view: AttachmentView;
  message: ChatMessage;
  language: Language;
  cache: MediaCache;
  busy: boolean;
  onAccept(xfer: string): void;
  onDecline(xfer: string): void;
  onLongPress(): void;
};

/** Loads a transfer's media once and reports it; `retry` loads again after a failure. */
function useMedia(cache: MediaCache, xfer: string, enabled: boolean) {
  const [state, setState] = useState<
    { phase: "idle" } | { phase: "loading" } | ({ phase: "done" } & MediaResult)
  >({ phase: "idle" });
  const load = useCallback(() => {
    setState({ phase: "loading" });
    void cache.get(xfer).then((r) => setState({ phase: "done", ...r }));
  }, [cache, xfer]);
  useEffect(() => {
    if (enabled) load();
  }, [enabled, load]);
  return { state, retry: load };
}

const BARS = 28;
/** A steady pseudo-waveform from the transfer id, so each note keeps its own shape. */
function barHeights(seed: string): { id: string; h: number; at: number }[] {
  let h = 2166136261;
  for (const ch of seed) h = Math.imul(h ^ (ch.codePointAt(0) ?? 0), 16777619) >>> 0;
  return Array.from({ length: BARS }, (_, n) => {
    h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
    return { id: `bar${n}`, h: 6 + (h % 16), at: n / BARS };
  });
}

function VoicePlayer(props: { uri: string; seed: string; language: Language }) {
  const player = useAudioPlayer(props.uri);
  const status = useAudioPlayerStatus(player);
  const heights = barHeights(props.seed);
  const playing = status.playing;
  const total = Number.isFinite(status.duration) ? status.duration : 0;
  const played = total > 0 ? status.currentTime / total : 0;
  return (
    <View style={styles.voiceRow}>
      <Pressable
        style={styles.playButton}
        accessibilityRole="button"
        accessibilityLabel={t(props.language, playing ? "chat.att.pause" : "chat.att.play")}
        hitSlop={8}
        onPress={() => {
          if (playing) player.pause();
          else {
            if (total > 0 && status.currentTime >= total - 0.05) void player.seekTo(0);
            player.play();
          }
        }}
      >
        <Icon name={playing ? "pause" : "play"} size={15} color={theme.colors.sendOn} />
      </Pressable>
      <View style={styles.wave} accessibilityElementsHidden importantForAccessibility="no">
        {heights.map((b) => (
          <View
            key={b.id}
            style={[styles.bar, { height: b.h }, b.at < played && styles.barPlayed]}
          />
        ))}
      </View>
      <Text style={styles.time}>
        {elapsed((playing || played > 0 ? status.currentTime : total) * 1000)}
      </Text>
    </View>
  );
}

function ImageView(props: { uri: string; language: Language; onLongPress(): void }) {
  const [full, setFull] = useState(false);
  const [ratio, setRatio] = useState<number | undefined>();
  const insets = useSafeAreaInsets();
  const width = 240;
  const height = ratio === undefined ? 170 : Math.max(60, Math.min(320, width / ratio));
  return (
    <>
      <Pressable
        accessibilityRole="imagebutton"
        accessibilityLabel={t(props.language, "chat.att.imageOpen")}
        onPress={() => setFull(true)}
        onLongPress={props.onLongPress}
      >
        <Image
          source={{ uri: props.uri }}
          style={[styles.image, { width, height }]}
          resizeMode="cover"
          onLoad={(e) => {
            const { width: w, height: h } = e.nativeEvent.source;
            if (w > 0 && h > 0) setRatio(w / h);
          }}
        />
      </Pressable>
      <DirModal
        visible={full}
        transparent
        statusBarTranslucent
        onRequestClose={() => setFull(false)}
      >
        <View style={styles.full}>
          <ScrollView
            maximumZoomScale={4}
            minimumZoomScale={1}
            centerContent
            contentContainerStyle={styles.fullContent}
          >
            <Image source={{ uri: props.uri }} style={styles.fullImage} resizeMode="contain" />
          </ScrollView>
          <Pressable
            style={[styles.fullClose, { top: insets.top + 8 }]}
            accessibilityRole="button"
            accessibilityLabel={t(props.language, "chat.sheet.close")}
            onPress={() => setFull(false)}
          >
            <Icon name="close" size={22} color={theme.colors.text} />
          </Pressable>
        </View>
      </DirModal>
    </>
  );
}

/** Accept / Decline for an incoming offer of any kind (a clip, a picture or a file): offers expire. */
function OfferButtons(props: {
  transfer: Transfer;
  language: Language;
  busy: boolean;
  onAccept(xfer: string): void;
  onDecline(xfer: string): void;
}) {
  const x = props.transfer;
  if (x.direction !== "in" || x.state !== "offered") return null;
  return (
    <View style={styles.buttons}>
      <Pressable
        style={[styles.btn, styles.accept, props.busy && styles.disabled]}
        disabled={props.busy}
        accessibilityRole="button"
        accessibilityState={{ disabled: props.busy }}
        onPress={() => props.onAccept(x.xfer)}
      >
        <Text style={styles.acceptText}>{t(props.language, "chat.file.accept")}</Text>
      </Pressable>
      <Pressable
        style={[styles.btn, props.busy && styles.disabled]}
        disabled={props.busy}
        accessibilityRole="button"
        accessibilityState={{ disabled: props.busy }}
        onPress={() => props.onDecline(x.xfer)}
      >
        <Text style={styles.btnText}>{t(props.language, "chat.file.decline")}</Text>
      </Pressable>
    </View>
  );
}

function Progress(props: { transfer: Transfer; language: Language }) {
  const { transfer: x } = props;
  if (x.state !== "streaming" && x.state !== "accepted") return null;
  const pct = x.size > 0 ? Math.min(100, Math.round((x.received / x.size) * 100)) : 0;
  return (
    <View
      style={styles.track}
      accessibilityRole="progressbar"
      accessibilityLabel={t(props.language, "chat.att.progressA11y", { percent: String(pct) })}
      accessibilityValue={{ min: 0, max: 100, now: pct }}
    >
      <View style={[styles.fill, { width: `${pct}%` }]} />
    </View>
  );
}

export function AttachmentCard(props: Props) {
  const { view, language } = props;
  const xfer = view.kind === "waiting" ? "" : view.transfer.xfer;
  const wantsMedia =
    view.kind !== "waiting" && view.kind !== "file" && view.kind !== "video" && view.ready;
  const media = useMedia(props.cache, xfer, wantsMedia);

  if (view.kind === "waiting") {
    return (
      <View style={styles.card}>
        <Icon name="file" size={20} color={theme.colors.textMuted} />
        <Text style={styles.cardText} numberOfLines={2}>
          {t(language, "chat.att.waiting", { name: view.name.replace(/^📎\s*/, "") })}
        </Text>
      </View>
    );
  }

  if (view.kind === "file") {
    const x = view.transfer;
    return (
      <View style={styles.fileCard}>
        <View style={styles.fileHead}>
          <View style={styles.fileIcon}>
            <Icon name="file" size={18} color={theme.colors.textSecondary} />
          </View>
          <View style={styles.fileInfo}>
            <Text style={styles.fileName} numberOfLines={1}>
              {x.name}
            </Text>
            <Text style={styles.cardMeta}>{formatSize(x.size)}</Text>
          </View>
        </View>
        <Text style={styles.cardMeta}>{transferLine(x, language)}</Text>
        <Progress transfer={x} language={language} />
        <OfferButtons
          transfer={x}
          language={language}
          busy={props.busy}
          onAccept={props.onAccept}
          onDecline={props.onDecline}
        />
      </View>
    );
  }

  const x = view.transfer;
  const note = notReadyNote(x, language);
  const offer = (
    <OfferButtons
      transfer={x}
      language={language}
      busy={props.busy}
      onAccept={props.onAccept}
      onDecline={props.onDecline}
    />
  );

  if (view.kind === "voice") {
    const unsupported =
      media.state.phase === "done" &&
      media.state.ok &&
      !canPlayAudio(media.state.mime, Platform.OS);
    return (
      <View style={styles.voiceCard}>
        <Text style={styles.voiceLabel}>{t(language, "chat.att.voice")}</Text>
        {media.state.phase === "done" && media.state.ok && !unsupported ? (
          <VoicePlayer uri={media.state.uri} seed={x.xfer} language={language} />
        ) : (
          <Pressable
            style={styles.voiceRow}
            disabled={media.state.phase === "loading" || !view.ready}
            accessibilityRole="button"
            accessibilityLabel={t(language, "chat.att.voice")}
            onPress={media.retry}
            onLongPress={props.onLongPress}
          >
            <View style={[styles.playButton, styles.playOff]}>
              {media.state.phase === "loading" ? (
                <ActivityIndicator size="small" color={theme.colors.textMuted} />
              ) : (
                <Icon name="play" size={15} color={theme.colors.textMuted} />
              )}
            </View>
            <Text style={styles.cardMeta} numberOfLines={3}>
              {unsupported
                ? t(language, "chat.att.unsupportedAudio")
                : (note ??
                  (media.state.phase === "loading"
                    ? t(language, "chat.att.loading")
                    : t(language, "chat.att.unavailable")))}
            </Text>
          </Pressable>
        )}
        {offer}
      </View>
    );
  }

  if (view.kind === "video") {
    return (
      <View style={styles.card}>
        <Icon name="video" size={20} color={theme.colors.textSecondary} />
        <View style={styles.fileInfo}>
          <Text style={styles.fileName}>{t(language, "chat.att.video")}</Text>
          <Text style={styles.cardMeta}>
            {note ?? `${formatSize(x.size)} · ${t(language, "chat.att.videoNote")}`}
          </Text>
          {offer}
        </View>
      </View>
    );
  }

  // image
  if (media.state.phase === "done" && media.state.ok) {
    return <ImageView uri={media.state.uri} language={language} onLongPress={props.onLongPress} />;
  }
  return (
    <View style={styles.imageBox}>
      <Pressable
        style={styles.frame}
        disabled={!view.ready || media.state.phase === "loading"}
        accessibilityRole="button"
        accessibilityLabel={t(language, "chat.att.image")}
        onPress={media.retry}
        onLongPress={props.onLongPress}
      >
        {media.state.phase === "loading" ? (
          <ActivityIndicator color={theme.colors.textMuted} />
        ) : (
          <>
            <Icon name="image" size={26} color={theme.colors.textMuted} />
            <Text style={styles.frameText} numberOfLines={4}>
              {note ?? t(language, "chat.att.unavailable")}
            </Text>
          </>
        )}
      </Pressable>
      {offer}
    </View>
  );
}

/** Why a clip or picture cannot be shown yet; undefined when it can (or the laptop will tell). */
export function notReadyNote(x: Transfer, language: Language): string | undefined {
  if (x.direction === "out") return undefined;
  if (x.state === "done") return undefined;
  if (x.state === "failed") return t(language, "chat.att.interrupted", { login: x.peer });
  if (x.state === "declined") return t(language, "chat.att.declined");
  if (x.state === "offered") return t(language, "chat.att.notYet");
  return t(language, "chat.att.accepting", {
    received: formatSize(x.received),
    size: formatSize(x.size),
  });
}

const styles = StyleSheet.create({
  card: { flexDirection: "row", alignItems: "center", gap: 10, minWidth: 180, paddingVertical: 2 },
  cardText: {
    flex: 1,
    color: theme.colors.textSecondary,
    fontFamily: theme.font.body,
    fontSize: 13,
  },
  cardMeta: {
    color: theme.colors.textMuted,
    fontFamily: theme.font.body,
    fontSize: 12,
    flexShrink: 1,
  },
  fileCard: { gap: 6, minWidth: 220 },
  fileHead: { flexDirection: "row", alignItems: "center", gap: 10 },
  fileIcon: {
    width: 40,
    height: 40,
    borderRadius: 10,
    backgroundColor: theme.colors.surface,
    alignItems: "center",
    justifyContent: "center",
  },
  fileInfo: { flex: 1, minWidth: 0 },
  fileName: { color: theme.colors.text, fontFamily: theme.font.bold, fontSize: 13.5 },
  buttons: { flexDirection: "row", gap: 8 },
  btn: {
    minHeight: 44,
    paddingHorizontal: 14,
    borderRadius: 10,
    justifyContent: "center",
    backgroundColor: theme.colors.surface,
  },
  btnText: { color: theme.colors.text, fontFamily: theme.font.semibold, fontSize: 13 },
  accept: { backgroundColor: theme.colors.success },
  acceptText: { color: theme.colors.onSuccess, fontFamily: theme.font.bold, fontSize: 13 },
  disabled: { opacity: 0.5 },
  track: {
    height: 4,
    borderRadius: 2,
    backgroundColor: theme.colors.ringTrack,
    overflow: "hidden",
  },
  fill: { height: 4, backgroundColor: theme.colors.accent },
  image: { borderRadius: 12, backgroundColor: theme.colors.surface },
  imageBox: { gap: 6 },
  frame: {
    width: 220,
    height: 140,
    borderRadius: 12,
    backgroundColor: theme.colors.surface,
    borderWidth: 1,
    borderColor: theme.colors.hairline,
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    padding: 12,
  },
  frameText: {
    color: theme.colors.textMuted,
    fontFamily: theme.font.body,
    fontSize: 12,
    textAlign: "center",
  },
  full: { flex: 1, backgroundColor: theme.colors.dimGround, justifyContent: "center" },
  fullImage: { width: "100%", height: "100%" },
  fullContent: { flexGrow: 1, justifyContent: "center" },
  fullClose: {
    position: "absolute",
    end: 8,
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.colors.scrim,
  },
  voiceCard: { gap: 4, minWidth: 220 },
  voiceLabel: { color: theme.colors.textMuted, fontFamily: theme.font.semibold, fontSize: 11 },
  voiceRow: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 44 },
  playButton: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: theme.colors.accent,
    alignItems: "center",
    justifyContent: "center",
  },
  playOff: { backgroundColor: theme.colors.surface },
  // The waveform takes what the duration leaves: bars shrink, never overflow into it.
  wave: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    height: 24,
    overflow: "hidden",
  },
  bar: {
    flex: 1,
    minWidth: 1,
    maxWidth: 3,
    borderRadius: 2,
    backgroundColor: theme.colors.textDim,
  },
  barPlayed: { backgroundColor: theme.colors.accent },
  time: {
    color: theme.colors.textSecondary,
    fontFamily: theme.font.mono,
    fontSize: 11.5,
    minWidth: 44,
    flexShrink: 0,
  },
});
