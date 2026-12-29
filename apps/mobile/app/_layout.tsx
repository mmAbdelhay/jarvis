import "@/components/ios-text-start";
import { THIS_PHONE_ID } from "@/lib/this-phone";
import Constants from "expo-constants";
import { useFonts } from "expo-font";
import { Stack, useNavigationContainerRef, usePathname, useRouter } from "expo-router";
import * as ScreenOrientation from "expo-screen-orientation";
import * as SplashScreen from "expo-splash-screen";
import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type React from "react";
import { AppState, I18nManager, Platform, View } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { AppSplash } from "@/components/AppSplash";
import { NavBarInset } from "@/components/NavBarInset";
import { OpenRequestCard } from "@/components/OpenRequestCard";
import { RemovedContext } from "@/components/RemovedCard";
import { TopBanners } from "@/components/TopBanners";
import { APP_FONTS } from "@/lib/app-fonts";
import { appActivityFor } from "@/lib/app-lifecycle";
import { setDeviceWords } from "@/lib/device-words";
import { deviceOrientationPolicy } from "@/lib/app-orientation";
import { authChannel } from "@/lib/auth-channel";
import type { AuthSession } from "@/lib/auth-session";
import { clientPlatformFor, clientStringFor } from "@/lib/client-platform";
import { refreshSystemClock } from "@/lib/collab-ui";
import { realClock } from "@/lib/clock";
import type { ConnectionStore } from "@/lib/connection-store";
import { shouldConnectOnRoute } from "@/lib/dashboard-entry";
import type { Language } from "@/lib/i18n";
import { isRtl, t } from "@/lib/i18n";
import { rootDirection } from "@/lib/platform-rtl";
import { ApplyLanguageContext, LanguageContext } from "@/lib/language-context";
import type { MachineId } from "@/lib/machine-index";
import { MachinesContext, NavigatorGateContext } from "@/lib/machine-context";
import {
  type MachineScope,
  type MachineSessions,
  createMachineScopeBuilder,
  createMachineSessions,
  prepareSwitchRoute,
  unpairedHandlerFor,
} from "@/lib/machine-sessions";
import { machineStore, openMachineStore } from "@/lib/machine-store-instance";
import { SecretsSync } from "@/components/SecretsSync";
import { TodosSync } from "@/components/TodosSync";
import { createSecretsWipe } from "@/lib/secrets-wipe";
import { expoSecureStore } from "@/lib/secure-store";
import { useThisPhoneOffer } from "@/components/ThisPhoneOffer";
import { isThisPhone } from "@/lib/this-phone";
import { setOnThisPhone } from "@/lib/on-this-phone";
import { createAppCableSetup, createAppThisPhone } from "@/lib/this-phone-app";
import type { CableSetup } from "@/lib/cable-setup";
import { CableSetupContext, useCableSetup } from "@/lib/cable-setup-context";
import { WorkTransferEffects, useWorkOffer } from "@/components/WorkTransfers";
import { type AppTransfers, createAppTransfers } from "@/lib/transfers-app";
import { TransfersContext } from "@/lib/transfers-context";
import { ThisPhoneContext, useThisPhone } from "@/lib/this-phone-context";
import type { ThisPhoneController } from "@/lib/this-phone-controller";
import { clearTodosCache, dropSharedTodos } from "@/lib/todos-shared";
import { createNativeNotificationsAdapter } from "@/lib/native-notifications";
import { nativeTransport } from "@/lib/native-transport";
import { NotificationTapHost } from "@/lib/notification-tap-host";
import { filePrefsStore } from "@/lib/prefs-file";
import { createAppPhoneUpdateStore } from "@/lib/phone-update-app";
import { PhoneUpdateProvider } from "@/lib/phone-update-context";
import { DEFAULT_IDLE_LOCK_MINUTES, loadPrefs, loadWelcomeSeen } from "@/lib/prefs";
import { releasePushIfOwner } from "@/lib/firebase-push";
import { PushProvider } from "@/lib/push-context";
import { forgetThisPhoneAlerts } from "@/lib/this-phone-alerts-host";
import { pushNative } from "@/lib/push-native";
import { coldStartMachine } from "@/lib/push-context-support";
import { createDeviceAuth } from "@/lib/device-auth";
import { offlineTodosUnlock } from "@/lib/offline-todos-unlock";
import { useOfflineTodosUnlocked } from "@/lib/use-offline-todos-unlocked";
import { phoneVault } from "@/lib/todos-cache-file";
import { pairAgainCause } from "@/lib/banner-model";
import { refreshLock } from "@/lib/refresh-lock";
import { refreshStore } from "@/lib/refresh-store";
import { takeRevokedSignal } from "@/lib/revoked-signal";
import { RpcContext } from "@/lib/rpc-context";
import {
  type NavigatorGate,
  type ScopeRouting,
  createNavigatorGate,
  createScopeRouting,
  reconnectOrPair,
} from "@/lib/scope-routing";
import { systemTransportFor } from "@/lib/system-transport";
import { theme } from "@/lib/theme";
import { createAppTransport } from "@/lib/trust-routing-transport";
import { dialogs } from "@/lib/dialog";
import { idleLockMs } from "@/lib/machine-view";
import { IN_MACHINE_VIEW } from "@/lib/machine-view-env";
import { useLayoutClass } from "@/lib/use-layout-class";
import { VoiceProvider } from "@/lib/voice-context";
import { pairRouteFor } from "@/lib/welcome-model";

const CLIENT_STRING = clientStringFor(Platform.OS, Constants.expoConfig?.version ?? "0.0.0");
const PLATFORM = clientPlatformFor(Platform.OS);

setDeviceWords({ ios: Platform.OS === "ios", pad: Platform.OS === "ios" && Platform.isPad });
// The app's one phone-update store, started by PhoneUpdateProvider for the
// app's lifetime (Settings → Updates, Home's banner).
const phoneUpdateStore = createAppPhoneUpdateStore();
// Loads no native module until it is asked something.
const notifications = createNativeNotificationsAdapter();
// M11 rule 6: constructed once, module-wide — a pairing with a `name`
// routes through `systemTransport` (OS trust store), one without pins
// natively through `nativeTransport`, exactly as before. Task 13: the
// browser build always dials through `systemTransport` (createAppTransport).
const transport = createAppTransport(PLATFORM, {
  pin: nativeTransport,
  system: systemTransportFor(PLATFORM),
});

const log = (line: string): void => console.log(line);

// The native still image stays until AppSplash is on screen to take over from it. The browser
// build has neither.
const HAS_SPLASH = Platform.OS !== "web";
if (HAS_SPLASH) void SplashScreen.preventAutoHideAsync().catch(() => undefined);
const hideStillSplash = (): void => {
  void SplashScreen.hideAsync().catch(() => undefined);
};

// This phone's controller is built in the component; the wipe asks for it when it runs.
let wipeThisPhone: (source: string) => Promise<boolean> = async () => false;
const secretsWipe = createSecretsWipe({
  store: expoSecureStore,
  wipe: (source) => wipeThisPhone(source),
  log,
});
// And what "People on phone" brought from it: the identity, contacts and chats.
let wipeThisPhonePeople: (source: string) => Promise<boolean> = async () => false;
const peopleWipe = createSecretsWipe({
  store: expoSecureStore,
  key: "jarvis.people.wipe",
  wipe: (source) => wipeThisPhonePeople(source),
  log,
});

let settleWipes: (id: MachineId) => Promise<void> = async () => {};

const loadRecord = async (id: MachineId) => (await machineStore.load(id))?.record;

/** Built once for the app's process, not for a mount: the Linux service keeps the process, and so
 *  this JavaScript, alive when the app is swiped away, and opening it again mounts a new layout. A
 *  second set would sync, connect and refresh the same logins beside the first. Each machine's
 *  client, connection store and auth session live in its scope, and nowhere here. */
type AppParts = {
  /** What the mounted layout keeps up to date for the rest to read. */
  language: { current: Language | null };
  router: { current: ReturnType<typeof useRouter> };
  navigation: { current: ReturnType<typeof useNavigationContainerRef> | undefined };
  /** From prepareSwitch until the next scope is published: the tree on screen
   *  belongs to the machine being left, and raises no unlock screen of its own. */
  switching: { current: boolean };
  /** A route can be waiting across a remount. */
  gate: NavigatorGate;
  sessions: MachineSessions;
  thisPhone: ThisPhoneController | undefined;
  transfers: AppTransfers | undefined;
  cable: CableSetup | undefined;
  /** `start` has connected a machine once already. */
  started: boolean;
};

let appParts: AppParts | undefined;

function useAppParts(): AppParts {
  const router = useRouter();
  // The ref outlives a fast refresh, which empties the module's own variable.
  const ref = useRef<AppParts | undefined>(undefined);
  ref.current ??= appParts ?? buildAppParts(router);
  appParts = ref.current;
  return ref.current;
}

function buildAppParts(firstRouter: ReturnType<typeof useRouter>): AppParts {
  const language: AppParts["language"] = { current: null };
  const router: AppParts["router"] = { current: firstRouter };
  const navigation: AppParts["navigation"] = { current: undefined };
  const switching = { current: false };
  // `isReady` is the check the router itself makes before it throws (expo-router's
  // global-state/store.js, `assertIsReady`).
  const gate = createNavigatorGate(() => navigation.current?.isReady() ?? false);

  const store = { ...machineStore, open: openMachineStore };
  const sessions: MachineSessions = createMachineSessions({
    store,
    buildScope: createMachineScopeBuilder({
      store,
      refreshStore,
      transport,
      clock: realClock,
      random: Math.random,
      client: CLIENT_STRING,
      deviceAuth: createDeviceAuth(
        () => t(language.current ?? "en", "auth.biometricPrompt"),
        Platform.OS,
      ),
      // Browser: the stored token only signs in at page load; an idle lock
      // needs a passkey or the password.
      storedUnlockAtLaunchOnly: PLATFORM === "web",
      // Browser: tabs share the stored token, so rotations take turns.
      refreshLock,
      // Browser: keep-signed-in off and logout lock every other tab too.
      authChannel,
      // A Jarvis window (machine view) has no idle lock.
      idleMs: idleLockMs(IN_MACHINE_VIEW, DEFAULT_IDLE_LOCK_MINUTES * 60_000),
      onUnpaired: (id) =>
        unpairedHandlerFor({
          id,
          cause: "revoked",
          sessions,
          loadRecord,
          gate,
          navigateToPair: () => router.current.replace("/pair"),
          noticeRemoved: (name) =>
            dialogs.notice(t(language.current ?? "en", "machines.removedNotice", { name })),
          log: (line) => console.warn(line),
        })(),
      log,
    }),
    onForgotten: async (id, how) => {
      if (id === THIS_PHONE_ID) await forgetThisPhoneAlerts();
      // What that laptop sent to This phone goes too; retried until it has.
      if (how?.keepData !== true) void secretsWipe.flush();
      if (how?.keepData !== true) void peopleWipe.flush();
      if (how?.keepData !== true) await clearTodosCache(id);
      await releasePushIfOwner(pushNative, id, log);
    },
    onKeeping: (id, record) => phoneVault.keepFor(id, record),
    onPaired: async (id, record) => {
      // Before it can sync: a removal noted when it was last unpaired must not reach what it
      // sends now.
      await settleWipes(id);
      await phoneVault.adopt(id, record, () => dropSharedTodos(id));
    },
    onForgetting: async (id) => {
      await secretsWipe.mark(id);
      await peopleWipe.mark(id);
      await phoneVault.markForWipe(id);
    },
    onForgetKept: async (id) => {
      await secretsWipe.cancel(id);
      await peopleWipe.cancel(id);
      await phoneVault.cancelWipe(id);
    },
    prepareSwitch: () => {
      // Before the next tree renders: it must never read a stale `true`.
      offlineTodosUnlock.clear();
      switching.current = true;
      prepareSwitchRoute(router.current, gate, log);
    },
    switchAbandoned: () => {
      switching.current = false;
    },
    log,
  });

  // Here, not in the layout: a switch can end while none is mounted, and the next one would
  // never raise an unlock screen.
  sessions.subscribe(() => {
    switching.current = false;
  });

  // Above the machines' trees: a setup that ends by switching must outlive the switch.
  const thisPhone = createAppThisPhone(sessions, () =>
    t(language.current ?? "en", "auth.biometricPrompt"),
  );
  const cable = thisPhone === undefined ? undefined : createAppCableSetup(thisPhone);
  wipeThisPhone = async (source) => (await thisPhone?.wipeSecrets(source)) ?? false;
  // Above the trees too: a copy goes on across a machine switch.
  const transfers = thisPhone === undefined ? undefined : createAppTransfers(sessions, thisPhone);
  wipeThisPhonePeople = async (source) => (await transfers?.wipePeople(source)) ?? false;
  settleWipes = async (id) => {
    if (isThisPhone(id)) return;
    await secretsWipe.settle(id);
    // Pairing does not wait for Linux to start.
    if (thisPhone?.isRunning()) await peopleWipe.settle(id);
    else await peopleWipe.cancel(id);
  };

  return {
    language,
    router,
    navigation,
    switching,
    gate,
    sessions,
    thisPhone,
    transfers,
    cable,
    started: false,
  };
}

export default function RootLayout() {
  const [fontsLoaded] = useFonts(APP_FONTS);
  const [language, setLanguage] = useState<Language | null>(null);
  const router = useRouter();

  const parts = useAppParts();
  // The biometric prompt reads the language when it is shown, so it is right
  // even though prefs load after the sessions are built.
  if (language !== null) parts.language.current = language;
  parts.router.current = router;
  parts.navigation.current = useNavigationContainerRef();
  const { sessions, thisPhone, transfers, cable, gate, switching: switchingRef } = parts;

  const [scope, setScope] = useState<MachineScope>(sessions.current());
  // Lives as long as the tree its publish brought: /pair may be routed to twice
  // on the way there, and a screen's mount could take the signal once only.
  const [revoked, setRevoked] = useState(false);
  useEffect(() => {
    setScope(sessions.current());
    return sessions.subscribe((next) => {
      // The key below changes, so the tree on screen is on its way out from
      // here: a route asked for now waits for the next one to mount.
      gate.setMounted(false);
      setRevoked(takeRevokedSignal());
      setScope(next);
    });
  }, [sessions, gate]);

  // Nothing mounts until the machine to start on is known: a screen on the
  // null scope would remount at once, and a tap's handler would have spent its
  // once-per-id on a client that never opens. `start` answers once the store
  // has opened, or failed to; the tree's own launch connect routes on that.
  // A launch landing on /pair connects nothing (dashboard-entry.ts): a machine
  // connects when the route reaches /dashboard. A tap that brought the app up
  // names the machine to start on, so the last active one is never connected
  // on the way to it. The tap itself is handled by NotificationTapHost, which
  // finds that machine already on screen.
  const launchPathname = useRef(usePathname()).current;
  const [started, setStarted] = useState(false);
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      // A wipe the app died in is finished before anything can read the cache.
      await phoneVault.resumeWipes();
      await openMachineStore();
      // Opened again in the same process, it goes on where it was: the last tap may be an old one.
      const preferred = parts.started
        ? undefined
        : await coldStartMachine({
            lastResponse: () => notifications.lastResponse(),
            findByDeviceId: machineStore.findByDeviceId,
          });
      await sessions.start(preferred, () => shouldConnectOnRoute(launchPathname, false));
      parts.started = true;
      if (!cancelled) setStarted(true);
      // Not awaited: the app opens while the phone's own Linux comes up.
      void thisPhone?.resumeOnOpen().catch(() => log("this phone: starting again failed"));
      void secretsWipe.flush();
      void peopleWipe.flush();
    })();
    return () => {
      cancelled = true;
    };
  }, [parts, sessions, thisPhone, launchPathname]);

  // M12 Task 5 (M10 ruling d): the app's one `AppState` listener, mapped
  // through `appActivityFor` onto the active machine (the sessions apply it to
  // whichever is activated later) — drops every subscription the moment the
  // app backgrounds and re-attaches them (via the client's own resumed `open`
  // notification, which every existing `onState("open")` consumer already
  // reacts to — rule 8) the moment it returns. On mount, a launch that is
  // already backgrounded (e.g. a background push delivery) suspends at
  // once, before the first `change` event ever fires.
  useEffect(() => {
    // Not left as it was: the layout before this one ended it as suspended.
    const active = appActivityFor(AppState.currentState) !== "suspend";
    if (active !== sessions.isAppActive()) sessions.setAppActive(active);
    const subscription = AppState.addEventListener("change", (next) => {
      // The OS clock format may have changed while we were away.
      if (next === "active") refreshSystemClock();
      const activity = appActivityFor(next);
      if (activity === "activate") {
        sessions.setAppActive(true);
      } else if (activity === "suspend") {
        sessions.setAppActive(false);
      }
    });
    return () => {
      subscription.remove();
      // Swiped away with Linux still running: with no layout there is no one to sync for.
      sessions.setAppActive(false);
    };
  }, [sessions]);

  // Sidecar landscape fix: app.config.ts's own `orientation` is "default"
  // now (not "portrait"), so the sidecar WebView screen can unlock to
  // landscape (app/sidecar-view.tsx's own useFocusEffect) — every other
  // screen locks back to portrait here, once, on mount. Not re-run on
  // every route change: sidecar-view.tsx's unlock-on-focus/re-lock-on-
  // blur pair is what puts it back for every screen underneath it, this
  // is only the app's starting state. Wrapped in try/catch: the web
  // target and some simulators reject `lockAsync` outright.
  useEffect(() => {
    // Phones only: a tablet's wide layout fits both orientations, so it
    // keeps app.config.ts's "default" (orientation-policy.ts).
    if (deviceOrientationPolicy() !== "portrait-lock") return;
    void (async () => {
      try {
        await ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP);
      } catch {
        // Simulator/web: no native orientation lock to set. Nothing to do.
      }
    })();
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const localeTag = Intl.DateTimeFormat().resolvedOptions().locale;
      const prefs = await loadPrefs(filePrefsStore, localeTag);

      // Process-wide, must be set before the first screen renders — a
      // language change afterwards only takes effect on restart (ruling 6).
      I18nManager.allowRTL(true);
      I18nManager.forceRTL(isRtl(prefs.language));

      if (!cancelled) {
        // Before anything mounts. The sessions keep it for each scope, built
        // or to come, and Settings' setter goes the same way.
        sessions.setIdleMs(idleLockMs(IN_MACHINE_VIEW, prefs.idleLockMinutes * 60_000));
        setLanguage(prefs.language);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [sessions]);

  // Live language switch (Settings): the direction is the root view's own, so every screen
  // flips at once; the native RTL flag is also set so the next launch starts the same way.
  const applyLanguage = useCallback((next: Language) => {
    I18nManager.allowRTL(true);
    I18nManager.forceRTL(isRtl(next));
    setLanguage(next);
  }, []);

  const [splashGone, setSplashGone] = useState(!HAS_SPLASH);
  const dropSplash = useCallback(() => setSplashGone(true), []);

  const ready = language !== null && fontsLoaded && started;
  if (!ready && !HAS_SPLASH) {
    return null;
  }

  // The tree and the splash keep their places here, so neither remounts when the other changes.
  const tree = !ready ? null : (
    <ApplyLanguageContext.Provider value={applyLanguage}>
      <LanguageContext.Provider value={language}>
        <View style={{ flex: 1, direction: rootDirection(language) }}>
          <MachinesContext.Provider value={sessions}>
            <NavigatorGateContext.Provider value={gate}>
              <ThisPhoneContext.Provider value={thisPhone}>
                <TransfersContext.Provider value={transfers}>
                  <CableSetupContext.Provider value={cable}>
                    <PhoneUpdateProvider store={phoneUpdateStore}>
                      <NotificationTapHost adapter={notifications} />
                      <Fragment key={scope.generation}>
                        <ScopedTree
                          scope={scope}
                          sessions={sessions}
                          language={language}
                          switchingRef={switchingRef}
                          gate={gate}
                          revoked={revoked}
                        />
                      </Fragment>
                    </PhoneUpdateProvider>
                  </CableSetupContext.Provider>
                </TransfersContext.Provider>
              </ThisPhoneContext.Provider>
            </NavigatorGateContext.Provider>
          </MachinesContext.Provider>
        </View>
      </LanguageContext.Provider>
    </ApplyLanguageContext.Provider>
  );

  return (
    <>
      {tree}
      {splashGone ? null : (
        <AppSplash
          ready={ready}
          fontsLoaded={fontsLoaded}
          language={language}
          onLayout={hideStillSplash}
          onGone={dropSplash}
        />
      )}
    </>
  );
}

// Everything that belongs to one machine, mounted once per published scope:
// the key above drops every store, every piece of screen state and these
// effects' refs when the scope changes.
function ScopedTree(props: {
  scope: MachineScope;
  sessions: MachineSessions;
  language: Language;
  switchingRef: React.RefObject<boolean>;
  gate: NavigatorGate;
  revoked: boolean;
}): React.JSX.Element {
  const { scope, sessions, language, switchingRef, gate, revoked } = props;
  const { client, connectionStore, authSession } = scope;
  const router = useRouter();
  const pathname = usePathname();
  const pathnameRef = useRef(pathname);
  pathnameRef.current = pathname;
  const layout = useLayoutClass();
  const wide = layout.kind === "wide";
  const thisPhone = useThisPhone();
  const onThisPhone = isThisPhone(scope.id);
  // Before anything below renders: the tree is keyed by machine, so it reads one answer.
  setOnThisPhone(onThisPhone);
  const offer = useThisPhoneOffer({ store: connectionStore, machineId: scope.id, sessions });
  const workOffer = useWorkOffer(client, scope.id);

  // A laptop on the cable wants something: its screen is the one to be on.
  const { state: cabled } = useCableSetup();
  const laptopWaits = cabled.step === "asking";
  useEffect(() => {
    if (laptopWaits && pathnameRef.current !== "/this-phone") router.push("/this-phone");
  }, [laptopWaits, router]);

  // M11 rule 5: the banner's "Pair again" button, confirmed there, ends up
  // here. Unlike the automatic path (whose socket the server has already
  // closed by the time onUnpaired runs), a pin mismatch keeps reconnecting —
  // this disconnects first so the phone stops retrying the old pairing before
  // reusing the exact same clear-and-navigate function: one clearer, two
  // callers, never a third copy of "clear + navigate".
  const handlePairAgain = useCallback(() => {
    // Its own setup pairs it, keeping the work: /pair has no code to scan for it.
    if (onThisPhone && thisPhone !== undefined) {
      router.push("/this-phone");
      void thisPhone.repair();
      return;
    }
    // Read before the disconnect, which forgets why the client was refused.
    const cause = pairAgainCause(connectionStore.get());
    client.disconnect();
    void unpairedHandlerFor({
      id: scope.id,
      cause,
      sessions,
      loadRecord,
      gate,
      navigateToPair: () => router.replace("/pair"),
      log: (line) => console.warn(line),
    })();
  }, [client, connectionStore, scope.id, sessions, router, gate, onThisPhone, thisPhone]);

  // Connects from whatever pairing is on disk — the same path Settings'
  // reconnect() uses — or routes to /pair when the read failed or found
  // nothing, instead of leaving the client `idle` with an empty Dashboard, no
  // banner (bannerKey("idle") is undefined) and no way forward. The sessions
  // refuse to connect while a clear of that machine (pairing-guard.ts) is in
  // flight: Settings is pushed over the Dashboard, so a back gesture from /pair
  // can land here directly, and without that it would reconnect with a token
  // that is (or is about to be) invalidated by that clear.
  const reconnect = useCallback(
    () =>
      reconnectOrPair({
        sessions,
        client,
        gate,
        // Nothing paired: the first-launch welcome while it has not been seen (and never on top of
        // itself), else the pairing screen.
        navigateToPair: () => {
          // This phone's screen is where a phone with no machine sets one up.
          if (pathnameRef.current === "/welcome" || pathnameRef.current === "/this-phone") return;
          void (async () => {
            let welcomeSeen = true;
            try {
              welcomeSeen = await loadWelcomeSeen(
                filePrefsStore,
                Intl.DateTimeFormat().resolvedOptions().locale,
              );
            } catch {
              welcomeSeen = true;
            }
            const route = pairRouteFor({
              pathname: pathnameRef.current,
              welcomeSeen,
              welcomeApplies: Platform.OS !== "web",
            });
            if (route !== undefined) router.replace(route);
          })();
        },
      }),
    [sessions, client, gate, router],
  );

  // `{ client, connectionStore }` is otherwise a
  // fresh object every render, re-rendering every RpcContext consumer
  // (Dashboard, Settings) even when neither value actually changed —
  // all are stable for this mount, so memoise on them.
  const rpcContextValue = useMemo(
    () => ({ machineId: scope.id, client, connectionStore, authSession, reconnect }),
    [scope.id, client, connectionStore, authSession, reconnect],
  );

  return (
    <RpcContext.Provider value={rpcContextValue}>
      <RemovedContext.Provider value={revoked}>
        <PushProvider>
          <VoiceProvider>
            <SafeAreaProvider>
              {/* Every touch anywhere restarts the idle-lock window. */}
              <View style={{ flex: 1 }} onTouchStart={() => authSession.touch()}>
                <NavBarInset>
                  <TopBanners
                    store={connectionStore}
                    onRetry={() => {
                      // Nothing to reconnect to while its Linux is stopped.
                      if (onThisPhone && !thisPhone?.isRunning()) {
                        router.push("/this-phone");
                        return;
                      }
                      void reconnect();
                    }}
                    thisPhone={onThisPhone}
                    offer={offer ?? workOffer}
                    onPairAgain={handlePairAgain}
                    revoked={revoked}
                  >
                    <Stack screenOptions={{ headerShown: false }}>
                      <Stack.Screen name="(tabs)" />
                      {/* First-launch welcome: no swipe back (its own back button steps back). */}
                      <Stack.Screen name="welcome" options={{ gestureEnabled: false }} />
                      {/* Wide layout: Settings draws the same shell as the tabs,
                    so it swaps in place rather than sliding over them. */}
                      <Stack.Screen
                        name="settings"
                        options={{ animation: layout.kind === "wide" ? "none" : "default" }}
                      />
                      <Stack.Screen
                        name="session/[id]"
                        options={{
                          // The screen draws its own ScreenHeader on a phone; wide
                          // only redirects to the sessions split.
                          headerShown: false,
                          animation: layout.kind === "wide" ? "none" : "default",
                          // Fix round 1 (Important 1): `title`, not `headerTitle` — the
                          // screen's own `<Stack.Screen options={{ title: row.summary }} />`
                          // merges into this component's options via
                          // `navigation.setOptions`, and native-stack prefers a string
                          // `headerTitle` over `title` after that merge. Using `title`
                          // here lets the screen's `row.summary` win once the row is
                          // known, while this stays the header until then.
                          title: t(language, "sessions.title"),
                          headerStyle: { backgroundColor: theme.colors.background },
                          headerTintColor: theme.colors.text,
                        }}
                      />
                      <Stack.Screen
                        name="changes"
                        options={{
                          // Phone: ScreenHeader inside the screen. Wide: the shell's
                          // panel header.
                          headerShown: false,
                          animation: wide ? "none" : "default",
                          headerTitle: t(language, "changes.title"),
                          headerStyle: { backgroundColor: theme.colors.background },
                          headerTintColor: theme.colors.text,
                        }}
                      />
                      <Stack.Screen
                        name="history"
                        options={{
                          // Wide: drawn inside the shell with its own panel header.
                          headerShown: !wide,
                          animation: wide ? "none" : "default",
                          headerTitle: t(language, "history.title"),
                          headerStyle: { backgroundColor: theme.colors.background },
                          headerTintColor: theme.colors.text,
                        }}
                      />
                      <Stack.Screen
                        name="collab"
                        options={{
                          // Wide: drawn inside the shell with its own panel header.
                          headerShown: !wide,
                          animation: wide ? "none" : "default",
                          headerTitle: t(language, "collab.title"),
                          headerStyle: { backgroundColor: theme.colors.background },
                          headerTintColor: theme.colors.text,
                        }}
                      />
                      <Stack.Screen
                        name="chat"
                        options={{
                          // The chat draws its own header (Phone-Chat board); wide: its panel's.
                          headerShown: false,
                          animation: wide ? "none" : "default",
                          headerTitle: t(language, "chat.title"),
                          headerStyle: { backgroundColor: theme.colors.background },
                          headerTintColor: theme.colors.text,
                        }}
                      />
                      <Stack.Screen
                        name="thread"
                        options={{
                          // A thread draws its own header and composer; wide: its panel's.
                          headerShown: false,
                          animation: wide ? "none" : "default",
                          headerTitle: t(language, "chat.thread.title"),
                          headerStyle: { backgroundColor: theme.colors.background },
                          headerTintColor: theme.colors.text,
                        }}
                      />
                      <Stack.Screen
                        name="inbox"
                        options={{
                          // Draws its own header (Phone boards) with a back button; wide: its panel's.
                          headerShown: false,
                          animation: wide ? "none" : "default",
                          headerTitle: t(language, "inbox.title"),
                          headerStyle: { backgroundColor: theme.colors.background },
                          headerTintColor: theme.colors.text,
                        }}
                      />
                      <Stack.Screen
                        name="rooms"
                        options={{
                          // Draws its own header (Phone boards) with a back button; wide: its panel's.
                          headerShown: false,
                          animation: wide ? "none" : "default",
                          headerTitle: t(language, "rooms.title"),
                          headerStyle: { backgroundColor: theme.colors.background },
                          headerTintColor: theme.colors.text,
                        }}
                      />
                      <Stack.Screen
                        name="call"
                        options={{
                          // Wide: drawn inside the shell with its own panel header.
                          headerShown: !wide,
                          animation: wide ? "none" : "default",
                          headerTitle: t(language, "call.title"),
                          headerStyle: { backgroundColor: theme.colors.background },
                          headerTintColor: theme.colors.text,
                        }}
                      />
                      <Stack.Screen
                        name="work"
                        options={{
                          // Wide: drawn inside the shell with its own panel header.
                          headerShown: !wide,
                          animation: wide ? "none" : "default",
                          headerTitle: t(language, "work.title"),
                          headerStyle: { backgroundColor: theme.colors.background },
                          headerTintColor: theme.colors.text,
                        }}
                      />
                      <Stack.Screen
                        name="transcript/[id]"
                        options={{
                          // Wide: drawn inside the shell with its own panel header.
                          headerShown: !wide,
                          animation: wide ? "none" : "default",
                          title: t(language, "history.transcript"),
                          headerStyle: { backgroundColor: theme.colors.background },
                          headerTintColor: theme.colors.text,
                        }}
                      />
                      <Stack.Screen
                        name="sidecars/[project]"
                        options={{
                          // Each screen draws its own header (ScreenHeader, or the wide panel's).
                          headerShown: false,
                          animation: wide ? "none" : "default",
                        }}
                      />
                      <Stack.Screen
                        name="phone-browser/[project]"
                        // Draws its own header: the page needs every row it can get.
                        options={{ headerShown: false }}
                      />
                      <Stack.Screen
                        name="sidecar-view"
                        // Slim-header fix: this screen now draws its own single-row
                        // header (back + title + zoom controls + desktop-site
                        // toggle, all in one 44px row) instead of the native
                        // header this used to configure — the native header's
                        // title/right-button layout is what produced the old
                        // two-line header (a long title plus a below-it toggle
                        // pill). `headerShown: false` here hands the whole header
                        // to the screen; see app/sidecar-view.tsx.
                        options={{ headerShown: false }}
                      />
                      <Stack.Screen
                        name="docker/[project]"
                        options={{
                          // Each screen draws its own header (ScreenHeader, or the wide panel's).
                          headerShown: false,
                          animation: wide ? "none" : "default",
                        }}
                      />
                      <Stack.Screen
                        name="terminal/[paneKey]"
                        options={{
                          // The screen draws its own ScreenHeader on a phone; wide
                          // only redirects to the Workspace tab.
                          headerShown: false,
                          animation: layout.kind === "wide" ? "none" : "default",
                          // The screen's own `<Stack.Screen options={{ title }} />`
                          // sets the pane key once mounted (docker/[project].tsx's
                          // same convention) — this is only the default shown first.
                          title: t(language, "workspace.terminal"),
                          headerStyle: { backgroundColor: theme.colors.background },
                          headerTintColor: theme.colors.text,
                        }}
                      />
                      <Stack.Screen
                        name="reviews/index"
                        options={{
                          // Phone: ScreenHeader inside the screen. Wide: the shell's
                          // panel header.
                          headerShown: false,
                          animation: wide ? "none" : "default",
                          title: t(language, "reviews.title"),
                        }}
                      />
                      <Stack.Screen
                        name="reviews/[pr]"
                        options={{
                          headerShown: false,
                          animation: wide ? "none" : "default",
                          title: t(language, "reviews.title"),
                        }}
                      />
                      <Stack.Screen
                        name="todos/index"
                        options={{
                          headerShown: false,
                          animation: wide ? "none" : "default",
                          title: t(language, "todos.title"),
                        }}
                      />
                      <Stack.Screen
                        name="todos/[id]"
                        options={{
                          headerShown: false,
                          animation: wide ? "none" : "default",
                          title: t(language, "todos.title"),
                        }}
                      />
                      <Stack.Screen name="this-phone" options={{ headerShown: false }} />
                      <Stack.Screen name="phone-projects" options={{ headerShown: false }} />
                      <Stack.Screen name="accounts" options={{ headerShown: false }} />
                      <Stack.Screen name="add-github" options={{ headerShown: false }} />
                      <Stack.Screen
                        name="unlock"
                        // No swipe back past the lock: it closes itself once unlocked.
                        options={{ headerShown: false, gestureEnabled: false }}
                      />
                    </Stack>
                  </TopBanners>
                  <TodosSync client={client} machineId={scope.id} />
                  <SecretsSync client={client} machineId={scope.id} />
                  {onThisPhone && <OpenRequestCard client={client} />}
                  {/* After `Stack`, on purpose: see ScopeRouteEffects. */}
                  <ScopeRouteEffects
                    connectionStore={connectionStore}
                    authSession={authSession}
                    reconnect={reconnect}
                    switchingRef={switchingRef}
                    gate={gate}
                  />
                  <WorkTransferEffects client={client} machineId={scope.id} />
                </NavBarInset>
              </View>
            </SafeAreaProvider>
          </VoiceProvider>
        </PushProvider>
      </RemovedContext.Provider>
    </RpcContext.Provider>
  );
}

// The route effects, rendered beside `Stack` and after it. `PushProvider`
// renders neither until its prefs load, so these can only run with `Stack`
// mounted, and React runs a sibling's effects in order, so by the time they do
// `Stack` has registered with the navigation container (scope-routing.ts). Up
// in `ScopedTree` they ran on a commit with no navigator, and a route asked for
// there brought the whole app down.
function ScopeRouteEffects(props: {
  connectionStore: ConnectionStore;
  authSession: AuthSession;
  reconnect: () => Promise<void>;
  switchingRef: React.RefObject<boolean>;
  gate: NavigatorGate;
}): null {
  const { connectionStore, authSession, reconnect, switchingRef, gate } = props;
  const router = useRouter();
  const pathname = usePathname();
  const routingRef = useRef<ScopeRouting | undefined>(undefined);
  routingRef.current ??= createScopeRouting();
  const routing = routingRef.current;

  // A layout effect, for its cleanup: that runs during the commit that removes
  // this tree, where `isReady` would stay true until the passive flush
  // (scope-routing.ts).
  useLayoutEffect(() => {
    gate.setMounted(true);
    return () => gate.setMounted(false);
  }, [gate]);

  // Whatever asked for a route before there was a navigator to take it.
  useEffect(() => {
    gate.flush();
  });

  // Phase 0 owner login: whenever the connection is locked (or the phone
  // locked itself), the unlock screen goes on top of wherever the owner was.
  const [connectionState, setConnectionState] = useState(connectionStore.get().state);
  useEffect(() => {
    setConnectionState(connectionStore.get().state);
    return connectionStore.subscribe((view) => setConnectionState(view.state));
  }, [connectionStore]);
  const [authView, setAuthView] = useState(authSession.get());
  useEffect(() => {
    setAuthView(authSession.get());
    return authSession.subscribe(setAuthView);
  }, [authSession]);
  useEffect(() => {
    routing.connectionChanged(connectionState);
    offlineTodosUnlock.connectionChanged(connectionState);
  }, [routing, connectionState]);
  // The lock-screen "Open offline todos" flag (memory only): cleared once the
  // client is open, when the app leaves the foreground, and with this tree.
  const offlineTodosUnlocked = useOfflineTodosUnlocked();
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (next) =>
      offlineTodosUnlock.appStateChanged(next),
    );
    return () => {
      subscription.remove();
      offlineTodosUnlock.clear();
    };
  }, []);
  useEffect(() => {
    const push = routing.shouldPushUnlock({
      state: connectionState,
      auth: authView,
      pathname,
      switching: switchingRef.current,
      offlineTodosUnlocked,
    });
    if (push) gate.navigate(() => router.push("/unlock"));
  }, [
    routing,
    connectionState,
    authView,
    pathname,
    router,
    switchingRef,
    gate,
    offlineTodosUnlocked,
  ]);

  // Once at launch on whatever route loaded (D3: a browser reload on
  // /unlock, /voice or /settings never connected), and again whenever the
  // route reaches /dashboard: `connect()` is a no-op unless the client is
  // idle/closed/unpaired (rpc-client.ts rule 8), so calling it again is
  // always safe, and it is what activates the connection right after /pair
  // saves a fresh pairing and navigates here — without an app restart.
  useEffect(() => {
    if (routing.shouldConnect(pathname)) void reconnect();
  }, [routing, pathname, reconnect]);

  return null;
}
