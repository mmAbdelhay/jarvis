// "Move work": what will move, read from the side it leaves, before anything does. One project
// with its files and chats to choose, or a line for each of several.
import { useEffect, useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import { Icon } from "@/components/Icon";
import { MoveArrow } from "@/components/MachineTag";
import { Sheet } from "@/components/Sheet";
import { ltr } from "@/lib/bidi";
import { t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { type Preview, readPreview } from "@/lib/move-replies";
import { recentChats } from "@/lib/phone-projects";
import { theme } from "@/lib/theme";
import { type Side, TransferFailed, askCore } from "@/lib/transfer";
import type { QueuedMove } from "@/lib/transfer-queue";
import type { AppTransfers, Laptop } from "@/lib/transfers-app";
import { Button, copyStyles as styles } from "./parts";

const SHOWN_FILES = 8;
const SHOWN_CHATS = 10;

export function moveJob(
  laptop: Laptop,
  project: string,
  from: Side,
  patch: Partial<QueuedMove> = {},
): QueuedMove {
  const base = { kind: "move", project, from, deviceName: laptop.name, chats: [] } as const;
  return { ...base, laptopId: laptop.id, ...patch, chats: patch.chats ?? [] };
}

type Row = { project: string; shown?: Preview; refused?: string };

export function MoveSheet(props: {
  transfers: AppTransfers;
  laptop: Laptop;
  projects: string[];
  to: Side;
  onClose(): void;
}) {
  const { transfers, laptop, to, onClose } = props;
  const language = useLanguage();
  const from: Side = to === "phone" ? "laptop" : "phone";
  // As it was when opened: a list read again behind the sheet does not change it.
  const [projects] = useState(props.projects);
  const [rows, setRows] = useState<Row[] | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [chosen, setChosen] = useState<string[]>([]);
  const single = projects.length === 1;

  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` is Retry asking again.
  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    void (async () => {
      const deps = transfers.deps(laptop.id);
      const found: Row[] = [];
      try {
        for (const project of projects) {
          try {
            const shown = await askCore(deps, from, "move:preview", [project], readPreview);
            found.push({ project, shown });
          } catch (error) {
            // One project that cannot move is named; the rest still may.
            if (!(error instanceof TransferFailed) || error.reason === "interrupted") throw error;
            found.push({ project, refused: error.text || t(language, "copies.failed") });
          }
          if (cancelled) return;
        }
        setChosen(recentChats(found[0]?.shown?.chats ?? [], Date.now()));
        setRows(found);
      } catch {
        if (!cancelled) setFailed(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [transfers, laptop.id, from, projects, attempt]);

  const ready = rows?.filter((row) => row.shown?.exists === true) ?? [];
  const start = () => {
    void transfers.queue.add(
      ready.map(({ project, shown }) =>
        moveJob(laptop, project, from, {
          chats: single ? chosen : recentChats(shown?.chats ?? [], Date.now()),
          open: single,
        }),
      ),
    );
    onClose();
  };

  return (
    <Sheet
      visible
      tall
      onClose={onClose}
      title={
        single
          ? `${projects[0]}: ${t(language, to === "phone" ? "move.toPhone" : "move.toLaptop")}`
          : t(language, to === "phone" ? "move.allToPhone" : "move.allToLaptop")
      }
    >
      <View style={{ gap: theme.spacing.md }}>
        <MoveArrow from={from} laptop={laptop.name} />
        {rows === undefined && !failed && (
          <View style={styles.row}>
            <ActivityIndicator color={theme.colors.accentText} />
            <Text style={styles.meta}>{t(language, "move.reading")}</Text>
          </View>
        )}
        {failed && (
          <>
            <Text style={styles.error}>{t(language, "copies.unreachable")}</Text>
            <Button label={t(language, "common.retry")} onPress={() => setAttempt((n) => n + 1)} />
          </>
        )}
        {/* Above the list, so the button is there however long it is. */}
        {ready.length > 0 && (
          <Button tone="primary" label={t(language, "move.start")} onPress={start} />
        )}
        {rows !== undefined && ready.length === 0 && !rows.some((row) => row.refused) && (
          <Text style={styles.line}>{t(language, "move.nothing")}</Text>
        )}
        {rows?.map(({ project, shown, refused }) => (
          <View key={project} style={{ gap: theme.spacing.xs }}>
            {/* The style fills a row; in this column that would be no height at all. */}
            {!single && <Text style={[styles.title, { flex: 0 }]}>{project}</Text>}
            {refused !== undefined && <Text style={styles.error}>{refused}</Text>}
            {shown?.exists === true && (
              <Shown
                shown={shown}
                detailed={single}
                chosen={chosen}
                toggle={(id) =>
                  setChosen((now) =>
                    now.includes(id) ? now.filter((other) => other !== id) : [...now, id],
                  )
                }
              />
            )}
          </View>
        ))}
        {ready.length > 0 && <Text style={styles.meta}>{t(language, "move.staysNote")}</Text>}
      </View>
    </Sheet>
  );
}

function Shown(props: {
  shown: Preview;
  detailed: boolean;
  chosen: string[];
  toggle(id: string): void;
}) {
  const { shown, detailed, chosen, toggle } = props;
  const language = useLanguage();
  const { files, chats, stays } = shown;
  return (
    <>
      <Text style={styles.line}>{t(language, "move.branch", { branch: shown.branch ?? "" })}</Text>
      {shown.agent !== "idle" && (
        <Text style={[styles.line, { color: theme.colors.warning }]}>
          {t(language, `move.waits.${shown.agent}`)}
        </Text>
      )}
      <Text style={styles.line}>
        {files.length === 0
          ? t(language, "move.noFiles")
          : t(language, "move.files", { count: files.length })}
      </Text>
      {detailed && (
        <>
          {files.slice(0, SHOWN_FILES).map((file) => (
            <Text key={file} style={styles.path} numberOfLines={1} ellipsizeMode="middle">
              {ltr(file)}
            </Text>
          ))}
          {files.length > SHOWN_FILES && (
            <Text style={styles.meta}>
              {t(language, "move.more", { count: files.length - SHOWN_FILES })}
            </Text>
          )}
          {chats.length > 0 && <Text style={styles.section}>{t(language, "move.chats")}</Text>}
          {chats.slice(0, SHOWN_CHATS).map((chat) => {
            const checked = chosen.includes(chat.sessionId);
            return (
              <Pressable
                key={chat.sessionId}
                accessibilityRole="checkbox"
                accessibilityState={{ checked }}
                onPress={() => toggle(chat.sessionId)}
                style={[styles.row, { minHeight: 48, flexWrap: "nowrap" }]}
              >
                <View
                  style={{
                    width: 22,
                    height: 22,
                    alignItems: "center",
                    justifyContent: "center",
                    borderRadius: 6,
                    borderWidth: 2,
                    borderColor: checked ? theme.colors.accent : theme.colors.textMuted,
                    backgroundColor: checked ? theme.colors.accent : "transparent",
                  }}
                >
                  {checked && <Icon name="check" size={14} color={theme.colors.background} />}
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.line} numberOfLines={1}>
                    {chat.summary || chat.sessionId}
                  </Text>
                  <Text style={styles.meta}>
                    {new Date(chat.updatedAt).toLocaleString(language)}
                  </Text>
                </View>
              </Pressable>
            );
          })}
          {stays.length > 0 && <Text style={styles.section}>{t(language, "move.stays")}</Text>}
          {stays.slice(0, SHOWN_FILES).map((file) => (
            <Text key={file} style={styles.path} numberOfLines={1} ellipsizeMode="middle">
              {ltr(file)}
            </Text>
          ))}
          {stays.length > SHOWN_FILES && (
            <Text style={styles.meta}>
              {t(language, "move.more", { count: stays.length - SHOWN_FILES })}
            </Text>
          )}
        </>
      )}
      {!detailed && chats.length > 0 && (
        <Text style={styles.meta}>
          {t(language, "move.chatCount", { count: recentChats(chats, Date.now()).length })}
        </Text>
      )}
      {shown.elsewhere > 0 && (
        <Text style={styles.meta}>{t(language, "move.elsewhere", { count: shown.elsewhere })}</Text>
      )}
    </>
  );
}
