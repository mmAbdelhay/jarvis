import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import {
  ReviewCard,
  ReviewGroupHeader,
  ReviewsSetupCard,
  ReviewsStatusLines,
} from "@/components/ReviewsSection";
import { ScreenHeader } from "@/components/ScreenHeader";
import { SegmentTabs } from "@/components/SegmentTabs";
import { WidePanel } from "@/components/WidePanel";
import { WideShell } from "@/components/WideShell";
import { t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import {
  createReviewsStore,
  groupReviewItems,
  REVIEWS_STATUS_POLL_MS,
  reviewsHomeModel,
  type ReviewsState,
  reviewRoute,
} from "@/lib/reviews-store";
import { useRpcClient } from "@/lib/rpc-context";
import { theme } from "@/lib/theme";
import { useLayoutClass } from "@/lib/use-layout-class";

type Tab = "mine" | "review-requested" | "reviewed";

// The PRs the laptop watches, split into the user's own, the ones they were
// asked to review and the ones they reviewed, each under its group header.
// A card opens the PR's thread.
export default function ReviewsRoute() {
  const language = useLanguage();
  const router = useRouter();
  const client = useRpcClient();
  const wide = useLayoutClass().kind === "wide";
  const store = useMemo(() => createReviewsStore({ client }), [client]);
  const [state, setState] = useState<ReviewsState>({ ...store.state });
  const [tab, setTab] = useState<Tab>("mine");
  const [refreshing, setRefreshing] = useState(false);
  // Check now: held until `retryAt` after a check ran moments ago (the laptop's own rule).
  const [pollBusy, setPollBusy] = useState(false);
  const [blockedUntil, setBlockedUntil] = useState(0);
  const [tick, setTick] = useState(() => Date.now());
  useEffect(() => {
    if (blockedUntil <= Date.now()) return;
    const timer = setInterval(() => {
      const at = Date.now();
      setTick(at);
      if (at >= blockedUntil) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  }, [blockedUntil]);
  const checkNow = useCallback(async () => {
    setPollBusy(true);
    const outcome = await store.pollNow();
    setPollBusy(false);
    setTick(Date.now());
    // The laptop's own wait, on this phone's clock; `retryAt` is the laptop's clock.
    if (outcome?.ran === false) {
      setBlockedUntil(
        Date.now() + (outcome.retryInMs ?? Math.max(0, outcome.retryAt - Date.now())),
      );
    }
  }, [store]);
  useFocusEffect(
    useCallback(() => {
      const unsubscribe = store.subscribe(() => setState({ ...store.state }));
      void store.load();
      // The laptop's last good tick is only known by asking again.
      const timer = setInterval(() => void store.refreshStatus(), REVIEWS_STATUS_POLL_MS);
      return () => {
        clearInterval(timer);
        unsubscribe();
      };
    }, [store]),
  );
  const refresh = useCallback(() => {
    setRefreshing(true);
    void store.load().finally(() => setRefreshing(false));
  }, [store]);
  const items = state.items ?? [];
  const mine = items.filter((item) => item.pr.role === "mine");
  const requests = items.filter((item) => item.pr.role === "review-requested");
  const reviewed = items.filter((item) => item.pr.role === "reviewed");
  const groups = groupReviewItems(
    tab === "mine" ? mine : tab === "review-requested" ? requests : reviewed,
  );
  const shownCount = groups.reduce((sum, group) => sum + group.items.length, 0);
  const now = Date.now();
  const cooling = !pollBusy && blockedUntil > tick;
  const checkLabel = pollBusy
    ? t(language, "reviews.checking")
    : cooling
      ? t(language, "reviews.checkCooldown", {
          seconds: Math.max(1, Math.ceil((blockedUntil - tick) / 1000)),
        })
      : t(language, "reviews.checkNow");
  const home = reviewsHomeModel({
    status: state.status,
    statusUnsupported: state.statusUnsupported === true,
    items: state.items,
  });
  return (
    <WideShell>
      <WidePanel title={t(language, "reviews.title")}>
        <View style={styles.root}>
          {!wide && (
            <ScreenHeader
              title={t(language, "reviews.title")}
              size="page"
              bordered={false}
              onBack={router.canGoBack() ? router.back : undefined}
            />
          )}
          <ScrollView
            contentContainerStyle={styles.content}
            refreshControl={
              <RefreshControl
                refreshing={refreshing}
                onRefresh={refresh}
                tintColor={theme.colors.accent}
              />
            }
          >
            {home.kind === "setup" && <ReviewsSetupCard language={language} reason={home.reason} />}
            <ReviewsStatusLines language={language} status={state.status} />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={checkLabel}
              accessibilityState={{ disabled: pollBusy || cooling, busy: pollBusy }}
              disabled={pollBusy || cooling}
              onPress={() => void checkNow()}
              style={[styles.checkNow, (pollBusy || cooling) && styles.checkNowDisabled]}
            >
              <Text style={styles.checkNowText}>{checkLabel}</Text>
            </Pressable>
            <SegmentTabs
              label={t(language, "reviews.tabs")}
              tabs={[
                {
                  key: "mine",
                  label: `${t(language, "reviews.myPrs")} · ${mine.length}`,
                  selected: tab === "mine",
                  onPress: () => setTab("mine"),
                },
                {
                  key: "requests",
                  label: `${t(language, "reviews.requests")} · ${requests.length}`,
                  selected: tab === "review-requested",
                  onPress: () => setTab("review-requested"),
                },
                {
                  key: "reviewed",
                  label: `${t(language, "reviews.reviewedTab")} · ${reviewed.length}`,
                  selected: tab === "reviewed",
                  onPress: () => setTab("reviewed"),
                },
              ]}
            />
            {state.error?.code === "loadFailed" && (
              <Text style={styles.error}>{t(language, "reviews.loadFailed")}</Text>
            )}
            {state.items !== undefined && shownCount === 0 && (
              <Text style={styles.empty}>
                {t(
                  language,
                  tab === "mine"
                    ? "reviews.noPrs"
                    : tab === "review-requested"
                      ? "reviews.noRequests"
                      : "reviews.noReviewed",
                )}
              </Text>
            )}
            {groups.map((section) => (
              <View key={section.group} style={styles.group}>
                <ReviewGroupHeader
                  language={language}
                  group={section.group}
                  count={section.items.length}
                />
                {section.items.map((item) => (
                  <ReviewCard
                    key={item.key}
                    language={language}
                    item={item}
                    now={now}
                    onPress={() => router.push(reviewRoute(item.key))}
                  />
                ))}
              </View>
            ))}
          </ScrollView>
        </View>
      </WidePanel>
    </WideShell>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: theme.colors.ground },
  content: { paddingHorizontal: 20, paddingTop: 8, paddingBottom: 24, gap: 12 },
  error: { ...theme.type.body, color: theme.colors.danger },
  checkNow: {
    alignSelf: "flex-start",
    minHeight: 40,
    justifyContent: "center",
    paddingHorizontal: 16,
    borderRadius: theme.radius.control,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surfaceAlt,
  },
  checkNowDisabled: { opacity: 0.5 },
  checkNowText: { ...theme.type.button, color: theme.colors.accentText },
  group: { gap: 8 },
  empty: { ...theme.type.body, color: theme.colors.textMuted },
});
