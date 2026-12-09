import { Redirect, useLocalSearchParams } from "expo-router";
import { WidePanel } from "@/components/WidePanel";
import { WideShell } from "@/components/WideShell";
import { t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { sessionRouteId } from "@/lib/session-screen";
import { useLayoutClass } from "@/lib/use-layout-class";
import { ChangesScreen } from "@/screens/ChangesScreen";
import { changesRedirect } from "@/lib/tab-model";

export default function ChangesRoute() {
  const language = useLanguage();
  const sessionId = sessionRouteId(useLocalSearchParams().id);
  const wide = useLayoutClass().kind === "wide";
  // Phone (beta 6): Changes is a section of Workspace, so every link to /changes (a session's
  // detail, a notification, a workspace tab) lands there with the bottom bar kept.
  if (!wide) return <Redirect href={changesRedirect(sessionId)} />;
  // Wide layout: inside the shell as two panes, files and diff, with no
  // panel frame (the Workspace tab shows the stacked screen inline).
  return (
    <WideShell>
      <WidePanel title={t(language, "changes.title")} bare>
        <ChangesScreen sessionId={sessionId} embedded={false} layout="split" />
      </WidePanel>
    </WideShell>
  );
}
