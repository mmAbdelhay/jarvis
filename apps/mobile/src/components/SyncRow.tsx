// The way into the Sync screen, saying what waits there.
import { useRouter } from "expo-router";
import { NavRow } from "@/components/NavRow";
import { t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { useMachineId } from "@/lib/rpc-context";
import { useSyncStatus } from "@/lib/todos-sync-status";
import { useOwnTodos } from "@/lib/use-own-todos";

export function SyncRow() {
  const language = useLanguage();
  const router = useRouter();
  const { status } = useSyncStatus(useMachineId());
  const own = useOwnTodos();
  const waiting = status.waiting + (own?.count ?? 0);
  const parts = [
    waiting > 0 ? t(language, "sync.waitingCount", { n: waiting }) : t(language, "sync.nothing"),
  ];
  if (status.refused.length > 0) {
    parts.push(t(language, "sync.refusedCount", { n: status.refused.length }));
  }
  if (status.stuck === "laptop-outdated") parts.push(t(language, "sync.laptopOutdated"));
  return (
    <NavRow
      icon="refresh"
      title={t(language, "sync.title")}
      description={parts.join(" · ")}
      onPress={() => router.push("/todos/sync")}
    />
  );
}
