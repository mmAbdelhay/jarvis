import { Pressable, StyleSheet, Text, View } from "react-native";
import { useGithubSignIn } from "@/components/PhoneEmptyProjects";
import { isOnThisPhone } from "@/lib/on-this-phone";
import { formatClockTime } from "@/lib/format";
import { type Language, type MessageKey, t } from "@/lib/i18n";
import {
  type ReviewCardChip,
  type ReviewGroup,
  type ReviewCardModel,
  type ReviewListItem,
  type ReviewsHomeModel,
  type ReviewsState,
  isolate,
  prThreadLabelKey,
  fixRoomShown,
  itemAttention,
  reviewAge,
  reviewCardA11yLabel,
  reviewCardModel,
  reviewSignals,
  reviewsFreshness,
  sortReviewItems,
} from "@/lib/reviews-store";
import { theme } from "@/lib/theme";

/** At most this many cards on Home; the rest are one tap away. */
const SECTION_LIMIT = 3;

export type ChipTone = "accent" | "warning" | "danger" | "success" | "muted";

/** A small rounded label: outlined for "linked", filled for a state. */
export function ReviewChip(props: { label: string; tone: ChipTone; outlined?: boolean }) {
  const palette = CHIP_PALETTE[props.tone];
  return (
    <View
      style={[
        styles.chip,
        props.outlined
          ? { borderColor: theme.colors.accent, borderWidth: 1 }
          : { backgroundColor: palette.ground },
      ]}
    >
      <Text style={[styles.chipText, { color: palette.text }]} numberOfLines={1}>
        {props.label}
      </Text>
    </View>
  );
}

export function StatusDot(props: { tone: ReviewCardModel["tone"] }) {
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no"
      style={[styles.dot, { backgroundColor: DOT_COLOR[props.tone] }]}
    />
  );
}

function chipFor(language: Language, chip: ReviewCardChip): { label: string; tone: ChipTone } {
  if (chip.kind === "queued") {
    return { label: t(language, "reviews.queued", { count: chip.count }), tone: "warning" };
  }
  if (chip.kind === "waiting") {
    return { label: t(language, "reviews.waiting", { count: chip.count }), tone: "danger" };
  }
  if (chip.kind === "delivered")
    return { label: t(language, "reviews.delivered"), tone: "success" };
  return { label: "", tone: "muted" };
}

function cardSubtitle(language: Language, item: ReviewListItem, model: ReviewCardModel): string {
  const name = (text: string): string => (language === "ar" ? isolate(text) : text);
  const parts = [name(model.repoName)];
  if (item.pr.role === "review-requested") {
    parts.push(t(language, "reviews.by", { author: item.pr.author }));
  }
  if (item.pr.isDraft) parts.push(t(language, "reviews.draft"));
  if (model.needsTerminal) {
    parts.push(t(language, "reviews.openTerminalOn", { branch: name(item.pr.headRef) }));
  }
  return parts.join(" · ");
}

const CI_MARK = { success: "✓", failure: "✗", pending: "●" } as const;
const CI_TONE = { success: "success", failure: "danger", pending: "warning" } as const;

/** Size and age under the subtitle: "+120 −30 · 4 files · opened 3d · updated 2h". Digits stay Latin. */
function signalsLine(
  language: Language,
  now: number,
  signals: ReturnType<typeof reviewSignals>,
): string {
  const parts: string[] = [];
  if (signals.size !== undefined) {
    const { additions, deletions, files } = signals.size;
    parts.push(
      t(language, files === 1 ? "reviews.sizeOne" : "reviews.size", {
        add: additions,
        del: deletions,
        files,
      }),
    );
  }
  if (signals.openedAt !== undefined) {
    parts.push(
      t(language, "reviews.opened", { ago: formatReviewAge(language, now, signals.openedAt) }),
    );
  }
  if (signals.updatedAt !== undefined) {
    parts.push(
      t(language, "reviews.updated", { ago: formatReviewAge(language, now, signals.updatedAt) }),
    );
  }
  return parts.join(" · ");
}

const GROUP_KEYS: Record<ReviewGroup, MessageKey> = {
  "needs-review": "reviews.group.needsReview",
  "changes-requested": "reviews.group.changesRequested",
  approved: "reviews.group.approved",
  waiting: "reviews.group.waiting",
  reviewed: "reviews.group.reviewed",
  drafts: "reviews.group.drafts",
};

/** A section header on the /reviews list: the group's name and how many PRs it holds. */
export function ReviewGroupHeader(props: {
  language: Language;
  group: ReviewGroup;
  count: number;
}) {
  const label = `${t(props.language, GROUP_KEYS[props.group])} · ${props.count}`;
  return (
    <Text accessibilityRole="header" style={styles.groupHeader}>
      {label}
    </Text>
  );
}

export function formatReviewAge(language: Language, now: number, at: number): string {
  const age = reviewAge(now, at);
  return age === "now" ? t(language, "reviews.now") : age;
}

/**
 * One PR: status dot, `#N title`, the repo (and where to open a terminal
 * when nothing will take its comments), the link chip and the state chip.
 * `compact` is Home's tile: one chip, a little less padding.
 */
export function ReviewCard(props: {
  language: Language;
  item: ReviewListItem;
  now: number;
  compact?: boolean;
  onPress(): void;
}) {
  const { language, item } = props;
  const model = reviewCardModel(item);
  const chip = chipFor(language, model.chip);
  const title = `#${item.pr.number} ${item.pr.title}`;
  const showLinked = model.linked && !props.compact;
  const signals = reviewSignals(item);
  const line = props.compact ? "" : signalsLine(language, props.now, signals);
  const ageAt = signals.updatedAt ?? item.lastActivity;
  const showAge = !model.linked && ageAt !== undefined && !props.compact;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={reviewCardA11yLabel(language, item)}
      onPress={props.onPress}
      style={[styles.card, props.compact && styles.cardCompact]}
    >
      <StatusDot tone={model.tone} />
      <View style={styles.text}>
        <Text style={styles.title} numberOfLines={1}>
          {title}
        </Text>
        <Text style={styles.sub} numberOfLines={1}>
          {cardSubtitle(language, item, model)}
        </Text>
        {line !== "" && (
          <Text style={styles.sub} numberOfLines={1}>
            {line}
          </Text>
        )}
      </View>
      <View style={styles.chips}>
        {signals.ci !== undefined && (
          <ReviewChip
            label={`${CI_MARK[signals.ci]} ${t(language, `reviews.ci.${signals.ci}`)}`}
            tone={CI_TONE[signals.ci]}
          />
        )}
        {signals.conflicts && <ReviewChip label={t(language, "reviews.conflicts")} tone="danger" />}
        {signals.stale && (
          <ReviewChip label={t(language, "reviews.staleRequest")} tone="warning" outlined />
        )}
        {item.prThread !== undefined && (
          <ReviewChip
            label={t(language, prThreadLabelKey(item.prThread))}
            tone={item.prThread.turn === "me" ? "warning" : "accent"}
            outlined
          />
        )}
        {item.fixRoom !== undefined && fixRoomShown(item.fixRoom) && (
          <ReviewChip
            label={t(
              language,
              item.fixRoom.state === "closed" ? "reviews.fixRoom.closed" : "reviews.fixRoom",
            )}
            tone="accent"
            outlined
          />
        )}
        {showLinked && <ReviewChip label={t(language, "reviews.linked")} tone="accent" outlined />}
        {model.chip.kind !== "none" && <ReviewChip label={chip.label} tone={chip.tone} />}
        {showAge && ageAt !== undefined && (
          <Text style={styles.age}>{formatReviewAge(language, props.now, ageAt)}</Text>
        )}
      </View>
    </Pressable>
  );
}

const SETUP_KEYS: Record<
  Extract<ReviewsHomeModel, { kind: "setup" }>["reason"],
  { title: MessageKey; hint?: MessageKey }
> = {
  "no-gh": { title: "reviews.setup.noGh", hint: "reviews.setup.noGhHint" },
  "logged-out": { title: "reviews.setup.loggedOut", hint: "reviews.setup.loggedOutHint" },
  off: { title: "reviews.setup.off", hint: "reviews.setup.offHint" },
  unreachable: { title: "reviews.setup.unreachable", hint: "reviews.setup.unreachableHint" },
  checking: { title: "reviews.setup.checking" },
};

/** Why Reviews is empty: a compact card (title + hint, no buttons); tapping opens /reviews. */
export function ReviewsSetupCard(props: {
  language: Language;
  reason: Extract<ReviewsHomeModel, { kind: "setup" }>["reason"];
  onPress?(): void;
}) {
  // On this phone the sign-in is a tap away, not an instruction to go and type it.
  return isOnThisPhone() && props.reason === "logged-out" ? (
    <PhoneSignInCard {...props} />
  ) : (
    <SetupCard {...props} />
  );
}

function PhoneSignInCard(props: Parameters<typeof ReviewsSetupCard>[0]) {
  const signIn = useGithubSignIn();
  return (
    <>
      <SetupCard {...props} onPress={signIn.open} />
      {signIn.failed && <Text style={styles.sub}>{t(props.language, "github.failed")}</Text>}
    </>
  );
}

function SetupCard(props: {
  language: Language;
  reason: Extract<ReviewsHomeModel, { kind: "setup" }>["reason"];
  onPress?(): void;
}) {
  const keys = SETUP_KEYS[props.reason];
  const title = t(props.language, keys.title);
  return (
    <Pressable
      accessibilityRole={props.onPress ? "button" : "text"}
      accessibilityLabel={title}
      disabled={props.onPress === undefined}
      onPress={props.onPress}
      style={styles.card}
    >
      <StatusDot tone={props.reason === "checking" ? "muted" : "warning"} />
      <View style={styles.text}>
        <Text style={styles.title}>{title}</Text>
        {keys.hint !== undefined && <Text style={styles.sub}>{t(props.language, keys.hint)}</Text>}
      </View>
    </Pressable>
  );
}

/** One line per repo error and the rate-limit line, for the /reviews screen. */
export function ReviewsStatusLines(props: {
  language: Language;
  status: ReviewsState["status"];
  now?: number;
}) {
  const { status, language } = props;
  if (status === undefined) return null;
  const until = status.rateLimitedUntil;
  const fresh = reviewsFreshness(status, props.now ?? Date.now());
  return (
    <View style={styles.lines}>
      {fresh !== undefined && (
        <Text style={[styles.sub, fresh.kind === "stale" && styles.stale]} accessibilityRole="text">
          {fresh.kind === "notChecked"
            ? t(language, "reviews.notChecked")
            : fresh.kind === "stale"
              ? t(language, "reviews.stale", { time: formatClockTime(fresh.lastOkAt) })
              : t(language, "reviews.listening", {
                  login: fresh.login,
                  time: formatClockTime(fresh.lastOkAt),
                })}
        </Text>
      )}
      {until !== undefined && (
        <Text style={styles.sub}>
          {t(language, "reviews.rateLimited", { time: formatClockTime(until) })}
        </Text>
      )}
      {status.truncated.map((repo) => (
        <Text key={`truncated:${repo}`} style={styles.sub} numberOfLines={2}>
          {t(language, "reviews.truncated", { repo })}
        </Text>
      ))}
      {status.repoErrors.map((error) => (
        <Text key={error.repo} style={styles.sub} numberOfLines={2}>
          {t(language, "reviews.repoError", { repo: error.repo, message: error.message })}
        </Text>
      ))}
    </View>
  );
}

/**
 * Home's REVIEWS section, above SESSIONS on both layouts: the count, "All
 * reviews", and the PRs that most need the user; or a setup card saying why
 * there are none. Hidden when gh is fine and there are no PRs, or the laptop
 * doesn't serve reviews at all.
 */
export function ReviewsSection(props: {
  language: Language;
  model: ReviewsHomeModel;
  now: number;
  onOpen(key: string): void;
  onAll(): void;
}) {
  const { model } = props;
  if (model.kind === "hidden") return null;
  if (model.kind === "setup") {
    return (
      <View style={styles.section} accessibilityLabel={t(props.language, "reviews.title")}>
        <View style={styles.header}>
          <Text style={styles.sectionTitle}>{t(props.language, "reviews.section")}</Text>
        </View>
        <ReviewsSetupCard language={props.language} reason={model.reason} onPress={props.onAll} />
      </View>
    );
  }
  // The PRs that need you come first, then the rest in the laptop's order.
  const sorted = sortReviewItems(model.items);
  const shown = [
    ...sorted.filter((item) => itemAttention(item) !== null),
    ...sorted.filter((item) => itemAttention(item) === null),
  ].slice(0, SECTION_LIMIT);
  return (
    <View style={styles.section} accessibilityLabel={t(props.language, "reviews.title")}>
      <View style={styles.header}>
        <Text style={styles.sectionTitle}>{t(props.language, "reviews.section")}</Text>
        {model.count > 0 && (
          <Text style={styles.count}>
            {t(props.language, "reviews.needsYou", { count: model.count })}
          </Text>
        )}
        <View style={styles.spacer} />
        <Pressable accessibilityRole="link" onPress={props.onAll}>
          <Text style={styles.link}>{t(props.language, "reviews.all")}</Text>
        </Pressable>
      </View>
      {shown.map((item) => (
        <ReviewCard
          key={item.key}
          language={props.language}
          item={item}
          now={props.now}
          compact
          onPress={() => props.onOpen(item.key)}
        />
      ))}
    </View>
  );
}

const CHIP_PALETTE: Record<ChipTone, { ground: string; text: string }> = {
  accent: { ground: theme.colors.accentSoft, text: theme.colors.accentText },
  warning: { ground: theme.colors.warningSurface, text: theme.colors.warning },
  danger: { ground: theme.colors.dangerSurface, text: theme.colors.dangerText },
  success: { ground: theme.colors.successSurface, text: theme.colors.success },
  muted: { ground: theme.colors.surfaceAlt, text: theme.colors.textMuted },
};

const DOT_COLOR: Record<ReviewCardModel["tone"], string> = {
  warning: theme.colors.warning,
  danger: theme.colors.danger,
  success: theme.colors.success,
  muted: theme.colors.disabledDot,
};

const styles = StyleSheet.create({
  section: { gap: 8 },
  lines: { gap: 4 },
  header: { flexDirection: "row", alignItems: "baseline", gap: 10 },
  sectionTitle: { ...theme.type.sectionLabelLarge, color: theme.colors.textMuted },
  groupHeader: { ...theme.type.sectionLabelLarge, color: theme.colors.textMuted, marginTop: 4 },
  count: { fontFamily: theme.font.semibold, fontSize: 13, color: theme.colors.accentText },
  spacer: { flex: 1 },
  link: { fontFamily: theme.font.semibold, fontSize: 13, color: theme.colors.link },
  card: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    paddingVertical: 16,
    paddingHorizontal: 16,
    borderRadius: theme.radius.card16,
    borderWidth: 1,
    borderColor: theme.colors.hairline,
    backgroundColor: theme.colors.surface,
  },
  cardCompact: { paddingVertical: 12, paddingHorizontal: 12, gap: 12 },
  dot: { width: 10, height: 10, borderRadius: theme.radius.full },
  text: { flex: 1, minWidth: 0, gap: 3 },
  title: { ...theme.type.rowTitle, color: theme.colors.text },
  sub: { ...theme.type.meta, color: theme.colors.textMuted },
  stale: { color: theme.colors.warning },
  chips: { alignItems: "flex-end", gap: 6 },
  chip: {
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: theme.radius.pill,
  },
  chipText: { ...theme.type.meta, fontFamily: theme.font.semibold },
  age: { ...theme.type.mono, color: theme.colors.textMuted },
});
