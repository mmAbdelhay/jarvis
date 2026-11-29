// B2 Task 3: the phone's call screen. Every decision lives in
// src/lib/call-store.ts (unit-tested); this file only draws its state and
// forwards taps. Calls start only from a tap on this screen — never from a
// route parameter or deep link. Leaving the screen hangs up (store.close).
import Constants from "expo-constants";
import { useFocusEffect } from "expo-router";
import type React from "react";
import { useCallback, useMemo, useRef, useState } from "react";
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
import { WidePanel } from "@/components/WidePanel";
import { WideShell } from "@/components/WideShell";
import {
  type ActiveCall,
  type CallScreenState,
  createCallStore,
  END_KEY,
  screenShareSupported,
} from "@/lib/call-store";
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
    });
  }, [client, authSession, extra, iosPicker]);
  const [view, setView] = useState<CallScreenState>(store.get());
  const [refreshing, setRefreshing] = useState(false);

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

  if (view.active !== undefined) {
    return (
      <>
        <ActiveCallView active={view.active} state={view} language={language} store={store} />
        {picker}
      </>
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
      {view.banner !== undefined && <Text style={styles.banner}>{t(language, view.banner)}</Text>}
      {view.error !== undefined && (
        <Text selectable style={styles.error}>
          {t(language, view.error)}
        </Text>
      )}

      {view.elsewhere.map((c) => (
        <View key={c.call} style={styles.row}>
          <Text style={styles.rowText}>{t(language, "call.elsewhere")}</Text>
          <Text style={styles.meta}>{c.members.map((m) => `@${m}`).join(", ")}</Text>
          <View style={styles.actions}>
            <Button
              label={t(language, "call.hangup")}
              danger
              onPress={() => void store.hangupCall(c.call)}
            />
          </View>
        </View>
      ))}

      {view.incoming.map((c) => {
        const others = c.others;
        return (
          <View key={c.call} style={styles.row}>
            <Text style={styles.rowText}>
              {t(language, c.kind === "video" ? "call.incoming.video" : "call.incoming.audio", {
                login: c.caller,
              })}
            </Text>
            {others.length > 0 && (
              <Text style={styles.meta}>
                {t(language, "call.incoming.group", {
                  others: others.map((m) => `@${m}`).join(", "),
                })}
              </Text>
            )}
            <View style={styles.actions}>
              <Button
                label={t(language, "call.accept")}
                disabled={view.pending}
                onPress={() => void store.accept(c.call)}
              />
              <Button
                label={t(language, "call.decline")}
                danger
                disabled={view.pending}
                onPress={() => void store.decline(c.call)}
              />
            </View>
          </View>
        );
      })}

      <View style={styles.contactRow}>
        <Text style={styles.rowText}>{t(language, "call.dnd")}</Text>
        <Switch value={view.dnd} onValueChange={(on) => void store.setDnd(on)} />
      </View>

      <Text style={styles.sectionTitle}>{t(language, "call.contacts")}</Text>
      {view.contacts.length === 0 && view.phase === "ready" && (
        <Text style={styles.meta}>{t(language, "call.noContacts")}</Text>
      )}
      {view.contacts.map((c) => (
        <View key={c.login} style={styles.contactRow}>
          <Text style={styles.rowText}>
            {`@${c.displayLogin}`}
            {c.name !== undefined ? `  ${c.name}` : ""}
          </Text>
          <Button
            label={t(language, "call.voice")}
            disabled={view.pending}
            onPress={() => void store.start(c.login, "audio")}
          />
          <Button
            label={t(language, "call.video")}
            disabled={view.pending}
            onPress={() => void store.start(c.login, "video")}
          />
        </View>
      ))}

      {view.history.length > 0 && (
        <Text style={styles.sectionTitle}>{t(language, "call.history")}</Text>
      )}
      {view.history.map((r) => (
        <Text key={r.call} style={styles.meta}>
          {`${new Date(r.endedAt).toLocaleString(language)}  ·  ${t(
            language,
            r.direction === "in" ? "call.historyIn" : "call.historyOut",
            { login: r.peer },
          )}  ·  ${t(language, `call.kind.${r.kind}`)}  ·  ${t(language, END_KEY[r.outcome])}`}
        </Text>
      ))}
    </ScrollView>
  );
}

function ActiveCallView(props: {
  active: ActiveCall;
  state: CallScreenState;
  language: Language;
  store: ReturnType<typeof createCallStore>;
}) {
  const { active, state, language, store } = props;
  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      <Text style={styles.status}>
        {`${t(language, active.phase === "connected" ? "call.phase.connected" : "call.phase.ringing")}  ·  ${t(language, `call.kind.${active.kind}`)}`}
      </Text>
      {state.error !== undefined && (
        <Text selectable style={styles.error}>
          {t(language, state.error)}
        </Text>
      )}
      {active.members.map((m) => {
        const peer = active.peers.find((p) => p.login === m.login);
        return (
          <View key={m.login} style={styles.tile}>
            {peer?.url !== undefined && (
              <RTCView streamURL={peer.url} style={styles.video} objectFit="cover" />
            )}
            <Text style={styles.rowText}>
              {`@${m.login}  ·  ${
                peer !== undefined
                  ? t(language, `call.peer.${peer.state}`)
                  : m.status !== undefined
                    ? t(language, `call.member.${m.status}`)
                    : ""
              }`}
            </Text>
          </View>
        );
      })}
      {active.localUrl !== undefined && (
        <RTCView streamURL={active.localUrl} style={styles.selfVideo} objectFit="cover" mirror />
      )}
      <View style={styles.actions}>
        <Button
          label={t(language, active.mic ? "call.mute" : "call.unmute")}
          onPress={() => store.toggleMic()}
        />
        <Button
          label={t(language, active.cam ? "call.camOff" : "call.camOn")}
          onPress={() => void store.toggleCam()}
        />
        {state.canShareScreen && (
          <Button
            label={t(language, active.screen ? "call.stopShare" : "call.shareScreen")}
            onPress={() => void store.toggleScreen()}
          />
        )}
        <Button label={t(language, "call.hangup")} danger onPress={() => store.hangup()} />
      </View>
    </ScrollView>
  );
}

function Button(props: {
  label: string;
  onPress: () => void;
  danger?: boolean;
  disabled?: boolean;
}) {
  return (
    <TouchableOpacity
      style={[
        props.danger ? styles.buttonDanger : styles.button,
        props.disabled && styles.disabled,
      ]}
      disabled={props.disabled}
      onPress={props.onPress}
      accessibilityRole="button"
    >
      <Text style={styles.buttonText}>{props.label}</Text>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: theme.colors.background },
  content: { padding: theme.spacing.lg, gap: theme.spacing.md },
  status: { color: theme.colors.text, fontSize: theme.font.size.md },
  banner: { color: theme.colors.textMuted, fontSize: theme.font.size.md },
  sectionTitle: {
    color: theme.colors.textMuted,
    fontSize: theme.font.size.sm,
    fontWeight: theme.font.weight.bold,
    marginTop: theme.spacing.md,
  },
  row: {
    borderColor: theme.colors.border,
    borderWidth: 1,
    borderRadius: theme.radius.sm,
    padding: theme.spacing.md,
    gap: theme.spacing.sm,
  },
  tile: {
    borderColor: theme.colors.border,
    borderWidth: 1,
    borderRadius: theme.radius.sm,
    padding: theme.spacing.sm,
    gap: theme.spacing.sm,
  },
  video: { width: "100%", aspectRatio: 16 / 9, backgroundColor: theme.colors.surface },
  selfVideo: { width: 120, aspectRatio: 3 / 4, alignSelf: "flex-end" },
  contactRow: { flexDirection: "row", alignItems: "center", gap: theme.spacing.sm },
  rowText: { color: theme.colors.text, fontSize: theme.font.size.md, flexShrink: 1, flexGrow: 1 },
  meta: { color: theme.colors.textMuted, fontSize: theme.font.size.sm },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: theme.spacing.sm },
  button: {
    backgroundColor: theme.colors.primary,
    borderRadius: theme.radius.sm,
    paddingVertical: theme.spacing.sm,
    paddingHorizontal: theme.spacing.md,
  },
  buttonDanger: {
    backgroundColor: theme.colors.danger,
    borderRadius: theme.radius.sm,
    paddingVertical: theme.spacing.sm,
    paddingHorizontal: theme.spacing.md,
  },
  buttonText: { color: theme.colors.primaryText, fontWeight: theme.font.weight.bold },
  disabled: { opacity: 0.4 },
  picker: { width: 0, height: 0, opacity: 0 },
  error: { color: theme.colors.danger },
});
