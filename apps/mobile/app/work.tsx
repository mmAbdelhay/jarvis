import { useFocusEffect } from "expo-router";
import { useCallback, useMemo, useState } from "react";
import {
  AppState,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { WidePanel } from "@/components/WidePanel";
import { WideShell } from "@/components/WideShell";
import { type Language, type MessageKey, t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { useRpcClient } from "@/lib/rpc-context";
import { theme } from "@/lib/theme";
import { diffLines } from "@/lib/work-diff";
import { createWorkStore, type WorkBody, type WorkCard, type WorkState } from "@/lib/work-store";

// Wide layout: a root stack screen, so it draws the WideShell itself.
export default function WorkRoute() {
  const language = useLanguage();
  return (
    <WideShell>
      <WidePanel title={t(language, "work.title")}>
        <WorkScreen />
      </WidePanel>
    </WideShell>
  );
}

const DONE_KEY: Partial<Record<WorkCard["state"], MessageKey>> = {
  sent: "work.state.sent",
  rejected: "work.state.rejected",
  applied: "work.state.applied",
  failed: "work.state.failed",
  expired: "work.state.expired",
  applying: "work.state.applying",
  "waiting-idle": "work.state.waitingIdle",
  ended: "work.state.ended",
  "in-chat": "work.state.inChat",
};

function Button(props: {
  label: string;
  onPress: () => void;
  disabled: boolean;
  danger?: boolean;
}) {
  return (
    <TouchableOpacity
      style={[
        props.danger ? styles.buttonDanger : styles.button,
        props.disabled && styles.disabled,
      ]}
      disabled={props.disabled}
      onPress={props.onPress}
      accessibilityRole="button"
    >
      <Text style={styles.buttonText}>{props.label}</Text>
    </TouchableOpacity>
  );
}

function DiffView({ lines, more }: ReturnType<typeof diffLines>) {
  return (
    <ScrollView horizontal style={styles.diff}>
      <View>
        {lines.map((line, i) => (
          <Text
            // biome-ignore lint/suspicious/noArrayIndexKey: a static, read-only listing.
            key={i}
            selectable
            style={[
              styles.mono,
              line.kind === "add" && styles.add,
              line.kind === "del" && styles.del,
              (line.kind === "head" || line.kind === "hunk") && styles.meta,
            ]}
          >
            {line.text}
          </Text>
        ))}
        {more > 0 && <Text style={styles.meta}>{`… +${more}`}</Text>}
      </View>
    </ScrollView>
  );
}

function CardView(props: {
  card: WorkCard;
  body: WorkBody | undefined;
  busy: boolean;
  language: Language;
  store: ReturnType<typeof createWorkStore>;
}) {
  const { card, body, busy, language, store } = props;
  const project = card.projectName;
  const done = DONE_KEY[card.state];
  const diff = body?.diff === undefined ? undefined : diffLines(body.diff);
  // I6: Apply only what the owner can see in full, once the body is here.
  // I2: a diff touching sensitive paths is applied only on the laptop.
  const sensitive = card.kind === "edit" && (card.sensitive?.length ?? 0) > 0;
  const applyBlocked = card.kind === "edit" && (diff === undefined || diff.truncated || sensitive);
  // Only the reply revision the card names is shown and can be sent.
  const reply =
    card.replyRev !== undefined && body?.replyRev === card.replyRev ? body.reply : undefined;
  return (
    <View style={styles.row}>
      <Text style={styles.rowTitle}>
        {card.kind === "edit"
          ? t(language, "work.editFrom", { login: card.login, project, title: card.title ?? "" })
          : t(language, "work.msgFrom", { login: card.login, project })}
      </Text>
      {card.kind === "agent-msg" && body?.text !== undefined && (
        <Text selectable style={styles.mono}>
          {body.text}
        </Text>
      )}
      {card.kind === "edit" && card.paths !== undefined && (
        <Text style={styles.meta}>{card.paths.join("\n")}</Text>
      )}
      {card.kind === "edit" && card.sensitive !== undefined && card.sensitive.length > 0 && (
        <Text style={styles.error}>
          {`${t(language, "work.sensitive")}\n${card.sensitive.join("\n")}`}
        </Text>
      )}
      {sensitive && card.state === "pending" && (
        <Text style={styles.error}>{t(language, "work.sensitiveLaptop")}</Text>
      )}
      {card.kind === "agent-msg" && card.state === "pending" && card.guardBlocked === true && (
        <Text style={styles.error}>{t(language, "work.guardBlocked")}</Text>
      )}
      {card.kind === "edit" && diff !== undefined && <DiffView {...diff} />}
      {card.kind === "edit" && card.state === "pending" && diff?.truncated === true && (
        <Text style={styles.error}>{t(language, "work.truncated")}</Text>
      )}
      {card.state === "waiting-reply" && (
        <Text style={styles.meta}>{t(language, "work.waiting")}</Text>
      )}
      {card.state === "reply-ready" && (
        <>
          <Text style={styles.label}>{t(language, "work.agentReply")}</Text>
          <Text selectable style={styles.mono}>
            {reply ?? ""}
          </Text>
          {card.replyMore === true && (
            <Text style={styles.meta}>{t(language, "work.replyMore")}</Text>
          )}
        </>
      )}
      {card.detail !== undefined && (
        <Text selectable style={styles.error}>
          {card.detail}
        </Text>
      )}
      {done !== undefined && <Text style={styles.meta}>{t(language, done)}</Text>}
      <View style={styles.actions}>
        {card.state === "pending" && (
          <>
            <Button
              label={t(language, card.kind === "edit" ? "work.apply" : "work.approve")}
              disabled={busy || applyBlocked}
              onPress={() => void store.approve(card.id)}
            />
            <Button
              label={t(language, "work.reject")}
              disabled={busy}
              danger
              onPress={() => void store.reject(card.id)}
            />
          </>
        )}
        {card.state === "reply-ready" && (
          <Button
            label={t(language, "work.sendReply")}
            disabled={busy || reply === undefined}
            onPress={() => void store.sendReply(card.id)}
          />
        )}
        {card.state === "reply-ready" && card.replyMore === true && (
          <Button
            label={t(language, "work.refreshReply")}
            disabled={busy}
            onPress={() => void store.refreshReply(card.id)}
          />
        )}
        {(card.state === "reply-ready" ||
          card.state === "waiting-reply" ||
          card.state === "waiting-idle") && (
          <Button
            label={t(language, "work.decline")}
            disabled={busy}
            danger
            onPress={() => void store.reject(card.id)}
          />
        )}
      </View>
      {card.kind === "edit" && card.state === "pending" && (
        <Text style={styles.meta}>{t(language, "work.editOnLaptop")}</Text>
      )}
    </View>
  );
}

function WorkScreen() {
  const language = useLanguage();
  const client = useRpcClient();
  const store = useMemo(() => createWorkStore({ client, appState: AppState }), [client]);
  const [view, setView] = useState<WorkState>(store.get());
  const [refreshing, setRefreshing] = useState(false);

  useFocusEffect(
    useCallback(() => {
      const unsubscribe = store.subscribe(setView);
      store.open();
      setView(store.get());
      return () => {
        unsubscribe();
        store.close();
      };
    }, [store]),
  );

  const refresh = useCallback(() => {
    setRefreshing(true);
    store.refresh();
    setTimeout(() => setRefreshing(false), 250);
  }, [store]);

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={refresh}
          tintColor={theme.colors.primary}
        />
      }
    >
      {view.error !== undefined && (
        <Text selectable style={styles.error}>
          {t(language, view.error)}
        </Text>
      )}
      {view.shares.map((s) => (
        <View key={s.id} style={styles.banner}>
          <Text style={styles.rowText}>
            {t(language, "work.sharing", { title: s.title, login: s.login })}
          </Text>
          <Button
            label={t(language, "work.stopSharing")}
            disabled={view.busy.includes(s.id)}
            danger
            onPress={() => void store.stopShare(s.id)}
          />
        </View>
      ))}

      <Text style={styles.sectionTitle}>{t(language, "work.cards")}</Text>
      {view.phase === "ready" && view.cards.length === 0 && (
        <Text style={styles.meta}>{t(language, "work.empty")}</Text>
      )}
      {view.cards.map((card) => (
        <CardView
          key={card.id}
          card={card}
          body={view.bodies[card.id]}
          busy={view.busy.includes(card.id)}
          language={language}
          store={store}
        />
      ))}

      {view.viewing.length > 0 && (
        <Text style={styles.sectionTitle}>{t(language, "work.viewingTitle")}</Text>
      )}
      {view.viewing.map((v) => {
        const open = view.watching === v.id;
        return (
          <View key={v.id} style={styles.row}>
            <Text style={styles.rowTitle}>
              {t(language, "work.viewingFrom", { login: v.login, title: v.title })}
            </Text>
            <Text style={styles.meta}>
              {t(language, v.state === "live" ? "work.viewOnly" : "work.stopped")}
            </Text>
            <View style={styles.actions}>
              <Button
                label={t(language, open ? "work.hide" : "work.watch")}
                disabled={false}
                onPress={() => store.watch(open ? undefined : v.id)}
              />
              {v.state === "live" && (
                <Button
                  label={t(language, "work.stopViewing")}
                  disabled={view.busy.includes(v.id)}
                  danger
                  onPress={() => void store.stopShare(v.id)}
                />
              )}
            </View>
            {open && (
              <ScrollView horizontal style={styles.diff}>
                <Text selectable style={styles.mono}>
                  {view.watchText}
                </Text>
              </ScrollView>
            )}
          </View>
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: theme.colors.background },
  content: { padding: theme.spacing.lg, gap: theme.spacing.md },
  sectionTitle: {
    color: theme.colors.textMuted,
    fontSize: theme.font.size.sm,
    fontWeight: theme.font.weight.bold,
    marginTop: theme.spacing.md,
  },
  row: {
    borderColor: theme.colors.border,
    borderWidth: 1,
    borderRadius: theme.radius.sm,
    padding: theme.spacing.md,
    gap: theme.spacing.sm,
  },
  banner: {
    borderColor: theme.colors.primary,
    borderWidth: 1,
    borderRadius: theme.radius.sm,
    padding: theme.spacing.md,
    gap: theme.spacing.sm,
  },
  rowTitle: { color: theme.colors.text, fontSize: theme.font.size.md, fontWeight: "600" },
  rowText: { color: theme.colors.text, fontSize: theme.font.size.md, flexShrink: 1 },
  label: { color: theme.colors.textMuted, fontSize: theme.font.size.sm },
  meta: { color: theme.colors.textMuted, fontSize: theme.font.size.sm },
  mono: { color: theme.colors.text, fontFamily: "monospace", fontSize: theme.font.size.sm },
  add: { color: theme.colors.success },
  del: { color: theme.colors.danger },
  diff: { maxHeight: 360 },
  actions: { flexDirection: "row", gap: theme.spacing.sm, flexWrap: "wrap" },
  button: {
    backgroundColor: theme.colors.primary,
    borderRadius: theme.radius.sm,
    paddingVertical: theme.spacing.sm,
    paddingHorizontal: theme.spacing.md,
  },
  buttonDanger: {
    backgroundColor: theme.colors.danger,
    borderRadius: theme.radius.sm,
    paddingVertical: theme.spacing.sm,
    paddingHorizontal: theme.spacing.md,
  },
  buttonText: { color: theme.colors.primaryText, fontWeight: theme.font.weight.bold },
  disabled: { opacity: 0.4 },
  error: { color: theme.colors.danger },
});
