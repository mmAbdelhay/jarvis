import { Redirect } from "expo-router";
import { useEffect, useState } from "react";
import { Platform } from "react-native";
import { loadActiveMachine } from "@/lib/machine-store-instance";
import { loadWelcomeSeen } from "@/lib/prefs";
import { filePrefsStore } from "@/lib/prefs-file";
import { type LaunchRoute, launchRoute } from "@/lib/welcome-model";

type Target = LaunchRoute;

// The real check Task 5 replaces the always-"/pair" placeholder with: a
// stored pairing record (with its matching token) routes straight to the
// Dashboard; anything else — nothing stored, or an unusable record —
// routes to pairing.
export default function Index() {
  const [target, setTarget] = useState<Target | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      let loaded: Awaited<ReturnType<typeof loadActiveMachine>>;
      try {
        loaded = await loadActiveMachine();
      } catch {
        // I5: a secure-store read failure routes to /pair, whose own check
        // then shows check-failed, rather than leaving the app on a blank
        // screen forever. Logged without any secret — just the fact that the
        // read failed.
        console.warn("index: reading the active machine failed, routing to /pair");
        loaded = undefined;
      }
      // First launch with nothing paired: the welcome, once (then /pair). A read that throws
      // counts as seen, so it can never trap anyone in the welcome.
      let welcomeSeen = true;
      try {
        welcomeSeen = await loadWelcomeSeen(
          filePrefsStore,
          Intl.DateTimeFormat().resolvedOptions().locale,
        );
      } catch {
        welcomeSeen = true;
      }
      if (!cancelled) {
        setTarget(
          launchRoute({
            machineStored: loaded !== undefined,
            welcomeSeen,
            welcomeApplies: Platform.OS !== "web",
          }),
        );
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  if (target === null) {
    return null;
  }

  return <Redirect href={target} />;
}
