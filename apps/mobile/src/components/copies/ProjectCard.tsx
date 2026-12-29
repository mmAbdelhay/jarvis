import { useState } from "react";
import { Text, View } from "react-native";
import { ltr } from "@/lib/bidi";
import { formatSize } from "@/lib/copy-format";
import { t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { type ProjectRow, maySend, moveTo } from "@/lib/phone-projects";
import { accessLineKeys } from "@/lib/project-access";
import { type QueueState, type QueuedJob, jobKey } from "@/lib/transfer-queue";
import type { AppTransfers, Laptop } from "@/lib/transfers-app";
import { MachineTag } from "@/components/MachineTag";
import { CopyDetails } from "./CopyDetails";
import { JobStatus } from "./JobStatus";
import { KeptWork } from "./KeptWork";
import { MoveSheet, moveJob } from "./MoveSheet";
import { MoveStatus } from "./MoveStatus";
import { Button, copyStyles as styles } from "./parts";

export function projectJob(laptop: Laptop, project: string, from: "laptop" | "phone"): QueuedJob {
  return { kind: "project", project, from, deviceName: laptop.name, laptopId: laptop.id };
}

export function ProjectCard(props: {
  transfers: AppTransfers;
  state: QueueState;
  laptop: Laptop;
  row: ProjectRow;
  reload(): void;
}) {
  const { transfers, state, laptop, row, reload } = props;
  const language = useLanguage();
  const [asking, setAsking] = useState(false);
  const [more, setMore] = useState(false);
  const [moving, setMoving] = useState(false);
  const live = row.level === "live";
  const down = projectJob(laptop, row.project, "laptop");
  const up = projectJob(laptop, row.project, "phone");
  const to = moveTo(row);
  const moves = (["laptop", "phone"] as const).map((from) => moveJob(laptop, row.project, from));
  const keys = [down, up, ...moves].map(jobKey);
  const busy = state.queued.some((job) => keys.includes(jobKey(job)));
  const copied = state.copied[`${laptop.id}/${row.project}`];
  const copy = () => {
    setAsking(false);
    void transfers.queue.add([down]);
  };

  return (
    <View style={styles.card}>
      <View style={styles.row}>
        <Text style={styles.title}>{row.project}</Text>
        <Text style={styles.tag}>{t(language, accessLineKeys(row.level).label)}</Text>
      </View>
      {row.at !== undefined && !live && (
        <View style={styles.row}>
          <MachineTag
            side={row.at.side}
            {...(row.at.device === undefined ? {} : { name: row.at.device })}
          />
          <Text style={[styles.line, { flexShrink: 1 }]}>
            {t(language, row.at.device === undefined ? `move.at.${row.at.side}` : "move.at.other")}{" "}
            {t(language, "move.since", { when: new Date(row.at.since).toLocaleString(language) })}
          </Text>
        </View>
      )}
      {row.at?.device !== undefined && !live && (
        <Text style={styles.meta}>
          {t(language, "move.at.otherNote", { device: row.at.device })}
        </Text>
      )}
      {row.state !== undefined && (
        <Text style={row.at === undefined ? styles.line : styles.meta}>
          {t(language, `copies.state.${row.state}`)}
        </Text>
      )}
      {live && (
        <Text style={styles.meta}>
          {t(language, row.onPhone ? "copies.liveCopy" : "copies.liveOnly")}
        </Text>
      )}
      {copied !== undefined && (
        <Text style={styles.meta}>
          {t(language, "copies.lastCopied", {
            when: new Date(copied.at).toLocaleString(language),
            size: formatSize(copied.size),
          })}
        </Text>
      )}

      <JobStatus transfers={transfers} state={state} job={down} />
      <JobStatus transfers={transfers} state={state} job={up} />

      {moves.map((job) => (
        <MoveStatus key={job.from} transfers={transfers} state={state} job={job} />
      ))}

      {row.canMove && (
        <Button
          tone="primary"
          label={t(language, to === "phone" ? "move.toPhone" : "move.toLaptop")}
          disabled={busy}
          onPress={() => setMoving(true)}
        />
      )}
      {moving && (
        <MoveSheet
          transfers={transfers}
          laptop={laptop}
          projects={[row.project]}
          to={to}
          onClose={() => setMoving(false)}
        />
      )}
      {!row.onPhone && !asking && (
        <Button
          {...(row.canMove ? {} : { tone: "primary" as const })}
          label={t(language, "copies.copy")}
          disabled={live || busy}
          onPress={() => setAsking(true)}
        />
      )}
      {asking && (
        <View style={styles.card}>
          <Text style={styles.section}>{t(language, "copies.notComing")}</Text>
          {row.uncommitted > 0 && (
            <Text style={styles.line}>
              {t(language, "copies.uncommitted", { count: row.uncommitted })}
            </Text>
          )}
          {row.ignoredFiles.length > 0 && (
            <>
              <Text style={styles.line}>{t(language, "copies.ignored")}</Text>
              {row.ignoredFiles.map((file) => (
                <Text key={file} style={styles.path} selectable>
                  {ltr(file)}
                </Text>
              ))}
            </>
          )}
          {row.uncommitted === 0 && row.ignoredFiles.length === 0 && (
            <Text style={styles.meta}>{t(language, "copies.nothingLeft")}</Text>
          )}
          <Button tone="primary" label={t(language, "copies.start")} onPress={copy} />
          <Button label={t(language, "copies.cancel")} onPress={() => setAsking(false)} />
        </View>
      )}
      {row.onPhone && !live && (row.state === "laptop" || row.state === "both") && (
        <Button label={t(language, "copies.update")} disabled={busy} onPress={copy} />
      )}
      {row.onPhone && row.unsent > 0 && (
        <>
          <Button
            {...(row.canMove ? {} : { tone: "primary" as const })}
            label={t(language, "copies.send")}
            disabled={!maySend(row.level) || busy}
            onPress={() => void transfers.queue.add([up])}
          />
          {!maySend(row.level) && <Text style={styles.meta}>{t(language, "copies.readOnly")}</Text>}
        </>
      )}
      {row.onPhone && (
        <Button
          label={t(language, more ? "copies.less" : "copies.more")}
          onPress={() => setMore((open) => !open)}
        />
      )}
      <KeptWork transfers={transfers} laptop={laptop} row={row} reload={reload} />
      {more && <CopyDetails {...props} />}
    </View>
  );
}
