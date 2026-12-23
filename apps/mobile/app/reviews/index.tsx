import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Pressable,
  RefreshControl,
  ScrollView,
  SectionList,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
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
import { loadReviewsPrefs, setReviewsPrefs } from "@/lib/prefs";
import { filePrefsStore } from "@/lib/prefs-file";
import {
  createReviewsStore,
  filterReviewItems,
  groupReviewItems,
  reviewsDataFrom,
  reviewsRepoFilter,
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
  // The search text and repo filter, kept with the tab (prefs.ts) across launches.
  const [query, setQuery] = useState("");
  const [repo, setRepo] = useState("");
  const touched = useRef(false);
  const pickTab = (next: Tab) => {
    touched.current = true;
    setTab(next);
  };
  const [prefsRead, setPrefsRead] = useState(false);
  useEffect(() => {
    const locale = Intl.DateTimeFormat().resolvedOptions().locale;
    let alive = true;
    loadReviewsPrefs(filePrefsStore, locale)
      .then((saved) => {
        if (!alive) return;
        // A choice made while this was loading wins over the saved one.
        if (saved !== undefined && !touched.current) {
          setTab(saved.tab);
          setQuery(saved.query);
          setRepo(saved.repo);
        }
      })
      .catch(() => undefined)
      .finally(() => alive && setPrefsRead(true));
    return () => {
      alive = false;
    };
  }, []);
  useEffect(() => {
    if (!prefsRead) return;
    const locale = Intl.DateTimeFormat().resolvedOptions().locale;
    const timer = setTimeout(() => {
      setReviewsPrefs(filePrefsStore, locale, { tab, query, repo }).catch(() => undefined);
    }, 400);
    return () => clearTimeout(timer);
  }, [prefsRead, tab, query, repo]);
  // "Now" for the relative times: refreshed every 30 s while the screen is focused.
  const [clock, setClock] = useState(() => Date.now());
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
      setClock(Date.now());
      const clockTimer = setInterval(() => setClock(Date.now()), 30_000);
      return () => {
        clearInterval(clockTimer);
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
  const repos = [...new Set(items.map((item) => item.pr.repo))].sort();
  // Only while the list is known: a saved repo that is no longer listed filters nothing.
  const activeRepo = state.items === undefined ? repo : reviewsRepoFilter(repos, repo);
  const matching = filterReviewItems(items, { query, repo: activeRepo });
  const mine = matching.filter((item) => item.pr.role === "mine");
  const requests = matching.filter((item) => item.pr.role === "review-requested");
  const reviewed = matching.filter((item) => item.pr.role === "reviewed");
  const groups = groupReviewItems(
    tab === "mine" ? mine : tab === "review-requested" ? requests : reviewed,
  );
  const shownCount = groups.reduce((sum, group) => sum + group.items.length, 0);
  const now = clock;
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
          <SectionList
            sections={groups.map((section) => ({
              group: section.group,
              count: section.items.length,
              data: section.items,
            }))}
            keyExtractor={(item) => item.key}
            stickySectionHeadersEnabled={false}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={styles.content}
            refreshControl={
              <RefreshControl
                refreshing={refreshing}
                onRefresh={refresh}
                tintColor={theme.colors.accent}
              />
            }
            ListHeaderComponent={
              <View style={styles.header}>
                {home.kind === "setup" && (
                  <ReviewsSetupCard language={language} reason={home.reason} />
                )}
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
                <TextInput
                  value={query}
                  onChangeText={(text) => {
                    touched.current = true;
                    setQuery(text);
                  }}
                  placeholder={t(language, "reviews.search")}
                  placeholderTextColor={theme.colors.textDim}
                  accessibilityLabel={t(language, "reviews.search")}
                  autoCapitalize="none"
                  autoCorrect={false}
                  returnKeyType="search"
                  maxLength={200}
                  style={styles.search}
                />
                {repos.length > 1 && (
                  <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                    <View style={styles.repos} accessibilityRole="radiogroup">
                      {["", ...repos].map((name) => (
                        <Pressable
                          key={name === "" ? "__all" : name}
                          accessibilityRole="radio"
                          accessibilityState={{ checked: activeRepo === name }}
                          onPress={() => {
                            touched.current = true;
                            setRepo(name);
                          }}
                          style={[styles.repoPill, activeRepo === name && styles.repoPillOn]}
                        >
                          <Text style={[styles.repoText, activeRepo === name && styles.repoTextOn]}>
                            {name === "" ? t(language, "reviews.allRepos") : name}
                          </Text>
                        </Pressable>
                      ))}
                    </View>
                  </ScrollView>
                )}
                <SegmentTabs
                  label={t(language, "reviews.tabs")}
                  tabs={[
                    {
                      key: "mine",
                      label: `${t(language, "reviews.myPrs")} · ${mine.length}`,
                      selected: tab === "mine",
                      onPress: () => pickTab("mine"),
                    },
                    {
                      key: "requests",
                      label: `${t(language, "reviews.requests")} · ${requests.length}`,
                      selected: tab === "review-requested",
                      onPress: () => pickTab("review-requested"),
                    },
                    {
                      key: "reviewed",
                      label: `${t(language, "reviews.reviewedTab")} · ${reviewed.length}`,
                      selected: tab === "reviewed",
                      onPress: () => pickTab("reviewed"),
                    },
                  ]}
                />
                {state.error?.code === "loadFailed" && (
                  <Text style={styles.error}>
                    {state.itemsAt === undefined
                      ? t(language, "reviews.loadFailed")
                      : t(language, "reviews.loadFailedAt", {
                          time: reviewsDataFrom(state.itemsAt),
                        })}
                  </Text>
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
              </View>
            }
            renderSectionHeader={({ section }) => (
              <View style={styles.sectionHead}>
                <ReviewGroupHeader
                  language={language}
                  group={section.group}
                  count={section.count}
                />
              </View>
            )}
            renderItem={({ item }) => (
              <View style={styles.cardGap}>
                <ReviewCard
                  language={language}
                  item={item}
                  now={now}
                  onPress={() => router.push(reviewRoute(item.key))}
                />
              </View>
            )}
          />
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
  header: { gap: 12 },
  sectionHead: { paddingTop: 12 },
  cardGap: { paddingTop: 8 },
  search: {
    minHeight: 44,
    paddingHorizontal: 12,
    borderRadius: theme.radius.control,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surfaceAlt,
    color: theme.colors.text,
    ...theme.type.body,
  },
  repos: { flexDirection: "row", gap: 8 },
  repoPill: {
    minHeight: 36,
    justifyContent: "center",
    paddingHorizontal: 12,
    borderRadius: theme.radius.control,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  repoPillOn: { backgroundColor: theme.colors.surfaceAlt, borderColor: theme.colors.accent },
  repoText: { ...theme.type.body, color: theme.colors.textMuted },
  repoTextOn: { color: theme.colors.accentText },
  empty: { ...theme.type.body, color: theme.colors.textMuted },
});
