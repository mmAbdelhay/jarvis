// The top of Home, above the Dashboard's panels: how many agents are
// working, any question a session is waiting at (answerable right here),
// and each account's capacity. The data is home-store's; this only draws
// and answers.
import { useState } from "react";
import type { SystemMetrics } from "@jarvis/core";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { CapacityCards } from "@/components/CapacityCards";
import { HomeTiles } from "@/components/HomeTiles";
import { PromptCard } from "@/components/PromptCard";
import type { SessionSummary } from "@/lib/dashboard-store";
import { formatSessionElapsed } from "@/lib/format";
import { bannerFits, homeSubtitle } from "@/lib/home-wide";
import type { HomeView } from "@/lib/home-store";
import { countsUnknown } from "@/lib/home-active";
import { promptLayout } from "@/lib/session-prompt";
import { t, type Language } from "@/lib/i18n";
import { theme } from "@/lib/theme";
import type { Side } from "@/lib/transfer";

/** At most this many question cards: more than that and Home is all cards. */
const MAX_WAITING_CARDS = 3;

export function homeHeadline(
  language: Language,
  live: number,
  waiting: number,
  /** Some may be idle at their prompt: say open, not working. */
  open = false,
): { title: string; subtitle: string } {
  const title =
    live === 0
      ? t(language, "home.idle")
      : live === 1
        ? t(language, open ? "home.agentOpen" : "home.workingOne")
        : t(language, open ? "home.agentsOpen" : "home.working", { count: live });
  const subtitle =
    waiting === 0
      ? t(language, "home.allClear")
      : t(language, "home.waitingCount", { count: waiting });
  return { title, subtitle };
}

/** "3 on the laptop, 1 on this phone"; nothing to say when nothing runs. */
export function whereLine(
  language: Language,
  counts: { laptop: number; phone: number } | undefined,
): string | undefined {
  if (counts === undefined || counts.laptop + counts.phone === 0) return undefined;
  const { laptop, phone } = counts;
  if (laptop > 0 && phone > 0) return t(language, "where.both", { laptop, phone });
  const one = laptop + phone === 1;
  if (phone === 0) return t(language, one ? "where.oneLaptop" : "where.allLaptop");
  return t(language, one ? "where.onePhone" : "where.allPhone");
}

/** What only the wide Home draws: the header's actions and the tiles row. */
export type HomeTopWide = {
  /** "MacBook connected", or the connection's own state text. */
  connection: string;
  metrics: SystemMetrics | undefined;
  content: number;
  inner: number;
  onNewTerminal(): void;
  onNewSession(): void;
};

export function HomeTop(props: {
  language: Language;
  home: HomeView;
  sessions: SessionSummary[];
  liveCount: number;
  now: number;
  /** Wide: header row with actions, banner prompts and the tiles row. */
  wide: HomeTopWide | undefined;
  onAnswer(
    sessionId: string,
    index: number,
    label: string,
    digest: string | undefined,
  ): Promise<"answered" | "changed" | "offline">;
  onOpen(sessionId: string): void;
  /** How many run on each machine; undefined where there is only one. */
  counts?: { laptop: number; phone: number } | undefined;
  /** The machine a question is waiting on. */
  side?: Side | undefined;
  /** "Update available" text, or undefined when there is no update. */
  updateBanner: string | undefined;
  /** Opens Settings at its Updates section. */
  onOpenUpdates(): void;
}) {
  const [busy, setBusy] = useState<string | undefined>(undefined);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const headline = homeHeadline(
    props.language,
    props.liveCount,
    props.home.waiting.length,
    countsUnknown(props.sessions),
  );

  async function answer(
    sessionId: string,
    index: number,
    label: string,
    digest: string | undefined,
  ): Promise<void> {
    setBusy(sessionId);
    const outcome = await props.onAnswer(sessionId, index, label, digest);
    setBusy(undefined);
    setNotes((current) => {
      const next = { ...current };
      if (outcome === "answered") delete next[sessionId];
      else
        next[sessionId] = t(
          props.language,
          outcome === "changed" ? "session.promptChanged" : "session.promptOffline",
        );
      return next;
    });
  }

  const wide = props.wide;
  return (
    <View style={wide === undefined ? styles.top : styles.topWide}>
      {wide === undefined ? (
        <View>
          <Text style={styles.title}>{headline.title}</Text>
          <Text style={styles.subtitle}>
            {whereLine(props.language, props.counts) ?? headline.subtitle}
          </Text>
        </View>
      ) : (
        <View style={styles.headerWide}>
          <View style={styles.headerText}>
            <Text style={styles.titleWide}>{headline.title}</Text>
            <Text style={styles.subtitleWide}>
              {homeSubtitle(props.language, props.home.waiting.length, wide.connection)}
            </Text>
          </View>
          <View style={styles.actions}>
            <Pressable
              accessibilityRole="button"
              onPress={wide.onNewTerminal}
              style={styles.action}
            >
              <Text style={styles.actionText}>{t(props.language, "home.newTerminal")}</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              onPress={wide.onNewSession}
              style={[styles.action, styles.actionPrimary]}
            >
              <Text style={[styles.actionText, styles.actionPrimaryText]}>
                {t(props.language, "home.newSession")}
              </Text>
            </Pressable>
          </View>
        </View>
      )}
      {props.updateBanner !== undefined && (
        <Pressable
          accessibilityRole="button"
          accessibilityHint={t(props.language, "updates.bannerOpen")}
          onPress={props.onOpenUpdates}
          style={styles.updateBanner}
        >
          <View style={styles.updateDot} />
          <Text style={styles.updateBannerText} numberOfLines={1}>
            {props.updateBanner}
          </Text>
          <Text style={styles.updateBannerChevron}>›</Text>
        </Pressable>
      )}
      {props.home.waiting.slice(0, MAX_WAITING_CARDS).map((entry) => {
        const session = props.sessions.find((candidate) => candidate.id === entry.sessionId);
        const context = [
          entry.context,
          session?.agentId,
          session?.project ?? undefined,
          session === undefined ? undefined : formatSessionElapsed(props.now - session.startedAt),
        ]
          .filter((part): part is string => part !== undefined && part !== "")
          .join(" · ");
        return (
          <PromptCard
            key={entry.sessionId}
            prompt={entry.prompt}
            busy={busy === entry.sessionId}
            note={notes[entry.sessionId]}
            layout={
              wide !== undefined && bannerFits(entry.prompt.options.length)
                ? "banner"
                : promptLayout(entry.prompt.options.length)
            }
            heading={t(props.language, "home.needsYou")}
            {...(props.side === undefined ? {} : { side: props.side })}
            context={context === "" ? undefined : context}
            onAnswer={(index, label) =>
              void answer(entry.sessionId, index, label, entry.prompt.digest)
            }
            open={{
              label: t(props.language, "home.open"),
              onPress: () => props.onOpen(entry.sessionId),
            }}
          />
        );
      })}
      {wide === undefined ? (
        <CapacityCards
          language={props.language}
          cards={props.home.capacity}
          trends={props.home.trends}
          now={props.now}
        />
      ) : (
        <HomeTiles
          language={props.language}
          content={wide.content}
          inner={wide.inner}
          cards={props.home.capacity}
          trends={props.home.trends}
          metrics={wide.metrics}
          sessionsPerDay={props.home.sessionsPerDay}
          now={props.now}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  top: { gap: 16 },
  updateBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: 44,
    paddingHorizontal: 14,
    borderRadius: theme.radius.card,
    borderWidth: 1,
    borderColor: theme.colors.accentBorder,
    backgroundColor: theme.colors.accentSoft,
  },
  updateDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: theme.colors.accent },
  updateBannerText: {
    flex: 1,
    color: theme.colors.accentText,
    fontFamily: theme.font.bold,
    fontSize: 14,
  },
  updateBannerChevron: { color: theme.colors.accentText, fontSize: 20 },
  topWide: { gap: 22 },
  headerWide: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "flex-end",
    justifyContent: "space-between",
    gap: 16,
  },
  headerText: { flexShrink: 1 },
  titleWide: {
    color: theme.colors.text,
    fontFamily: theme.font.extrabold,
    fontSize: 30,
    lineHeight: 36,
    letterSpacing: -0.5,
  },
  subtitleWide: {
    marginTop: 6,
    color: theme.colors.textMuted,
    fontFamily: theme.font.body,
    fontSize: 15,
  },
  actions: { flexDirection: "row", gap: 8 },
  action: {
    minHeight: 42,
    justifyContent: "center",
    paddingHorizontal: 16,
    borderRadius: theme.radius.control,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface,
  },
  actionText: { color: theme.colors.text, fontFamily: theme.font.bold, fontSize: 14 },
  actionPrimary: { borderWidth: 0, backgroundColor: theme.colors.accent },
  actionPrimaryText: { color: theme.colors.primaryText },
  title: { ...theme.type.display, color: theme.colors.text },
  subtitle: {
    marginTop: 4,
    color: theme.colors.textMuted,
    fontFamily: theme.font.body,
    fontSize: 14,
  },
});
