// The Inbox (Phone-Inbox.dc.html): everything waiting for the owner, one card each — connect
// requests (Approve/Decline), proposed edits (review the diff; a sensitive one is applied
// only on the laptop, so it has Reject but no Apply; a .git edit is shown refused, with no
// Apply), messages to the agent, live-session invitations (joining stays on the laptop) and
// missed calls. Every name, title, path and message is a contact's text, shown in <Text>.

import { useFocusEffect, useRouter } from "expo-router";
import { type ReactNode, useCallback, useMemo, useState } from "react";
import {
  AppState,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Avatar } from "@/components/Avatar";
import { activityRoute } from "@/lib/activity-model";
import { Icon } from "@/components/Icon";
import { WidePanel } from "@/components/WidePanel";
import { WideShell } from "@/components/WideShell";
import { END_KEY } from "@/lib/call-store";
import { dayTime } from "@/lib/collab-ui";
import { type CollabState, createCollabStore } from "@/lib/collab-store";
import { type Language, type MessageKey, t } from "@/lib/i18n";
import { callKey, editGate, type InboxItem, inboxItems, missedKey } from "@/lib/inbox-model";
import { useLanguage } from "@/lib/language-context";
import { type PushResult, pushResultLabel, pushRetryable, pushWantsLabel } from "@/lib/pr-model";
import { useRpcClient } from "@/lib/rpc-context";
import { theme } from "@/lib/theme";
import { useInbox } from "@/lib/use-inbox";
import { useLayoutClass } from "@/lib/use-layout-class";
import { ActivityList } from "@/screens/inbox/ActivityList";
import { diffLines } from "@/lib/work-diff";
import {
  createWorkStore,
  type HandleAs,
  type WorkBody,
  type WorkCard,
  type WorkState,
  type WorkStore,
} from "@/lib/work-store";

export default function InboxRoute() {
  const language = useLanguage();
  return (
    <WideShell>
      <WidePanel title={t(language, "inbox.title")}>
        <InboxScreen />
      </WidePanel>
    </WideShell>
  );
}

function InboxScreen() {
  const language = useLanguage();
  const router = useRouter();
  const client = useRpcClient();
  const collab = useMemo(() => createCollabStore({ client, appState: AppState }), [client]);
  const work = useMemo(() => createWorkStore({ client, appState: AppState }), [client]);
  const [collabView, setCollabView] = useState<CollabState>(collab.get());
  const [workView, setWorkView] = useState<WorkState>(work.get());
  const inbox = useInbox();
  const [refreshing, setRefreshing] = useState(false);
  const [segment, setSegment] = useState<"requests" | "activity">("requests");
  const [now, setNow] = useState(Date.now());
  const { refresh: refreshInbox } = inbox;
  const insets = useSafeAreaInsets();
  const wide = useLayoutClass().kind === "wide";

  useFocusEffect(
    useCallback(() => {
      const offCollab = collab.subscribe(setCollabView);
      const offWork = work.subscribe(setWorkView);
      collab.open();
      work.open();
      setCollabView(collab.get());
      setWorkView(work.get());
      setNow(Date.now());
      refreshInbox();
      return () => {
        offCollab();
        offWork();
        collab.close();
        work.close();
      };
    }, [collab, work, refreshInbox]),
  );

  const refresh = useCallback(() => {
    setRefreshing(true);
    collab.refresh();
    work.refresh();
    refreshInbox();
    setNow(Date.now());
    setTimeout(() => setRefreshing(false), 250);
  }, [collab, work, refreshInbox]);

  // The header counts what waits for an answer; the People tab badge adds unread Activity.
  const count = inbox.waiting;
  const items = inboxItems(
    {
      requests: collabView.requests,
      cards: workView.cards,
      invitations: inbox.invitations,
      pushes: inbox.pushes,
      history: inbox.history,
      dismissed: inbox.dismissed,
    },
    now,
  );
  const missedCount = items.filter((i) => i.kind === "call").length;
  const error = collabView.requestError ?? workView.error;

  return (
    <ScrollView
      style={[styles.container, wide ? undefined : { paddingTop: insets.top }]}
      contentContainerStyle={styles.content}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={refresh}
          tintColor={theme.colors.primary}
        />
      }
    >
      <View style={styles.head}>
        {!wide && router.canGoBack() && (
          <TouchableOpacity
            style={styles.back}
            accessibilityRole="button"
            accessibilityLabel={t(language, "common.back")}
            onPress={() => router.back()}
          >
            <Icon name="back" size={24} color={theme.colors.text} />
          </TouchableOpacity>
        )}
        <Text style={styles.title} accessibilityRole="header">
          {t(language, "inbox.title")}
        </Text>
        <Text style={styles.muted}>
          {count === 0 && missedCount > 0
            ? t(language, missedKey(missedCount), { count: String(missedCount) })
            : count === 0
              ? t(language, "inbox.none")
              : t(language, count === 1 ? "inbox.waiting1" : "inbox.waiting", {
                  count: String(count),
                })}
        </Text>
      </View>
      <View style={styles.seg} accessibilityRole="tablist">
        {(["requests", "activity"] as const).map((seg) => (
          <TouchableOpacity
            key={seg}
            style={[styles.segBtn, segment === seg && styles.segOn]}
            accessibilityRole="tab"
            accessibilityState={{ selected: segment === seg }}
            onPress={() => setSegment(seg)}
          >
            <Text style={[styles.segText, segment === seg && styles.segTextOn]}>
              {t(language, `inbox.seg.${seg}`)}
              {seg === "activity" && inbox.activityUnread > 0 ? ` ${inbox.activityUnread}` : ""}
            </Text>
          </TouchableOpacity>
        ))}
      </View>
      {segment === "activity" && (
        <ActivityList
          language={language}
          now={now}
          unread={inbox.activityUnread}
          tick={inbox.activityTick}
          supported={inbox.activitySupported}
          load={inbox.fetchActivity}
          onMarkAll={() => void inbox.readAllActivity()}
          onOpen={(entry) => {
            if (!entry.read) void inbox.readActivity(entry.id);
            const route = activityRoute(entry);
            if (route !== undefined) router.push(route);
            // A connect request is answered under Requests.
            else if (entry.kind === "request") setSegment("requests");
          }}
        />
      )}
      {segment === "requests" && error !== undefined && (
        <Text selectable style={styles.error}>
          {t(language, error)}
        </Text>
      )}
      {segment === "requests" && items.length === 0 && inbox.phase === "loading" && (
        <Text style={styles.empty} accessibilityLiveRegion="polite">
          {t(language, "inbox.loading")}
        </Text>
      )}
      {segment === "requests" && items.length === 0 && inbox.phase === "error" && (
        <View style={styles.emptyBlock}>
          <Text style={styles.empty}>{t(language, "inbox.loadFailed")}</Text>
          <TouchableOpacity style={styles.retryButton} accessibilityRole="button" onPress={refresh}>
            <Text style={styles.retryText}>{t(language, "common.retry")}</Text>
          </TouchableOpacity>
        </View>
      )}
      {segment === "requests" && items.length === 0 && inbox.phase === "ready" && (
        <Text style={styles.empty}>{t(language, "inbox.empty")}</Text>
      )}
      {segment === "requests" &&
        items.map((item) => (
          <Item
            key={item.key}
            item={item}
            language={language}
            now={now}
            collabBusy={collabView.busy}
            work={work}
            workView={workView}
            onApprove={(login) => void collab.approve(login)}
            onDecline={(login) => void collab.decline(login)}
            onCallBack={(login, kind) =>
              router.push({ pathname: "/call", params: { to: login, kind } })
            }
            onMessage={(login, draft) =>
              router.push({
                pathname: "/chat",
                params: draft === undefined ? { to: login } : { to: login, draft },
              })
            }
            onDismiss={(key) => void inbox.dismissCall(key)}
            pushResults={inbox.pushResults}
            onDecidePush={(id, push) => void inbox.decidePush(id, push)}
          />
        ))}
    </ScrollView>
  );
}

function Item(props: {
  item: InboxItem;
  language: Language;
  now: number;
  collabBusy: readonly string[];
  work: WorkStore;
  workView: WorkState;
  onApprove(login: string): void;
  onDecline(login: string): void;
  onCallBack(login: string, kind: "audio" | "video"): void;
  /** `draft`: what goes in the composer (a request, quoted). */
  onMessage(login: string, draft?: string): void;
  onDismiss(key: string): void;
  pushResults: Record<string, PushResult>;
  onDecidePush(id: string, push: boolean): void;
}) {
  const { item, language } = props;
  switch (item.kind) {
    case "push": {
      // One tap each: Push (Jarvis pushes now) or Not yet. The item leaves when the laptop's
      // fixroom:update says the request is no longer waiting, not before.
      const r = item.request;
      const result = props.pushResults[r.id];
      const note = result === undefined ? undefined : pushResultLabel(result, language, r.head);
      const busy = result === "busy";
      const final = result !== undefined && !busy && !pushRetryable(result);
      return (
        <Card login={r.agent}>
          <Kind text={t(language, "fix.push.kind")} />
          <Text style={styles.strong}>{pushWantsLabel(r, language)}</Text>
          {!final && <Text style={styles.small}>{t(language, "fix.push.onlyYou")}</Text>}
          {note !== undefined && <Text style={styles.small}>{note}</Text>}
          {!final && (
            <Actions>
              <Btn
                good
                label={t(language, "fix.push.push")}
                disabled={busy}
                onPress={() => props.onDecidePush(r.id, true)}
              />
              <Btn
                label={t(language, "fix.push.notYet")}
                disabled={busy}
                onPress={() => props.onDecidePush(r.id, false)}
              />
            </Actions>
          )}
        </Card>
      );
    }
    case "request": {
      const r = item.request;
      const busy = props.collabBusy.includes(r.login);
      return (
        <Card login={r.login} name={r.name}>
          <Kind text={t(language, "inbox.kind.request")} />
          <Text style={styles.strong}>
            {t(language, "collab.request", { login: r.displayLogin })}
          </Text>
          {r.name !== undefined && (
            <Text style={styles.small}>{t(language, "collab.nameGiven", { name: r.name })}</Text>
          )}
          <Actions>
            <Btn
              good
              label={t(language, "collab.approve")}
              disabled={busy}
              onPress={() => props.onApprove(r.login)}
            />
            <Btn
              label={t(language, "collab.decline")}
              disabled={busy}
              onPress={() => props.onDecline(r.login)}
            />
          </Actions>
        </Card>
      );
    }
    case "edit":
      return (
        <EditItem
          card={item.card}
          refused={item.refused}
          body={props.workView.bodies[item.card.id]}
          bodyFailed={props.workView.bodyFailed[item.card.id] === true}
          busy={props.workView.busy.includes(item.card.id)}
          language={language}
          work={props.work}
        />
      );
    case "agent":
      if (item.card.kind === "request" && item.card.state === "pending") {
        return (
          <RequestItem
            card={item.card}
            body={props.workView.bodies[item.card.id]}
            busy={props.workView.busy.includes(item.card.id)}
            language={language}
            work={props.work}
            onChat={props.onMessage}
          />
        );
      }
      return (
        <AgentItem
          card={item.card}
          body={props.workView.bodies[item.card.id]}
          busy={props.workView.busy.includes(item.card.id)}
          language={language}
          work={props.work}
        />
      );
    case "invite": {
      const i = item.invitation;
      return (
        <Card login={i.owner}>
          <Kind text={t(language, "inbox.kind.invite")} />
          <Text style={styles.strong}>
            {t(language, "inbox.invite", { login: i.owner, project: i.project })}
          </Text>
          <Text style={styles.small}>
            {t(language, "coedit.files", { count: String(i.files) })}
          </Text>
          <Text style={styles.note}>{t(language, "inbox.joinOnLaptop")}</Text>
        </Card>
      );
    }
    case "call": {
      const row = item.row;
      const missed = row.outcome !== "declined";
      return (
        <Card login={row.peer}>
          <View style={styles.flex}>
            <Kind
              text={t(language, missed ? "inbox.kind.missed" : "inbox.kind.declined")}
              color={theme.colors.danger}
            />
            <Text style={styles.body}>
              {t(language, row.kind === "video" ? "inbox.videoFrom" : "inbox.audioFrom", {
                login: row.peer,
              })}
            </Text>
            <Text style={styles.time}>
              {dayTime(row.endedAt, props.now, language)} · {t(language, END_KEY[row.outcome])}
            </Text>
          </View>
          <Actions>
            <Btn
              good
              label={t(language, "inbox.callBackVoice")}
              disabled={false}
              onPress={() => props.onCallBack(row.peer, "audio")}
            />
            <Btn
              label={t(language, "inbox.callBackVideo")}
              disabled={false}
              onPress={() => props.onCallBack(row.peer, "video")}
            />
            <Btn
              label={t(language, "inbox.message")}
              disabled={false}
              onPress={() => props.onMessage(row.peer)}
            />
            <Btn
              label={t(language, "inbox.dismiss")}
              disabled={false}
              onPress={() => props.onDismiss(callKey(row))}
            />
          </Actions>
        </Card>
      );
    }
  }
}

function EditItem(props: {
  card: WorkCard;
  refused: boolean;
  body: WorkBody | undefined;
  bodyFailed: boolean;
  busy: boolean;
  language: Language;
  work: WorkStore;
}) {
  const { card, language } = props;
  const [open, setOpen] = useState(false);
  const sensitive = (card.sensitive?.length ?? 0) > 0;
  const gate = editGate(card, props.body);
  const diff = props.body?.diff === undefined ? undefined : diffLines(props.body.diff);
  const files = card.paths?.length ?? 0;
  const kind = props.refused
    ? t(language, "inbox.kind.refused")
    : sensitive
      ? t(language, "inbox.kind.editSensitive")
      : t(language, "inbox.kind.edit");
  return (
    <Card login={card.login}>
      <Kind
        text={kind}
        color={props.refused ? theme.colors.danger : sensitive ? theme.colors.warning : undefined}
      />
      <Text style={styles.strong}>{card.title ?? t(language, "inbox.untitledEdit")}</Text>
      <Text style={styles.small}>
        {t(language, "inbox.editMeta", {
          login: card.login,
          project: card.projectName,
          files: t(language, files === 1 ? "inbox.file1" : "inbox.files", {
            count: String(files),
          }),
        })}
        {!props.refused && (
          <Text style={styles.link} accessibilityRole="button" onPress={() => setOpen((v) => !v)}>
            {" · "}
            {t(language, open ? "inbox.hideDiff" : "inbox.reviewDiff")}
          </Text>
        )}
      </Text>
      {props.refused && <Text style={styles.error}>{t(language, "inbox.refusedGit")}</Text>}
      {(open || props.refused) && card.paths !== undefined && (
        <Text style={styles.paths}>{card.paths.join("\n")}</Text>
      )}
      {sensitive && !props.refused && (
        <Text style={styles.warn}>
          {`${t(language, "work.sensitive")}\n${(card.sensitive ?? []).join("\n")}`}
        </Text>
      )}
      {open && diff === undefined && props.bodyFailed && !props.refused && (
        <Text style={styles.error} accessibilityRole="alert">
          {t(language, "inbox.diffFailed")}
          <Text
            style={styles.link}
            accessibilityRole="button"
            onPress={() => props.work.retryBody(card.id)}
          >
            {" · "}
            {t(language, "inbox.retry")}
          </Text>
        </Text>
      )}
      {open && diff !== undefined && !props.refused && (
        <ScrollView horizontal style={styles.diff}>
          <View>
            {diff.lines.map((line, i) => (
              <Text
                // biome-ignore lint/suspicious/noArrayIndexKey: a static, read-only listing.
                key={i}
                selectable
                style={[
                  styles.diffLine,
                  line.kind === "add" && styles.add,
                  line.kind === "del" && styles.del,
                  (line.kind === "head" || line.kind === "hunk") && styles.diffMeta,
                ]}
              >
                {line.text}
              </Text>
            ))}
            {diff.more > 0 && <Text style={styles.diffMeta}>{`… +${diff.more}`}</Text>}
          </View>
        </ScrollView>
      )}
      {gate.kind === "truncated" && (
        <Text style={styles.error}>{t(language, "work.truncated")}</Text>
      )}
      {card.detail !== undefined && !props.refused && (
        <Text selectable style={styles.error}>
          {card.detail}
        </Text>
      )}
      {card.state === "pending" && gate.kind === "laptop-only" && (
        <Text style={styles.error}>{t(language, "work.sensitiveLaptop")}</Text>
      )}
      {card.state === "pending" && (
        <Actions>
          {gate.kind !== "refused" && gate.kind !== "laptop-only" && (
            <Btn
              good
              label={t(language, "work.apply")}
              disabled={props.busy || gate.kind !== "ready"}
              onPress={() => {
                if (gate.kind === "ready") void props.work.approve(card.id);
              }}
            />
          )}
          <Btn
            label={t(language, "work.reject")}
            disabled={props.busy}
            onPress={() => void props.work.reject(card.id)}
          />
        </Actions>
      )}
      {card.state === "applying" && (
        <Text style={styles.small}>{t(language, "work.state.applying")}</Text>
      )}
    </Card>
  );
}

/**
 * A pending request (design/collab/beta2/call-extras.html 01 B), as on the laptop: the request,
 * "Handle it as" Ask my agent · Apply the change · Just reply in chat, then Decline / Approve.
 * A change touching sensitive files, or one not shown in full, is applied only on the laptop.
 */
function RequestItem(props: {
  card: WorkCard;
  body: WorkBody | undefined;
  busy: boolean;
  language: Language;
  work: WorkStore;
  onChat(login: string, draft?: string): void;
}) {
  const { card, body, language, busy, work } = props;
  const [mode, setMode] = useState<HandleAs>("agent");
  const [target, setTarget] = useState(0);
  const targets = card.targets ?? [];
  const diff = body?.diff === undefined ? undefined : diffLines(body.diff);
  const sensitive = (card.sensitive?.length ?? 0) > 0;
  const applyOk = card.canApply === true && !sensitive && diff !== undefined && !diff.truncated;
  const choice = (value: HandleAs, key: MessageKey, off = false) => (
    <TouchableOpacity
      key={value}
      style={[styles.segBtn, mode === value && styles.segOn, off && styles.disabled]}
      disabled={off}
      accessibilityRole="radio"
      accessibilityState={{ checked: mode === value, disabled: off }}
      onPress={() => setMode(value)}
    >
      <Text style={[styles.segText, mode === value && styles.segTextOn]}>{t(language, key)}</Text>
    </TouchableOpacity>
  );
  const session = targets[target % Math.max(1, targets.length)];
  const approve = () => {
    if (mode === "chat") {
      const quoted = (body?.text ?? "")
        .split("\n")
        .map((l) => `> ${l}`)
        .join("\n");
      void work.approve(card.id, { as: "chat" });
      props.onChat(card.login, `${quoted}\n\n`);
      return;
    }
    if (mode === "apply") {
      void work.approve(card.id, { as: "apply" });
      return;
    }
    void work.approve(
      card.id,
      session === undefined ? { as: "agent" } : { as: "agent", sessionId: session.id },
    );
  };
  return (
    <Card login={card.login}>
      <Kind text={t(language, "inbox.kind.workRequest")} />
      <Text style={styles.small}>
        {t(language, "inbox.agentMeta", { login: card.login, project: card.projectName })}
      </Text>
      {body?.text !== undefined && (
        <Text selectable style={styles.quote}>
          “{body.text}”
        </Text>
      )}
      <Text style={styles.label}>{t(language, "inbox.handleAs")}</Text>
      <View style={styles.seg} accessibilityRole="radiogroup">
        {choice("agent", "inbox.handleAgent")}
        {choice("apply", "inbox.handleApply", !applyOk)}
        {choice("chat", "inbox.handleChat")}
      </View>
      {card.hasDiff === true && sensitive && (
        <Text style={styles.error}>{t(language, "work.sensitiveLaptop")}</Text>
      )}
      {mode === "apply" && card.paths !== undefined && (
        <Text style={styles.paths}>{card.paths.join("\n")}</Text>
      )}
      {mode === "agent" && (
        <TouchableOpacity
          disabled={targets.length < 2}
          accessibilityRole="button"
          onPress={() => setTarget((n) => n + 1)}
        >
          <Text style={styles.small}>
            {t(language, "inbox.agentSession", {
              session: session?.label ?? t(language, "inbox.newSession"),
            })}
            {targets.length > 1 ? " ▾" : ""}
          </Text>
        </TouchableOpacity>
      )}
      <Actions>
        <Btn
          label={t(language, "work.reject")}
          disabled={busy}
          onPress={() => void work.reject(card.id)}
        />
        <Btn good label={t(language, "collab.approve")} disabled={busy} onPress={approve} />
      </Actions>
    </Card>
  );
}

function AgentItem(props: {
  card: WorkCard;
  body: WorkBody | undefined;
  busy: boolean;
  language: Language;
  work: WorkStore;
}) {
  const { card, body, language, busy, work } = props;
  const reply =
    card.replyRev !== undefined && body?.replyRev === card.replyRev ? body.reply : undefined;
  return (
    <Card login={card.login}>
      <Kind text={t(language, "inbox.kind.agent")} />
      <Text style={styles.small}>
        {t(language, "inbox.agentMeta", { login: card.login, project: card.projectName })}
      </Text>
      {body?.text !== undefined && (
        <Text selectable style={styles.quote}>
          “{body.text}”
        </Text>
      )}
      {card.state === "pending" && card.guardBlocked === true && (
        <Text style={styles.error}>{t(language, "work.guardBlocked")}</Text>
      )}
      {(card.state === "waiting-reply" || card.state === "waiting-idle") && (
        <Text style={styles.small}>{t(language, "work.waiting")}</Text>
      )}
      {card.state === "reply-ready" && (
        <>
          <Text style={styles.label}>{t(language, "work.agentReply")}</Text>
          <Text selectable style={styles.quote}>
            {reply ?? ""}
          </Text>
          {card.replyMore === true && (
            <Text style={styles.small}>{t(language, "work.replyMore")}</Text>
          )}
        </>
      )}
      <Actions>
        {card.state === "pending" && (
          <Btn
            good
            label={t(language, "inbox.letAgentAnswer")}
            disabled={busy || card.guardBlocked === true}
            onPress={() => void work.approve(card.id)}
          />
        )}
        {card.state === "reply-ready" && (
          <Btn
            good
            label={t(language, "work.sendReply")}
            disabled={busy || reply === undefined}
            onPress={() => void work.sendReply(card.id)}
          />
        )}
        {card.state === "reply-ready" && card.replyMore === true && (
          <Btn
            label={t(language, "work.refreshReply")}
            disabled={busy}
            onPress={() => void work.refreshReply(card.id)}
          />
        )}
        {card.state !== "applying" && (
          <Btn
            label={t(language, card.state === "pending" ? "work.reject" : "work.decline")}
            disabled={busy}
            onPress={() => void work.reject(card.id)}
          />
        )}
      </Actions>
    </Card>
  );
}

function Card(props: { login: string; name?: string; children: ReactNode }) {
  return (
    <View style={styles.item}>
      <Avatar login={props.login} name={props.name} size={40} />
      <View style={styles.flex}>{props.children}</View>
    </View>
  );
}

function Kind(props: { text: string; color?: string }) {
  return (
    <Text style={[styles.kind, props.color !== undefined && { color: props.color }]}>
      {props.text}
    </Text>
  );
}

function Actions(props: { children: ReactNode }) {
  return <View style={styles.actions}>{props.children}</View>;
}

function Btn(props: { label: string; onPress(): void; disabled: boolean; good?: boolean }) {
  return (
    <TouchableOpacity
      style={[styles.btn, props.good && styles.btnGood, props.disabled && styles.disabled]}
      disabled={props.disabled}
      accessibilityRole="button"
      accessibilityState={{ disabled: props.disabled }}
      onPress={props.onPress}
    >
      <Text style={[styles.btnText, props.good && styles.btnGoodText]}>{props.label}</Text>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: theme.colors.ground },
  content: { paddingHorizontal: 12, paddingBottom: 24, gap: 10 },
  head: { paddingHorizontal: 4, paddingTop: 10, paddingBottom: 8 },
  back: { width: 48, height: 48, marginStart: -10, alignItems: "center", justifyContent: "center" },
  title: {
    color: theme.colors.text,
    fontFamily: theme.font.bold,
    fontSize: 26,
    fontWeight: theme.font.weight.bold,
  },
  muted: { color: theme.colors.textMuted, fontFamily: theme.font.body, fontSize: 13 },
  empty: { color: theme.colors.textMuted, fontFamily: theme.font.body, fontSize: 14, padding: 4 },
  emptyBlock: { gap: 10 },
  retryButton: {
    minHeight: 48,
    alignSelf: "flex-start",
    justifyContent: "center",
    paddingHorizontal: 16,
    borderRadius: 12,
    backgroundColor: theme.colors.surfaceAlt,
  },
  retryText: { color: theme.colors.text, fontFamily: theme.font.semibold, fontSize: 14 },
  item: {
    backgroundColor: theme.colors.surface,
    borderRadius: 16,
    padding: 14,
    flexDirection: "row",
    gap: 12,
  },
  flex: { flex: 1, minWidth: 0, gap: 2 },
  kind: {
    color: theme.colors.textMuted,
    fontFamily: theme.font.bold,
    fontSize: 11,
    letterSpacing: 0.9,
    textTransform: "uppercase",
  },
  strong: { color: theme.colors.text, fontFamily: theme.font.bold, fontSize: 14 },
  body: { color: theme.colors.text, fontFamily: theme.font.body, fontSize: 14 },
  small: { color: theme.colors.textMuted, fontFamily: theme.font.body, fontSize: 12.5 },
  note: { color: theme.colors.textDim, fontFamily: theme.font.body, fontSize: 12.5, marginTop: 6 },
  quote: { color: theme.colors.textSecondary, fontFamily: theme.font.body, fontSize: 14 },
  label: {
    color: theme.colors.textMuted,
    fontFamily: theme.font.semibold,
    fontSize: 12,
    marginTop: 6,
  },
  link: { color: theme.colors.accentText, fontFamily: theme.font.bold },
  seg: {
    flexDirection: "row",
    gap: 4,
    padding: 3,
    borderRadius: 10,
    backgroundColor: theme.colors.surfaceAlt,
    marginVertical: 6,
  },
  segBtn: {
    flex: 1,
    minHeight: 36,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 4,
  },
  segOn: { backgroundColor: theme.colors.selected },
  segText: {
    color: theme.colors.textMuted,
    fontFamily: theme.font.semibold,
    fontSize: 12,
    textAlign: "center",
  },
  segTextOn: { color: theme.colors.text },
  time: { color: theme.colors.textDim, fontFamily: theme.font.mono, fontSize: 11.5 },
  error: { color: theme.colors.danger, fontFamily: theme.font.body, fontSize: 12.5 },
  warn: { color: theme.colors.warning, fontFamily: theme.font.body, fontSize: 12.5, marginTop: 4 },
  paths: {
    color: theme.colors.textSecondary,
    fontFamily: theme.font.mono,
    fontSize: 12,
    marginTop: 4,
  },
  diff: {
    marginTop: 8,
    backgroundColor: theme.colors.terminalGround,
    borderRadius: 10,
    padding: 10,
    maxHeight: 320,
  },
  diffLine: { color: theme.colors.textSecondary, fontFamily: theme.font.mono, fontSize: 12 },
  diffMeta: { color: theme.colors.textDim, fontFamily: theme.font.mono, fontSize: 12 },
  add: { color: theme.colors.success },
  del: { color: theme.colors.danger },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 10 },
  btn: {
    flexGrow: 1,
    minWidth: 88,
    minHeight: 48,
    borderRadius: 12,
    backgroundColor: theme.colors.selected,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 8,
  },
  btnGood: { backgroundColor: theme.colors.successQuiet },
  btnText: { color: theme.colors.text, fontFamily: theme.font.bold, fontSize: 14 },
  btnGoodText: { color: theme.colors.success },
  disabled: { opacity: 0.4 },
  callBack: {
    width: 44,
    height: 44,
    borderRadius: 12,
    backgroundColor: theme.colors.selected,
    alignItems: "center",
    justifyContent: "center",
    alignSelf: "center",
  },
  callBackIcon: { color: theme.colors.text, fontSize: 18 },
});
