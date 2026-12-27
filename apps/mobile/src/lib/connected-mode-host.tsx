// Connected mode, mounted inside the push provider (push-context.tsx): while notifications are
// on but Firebase is not set up (the registration's `connected` flag), it runs the connected
// notifier (messages, calls, missed calls, requests as local notifications) and, on Android,
// the quiet "Jarvis is connected" foreground service that keeps the bridge alive in the
// background. Both stop the moment the switch goes off. Decisions live in connected-notifier.ts;
// this file only wires the app's real pieces to it.

import { useGlobalSearchParams, usePathname, useRouter } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { AppState, Platform } from "react-native";
import { type Notifier, type NoteVolume, createConnectedNotifier } from "./connected-notifier";
import { connectedPrefs } from "./connected-prefs-instance";
import { type CallAction, connectedService } from "./connected-service";
import { parseContacts } from "./collab-store";
import { t } from "./i18n";
import { useLanguage } from "./language-context";
import { acceptRoute } from "./local-tap";
import { createNativeLocalSink } from "./local-notifications";
import type { PushRegistration, PushView } from "./push-registration";
import {
  appStateFlags,
  bootPolicy,
  connectedModeGate,
  foregroundSink,
} from "./connected-mode-gate";
import { effectiveKeepConnected } from "./connected-prefs";
import { pushNative } from "./push-native";
import { useMachineSessions } from "./machine-context";
import { useMachineId, useRpcClient } from "./rpc-context";
import { isThisPhone } from "./this-phone";
import { useThisPhone } from "./this-phone-context";
import {
  ThisPhoneAlerts,
  alertsCovering,
  answerOnThisPhone,
  takeAnswerOnThisPhone,
} from "./this-phone-alerts-host";
import { useStatus } from "./use-status";

/** Busy keeps messages silent, Do not disturb shows none (the laptop's own rule). */
export function volumeFor(chosen: string | undefined): NoteVolume {
  return chosen === "dnd" ? "none" : chosen === "busy" ? "silent" : "normal";
}

export function ConnectedModeHost(props: { registration: PushRegistration }) {
  const { registration } = props;
  const client = useRpcClient();
  const machineId = useMachineId();
  const language = useLanguage();
  const router = useRouter();
  const pathname = usePathname();
  const params = useGlobalSearchParams<{ conv?: string; root?: string }>();
  const status = useStatus();
  const [view, setView] = useState<PushView>(registration.get());
  const [prefs, setPrefs] = useState(connectedPrefs.get());

  useEffect(() => {
    setView(registration.get());
    return registration.subscribe(setView);
  }, [registration]);
  useEffect(() => {
    setPrefs(connectedPrefs.get());
    return connectedPrefs.subscribe(setPrefs);
  }, []);

  // Read at the moment a notification is decided, never captured stale.
  const latest = useRef({
    language,
    prefs,
    chosen: status.mine?.chosen,
    pathname,
    conv: params.conv,
    root: params.root,
  });
  latest.current = {
    language,
    prefs,
    chosen: status.mine?.chosen,
    pathname,
    conv: params.conv,
    root: params.root,
  };
  const names = useRef(new Map<string, string>());
  const notifierRef = useRef<Notifier | undefined>(undefined);
  const sessions = useMachineSessions();
  const phone = useThisPhone();

  // Only with a paired machine: the welcome can turn notifications on before pairing, and an
  // unpaired phone must not show "Jarvis is connected". The foreground service: only where the
  // native module exists, only in connected mode, only while "Stay connected in the background"
  // is on.
  // This phone's own Jarvis is on this device: its messages and calls are handed to Android here,
  // from its live feed, never through a push server.
  const local = machineId !== null && isThisPhone(machineId);
  const pushActive = !local && view.via === "firebase";
  const { on, service, notify } = connectedModeGate({
    phase: view.phase,
    connected: local || view.connected,
    push: pushActive,
    machineId,
    keepConnected: effectiveKeepConnected(prefs.keepConnected, pushActive),
    platform: Platform.OS,
  });
  const serviceRef = useRef(service);
  serviceRef.current = service;

  useEffect(() => {
    if (!on) return;
    const local = createNativeLocalSink(() => latest.current.language);
    // With push carrying notifications, the local notifier only speaks while the app is open.
    const spoken =
      notify === "foreground"
        ? foregroundSink(local, () => AppState.currentState === "active")
        : local;
    // This phone's alerts keep arriving through its lock, so no "nothing can arrive" note.
    const sink = {
      ...spoken,
      show: async (note: Parameters<typeof spoken.show>[0]) => {
        if (note.id === "locked" && isThisPhone(machineId ?? "") && alertsCovering()) return;
        await spoken.show(note);
      },
    };
    const notifier = createConnectedNotifier({
      client,
      sink,
      language: () => latest.current.language,
      previews: () => latest.current.prefs.notificationPreviews,
      volume: () => volumeFor(latest.current.chosen),
      foreground: () => AppState.currentState === "active",
      viewing: () =>
        latest.current.pathname === "/chat" || latest.current.pathname === "/thread"
          ? latest.current.conv
          : undefined,
      viewingThread: () =>
        latest.current.pathname === "/thread" ? latest.current.root : undefined,
      nameOf: (login) => names.current.get(login.toLowerCase()),
      log: (line) => console.log(line),
    });
    const readNames = () => {
      void client.call("collab:contacts", [], { whenNotOpen: "reject" }).then((r) => {
        const contacts = r.ok ? parseContacts(r.value) : undefined;
        if (contacts === undefined) return;
        for (const c of contacts)
          if (c.name !== undefined) names.current.set(c.login.toLowerCase(), c.name);
      });
    };
    readNames();
    const offState = client.onState((s) => {
      if (s === "open") readNames();
    });
    notifier.setKeepAlive(serviceRef.current);
    notifier.start();
    notifierRef.current = notifier;
    return () => {
      offState();
      notifier.stop();
      notifierRef.current = undefined;
    };
  }, [on, client, notify, machineId]);

  // The native push service reads these to avoid posting what is already on screen: only the
  // owner laptop's live feed counts, so a push for laptop A still posts while B is on screen.
  const [appActive, setAppActive] = useState(AppState.currentState === "active");
  const [socketOpen, setSocketOpen] = useState(client.state() === "open");
  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => setAppActive(s === "active"));
    return () => sub.remove();
  }, []);
  useEffect(() => {
    setSocketOpen(client.state() === "open");
    return client.onState((s) => setSocketOpen(s === "open"));
  }, [client]);
  // Re-read on every render: the owner changes when the firebase mode does (a view update).
  const isOwner = machineId !== null && pushNative.owner() === machineId;
  useEffect(() => {
    const [live, conv] = appStateFlags(appActive, socketOpen, isOwner, pathname, params.conv);
    pushNative.setAppState(live, conv);
  }, [appActive, socketOpen, isOwner, pathname, params.conv]);
  useEffect(() => () => pushNative.setAppState(false, null), []);

  // With the service running the four feeds stay on the wire in the background (the client
  // otherwise drops every subscription when the app backgrounds).
  useEffect(() => {
    notifierRef.current?.setKeepAlive(service);
  }, [service]);

  useEffect(() => {
    if (!service || !connectedService.available()) return;
    const started = connectedService.start(
      t(latest.current.language, "notify.serviceTitle"),
      t(latest.current.language, "notify.serviceText"),
    );
    if (!started) console.log("connected: the foreground service could not start");
    return () => connectedService.stop();
  }, [service]);

  // After a restart the boot receiver posts "Jarvis is not connected" only when the service is
  // wanted and no push will wake the app. It never starts the service itself.
  const boot = bootPolicy({ service, push: pushActive });
  useEffect(() => {
    connectedService.setBootPolicy(
      boot,
      t(language, "notify.bootTitle"),
      t(language, "notify.bootBody"),
    );
  }, [boot, language]);

  // Accept and Decline on the incoming-call notification.
  const handled = useMemo(() => new Set<string>(), []);
  useEffect(() => {
    if (!on) return;
    const act = (event: CallAction) => {
      // A call This phone's alerts rang: Decline works locked; Answer needs the unlock first.
      if (answerOnThisPhone(event, sessions, local)) return;
      const auth = sessions.current().authSession;
      if (local && event.action !== "decline" && auth.get().lockedLocally) void phone?.signIn(auth);
      // Accept and Decline act once per call; opening the notification can be done again.
      const key = `${event.action}:${event.call}`;
      if (event.action !== "open") {
        if (handled.has(key)) return;
        handled.add(key);
      }
      if (event.action === "decline") {
        void client.call("call:decline", [{ call: event.call }], { whenNotOpen: "reject" });
      } else if (event.action === "accept") {
        // The call screen shows the ringing call; it may answer on `accept=<call>`.
        router.push(acceptRoute(event.call));
      } else {
        // The notification (or its full-screen intent) was opened: show the call screen.
        if (latest.current.pathname !== "/call") router.push("/call");
      }
    };
    const off = connectedService.onCallAction(act);
    const pending = connectedService.takePending();
    if (pending !== undefined) act(pending);
    return off;
  }, [on, client, router, handled, local, sessions, phone]);

  // Just switched to This phone to answer there.
  useEffect(() => {
    if (!local) return;
    const waiting = takeAnswerOnThisPhone();
    if (waiting === undefined) return;
    const auth = sessions.current().authSession;
    if (auth.get().lockedLocally) void phone?.signIn(auth);
    router.push(waiting.action === "accept" ? acceptRoute(waiting.call) : "/call");
  }, [local, router, sessions, phone]);

  // This phone's own calls, messages and "Claude is asking", through its app lock too.
  if (Platform.OS !== "android") return null;
  return (
    <ThisPhoneAlerts
      enabled={view.phase === "on"}
      off={view.phase === "off"}
      needsService={!service && prefs.keepConnected !== false}
      onScreen={local}
    />
  );
}
