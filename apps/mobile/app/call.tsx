// B2 Task 3: the phone's call screen, styled after design/collab/Phone-Call.dc.html. Every
// decision lives in src/lib/call-store.ts (unit-tested); this file only draws its state and
// forwards taps. Calls start only from a tap on this screen — never from a route parameter or
// deep link: `?to=<login>&kind=` (a chat's call button) only opens a confirm panel whose
// Start tap places the call. Leaving the screen hangs up (store.close).
import Constants from "expo-constants";
import { callToAccept } from "@/lib/call-accept";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AppState,
  findNodeHandle,
  type HostComponent,
  NativeModules,
  Platform,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TouchableOpacity,
  View,
  type ViewProps,
} from "react-native";
import { Avatar } from "@/components/Avatar";
import {
  CaptionBar,
  CaptionsSheet,
  ExtraControls,
  FloatLayer,
  HandBadge,
  HandNote,
  useExtras,
  useHandAlert,
} from "@/components/CallExtrasLayer";
import { WidePanel } from "@/components/WidePanel";
import { WideShell } from "@/components/WideShell";
import {
  type ActiveCall,
  type CallScreenState,
  createCallStore,
  END_KEY,
  filterCallHistory,
  HISTORY_FILTERS,
  type HistoryFilter,
  type IncomingCall,
  isMissedCall,
  screenShareSupported,
  talkTime,
} from "@/lib/call-store";
import { createCallPip, loadPipNative } from "@/lib/call-pip";
import { SELF_KEY } from "@/lib/call-extras-store";
import { fileCaptionStore } from "@/lib/call-captions-file";
import { createSpeechRecognizer, loadSpeechNative } from "@/lib/call-speech";
import { confirmTarget, trackSeen } from "@/lib/call-view";
import { dayTime, elapsed } from "@/lib/collab-ui";
import { type Language, t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { createNativeCallMedia } from "@/lib/native-webrtc";
import { useAuthSession, useRpcClient } from "@/lib/rpc-context";
import { theme } from "@/lib/theme";

// Declared locally, not imported from `@types/node` (as in native-speaker.ts).
declare function require(id: string): unknown;
type WebRtcModule = typeof import("react-native-webrtc");

// react-native-webrtc is loaded on first use, not at import: the native module
// only initialises once someone opens the call screen.
let webrtc: WebRtcModule | undefined;
function loadWebRtc(): WebRtcModule {
  webrtc ??= require("react-native-webrtc") as WebRtcModule;
  return webrtc;
}

function RTCView(props: React.ComponentProps<WebRtcModule["RTCView"]>) {
  const View = loadWebRtc().RTCView;
  return <View {...props} />;
}

// Typed `HostComponent<unknown>` by the package; it is an RPSystemBroadcastPickerView.
function BroadcastPicker({ pickerRef, ...props }: ViewProps & { pickerRef: React.Ref<never> }) {
  const Picker = loadWebRtc().ScreenCapturePickerView as unknown as HostComponent<ViewProps>;
  return <Picker {...props} ref={pickerRef} />;
}

export default function CallRoute() {
  const language = useLanguage();
  return (
    <WideShell>
      <WidePanel title={t(language, "call.title")}>
        <CallScreen />
      </WidePanel>
    </WideShell>
  );
}

function CallScreen() {
  const language = useLanguage();
  const client = useRpcClient();
  const authSession = useAuthSession();
  const extra = Constants.expoConfig?.extra;
  // iOS screen share (build flag collab.iosScreenShare): the ReplayKit
  // broadcast is started from the system picker, opened through this view.
  const iosPicker = Platform.OS === "ios" && screenShareSupported("ios", extra);
  const pickerRef = useRef(null);
  const store = useMemo(() => {
    const showBroadcastPicker = () => {
      const tag = findNodeHandle(pickerRef.current);
      const manager = NativeModules.ScreenCapturePickerViewManager as
        | { show(tag: number): void }
        | undefined;
      if (tag !== null) manager?.show(tag);
    };
    const media = createNativeCallMedia({
      platform: Platform.OS,
      extra,
      ...(iosPicker ? { showBroadcastPicker } : {}),
    });
    return createCallStore({
      client,
      media,
      appState: AppState,
      // The idle lock pauses while a call is live (it would drop the call's bridge).
      onCallActive: (on) => authSession.setCallActive(on),
      onCallConfirmed: () => authSession.callConfirmed(),
      onBeforeLock: (fn) => authSession.onBeforeLock(fn),
      // Captions of my own speech, on this phone (Android's on-device recognizer; never a server).
      recognizer: createSpeechRecognizer(loadSpeechNative(Platform.OS)),
      captionStore: fileCaptionStore,
      // Android picture-in-picture: leaving the app during a call shrinks it instead of hanging up.
      pip: createCallPip(loadPipNative(Platform.OS)),
    });
  }, [client, authSession, extra, iosPicker]);
  const [view, setView] = useState<CallScreenState>(store.get());
  const [refreshing, setRefreshing] = useState(false);
  const router = useRouter();
  const params = useLocalSearchParams<{ to?: string; kind?: string; accept?: string }>();
  const [dismissed, setDismissed] = useState<string | undefined>(undefined);
  const [historyFilter, setHistoryFilter] = useState<HistoryFilter>("all");
  const now = useNow();
  // The store keeps no start times: the screen times from when it first saw a ring / connect.
  const [seen, setSeen] = useState<Record<string, number>>({});
  const seenIds = [
    ...view.incoming.map((c) => c.call),
    ...(view.active?.phase === "connected" ? [`connected:${view.active.call}`] : []),
  ].join(",");
  useEffect(() => {
    setSeen((prev) => trackSeen(prev, seenIds === "" ? [] : seenIds.split(","), Date.now()));
  }, [seenIds]);

  // "Accept" from a call notification: answer that call once it rings here, once.
  const accepted = useRef(new Set<string>());
  const acceptParam = typeof params.accept === "string" ? params.accept : undefined;
  useEffect(() => {
    const id = callToAccept(acceptParam, view.incoming, accepted.current);
    if (id === undefined) return;
    accepted.current.add(id);
    void store.accept(id);
  }, [acceptParam, view.incoming, store]);

  useFocusEffect(
    useCallback(() => {
      const unsubscribe = store.subscribe(setView);
      store.open();
      setView(store.get());
      return () => {
        unsubscribe();
        store.close();
      };
    }, [store]),
  );

  const refresh = useCallback(() => {
    setRefreshing(true);
    store.refresh();
    setTimeout(() => setRefreshing(false), 250);
  }, [store]);

  const picker = iosPicker ? <BroadcastPicker pickerRef={pickerRef} style={styles.picker} /> : null;
  const paramKey = `${params.to ?? ""}|${params.kind ?? ""}`;
  const target =
    dismissed === paramKey ? undefined : confirmTarget(params.to, params.kind, view.contacts);
  const notices = (
    <>
      {view.banner !== undefined && <Text style={styles.banner}>{t(language, view.banner)}</Text>}
      {view.error !== undefined && (
        <Text selectable style={styles.error}>
          {t(language, view.error)}
        </Text>
      )}
    </>
  );

  if (view.active !== undefined) {
    const since = seen[`connected:${view.active.call}`];
    return (
      <>
        <ActiveCallView
          active={view.active}
          state={view}
          language={language}
          store={store}
          timer={since === undefined ? undefined : elapsed(now - since)}
        />
        {picker}
      </>
    );
  }

  const ring = view.incoming[0];
  if (ring !== undefined) {
    const since = seen[ring.call];
    return (
      <IncomingView
        call={ring}
        more={view.incoming.slice(1)}
        pending={view.pending}
        timer={elapsed(since === undefined ? 0 : now - since)}
        language={language}
        onAccept={(id) => void store.accept(id)}
        onDecline={(id) => void store.decline(id)}
      >
        {notices}
      </IncomingView>
    );
  }

  if (target !== undefined) {
    return (
      <View style={styles.center}>
        <Avatar login={target.login} name={target.name} size={120} />
        <Text style={styles.bigName}>{target.name ?? `@${target.displayLogin}`}</Text>
        <Text style={styles.secondary}>
          {t(language, target.kind === "video" ? "call.confirm.video" : "call.confirm.audio", {
            login: target.displayLogin,
          })}
        </Text>
        {notices}
        <View style={styles.spacer} />
        <View style={styles.bigActions}>
          <RoundAction
            label={t(language, "call.cancel")}
            glyph="✕"
            color={theme.colors.selected}
            glyphColor={theme.colors.text}
            onPress={() => {
              setDismissed(paramKey);
              if (router.canGoBack()) router.back();
            }}
          />
          <RoundAction
            label={t(language, "call.start")}
            glyph="✆"
            color={theme.colors.success}
            disabled={view.pending}
            onPress={() => {
              setDismissed(paramKey);
              void store.start(target.login, target.kind);
            }}
          />
        </View>
      </View>
    );
  }

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={refresh}
          tintColor={theme.colors.primary}
        />
      }
    >
      {view.phase === "loading" && <Text style={styles.meta}>{t(language, "call.loading")}</Text>}
      {notices}

      {view.elsewhere.map((c) => (
        <View key={c.call} style={styles.card}>
          <Text style={styles.rowText}>{t(language, "call.elsewhere")}</Text>
          <Text style={styles.meta}>{c.members.map((m) => `@${m}`).join(", ")}</Text>
          <View style={styles.actions}>
            {c.device === "desktop" && (
              <Pill
                label={t(language, "call.handoff.join")}
                disabled={view.pending}
                onPress={() => void store.moveHere(c.call)}
              />
            )}
            <Pill
              label={t(language, "call.hangup")}
              danger
              onPress={() => void store.hangupCall(c.call)}
            />
          </View>
        </View>
      ))}

      <View style={[styles.card, styles.line]}>
        <Text style={styles.rowText}>{t(language, "call.dnd")}</Text>
        <Switch value={view.dnd} onValueChange={(on) => void store.setDnd(on)} />
      </View>

      <Text style={styles.label}>{t(language, "call.contacts")}</Text>
      {view.contacts.length === 0 && view.phase === "ready" && (
        <Text style={styles.meta}>{t(language, "call.noContacts")}</Text>
      )}
      {view.contacts.map((c) => (
        <View key={c.login} style={styles.line}>
          <Avatar login={c.login} name={c.name} size={40} />
          <View style={styles.grow}>
            <Text style={styles.rowTitle} numberOfLines={1}>
              {c.name ?? `@${c.displayLogin}`}
            </Text>
            {c.name !== undefined && <Text style={styles.meta}>{`@${c.displayLogin}`}</Text>}
          </View>
          <Pill
            label={t(language, "call.voice")}
            disabled={view.pending}
            onPress={() => void store.start(c.login, "audio")}
          />
          <Pill
            label={t(language, "call.video")}
            disabled={view.pending}
            onPress={() => void store.start(c.login, "video")}
          />
        </View>
      ))}

      {view.history.length > 0 && <Text style={styles.label}>{t(language, "call.history")}</Text>}
      {view.history.length > 0 && (
        <View style={styles.filters} accessibilityRole="tablist">
          {HISTORY_FILTERS.map((f) => {
            const n = f === "missed" ? view.history.filter(isMissedCall).length : 0;
            const label = t(language, `call.filter.${f}`) + (n > 0 ? ` (${n})` : "");
            return (
              <TouchableOpacity
                key={f}
                accessibilityRole="tab"
                accessibilityState={{ selected: historyFilter === f }}
                style={[styles.filter, historyFilter === f && styles.filterOn]}
                onPress={() => setHistoryFilter(f)}
              >
                <Text style={[styles.filterText, historyFilter === f && styles.filterTextOn]}>
                  {label}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>
      )}
      {filterCallHistory(view.history, historyFilter).map((r) => (
        <View key={r.call} style={styles.line}>
          <Avatar login={r.peer} size={32} />
          <View style={styles.grow}>
            <Text style={styles.rowText}>
              {`${t(language, r.direction === "in" ? "call.historyIn" : "call.historyOut", {
                login: r.peer,
              })} · ${t(language, `call.kind.${r.kind}`)}`}
            </Text>
            <Text
              style={[
                styles.time,
                (r.outcome === "missed" || r.outcome === "declined") && styles.dangerText,
              ]}
            >
              {`${dayTime(r.endedAt, now, language)} · ${t(language, END_KEY[r.outcome])}${
                talkTime(r) === "" ? "" : ` · ${talkTime(r)}`
              }${r.screen === true ? ` · ${t(language, "call.screenShared")}` : ""}`}
            </Text>
          </View>
          <Pill
            label={t(language, "call.callBack")}
            disabled={view.pending}
            onPress={() => void store.start(r.peer, "audio")}
          />
          <Pill
            label={t(language, "call.video")}
            disabled={view.pending}
            onPress={() => void store.start(r.peer, "video")}
          />
        </View>
      ))}
    </ScrollView>
  );
}

/** A clock for the timers: ticks every second while the screen is up. */
function useNow(): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  return now;
}

function IncomingView(props: {
  call: IncomingCall;
  more: IncomingCall[];
  pending: boolean;
  timer: string;
  language: Language;
  onAccept(call: string): void;
  onDecline(call: string): void;
  children: React.ReactNode;
}) {
  const { call, language } = props;
  return (
    <View style={styles.center}>
      <View style={styles.ring}>
        <Avatar login={call.caller} size={120} />
      </View>
      <Text style={styles.bigName}>@{call.caller}</Text>
      <Text style={styles.secondary}>
        {t(language, call.kind === "video" ? "call.ring.video" : "call.ring.audio")}
      </Text>
      {call.others.length > 0 && (
        <Text style={styles.meta}>
          {t(language, "call.incoming.group", {
            others: call.others.map((m) => `@${m}`).join(", "),
          })}
        </Text>
      )}
      <Text style={styles.timerRing}>{t(language, "call.ringingFor", { time: props.timer })}</Text>
      {props.children}
      {props.more.map((c) => (
        <Text key={c.call} style={styles.meta}>
          {t(language, c.kind === "video" ? "call.incoming.video" : "call.incoming.audio", {
            login: c.caller,
          })}
        </Text>
      ))}
      <View style={styles.spacer} />
      <View style={styles.bigActions}>
        <RoundAction
          label={t(language, "call.decline")}
          glyph="✕"
          color={theme.colors.danger}
          disabled={props.pending}
          onPress={() => props.onDecline(call.call)}
        />
        <RoundAction
          label={t(language, "call.accept")}
          glyph="✆"
          color={theme.colors.success}
          disabled={props.pending}
          onPress={() => props.onAccept(call.call)}
        />
      </View>
    </View>
  );
}

function ActiveCallView(props: {
  active: ActiveCall;
  state: CallScreenState;
  language: Language;
  store: ReturnType<typeof createCallStore>;
  timer: string | undefined;
}) {
  const { active, state, language, store } = props;
  const names = active.members.map((m) => `@${m.login}`).join(", ");
  const { extras, captions } = useExtras(store);
  useHandAlert(extras, language);
  const [sheet, setSheet] = useState(false);
  const handLabel = t(language, "call.hand.badge");
  return (
    <View style={styles.container}>
      <View style={styles.callHead}>
        <View style={styles.grow}>
          <Text style={styles.rowTitle} numberOfLines={1}>
            {names}
          </Text>
          <Text style={[styles.time, active.phase === "connected" && styles.successText]}>
            {active.phase === "connected" && props.timer !== undefined
              ? props.timer
              : `${t(language, "call.phase.ringing")} · ${t(language, `call.kind.${active.kind}`)}`}
          </Text>
        </View>
      </View>
      {state.error !== undefined && (
        <Text selectable style={[styles.error, styles.pad]}>
          {t(language, state.error)}
        </Text>
      )}
      <View style={styles.grid}>
        {active.members.map((m) => {
          const peer = active.peers.find((p) => p.login === m.login);
          const status =
            peer !== undefined
              ? t(language, `call.peer.${peer.state}`)
              : m.status !== undefined
                ? t(language, `call.member.${m.status}`)
                : "";
          return (
            <View
              key={m.login}
              style={[styles.tile, peer?.state === "connected" && styles.tileLive]}
            >
              {peer?.url !== undefined ? (
                <RTCView streamURL={peer.url} style={styles.fill} objectFit="cover" />
              ) : (
                <Avatar login={m.login} size={72} ring={theme.colors.surfaceAlt} />
              )}
              <Text style={styles.chip} numberOfLines={1}>
                {status === ""
                  ? `@${m.login}`
                  : t(language, "call.tileStatus", { login: m.login, status })}
              </Text>
              {extras.hands.includes(m.login) && <HandBadge label={`@${m.login}: ${handLabel}`} />}
            </View>
          );
        })}
        <View style={[styles.tile, styles.tileWide]}>
          {active.localUrl !== undefined && active.cam ? (
            <RTCView streamURL={active.localUrl} style={styles.fill} objectFit="cover" mirror />
          ) : (
            <Text style={styles.youGlyph}>{t(language, "call.you")}</Text>
          )}
          {extras.hands.includes(SELF_KEY) && (
            <HandBadge label={`${t(language, "call.you")}: ${handLabel}`} />
          )}
          <Text style={styles.chip} numberOfLines={1}>
            {[
              t(language, "call.you"),
              ...(active.mic ? [] : [t(language, "call.tag.muted")]),
              ...(active.cam ? [] : [t(language, "call.tag.camOff")]),
            ].join(" · ")}
          </Text>
        </View>
        <FloatLayer floats={extras.floats} />
      </View>
      {extras.note !== undefined && <HandNote login={extras.note.login} language={language} />}
      <CaptionBar extras={extras} captions={captions} language={language} />
      <ExtraControls
        language={language}
        extras={extras}
        captions={captions}
        canFlip={active.cam}
        onReact={(e) => store.extras.react(e)}
        onHand={() => store.extras.toggleHand()}
        onFlip={() => store.flipCamera()}
        onCaptions={() => setSheet(true)}
      />
      <CaptionsSheet
        visible={sheet}
        language={language}
        captions={captions}
        controller={store.captions}
        onClose={() => setSheet(false)}
      />
      <View style={styles.controls}>
        <Control
          label={t(language, active.mic ? "call.mute" : "call.unmute")}
          glyph={active.mic ? "🎙" : "🔇"}
          inverted={!active.mic}
          onPress={() => store.toggleMic()}
        />
        <Control
          label={t(language, active.cam ? "call.camOff" : "call.camOn")}
          glyph="▶︎"
          inverted={!active.cam}
          onPress={() => void store.toggleCam()}
        />
        {state.canShareScreen && (
          <Control
            label={t(language, active.screen ? "call.stopShare" : "call.shareScreen")}
            glyph="▭"
            inverted={active.screen}
            onPress={() => void store.toggleScreen()}
          />
        )}
        <Control
          label={t(language, "call.handoff.moveToLaptop")}
          glyph="⇄"
          onPress={() => store.moveToLaptop()}
        />
        <Control
          label={t(language, "call.hangup")}
          glyph="✕"
          danger
          onPress={() => store.hangup()}
        />
      </View>
    </View>
  );
}

function Control(props: {
  label: string;
  glyph: string;
  onPress: () => void;
  inverted?: boolean;
  danger?: boolean;
}) {
  return (
    <TouchableOpacity
      style={[
        styles.control,
        props.inverted && styles.controlInverted,
        props.danger && styles.controlDanger,
      ]}
      onPress={props.onPress}
      accessibilityRole="button"
      accessibilityLabel={props.label}
    >
      <Text
        style={[
          styles.controlGlyph,
          (props.inverted || props.danger) && { color: theme.colors.ground },
        ]}
      >
        {props.glyph}
      </Text>
    </TouchableOpacity>
  );
}

function RoundAction(props: {
  label: string;
  glyph: string;
  color: string;
  glyphColor?: string;
  onPress: () => void;
  disabled?: boolean;
}) {
  return (
    <View style={styles.roundWrap}>
      <TouchableOpacity
        style={[styles.round, { backgroundColor: props.color }, props.disabled && styles.disabled]}
        disabled={props.disabled}
        onPress={props.onPress}
        accessibilityRole="button"
        accessibilityLabel={props.label}
      >
        <Text style={[styles.roundGlyph, { color: props.glyphColor ?? theme.colors.ground }]}>
          {props.glyph}
        </Text>
      </TouchableOpacity>
      <Text style={styles.roundLabel}>{props.label}</Text>
    </View>
  );
}

function Pill(props: { label: string; onPress: () => void; danger?: boolean; disabled?: boolean }) {
  return (
    <TouchableOpacity
      style={[styles.pill, props.danger && styles.pillDanger, props.disabled && styles.disabled]}
      disabled={props.disabled}
      onPress={props.onPress}
      accessibilityRole="button"
    >
      <Text style={[styles.pillText, props.danger && { color: theme.colors.ground }]}>
        {props.label}
      </Text>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: theme.colors.ground },
  content: { padding: 16, gap: 12 },
  center: {
    flex: 1,
    backgroundColor: theme.colors.ground,
    alignItems: "center",
    paddingTop: 80,
    paddingBottom: 48,
    paddingHorizontal: 24,
    gap: 14,
  },
  ring: {
    borderRadius: 72,
    padding: 12,
    backgroundColor: theme.colors.successQuiet,
  },
  bigName: {
    color: theme.colors.text,
    fontFamily: theme.font.bold,
    fontSize: 26,
    fontWeight: theme.font.weight.bold,
    marginTop: 14,
    textAlign: "center",
  },
  secondary: {
    color: theme.colors.textSecondary,
    fontFamily: theme.font.body,
    fontSize: 15,
    textAlign: "center",
  },
  timerRing: { color: theme.colors.success, fontFamily: theme.font.mono, fontSize: 13 },
  spacer: { flex: 1 },
  bigActions: { flexDirection: "row", justifyContent: "space-around", alignSelf: "stretch" },
  roundWrap: { alignItems: "center", gap: 8 },
  round: {
    width: 72,
    height: 72,
    borderRadius: 36,
    alignItems: "center",
    justifyContent: "center",
  },
  roundGlyph: { fontSize: 28, fontFamily: theme.font.bold },
  roundLabel: { color: theme.colors.textSecondary, fontFamily: theme.font.bold, fontSize: 13 },
  callHead: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingTop: 16,
    paddingBottom: 10,
    paddingHorizontal: 16,
  },
  pad: { paddingHorizontal: 16 },
  grid: {
    flex: 1,
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    paddingHorizontal: 12,
    alignContent: "stretch",
  },
  tile: {
    flexGrow: 1,
    flexBasis: "45%",
    minHeight: 160,
    backgroundColor: theme.colors.surfaceAlt,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  tileLive: { borderWidth: 2, borderColor: theme.colors.success },
  tileWide: { flexBasis: "100%" },
  fill: { position: "absolute", top: 0, bottom: 0, start: 0, end: 0 },
  chip: {
    position: "absolute",
    start: 8,
    bottom: 8,
    maxWidth: "90%",
    backgroundColor: theme.colors.scrim,
    borderRadius: 6,
    overflow: "hidden",
    paddingVertical: 2,
    paddingHorizontal: 8,
    color: theme.colors.text,
    fontFamily: theme.font.bold,
    fontSize: 12,
  },
  youGlyph: { color: theme.colors.textDim, fontFamily: theme.font.bold, fontSize: 16 },
  controls: {
    flexDirection: "row",
    justifyContent: "space-around",
    paddingTop: 20,
    paddingBottom: 34,
    paddingHorizontal: 20,
  },
  control: {
    width: 60,
    height: 60,
    borderRadius: 30,
    backgroundColor: theme.colors.selected,
    alignItems: "center",
    justifyContent: "center",
  },
  controlInverted: { backgroundColor: theme.colors.text },
  controlDanger: { backgroundColor: theme.colors.danger },
  controlGlyph: { color: theme.colors.text, fontSize: 22 },
  card: {
    backgroundColor: theme.colors.surface,
    borderRadius: 16,
    padding: 14,
    gap: 8,
  },
  line: { flexDirection: "row", alignItems: "center", gap: 10 },
  filters: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  filter: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 15,
    backgroundColor: theme.colors.surfaceAlt,
  },
  filterOn: { backgroundColor: theme.colors.primary },
  filterText: { color: theme.colors.textMuted, fontFamily: theme.font.bold, fontSize: 12 },
  filterTextOn: { color: theme.colors.background },
  grow: { flex: 1, minWidth: 0 },
  label: {
    color: theme.colors.textMuted,
    fontFamily: theme.font.bold,
    fontSize: 11,
    letterSpacing: 1.3,
    textTransform: "uppercase",
    marginTop: 8,
  },
  rowTitle: { color: theme.colors.text, fontFamily: theme.font.bold, fontSize: 15 },
  rowText: {
    color: theme.colors.text,
    fontFamily: theme.font.body,
    fontSize: 14,
    flexShrink: 1,
    flexGrow: 1,
  },
  meta: { color: theme.colors.textMuted, fontFamily: theme.font.body, fontSize: 13 },
  time: { color: theme.colors.textDim, fontFamily: theme.font.mono, fontSize: 12 },
  successText: { color: theme.colors.success },
  dangerText: { color: theme.colors.danger },
  banner: { color: theme.colors.textMuted, fontFamily: theme.font.body, fontSize: 14 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  pill: {
    height: 40,
    borderRadius: 12,
    backgroundColor: theme.colors.selected,
    paddingHorizontal: 14,
    alignItems: "center",
    justifyContent: "center",
  },
  pillDanger: { backgroundColor: theme.colors.danger },
  pillText: { color: theme.colors.text, fontFamily: theme.font.bold, fontSize: 13 },
  disabled: { opacity: 0.4 },
  picker: { width: 0, height: 0, opacity: 0 },
  error: { color: theme.colors.danger, fontFamily: theme.font.body, fontSize: 13 },
});
