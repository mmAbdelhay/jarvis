import { useLocalSearchParams, useRouter } from "expo-router";
import { StyleSheet, View } from "react-native";
import { ScreenHeader } from "@/components/ScreenHeader";
import { WidePanel } from "@/components/WidePanel";
import { WideShell } from "@/components/WideShell";
import { t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { theme } from "@/lib/theme";
import { useLayoutClass } from "@/lib/use-layout-class";
import { DockerScreen } from "@/screens/DockerScreen";

export default function DockerRoute() {
  const language = useLanguage();
  const router = useRouter();
  const wide = useLayoutClass().kind === "wide";
  const { project } = useLocalSearchParams<{ project: string }>();
  // expo-router already decodes a dynamic segment before handing it back
  // (sidecars/[project].tsx's own note) — used as-is, never re-decoded.
  const projectName = typeof project === "string" ? project : "";
  // Wide layout: inside the shell as a centred panel (the Workspace tab
  // shows the same screen inline).
  return (
    <WideShell>
      <WidePanel title={projectName || t(language, "docker.title")}>
        <View style={styles.screen}>
          {!wide && (
            <ScreenHeader
              title={t(language, "docker.title")}
              onBack={router.back}
              {...(projectName === "" ? {} : { subtitle: projectName })}
            />
          )}
          <DockerScreen project={projectName} />
        </View>
      </WidePanel>
    </WideShell>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: theme.colors.background },
});
