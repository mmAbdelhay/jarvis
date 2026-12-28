// Calls, messages and "Claude is asking" from This phone's own Jarvis, whichever computer is on
// screen and also while Jarvis is locked. A signed-in connection asks This phone for an alerts
// grant; the grant (in the secure store) then opens its own narrow socket on 127.0.0.1.
import { type AlertsGrant, parseAlertsGrant } from "@jarvis/wire";
import { useEffect, useState } from "react";
import { AppState } from "react-native";
import { connectedPrefs } from "./connected-prefs-instance";
import { type CallAction, connectedService } from "./connected-service";
import { t } from "./i18n";
import { useLanguage } from "./language-context";
import { createNativeLocalSink } from "./local-notifications";
import { useMachineSessions } from "./machine-context";
import type { Borrowed, MachineSessions } from "./machine-sessions";
import { secureRandomBytes } from "./random-bytes";
import { expoSecureStore } from "./secure-store";
import { THIS_PHONE_ID } from "./this-phone";
import {
  type AlertsClient,
  type AlertsSocket,
  createAlertsClient,
  createAlertsPresenter,
} from "./this-phone-alerts";
import { useThisPhone } from "./this-phone-context";

const GRANT_KEY = "jarvis.thisphone.alerts";
const LOCKED_NOTE = "thisphone-locked";
const TOUCH_MS = 60_000;

let presenter: ReturnType<typeof createAlertsPresenter> | undefined;
let alerts: AlertsClient | undefined;
let kept: CallAction | undefined;
let covering = false;

/** True while locked alerts are set up, so "nothing can arrive until unlocked" is not true. */
export const alertsCovering = (): boolean => covering;

/** True when the action was for This phone's call, and has been dealt with here. */
export function answerOnThisPhone(
  event: CallAction,
  sessions: MachineSessions,
  onScreen: boolean,
): boolean {
  if (!presenter?.rang(event.call)) return false;
  // Declining needs no unlock; answering does, and the caller keeps ringing meanwhile.
  if (event.action === "decline") return alerts?.decline(event.call) === true;
  if (onScreen) return false;
  kept = event;
  void sessions.switchTo(THIS_PHONE_ID);
  return true;
}

export function takeAnswerOnThisPhone(): CallAction | undefined {
  const action = kept;
  kept = undefined;
  return action;
}

function forget(setGrant: (grant: undefined) => void): void {
  setGrant(undefined);
  void expoSecureStore.delete(GRANT_KEY).catch(() => undefined);
}

let dropMounted: (() => void) | undefined;

/** This phone was unpaired from this app: the grant and its socket go now. */
export async function forgetThisPhoneAlerts(): Promise<void> {
  alerts?.close();
  dropMounted?.();
  await expoSecureStore.delete(GRANT_KEY).catch(() => undefined);
}

export function ThisPhoneAlerts(props: {
  /** Notifications are on; `off` is the user having turned them off. */
  enabled: boolean;
  off: boolean;
  needsService: boolean;
  /** This phone is the computer on screen. */
  onScreen: boolean;
}): null {
  const sessions = useMachineSessions();
  const phone = useThisPhone();
  const language = useLanguage();
  const [grant, setGrant] = useState<AlertsGrant | undefined>(undefined);
  const on = props.enabled && phone !== undefined;
  const { off, onScreen } = props;

  useEffect(() => {
    void expoSecureStore
      .get(GRANT_KEY)
      .then((text) => {
        const saved = text === undefined ? undefined : parseAlertsGrant(JSON.parse(text));
        setGrant((now) => now ?? saved);
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    const drop = (): void => setGrant(undefined);
    dropMounted = drop;
    return () => {
      if (dropMounted === drop) dropMounted = undefined;
    };
  }, []);

  // The signed-in side: asks for the grant, and drops it on sign out, unpair or switch off.
  useEffect(() => {
    if (phone === undefined || (!on && !off)) return;
    let stopped = false;
    let borrowed: Borrowed | undefined;
    let stop: (() => void) | undefined;
    const local = createNativeLocalSink(() => language);
    void sessions.borrow(THIS_PHONE_ID).then((got) => {
      if (stopped) return got?.release();
      // No record of This phone any more: it was removed from this app.
      if (got === undefined) return forget(setGrant);
      borrowed = got;
      const { client, authSession } = got;
      let asked = false;
      let grace: ReturnType<typeof setTimeout> | undefined;
      const state = (now: string): void => {
        clearTimeout(grace);
        if (now === "open") {
          asked = false;
          void local.cancel(LOCKED_NOTE);
          if (off) {
            void client.call("alerts:revoke", [], { whenNotOpen: "reject" });
            forget(setGrant);
            return;
          }
          void client.call("alerts:issue", [], { whenNotOpen: "reject" }).then((reply) => {
            const value = reply.ok ? (reply.value as { grant?: unknown }) : undefined;
            const next = parseAlertsGrant(value?.grant);
            if (next === undefined || stopped) return;
            void expoSecureStore.set(GRANT_KEY, JSON.stringify(next)).catch(() => undefined);
            setGrant(next);
          });
        } else if (now === "locked" && !off) {
          // A locked welcome resumes by itself when the session still holds a login.
          grace = setTimeout(() => {
            void expoSecureStore.get(GRANT_KEY).then((saved) => {
              if (stopped || saved !== undefined) return;
              void local.show({
                id: LOCKED_NOTE,
                channel: "requests",
                title: t(language, "app.title"),
                body: t(language, "peoplePhone.unlock"),
                data: { kind: "home" },
              });
            });
          }, 3_000);
        }
      };
      const offState = client.onState(state);
      state(client.state());
      const offAuth = authSession.subscribe(() => {
        const cause = authSession.get().lockCause;
        if (cause === "logout" || cause === "signed-out") forget(setGrant);
      });
      // Coming to the app while nothing can arrive: ask for the fingerprint, once.
      const offApp = AppState.addEventListener("change", (next) => {
        if (next !== "active" || onScreen || off || asked || client.state() !== "locked") return;
        void expoSecureStore.get(GRANT_KEY).then((saved) => {
          if (saved !== undefined || asked) return;
          asked = true;
          void phone.signIn(authSession);
        });
      });
      // Using the app is using this phone: its idle lock does not run while another computer
      // is on screen and in use.
      const touching = setInterval(() => {
        if (
          !onScreen &&
          AppState.currentState === "active" &&
          !sessions.current().authSession.get().lockedLocally
        )
          authSession.touch();
      }, TOUCH_MS);
      stop = () => {
        clearTimeout(grace);
        clearInterval(touching);
        offApp.remove();
        offAuth();
        offState();
      };
    });
    return () => {
      stopped = true;
      stop?.();
      borrowed?.release();
    };
  }, [on, off, onScreen, phone, sessions, language]);

  // The alerts side: needs only the grant, so it stays through the app lock.
  useEffect(() => {
    if (!on || grant === undefined) return;
    let screen: Borrowed | undefined;
    let stopped = false;
    if (onScreen) {
      void sessions.borrow(THIS_PHONE_ID).then((got) => {
        if (stopped) return got?.release();
        screen = got;
      });
    }
    const live = createAlertsPresenter({
      sink: createNativeLocalSink(() => language),
      language: () => language,
      previews: () => connectedPrefs.get().notificationPreviews,
      covered: () => screen?.client.state() === "open",
      log: (line) => console.log(line),
    });
    presenter = live;
    const client = createAlertsClient({
      grant,
      socket: (url) => new WebSocket(url) as unknown as AlertsSocket,
      nonce: () =>
        Array.from(secureRandomBytes(16), (b) => b.toString(16).padStart(2, "0")).join(""),
      onEvent: (event) => live.event(event),
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    });
    alerts = client;
    covering = true;
    return () => {
      stopped = true;
      screen?.release();
      client.close();
      if (alerts === client) {
        alerts = undefined;
        covering = false;
      }
    };
  }, [on, grant, onScreen, sessions, language]);

  const service = on && grant !== undefined && props.needsService;
  useEffect(() => {
    if (!service || !connectedService.available()) return;
    connectedService.start(t(language, "notify.serviceTitle"), t(language, "notify.serviceText"));
    return () => connectedService.stop();
  }, [service, language]);

  return null;
}
