// B2 Task 3: the phone's call screen, styled after design/collab/Phone-Call.dc.html. Every
// decision lives in src/lib/call-store.ts (unit-tested); this file only draws its state and
// forwards taps. Calls start only from a tap on this screen — never from a route parameter or
// deep link: `?to=<login>&kind=` (a chat's call button) only opens a confirm panel whose
// Start tap places the call. Leaving the screen hangs up (store.close).
import Constants from "expo-constants";
import { callToAccept } from "@/lib/call-accept";
import { useFocusEffect, useLocalSearchParams, useNavigation, useRouter } from "expo-router";
import type React from "react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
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
import { Icon } from "@/components/Icon";
import {
  CallButton,
  CallControls,
  CallGradient,
  CaptionBar,
  CaptionsSheet,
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
import { compactWhen, elapsed } from "@/lib/collab-ui";
import { type Language, t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { createNativeCallMedia } from "@/lib/native-webrtc";
import { useAuthSession, useRpcClient } from "@/lib/rpc-context";
import { useLayoutClass } from "@/lib/use-layout-class";
import { theme } from "@/lib/theme";
import type { IconName } from "@/lib/icon-paths";
import { useSafeAreaInsets } from "react-native-safe-area-context";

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
  // The live call draws edge to edge under the system bars (design screen 4): no native header.
  const navigation = useNavigation();
  const wide = useLayoutClass().kind === "wide";
  const live = view.active !== undefined;
  useLayoutEffect(() => {
    navigation.setOptions({ headerShown: !wide && !live });
  }, [navigation, wide, live]);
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
            icon="close"
            color={theme.colors.selected}
            glyphColor={theme.colors.text}
            onPress={() => {
              setDismissed(paramKey);
              if (router.canGoBack()) router.back();
            }}
          />
          <RoundAction
            label={t(language, "call.start")}
            icon="phone"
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
        <Switch
          value={view.dnd}
          accessibilityLabel={t(language, "call.dnd")}
          trackColor={{ true: theme.colors.accent, false: theme.colors.disabledDot }}
          thumbColor={theme.colors.text}
          onValueChange={(on) => void store.setDnd(on)}
        />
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
                style={styles.filterTarget}
                onPress={() => setHistoryFilter(f)}
              >
                <View style={[styles.filter, historyFilter === f && styles.filterOn]}>
                  <Text style={[styles.filterText, historyFilter === f && styles.filterTextOn]}>
                    {label}
                  </Text>
                </View>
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
              numberOfLines={1}
              style={[
                styles.time,
                (r.outcome === "missed" || r.outcome === "declined") && styles.dangerText,
              ]}
            >
              {`${compactWhen(r.endedAt, now, language)} · ${t(language, END_KEY[r.outcome])}${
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
          icon="phoneDown"
          color={theme.colors.danger}
          disabled={props.pending}
          onPress={() => props.onDecline(call.call)}
        />
        <RoundAction
          label={t(language, "call.accept")}
          icon="phone"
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
  const insets = useSafeAreaInsets();
  const names = active.members.map((m) => `@${m.login}`).join(", ");
  const { extras, captions } = useExtras(store);
  useHandAlert(extras, language);
  const [sheet, setSheet] = useState(false);
  const handLabel = t(language, "call.hand.badge");
  const single = active.members.length === 1;
  const subtitle =
    active.phase === "connected" && props.timer !== undefined
      ? props.timer
      : `${t(language, "call.phase.ringing")} · ${t(language, `call.kind.${active.kind}`)}`;
  const tiles = active.members.map((m) => {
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
        style={[
          styles.tile,
          single && styles.tileFull,
          !single && peer?.state === "connected" && styles.tileLive,
        ]}
      >
        {peer?.url !== undefined ? (
          <RTCView streamURL={peer.url} style={styles.fill} objectFit="cover" />
        ) : (
          <Avatar login={m.login} size={single ? 120 : 72} ring={theme.colors.surfaceAlt} />
        )}
        {(!single || peer?.url === undefined) && (
          <Text style={single ? styles.fullStatus : styles.chip} numberOfLines={1}>
            {status === ""
              ? `@${m.login}`
              : single
                ? status
                : t(language, "call.tileStatus", { login: m.login, status })}
          </Text>
        )}
        {extras.hands.includes(m.login) && <HandBadge label={`@${m.login}: ${handLabel}`} />}
      </View>
    );
  });
  return (
    <View style={styles.callRoot}>
      <View style={[styles.remote, !single && styles.remoteGrid]}>{tiles}</View>
      <FloatLayer floats={extras.floats} />
      <View style={[styles.topShade, { height: insets.top + 96 }]} pointerEvents="none">
        <CallGradient direction="down" />
      </View>
      <View style={[styles.top, { paddingTop: insets.top + 6 }]}>
        <View style={styles.grow} accessible accessibilityRole="header">
          <Text style={styles.topName} numberOfLines={1}>
            {names}
          </Text>
          <Text style={[styles.topTime, active.phase === "connected" && styles.successText]}>
            {subtitle}
          </Text>
        </View>
        {store.pipAvailable() && (
          <CallButton icon="pip" label={t(language, "call.pip")} onPress={() => store.enterPip()} />
        )}
        <CallButton
          icon="laptop"
          label={t(language, "call.handoff.moveToLaptop")}
          onPress={() => store.moveToLaptop()}
        />
      </View>
      {/* My own camera: design screen 4's 92x130 tile, top-end. */}
      <View style={[styles.self, { top: insets.top + 64 }]}>
        {active.localUrl !== undefined && active.cam ? (
          <RTCView streamURL={active.localUrl} style={styles.fill} objectFit="cover" mirror />
        ) : (
          <View style={styles.selfOff}>
            <Icon name="videoOff" size={22} color={theme.colors.textMuted} />
            <Text style={styles.selfOffText}>{t(language, "call.you")}</Text>
          </View>
        )}
        {extras.hands.includes(SELF_KEY) && (
          <HandBadge label={`${t(language, "call.you")}: ${handLabel}`} />
        )}
        {!active.mic && (
          <View
            style={styles.selfMuted}
            accessible
            accessibilityRole="image"
            accessibilityLabel={t(language, "call.tag.muted")}
          >
            <Icon name="micOff" size={12} color={theme.colors.danger} />
          </View>
        )}
      </View>
      {state.error !== undefined && (
        <Text selectable style={[styles.error, styles.callError, { top: insets.top + 64 }]}>
          {t(language, state.error)}
        </Text>
      )}
      <CallControls
        language={language}
        extras={extras}
        captions={captions}
        mic={active.mic}
        cam={active.cam}
        screen={active.screen}
        canShare={state.canShareScreen}
        canFlip={active.cam}
        onReact={(e) => store.extras.react(e)}
        onHand={() => store.extras.toggleHand()}
        onFlip={() => store.flipCamera()}
        onCaptions={() => setSheet(true)}
        onMic={() => store.toggleMic()}
        onCam={() => void store.toggleCam()}
        onShare={() => void store.toggleScreen()}
        onEnd={() => store.hangup()}
      >
        {extras.note !== undefined && <HandNote login={extras.note.login} language={language} />}
        <CaptionBar extras={extras} captions={captions} language={language} />
      </CallControls>
      <CaptionsSheet
        visible={sheet}
        language={language}
        captions={captions}
        controller={store.captions}
        onClose={() => setSheet(false)}
      />
    </View>
  );
}

function RoundAction(props: {
  label: string;
  icon: IconName;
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
        <Icon name={props.icon} size={30} color={props.glyphColor ?? theme.colors.ground} />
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
      accessibilityLabel={props.label}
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
  roundLabel: { color: theme.colors.textSecondary, fontFamily: theme.font.bold, fontSize: 13 },
  callRoot: { flex: 1, backgroundColor: theme.colors.terminalGround },
  remote: { ...StyleSheet.absoluteFill },
  remoteGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    padding: 8,
    paddingTop: 96,
    paddingBottom: 260,
    alignContent: "stretch",
  },
  tile: {
    flexGrow: 1,
    flexBasis: "45%",
    minHeight: 140,
    backgroundColor: theme.colors.surfaceAlt,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  tileFull: { flexBasis: "100%", borderRadius: 0, backgroundColor: theme.colors.terminalGround },
  tileLive: { borderWidth: 2, borderColor: theme.colors.success },
  fill: { position: "absolute", top: 0, bottom: 0, start: 0, end: 0 },
  topShade: { position: "absolute", top: 0, start: 0, end: 0 },
  top: {
    position: "absolute",
    top: 0,
    start: 0,
    end: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 14,
  },
  topName: { color: theme.colors.text, fontFamily: theme.font.bold, fontSize: 15 },
  topTime: { color: theme.colors.textSecondary, fontFamily: theme.font.mono, fontSize: 12 },
  self: {
    position: "absolute",
    end: 12,
    width: 92,
    height: 130,
    borderRadius: 12,
    borderWidth: 2,
    borderColor: theme.colors.success,
    backgroundColor: theme.colors.surfaceAlt,
    overflow: "hidden",
  },
  selfOff: { flex: 1, alignItems: "center", justifyContent: "center", gap: 6 },
  selfOffText: { color: theme.colors.textMuted, fontFamily: theme.font.bold, fontSize: 12 },
  selfMuted: {
    position: "absolute",
    start: 6,
    bottom: 6,
    backgroundColor: theme.colors.callCaption,
    borderRadius: 8,
    padding: 4,
  },
  callError: { position: "absolute", start: 14, end: 120 },
  fullStatus: {
    position: "absolute",
    bottom: "38%",
    color: theme.colors.textSecondary,
    fontFamily: theme.font.body,
    fontSize: 15,
  },
  chip: {
    position: "absolute",
    start: 8,
    bottom: 8,
    maxWidth: "90%",
    backgroundColor: theme.colors.callCaption,
    borderRadius: 6,
    overflow: "hidden",
    paddingVertical: 2,
    paddingHorizontal: 8,
    color: theme.colors.text,
    fontFamily: theme.font.bold,
    fontSize: 12,
  },
  card: {
    backgroundColor: theme.colors.surface,
    borderRadius: 16,
    padding: 14,
    gap: 8,
  },
  line: { flexDirection: "row", alignItems: "center", gap: 10 },
  filters: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  // MD3 chip: 32dp drawn inside a 48dp target.
  filterTarget: { minHeight: 48, justifyContent: "center" },
  filter: {
    minHeight: 32,
    justifyContent: "center",
    paddingHorizontal: 12,
    borderRadius: 16,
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
  time: { color: theme.colors.textMuted, fontFamily: theme.font.body, fontSize: 13 },
  successText: { color: theme.colors.success },
  dangerText: { color: theme.colors.danger },
  banner: { color: theme.colors.textMuted, fontFamily: theme.font.body, fontSize: 14 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  pill: {
    minHeight: 48,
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
