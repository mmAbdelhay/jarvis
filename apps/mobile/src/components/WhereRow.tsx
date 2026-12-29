// Under a chat's or a terminal's header: the machine it runs on, and the way to take it to the
// other one. Nothing where there is only one machine.
import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { MachineTag } from "@/components/MachineTag";
import { MoveSheet, moveJob } from "@/components/copies/MoveSheet";
import { MoveStatus } from "@/components/copies/MoveStatus";
import { t } from "@/lib/i18n";
import { IconButton } from "@/components/IconButton";
import { useLanguage } from "@/lib/language-context";
import { theme } from "@/lib/theme";
import { type Outcome, jobKey } from "@/lib/transfer-queue";
import type { AppTransfers, Laptop } from "@/lib/transfers-app";
import { useQueueState } from "@/lib/transfers-context";
import { mayMove } from "@/lib/where";
import { useWhere } from "@/lib/where-context";

export function WhereRow(props: { project: string | null | undefined }) {
  const { project } = props;
  const where = useWhere();
  const language = useLanguage();
  const [moving, setMoving] = useState(false);
  if (where === undefined) return null;
  const { laptop } = where.view;
  const may =
    typeof project === "string" &&
    laptop !== undefined &&
    mayMove(where.view, project, where.there);
  return (
    <>
      <View style={styles.row}>
        {/* The tag aligns itself to the start; the box keeps it in the middle of the row. */}
        <View>
          <MachineTag side={where.here} />
        </View>
        {may && (
          <Pressable accessibilityRole="button" onPress={() => setMoving(true)} style={styles.move}>
            <Text style={styles.moveText}>
              {t(language, where.there === "phone" ? "move.toPhone" : "move.toLaptop")}
            </Text>
          </Pressable>
        )}
        {may && moving && (
          <MoveSheet
            transfers={where.transfers}
            laptop={laptop as Parameters<typeof MoveSheet>[0]["laptop"]}
            projects={[project]}
            to={where.there}
            onClose={() => setMoving(false)}
          />
        )}
      </View>
      {typeof project === "string" && laptop !== undefined && (
        <MoveNews transfers={where.transfers} laptop={laptop as Laptop} project={project} />
      )}
    </>
  );
}

/** How a move of this project goes and how it ended, since the screen was opened. */
function MoveNews(props: { transfers: AppTransfers; laptop: Laptop; project: string }) {
  const { transfers, laptop, project } = props;
  const language = useLanguage();
  const state = useQueueState(transfers);
  const jobs = (["laptop", "phone"] as const).map((from) => moveJob(laptop, project, from));
  // What ended before, or was closed here, is not news.
  const [old, setOld] = useState<(Outcome | undefined)[]>(() =>
    jobs.map((job) => transfers.queue.get().outcomes[jobKey(job)]),
  );
  const queued = (key: string) => state.queued.some((job) => jobKey(job) === key);
  const shown = jobs.filter((job, at) => {
    const outcome = state.outcomes[jobKey(job)];
    return queued(jobKey(job)) || (outcome !== undefined && outcome !== old[at]);
  });
  if (shown.length === 0) return null;
  return (
    <View style={styles.news}>
      <View style={styles.newsText}>
        {shown.map((job) => (
          <MoveStatus key={job.from} transfers={transfers} state={state} job={job} />
        ))}
      </View>
      {!shown.some((job) => queued(jobKey(job))) && (
        <IconButton
          icon="close"
          label={t(language, "move.closeNews")}
          iconSize={16}
          onPress={() => setOld(jobs.map((job) => state.outcomes[jobKey(job)]))}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    minHeight: 44,
    paddingHorizontal: 16,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.hairline,
    backgroundColor: theme.colors.ground,
  },
  news: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.hairline,
    backgroundColor: theme.colors.surface,
  },
  newsText: { flex: 1, gap: 8 },
  move: { minHeight: 44, justifyContent: "center" },
  moveText: { color: theme.colors.accentText, fontFamily: theme.font.semibold, fontSize: 13 },
});
