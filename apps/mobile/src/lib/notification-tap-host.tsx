// A tapped notification may be for any machine, so what hears it lives above the
// keyed tree: one subscription for the app's life, and one set of handled ids,
// or `lastResponse()` would replay the last tap on every machine switched to.
// Every decision is `handleNotificationTap`'s (push-context-support.ts).
import { useRouter } from "expo-router";
import { useEffect, useMemo, useRef } from "react";
import { AppState } from "react-native";
import { dialogs } from "./dialog";
import { t } from "./i18n";
import { useLanguage } from "./language-context";
import { useMachineSessions, useNavigatorGate } from "./machine-context";
import { machineStore } from "./machine-store-instance";
import type { MachineId } from "./machine-index";
import { NOTIFICATION_NAV_WAIT_MS, planNativeTap } from "./notification-tap";
import { parseSessionList } from "./sessions-store";
import { pushNative } from "./push-native";
import type { NotificationResponse, NotificationsAdapter } from "./notifications";
import { dropped, gateTapRouter, handleNotificationTap, waitForOpen } from "./push-context-support";

export function NotificationTapHost(props: { adapter: NotificationsAdapter }): null {
  const { adapter } = props;
  const sessions = useMachineSessions();
  const gate = useNavigatorGate();
  const language = useLanguage();
  const router = useRouter();
  const handledIds = useRef(new Set<string>()).current;
  const tapRouter = useMemo(
    () => gateTapRouter(gate, sessions, (route) => router.push(route)),
    [gate, sessions, router],
  );

  useEffect(() => {
    const handle = (response: NotificationResponse): void => {
      handleNotificationTap(
        {
          sessions,
          findByDeviceId: machineStore.findByDeviceId,
          router: tapRouter,
          handledIds,
          waitForOpen: (client) => waitForOpen(client, NOTIFICATION_NAV_WAIT_MS),
          notice: () => dialogs.notice(t(language, "machines.tapGone")),
        },
        response,
      ).catch(() => console.warn("notifications: handling a tap failed"));
    };
    const unsubscribe = adapter.onResponse(handle);

    let cancelled = false;
    adapter
      .lastResponse()
      .then((response) => {
        if (!cancelled && response !== undefined) handle(response);
      })
      .catch(() => console.warn("notifications: reading the last tap failed"));

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [adapter, sessions, tapRouter, handledIds, language]);

  // A tap on a push the phone's own native service posted (a closed or backgrounded app): the
  // service keeps the tap for JS to take, so look on mount and each time the app comes forward.
  useEffect(() => {
    const takeNativeTap = async (): Promise<void> => {
      const extra = pushNative.takePendingTap();
      if (extra === null) return;
      // Only the owner laptop's pushes exist, so the tap belongs to it.
      const owner = pushNative.owner();
      if (owner !== null) {
        const outcome = await sessions.switchTo(owner as MachineId);
        if (outcome === "superseded" || outcome === "unknown") {
          dropped(outcome === "superseded" ? "switch superseded" : "machine unknown");
          return;
        }
      }
      const client = sessions.current().client;
      if (!(await waitForOpen(client, NOTIFICATION_NAV_WAIT_MS))) {
        dropped("not open in time");
        return;
      }
      let sessionIds = new Set<string>();
      if (typeof extra["kind"] === "string" && extra["kind"].startsWith("session-")) {
        const result = await client.call("sessions:list", [], { whenNotOpen: "reject" });
        if (!result.ok) {
          dropped("sessions list failed");
          return;
        }
        sessionIds = new Set(parseSessionList(result.value).map((row) => row.id));
      }
      const plan = planNativeTap(extra, sessionIds);
      // The machine it was planned on has gone from the screen during the call.
      if (sessions.current().client !== client) {
        dropped("machine changed");
        return;
      }
      if (plan?.route !== undefined) tapRouter.push(plan.route);
      else dropped(`no route: ${plan === undefined ? "unplanned" : plan.reason}`);
    };
    const run = (): void => {
      takeNativeTap().catch(() => console.warn("notifications: handling a push tap failed"));
    };
    run();
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "active") run();
    });
    return () => sub.remove();
  }, [sessions, tapRouter]);

  return null;
}
