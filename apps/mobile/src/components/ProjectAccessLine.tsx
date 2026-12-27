// What the laptop lets this phone keep of the project on screen. Read while
// signed in; nothing shows when the laptop cannot say.
import { useEffect, useState } from "react";
import { StyleSheet, Text } from "react-native";
import { t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { type AccessRow, accessLineKeys, projectLevel, readAccessList } from "@/lib/project-access";
import { useMachineId, useRpcClient } from "@/lib/rpc-context";
import { theme } from "@/lib/theme";
import { isThisPhone } from "@/lib/this-phone";

export function ProjectAccessLine(props: { project: string }) {
  const language = useLanguage();
  const client = useRpcClient();
  const machineId = useMachineId();
  const mine = machineId !== null && isThisPhone(machineId);
  const [rows, setRows] = useState<AccessRow[]>([]);
  // Asked again per project: the laptop may have changed it since.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `props.project` re-reads
  useEffect(() => {
    if (mine) return;
    let cancelled = false;
    const read = () => {
      void client.call("access:list", []).then((result) => {
        if (!cancelled && result.ok) setRows(readAccessList(result.value));
      });
    };
    if (client.state() === "open") read();
    const stop = client.onState((state) => {
      if (state === "open") read();
    });
    return () => {
      cancelled = true;
      stop();
    };
  }, [client, mine, props.project]);
  const level = mine ? undefined : projectLevel(rows, props.project);
  if (level === undefined) return null;
  const { label, line } = accessLineKeys(level);
  return <Text style={styles.line}>{`${t(language, label)}. ${t(language, line)}`}</Text>;
}

const styles = StyleSheet.create({
  line: { ...theme.type.body, color: theme.colors.textMuted },
});
