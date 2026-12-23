import * as Clipboard from "expo-clipboard";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { ActionSheet } from "@/components/ActionSheet";
import { Sheet } from "@/components/Sheet";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { type ChipTone, ReviewChip, StatusDot } from "@/components/ReviewsSection";
import { MarkdownText } from "@/components/MarkdownText";
import { ScreenHeader } from "@/components/ScreenHeader";
import { useWidePanelTitle, WidePanel } from "@/components/WidePanel";
import { WideShell } from "@/components/WideShell";
import { formatClockTime } from "@/lib/format";
import { type Language, type MessageKey, t } from "@/lib/i18n";
import { collapsedBody, labelSuggestions } from "@/lib/review-body";
import { keyboardAvoidingBehavior, keyboardBottomPadding } from "@/lib/keyboard-offset";
import { useLanguage } from "@/lib/language-context";
import {
  createReviewsStore,
  isolate,
  paneLabelOf,
  prKeyFromParam,
  safeGithubUrl,
  type ReviewCardModel,
  type ReviewsPaneOption,
  type ReviewThread,
  type ReviewThreadInfo,
  type ReviewThreadComment,
  type ReviewThreadEntry,
  type ReviewWaitReason,
  type ReviewsState,
  fixRoomRoute,
  reviewThreadEntries,
  threadActions,
} from "@/lib/reviews-store";
import { useRpcClient } from "@/lib/rpc-context";
import { theme } from "@/lib/theme";
import { useKeyboardHeight } from "@/lib/use-keyboard-height";
import { useLayoutClass } from "@/lib/use-layout-class";

const WAIT_KEY: Record<ReviewWaitReason, MessageKey> = {
  "no-link": "reviews.wait.noLink",
  ambiguous: "reviews.wait.ambiguous",
  "no-agent": "reviews.wait.noAgent",
  unsupported: "reviews.wait.unsupported",
  "approval-prompt": "reviews.wait.approvalPrompt",
  busy: "reviews.wait.busy",
  typing: "reviews.wait.typing",
  batching: "reviews.wait.batching",
  paused: "reviews.wait.paused",
  nothing: "reviews.wait.nothing",
};

const STATE_CHIP: Record<ReviewThreadComment["state"], { key: MessageKey; tone: ChipTone }> = {
  queued: { key: "reviews.state.queued", tone: "warning" },
  delivered: { key: "reviews.state.delivered", tone: "success" },
  own: { key: "reviews.state.own", tone: "accent" },
  history: { key: "reviews.state.history", tone: "muted" },
};

type ReplyTarget = { id: string; author: string };
/** What the pane sheet is choosing a terminal for. */
type PaneSheet = "link" | "askReview";
/** The confirm sheet before a GitHub write or a branch switch: never one tap. */
type Confirm = "approve" | "request-changes" | "checkout";

// One PR's comments: which terminal they go to and why they are waiting,
// each comment with its state (Deliver now on queued ones), and a reply
// box that posts on GitHub.
export default function ReviewThreadRoute() {
  // The param may come back still percent-encoded, or as an array.
  const key = prKeyFromParam(useLocalSearchParams().pr);
  const language = useLanguage();
  const router = useRouter();
  const client = useRpcClient();
  const insets = useSafeAreaInsets();
  const keyboardHeight = useKeyboardHeight();
  const wide = useLayoutClass().kind === "wide";
  const store = useMemo(() => createReviewsStore({ client }), [client]);
  const [state, setState] = useState<ReviewsState>({ ...store.state });
  const [draft, setDraft] = useState("");
  const [target, setTarget] = useState<ReplyTarget | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [hideBots, setHideBots] = useState(false);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [paneSheet, setPaneSheet] = useState<PaneSheet | undefined>(undefined);
  const [confirm, setConfirm] = useState<Confirm | undefined>(undefined);
  const [reviewBody, setReviewBody] = useState("");
  const [copied, setCopied] = useState(false);
  const [noProject, setNoProject] = useState(false);
  useFocusEffect(
    useCallback(() => {
      const unsubscribe = store.subscribe(() => setState({ ...store.state }));
      if (key !== undefined) {
        void store.openThread(key);
        void store.refreshStatus();
        void store.loadPanes();
      }
      return unsubscribe;
    }, [store, key]),
  );
  const thread = state.thread;
  const title = thread === undefined ? t(language, "reviews.title") : threadTitle(thread);
  useWidePanelTitle(thread === undefined ? undefined : title);
  const send = async () => {
    if (busy || draft.trim().length === 0) return;
    setBusy(true);
    const ok = await store.reply(draft, target?.id);
    setBusy(false);
    if (ok) {
      setDraft("");
      setTarget(undefined);
    }
  };
  const deliver = async () => {
    if (busy) return;
    setBusy(true);
    await store.deliverNow();
    setBusy(false);
  };
  const run = async (action: () => Promise<boolean>) => {
    if (busy) return;
    setBusy(true);
    await action();
    setBusy(false);
  };
  const login = state.status?.gh.kind === "ok" ? state.status.gh.login : "";
  const closeConfirm = () => {
    setConfirm(undefined);
    setReviewBody("");
  };
  const submitConfirm = () => {
    const kind = confirm;
    if (kind === undefined) return;
    setNoProject(false);
    const body = reviewBody;
    closeConfirm();
    void run(() => (kind === "checkout" ? store.checkout() : store.submitReview(kind, body)));
  };
  // "Copied" is a moment, not a state of the screen.
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  const copyLink = () => {
    const url = thread === undefined ? undefined : safeGithubUrl(thread.pr.url);
    if (url === undefined) return;
    Clipboard.setStringAsync(url)
      .then(() => setCopied(true))
      .catch(() => {});
  };
  const actions = thread === undefined ? undefined : threadActions(thread, state.status);
  const panes = state.panes ?? [];
  const linkedPane = thread?.link.kind === "linked" ? thread.link.paneKey : undefined;
  // The linked pane first, so "Ask agent to review" defaults to it.
  const sheetPanes = [...panes].sort(
    (a, b) => Number(b.paneKey === linkedPane) - Number(a.paneKey === linkedPane),
  );
  // A real miss (bad key, or the laptop doesn't watch this PR) reads
  // differently from a call that failed.
  const missing = key === undefined || (thread === undefined && state.error?.code === "notFound");
  const loadFailed = thread === undefined && state.error?.code === "loadFailed";
  const actionError =
    state.error?.code === "replyFailed" ||
    state.error?.code === "deliverFailed" ||
    state.error?.code === "cancelFailed" ||
    state.error?.code === "actionFailed"
      ? state.error.code
      : undefined;
  return (
    <WideShell>
      <WidePanel title={t(language, "reviews.title")}>
        <KeyboardAvoidingView
          style={[
            styles.root,
            { paddingBottom: keyboardBottomPadding(Platform.OS, keyboardHeight, insets.bottom) },
          ]}
          behavior={keyboardAvoidingBehavior(Platform.OS)}
        >
          {!wide && (
            <ScreenHeader
              title={title}
              subtitle={
                thread === undefined
                  ? undefined
                  : language === "ar"
                    ? isolate(thread.pr.headRef)
                    : thread.pr.headRef
              }
              subtitleMono
              bordered={false}
              onBack={router.canGoBack() ? router.back : () => router.replace("/reviews")}
            />
          )}
          <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
            {missing && <Text style={styles.empty}>{t(language, "reviews.notFound")}</Text>}
            {loadFailed && <Text style={styles.error}>{t(language, "reviews.loadFailed")}</Text>}
            {thread !== undefined && (
              <>
                <LinkCard language={language} thread={thread} panes={panes} />
                {actions !== undefined && (
                  <View style={styles.actions}>
                    {actions.pause !== null && linkedPane !== undefined && (
                      <Pressable
                        accessibilityRole="button"
                        disabled={busy}
                        onPress={() =>
                          void run(() => store.pause(linkedPane, actions.pause === "pause"))
                        }
                        style={[styles.action, busy && styles.sendDisabled]}
                      >
                        <Text style={styles.actionText}>
                          {t(
                            language,
                            actions.pause === "pause" ? "reviews.pausePane" : "reviews.resumePane",
                          )}
                        </Text>
                      </Pressable>
                    )}
                    {actions.changeLink && (
                      <Pressable
                        accessibilityRole="button"
                        onPress={() => setPaneSheet("link")}
                        style={styles.action}
                      >
                        <Text style={styles.actionText}>{t(language, "reviews.changePane")}</Text>
                      </Pressable>
                    )}
                    {actions.askReview && (
                      <Pressable
                        accessibilityRole="button"
                        onPress={() => setPaneSheet("askReview")}
                        style={styles.action}
                      >
                        <Text style={styles.actionText}>{t(language, "reviews.askReview")}</Text>
                      </Pressable>
                    )}
                    {actions.review && (
                      <>
                        <Pressable
                          accessibilityRole="button"
                          disabled={busy}
                          onPress={() => setConfirm("approve")}
                          style={[styles.action, busy && styles.sendDisabled]}
                        >
                          <Text style={styles.actionText}>{t(language, "reviews.approve")}</Text>
                        </Pressable>
                        <Pressable
                          accessibilityRole="button"
                          disabled={busy}
                          onPress={() => setConfirm("request-changes")}
                          style={[styles.action, busy && styles.sendDisabled]}
                        >
                          <Text style={styles.actionText}>
                            {t(language, "reviews.requestChanges")}
                          </Text>
                        </Pressable>
                      </>
                    )}
                    {actions.checkout && (
                      <Pressable
                        accessibilityRole="button"
                        disabled={busy}
                        onPress={() => {
                          if (thread.checkoutProject === undefined) {
                            setNoProject(true);
                            return;
                          }
                          setConfirm("checkout");
                        }}
                        style={[styles.action, busy && styles.sendDisabled]}
                      >
                        <Text style={styles.actionText}>
                          {t(language, "reviews.checkout", {
                            branch: isolate(thread.pr.headRef),
                          })}
                        </Text>
                      </Pressable>
                    )}
                    {thread.prThread !== undefined && (
                      <Pressable
                        accessibilityRole="button"
                        onPress={() => {
                          const link = thread.prThread;
                          if (link === undefined) return;
                          router.push({
                            pathname: "/thread",
                            params: { conv: link.conv, root: link.root },
                          });
                        }}
                        style={styles.action}
                      >
                        <Text style={styles.actionText}>{t(language, "reviews.openPrThread")}</Text>
                      </Pressable>
                    )}
                    {thread.fixRoom !== undefined &&
                      (thread.fixRoom.state === "joined" ||
                        thread.fixRoom.state === "open" ||
                        thread.fixRoom.state === "closed") && (
                        <Pressable
                          accessibilityRole="button"
                          onPress={() => {
                            if (thread.fixRoom !== undefined) {
                              router.push(fixRoomRoute(thread.fixRoom));
                            }
                          }}
                          style={styles.action}
                        >
                          <Text style={styles.actionText}>
                            {t(language, "reviews.openFixRoom")}
                          </Text>
                        </Pressable>
                      )}
                    <Pressable accessibilityRole="button" onPress={copyLink} style={styles.action}>
                      <Text style={styles.actionText}>
                        {t(language, copied ? "reviews.copied" : "reviews.copyLink")}
                      </Text>
                    </Pressable>
                    {actions.postSummary && (
                      <Pressable
                        accessibilityRole="button"
                        disabled={busy}
                        onPress={() => void run(() => store.postSummary())}
                        style={[styles.action, busy && styles.sendDisabled]}
                      >
                        <Text style={styles.actionText}>{t(language, "reviews.postSummary")}</Text>
                      </Pressable>
                    )}
                  </View>
                )}
                {state.notice !== undefined && (
                  <Text style={styles.notice}>
                    {t(
                      language,
                      state.notice === "instructionDuplicate"
                        ? "reviews.instructionDuplicate"
                        : state.notice === "reviewSubmitted"
                          ? "reviews.reviewSent"
                          : "reviews.instructionQueued",
                    )}
                  </Text>
                )}
                {thread.pending.map((waiting) => (
                  <View key={waiting.id} style={styles.pendingRow}>
                    <Text style={styles.pendingText}>
                      {t(
                        language,
                        waiting.kind === "review"
                          ? "reviews.pending.review"
                          : "reviews.pending.summary",
                        { time: formatClockTime(waiting.at) },
                      )}
                    </Text>
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => void store.cancelInstruction(waiting.id)}
                      hitSlop={8}
                    >
                      <Text style={styles.replyingCancel}>
                        {t(language, "reviews.pending.cancel")}
                      </Text>
                    </Pressable>
                  </View>
                ))}
                {thread.comments.length === 0 && (
                  <Text style={styles.empty}>{t(language, "reviews.noComments")}</Text>
                )}
                {thread.comments.some((entry) => entry.comment.isBot) && (
                  <Pressable
                    accessibilityRole="switch"
                    accessibilityState={{ checked: hideBots }}
                    onPress={() => setHideBots((on) => !on)}
                    style={styles.action}
                  >
                    <Text style={styles.actionText}>{t(language, "reviews.hideBots")}</Text>
                  </Pressable>
                )}
                {reviewThreadEntries(thread)
                  .filter((entry) => !(hideBots && entry.comment.isBot))
                  .map((entry) => (
                    <CommentCard
                      key={entry.comment.id}
                      language={language}
                      expanded={expanded.has(entry.comment.id)}
                      onToggle={() =>
                        setExpanded((set) => {
                          const next = new Set(set);
                          if (!next.delete(entry.comment.id)) next.add(entry.comment.id);
                          return next;
                        })
                      }
                      entry={entry}
                      busy={busy}
                      onDeliver={() => void deliver()}
                      onRequeue={() => void run(() => store.requeue(entry.comment.id))}
                      threadInfo={
                        entry.comment.kind === "review-inline" &&
                        entry.comment.inReplyTo === undefined
                          ? thread.threads?.find((info) => info.rootCommentId === entry.comment.id)
                          : undefined
                      }
                      onResolve={(info) =>
                        void run(() => store.resolveThread(info.id, !info.resolved))
                      }
                      onReply={() =>
                        setTarget({ id: entry.comment.id, author: entry.comment.author })
                      }
                    />
                  ))}
              </>
            )}
            {state.error?.code === "deliverWaiting" && state.error.wait !== undefined && (
              <Text style={styles.error}>
                {t(language, WAIT_KEY[state.error.wait], {
                  branch: isolate(thread?.pr.headRef ?? ""),
                })}
              </Text>
            )}
            {(noProject ||
              (actionError === "actionFailed" && state.error?.detail === "no-project")) && (
              <Text style={styles.error}>{t(language, "reviews.noProject")}</Text>
            )}
            {actionError !== undefined && state.error?.detail !== "no-project" && !noProject && (
              <Text style={styles.error}>
                {t(
                  language,
                  actionError === "replyFailed"
                    ? "reviews.error.replyFailed"
                    : actionError === "cancelFailed"
                      ? "reviews.error.cancelFailed"
                      : actionError === "actionFailed"
                        ? "reviews.error.actionFailed"
                        : "reviews.error.deliverFailed",
                )}
              </Text>
            )}
          </ScrollView>
          {thread !== undefined && (
            <View style={styles.composer}>
              {target !== undefined && (
                <View style={styles.replying}>
                  <Text style={styles.replyingText} numberOfLines={1}>
                    {t(language, "reviews.replyingTo", { author: target.author })}
                  </Text>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => setTarget(undefined)}
                    hitSlop={8}
                  >
                    <Text style={styles.replyingCancel}>{t(language, "reviews.cancelReply")}</Text>
                  </Pressable>
                </View>
              )}
              <View style={styles.composerRow}>
                <TextInput
                  value={draft}
                  onChangeText={(text) => {
                    setDraft(text);
                    if (actionError !== undefined) store.clearError();
                  }}
                  placeholder={t(language, "reviews.replyPlaceholder")}
                  placeholderTextColor={theme.colors.textDim}
                  accessibilityLabel={t(language, "reviews.replyLabel")}
                  style={styles.input}
                  multiline
                  editable={!busy}
                />
                <Pressable
                  accessibilityRole="button"
                  disabled={busy || draft.trim().length === 0}
                  onPress={() => void send()}
                  style={[styles.send, (busy || draft.trim().length === 0) && styles.sendDisabled]}
                >
                  <Text style={styles.sendText}>{t(language, "reviews.send")}</Text>
                </Pressable>
              </View>
            </View>
          )}
          <Sheet
            visible={confirm !== undefined}
            onClose={closeConfirm}
            title={
              confirm === "approve"
                ? t(language, "reviews.approve")
                : confirm === "request-changes"
                  ? t(language, "reviews.requestChanges")
                  : t(language, "reviews.checkout", { branch: isolate(thread?.pr.headRef ?? "") })
            }
          >
            <View style={styles.confirm} accessibilityViewIsModal>
              <Text style={styles.confirmText}>
                {thread === undefined || confirm === undefined
                  ? ""
                  : confirm === "checkout"
                    ? t(language, "reviews.confirmCheckout", {
                        project: isolate(thread.checkoutProject ?? ""),
                        branch: isolate(thread.pr.headRef),
                      })
                    : t(
                        language,
                        confirm === "approve"
                          ? "reviews.confirmApprove"
                          : "reviews.confirmRequestChanges",
                        {
                          n: String(thread.pr.number),
                          // Signed out: no login to name, so no "as @".
                          as:
                            login === ""
                              ? ""
                              : language === "ar"
                                ? ` باسم @${login}`
                                : ` as @${login}`,
                        },
                      )}
              </Text>
              {confirm !== undefined && confirm !== "checkout" && (
                <TextInput
                  value={reviewBody}
                  onChangeText={setReviewBody}
                  placeholder={t(language, "reviews.reviewBody")}
                  placeholderTextColor={theme.colors.textDim}
                  accessibilityLabel={t(language, "reviews.reviewBody")}
                  style={styles.input}
                  multiline
                />
              )}
              <Pressable
                accessibilityRole="button"
                disabled={busy || (confirm === "request-changes" && reviewBody.trim() === "")}
                onPress={submitConfirm}
                style={[
                  styles.send,
                  (busy || (confirm === "request-changes" && reviewBody.trim() === "")) &&
                    styles.sendDisabled,
                ]}
              >
                <Text style={styles.sendText}>
                  {confirm === "approve"
                    ? t(language, "reviews.submitApprove")
                    : confirm === "request-changes"
                      ? t(language, "reviews.submitRequestChanges")
                      : t(language, "reviews.checkout", {
                          branch: isolate(thread?.pr.headRef ?? ""),
                        })}
                </Text>
              </Pressable>
              <Pressable accessibilityRole="button" onPress={closeConfirm} style={styles.action}>
                <Text style={styles.actionText}>{t(language, "reviews.confirmCancel")}</Text>
              </Pressable>
            </View>
          </Sheet>
          <ActionSheet
            visible={paneSheet !== undefined}
            title={t(language, "reviews.pickPane")}
            onClose={() => setPaneSheet(undefined)}
            emptyText={sheetPanes.length === 0 ? t(language, "reviews.noPanes") : undefined}
            actions={[
              ...sheetPanes.map((pane) => ({
                key: pane.paneKey,
                label: pane.label,
                onPress: () =>
                  void run(() =>
                    paneSheet === "askReview"
                      ? store.sendReview(pane.paneKey)
                      : store.link(pane.paneKey),
                  ),
              })),
              ...(paneSheet === "link" && actions?.unlink === true
                ? [
                    {
                      key: "unlink",
                      label: t(language, "reviews.unlink"),
                      onPress: () => void run(() => store.link(null)),
                    },
                  ]
                : []),
            ]}
          />
        </KeyboardAvoidingView>
      </WidePanel>
    </WideShell>
  );
}

function threadTitle(thread: ReviewThread): string {
  return `#${thread.pr.number} ${thread.pr.title}`;
}

function blocked(reason: ReviewWaitReason | undefined): boolean {
  return (
    reason === "no-link" ||
    reason === "ambiguous" ||
    reason === "no-agent" ||
    reason === "unsupported"
  );
}

function LinkCard(props: {
  language: Language;
  thread: ReviewThread;
  panes: readonly ReviewsPaneOption[];
}) {
  const { language, thread } = props;
  const reason = thread.waitReason;
  const linked = thread.link.kind === "linked";
  const tone: ReviewCardModel["tone"] =
    !linked || blocked(reason)
      ? "danger"
      : reason === undefined || reason === "nothing"
        ? "success"
        : "warning";
  const name =
    thread.link.kind === "linked"
      ? paneLabelOf(thread.link.paneKey, props.panes, t(language, "reviews.paneFallback"))
      : thread.link.kind === "ambiguous"
        ? t(language, "reviews.linkAmbiguous")
        : t(language, "reviews.linkNone");
  const waitKey = WAIT_KEY[reason ?? (linked ? "nothing" : "no-link")];
  return (
    <View style={styles.card}>
      <View style={styles.linkRow}>
        <StatusDot tone={tone} />
        <View style={styles.linkText}>
          <Text style={styles.linkName} numberOfLines={1}>
            {name}
          </Text>
          <Text style={[styles.linkWait, { color: WAIT_COLOR[tone] }]} numberOfLines={2}>
            {t(language, waitKey, { branch: thread.pr.headRef })}
          </Text>
        </View>
        {linked && <ReviewChip label={t(language, "reviews.linked")} tone="accent" outlined />}
      </View>
    </View>
  );
}

function CommentCard(props: {
  language: Language;
  entry: ReviewThreadEntry;
  busy: boolean;
  expanded: boolean;
  onToggle(): void;
  onDeliver(): void;
  onReply(): void;
  onRequeue(): void;
  threadInfo: ReviewThreadInfo | undefined;
  onResolve(info: ReviewThreadInfo): void;
}) {
  const { language, entry } = props;
  const { comment } = entry;
  const chip = entry.replied
    ? { key: "reviews.state.replied" as MessageKey, tone: "success" as ChipTone }
    : entry.skipped
      ? { key: "reviews.state.skippedMarker" as MessageKey, tone: "muted" as ChipTone }
      : entry.held === true
        ? { key: "reviews.held" as MessageKey, tone: "warning" as ChipTone }
        : STATE_CHIP[entry.state];
  const body = collapsedBody(comment.body, props.expanded, comment.isBot);
  const where =
    comment.path === undefined
      ? undefined
      : comment.line === undefined
        ? comment.path
        : `${comment.path}:${comment.line}`;
  return (
    <View style={styles.card}>
      <View style={styles.metaRow}>
        <Text style={styles.author} numberOfLines={1}>
          @{comment.author}
        </Text>
        <Text style={[styles.meta, where !== undefined && styles.metaPath]} numberOfLines={1}>
          {where ?? formatClockTime(comment.createdAt)}
        </Text>
        <View style={styles.spacer} />
        <ReviewChip label={t(language, chip.key)} tone={chip.tone} />
      </View>
      {entry.held === true && <Text style={styles.meta}>{t(language, "reviews.heldHint")}</Text>}
      {comment.isBot && !props.expanded ? (
        <Text style={styles.meta}>
          {t(language, "reviews.botCollapsed", { author: comment.author })}
        </Text>
      ) : (
        <MarkdownText
          language={language}
          text={labelSuggestions(body.text, t(language, "reviews.suggestedChange"))}
        />
      )}
      {body.more && (
        <Pressable accessibilityRole="button" onPress={props.onToggle} hitSlop={8}>
          <Text style={styles.actionText}>
            {t(language, props.expanded ? "reviews.showLess" : "reviews.showMore")}
          </Text>
        </Pressable>
      )}
      {entry.replies.map((reply) => (
        <View key={reply.comment.id} style={styles.reply}>
          <Text style={styles.replyAuthor}>
            {reply.state === "own" ? t(language, "reviews.state.own") : `@${reply.comment.author}`}
          </Text>
          <MarkdownText
            language={language}
            text={labelSuggestions(
              collapsedBody(reply.comment.body, true, false).text,
              t(language, "reviews.suggestedChange"),
            )}
          />
        </View>
      ))}
      <View style={styles.actions}>
        {entry.state === "queued" && (
          <Pressable
            accessibilityRole="button"
            disabled={props.busy}
            onPress={props.onDeliver}
            style={[styles.action, props.busy && styles.sendDisabled]}
          >
            <Text style={styles.actionText}>{t(language, "reviews.deliverNow")}</Text>
          </Pressable>
        )}
        {entry.state === "history" && !entry.skipped && (
          <Pressable
            accessibilityRole="button"
            disabled={props.busy}
            onPress={props.onRequeue}
            style={[styles.action, props.busy && styles.sendDisabled]}
          >
            <Text style={styles.actionText}>{t(language, "reviews.sendToSession")}</Text>
          </Pressable>
        )}
        {props.threadInfo !== undefined && entry.state !== "own" && (
          <Pressable
            accessibilityRole="button"
            disabled={props.busy}
            onPress={() => props.threadInfo !== undefined && props.onResolve(props.threadInfo)}
            style={[styles.action, props.busy && styles.sendDisabled]}
          >
            <Text style={styles.actionText}>
              {t(language, props.threadInfo.resolved ? "reviews.unresolve" : "reviews.resolve")}
            </Text>
          </Pressable>
        )}
        {comment.kind === "review-inline" && entry.state !== "own" && (
          <Pressable accessibilityRole="button" onPress={props.onReply} style={styles.action}>
            <Text style={styles.actionText}>{t(language, "reviews.reply")}</Text>
          </Pressable>
        )}
      </View>
    </View>
  );
}

const WAIT_COLOR: Record<ReviewCardModel["tone"], string> = {
  success: theme.colors.textMuted,
  warning: theme.colors.warning,
  danger: theme.colors.dangerText,
  muted: theme.colors.textMuted,
};

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: theme.colors.ground },
  content: { paddingHorizontal: 20, paddingTop: 8, paddingBottom: 24, gap: 12 },
  empty: { ...theme.type.body, color: theme.colors.textMuted },
  error: { ...theme.type.body, color: theme.colors.danger },
  card: {
    gap: 8,
    paddingVertical: 14,
    paddingHorizontal: 16,
    borderRadius: theme.radius.card16,
    borderWidth: 1,
    borderColor: theme.colors.hairline,
    backgroundColor: theme.colors.surface,
  },
  linkRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  linkText: { flex: 1, minWidth: 0, gap: 2 },
  linkName: { ...theme.type.rowTitle, color: theme.colors.text },
  linkWait: { ...theme.type.meta },
  notice: { ...theme.type.meta, color: theme.colors.textMuted },
  pendingRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  pendingText: { ...theme.type.meta, flex: 1, color: theme.colors.textDim },
  metaRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  author: { ...theme.type.rowTitle, color: theme.colors.text, flexShrink: 1 },
  meta: { ...theme.type.mono, color: theme.colors.textMuted, flexShrink: 1 },
  metaPath: { color: theme.colors.accentText },
  spacer: { flex: 1 },
  body: { ...theme.type.body, color: theme.colors.text, lineHeight: 21 },
  reply: {
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: theme.radius.md,
    backgroundColor: theme.colors.surfaceAlt,
  },
  replyAuthor: { color: theme.colors.accentText },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  action: {
    minHeight: 40,
    justifyContent: "center",
    paddingHorizontal: 16,
    borderRadius: theme.radius.control,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surfaceAlt,
  },
  actionText: { ...theme.type.button, color: theme.colors.accentText },
  composer: {
    gap: 6,
    paddingHorizontal: 20,
    paddingTop: 12,
    paddingBottom: 12,
    borderTopWidth: 1,
    borderTopColor: theme.colors.hairline,
    backgroundColor: theme.colors.ground,
  },
  replying: { flexDirection: "row", alignItems: "center", gap: 8 },
  replyingText: { ...theme.type.meta, color: theme.colors.textMuted, flex: 1 },
  replyingCancel: { ...theme.type.meta, color: theme.colors.link },
  composerRow: { flexDirection: "row", alignItems: "flex-end", gap: 10 },
  input: {
    flex: 1,
    minHeight: 46,
    maxHeight: 140,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: theme.radius.lg,
    borderWidth: 1,
    borderColor: theme.colors.hairline,
    backgroundColor: theme.colors.surface,
    color: theme.colors.text,
    ...theme.type.body,
    fontSize: 15,
  },
  send: {
    minHeight: 46,
    justifyContent: "center",
    paddingHorizontal: 18,
    borderRadius: theme.radius.lg,
    backgroundColor: theme.colors.accent,
  },
  sendDisabled: { opacity: 0.5 },
  confirm: { padding: 16, gap: 12 },
  confirmText: { ...theme.type.body, color: theme.colors.text },
  sendText: { ...theme.type.button, color: theme.colors.primaryText },
});
