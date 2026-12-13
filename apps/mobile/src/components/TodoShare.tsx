// The sharing pieces of the phone's point detail (design/collab/beta2/shared-todos.html, phone tab
// 5): the Owner and Assignee rows, the From chat link, the buttons, the Share with… sheet, the
// member picker (assign, make owner) and the thread. They only draw what task-share-model.ts
// derived; the screen owns the state and the calls.
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Sheet } from "@/components/Sheet";
import { type Language, t } from "@/lib/i18n";
import type {
  ShareControls,
  ShareDraft,
  ShareInfo,
  ShareMember,
  ShareTargets,
  ThreadLine,
} from "@/lib/task-share-model";
import { theme } from "@/lib/theme";
import { commentTime } from "@/lib/todos-view";

const userText = { writingDirection: "auto", textAlign: "auto" } as const;

function Button(props: {
  label: string;
  onPress(): void;
  tone?: "plain" | "danger" | "primary";
  disabled?: boolean;
}) {
  const tone = props.tone ?? "plain";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: props.disabled === true }}
      disabled={props.disabled}
      onPress={props.onPress}
      style={[
        styles.button,
        tone === "primary" && styles.buttonPrimary,
        props.disabled === true && styles.disabled,
      ]}
    >
      <Text
        style={[
          styles.buttonText,
          tone === "danger" && styles.danger,
          tone === "primary" && styles.primaryText,
        ]}
      >
        {props.label}
      </Text>
    </Pressable>
  );
}

const who = (login: string, self: string | undefined, language: Language): string =>
  login.toLowerCase() === self?.toLowerCase()
    ? `@${login} (${t(language, "task.you")})`
    : `@${login}`;

/** Owner and Assignee: the assignee row is a button while I own an active share. */
export function OwnerRows(props: {
  language: Language;
  share: ShareInfo;
  self: string | undefined;
  canAssign: boolean;
  onAssign(): void;
}) {
  const { language, share } = props;
  const owner = share.role === "owner" ? t(language, "task.me") : `@${share.owner}`;
  const assignee =
    share.assignee === undefined
      ? t(language, "task.nobody")
      : who(share.assignee, props.self, language);
  return (
    <View style={styles.rows}>
      <View style={styles.row}>
        <Text style={styles.rowLabel}>{t(language, "task.owner")}</Text>
        <Text style={styles.rowValue}>{owner}</Text>
      </View>
      <View style={styles.row}>
        <Text style={styles.rowLabel}>{t(language, "task.assignee")}</Text>
        {props.canAssign ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${t(language, "task.assignee")}: ${assignee}`}
            onPress={props.onAssign}
            style={styles.rowButton}
          >
            <Text style={styles.rowValueLink}>{assignee}</Text>
          </Pressable>
        ) : (
          <Text style={styles.rowValue}>{assignee}</Text>
        )}
      </View>
    </View>
  );
}

/** "From chat": opens the conversation at the message the point was made from. */
export function SourceRow(props: { language: Language; onOpen(): void }) {
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{t(props.language, "task.source")}</Text>
      <Pressable accessibilityRole="link" onPress={props.onOpen} style={styles.rowButton}>
        <Text style={styles.rowValueLink}>{t(props.language, "task.fromChat")}</Text>
      </Pressable>
    </View>
  );
}

/** Share with…, Make owner and Stop sharing (the last one asks once). */
export function ShareButtons(props: {
  language: Language;
  controls: ShareControls;
  confirmingStop: boolean;
  onShare(): void;
  onMakeOwner(): void;
  onAskStop(): void;
  onCancelStop(): void;
  onStop(): void;
}) {
  const { language, controls } = props;
  return (
    <View style={styles.buttons}>
      {controls.canShare && (
        <Button label={t(language, "task.shareWith")} onPress={props.onShare} tone="primary" />
      )}
      {controls.canMakeOwner && (
        <Button label={t(language, "task.makeOwner")} onPress={props.onMakeOwner} />
      )}
      {controls.canUnshare && !props.confirmingStop && (
        <Button label={t(language, "task.stopSharing")} onPress={props.onAskStop} tone="danger" />
      )}
      {controls.canUnshare && props.confirmingStop && (
        <View style={styles.confirm}>
          <Text style={styles.confirmText}>{t(language, "task.confirmStop")}</Text>
          <View style={styles.buttons}>
            <Button label={t(language, "task.stopSharing")} onPress={props.onStop} tone="danger" />
            <Button label={t(language, "task.cancel")} onPress={props.onCancelStop} />
          </View>
        </View>
      )}
    </View>
  );
}

/** The sheet that picks a person: Nobody (when asked) and the members, the unreachable dimmed. */
export function MemberSheet(props: {
  visible: boolean;
  language: Language;
  title: string;
  members: readonly ShareMember[];
  current?: string;
  withNobody: boolean;
  onPick(login: string | null): void;
  onClose(): void;
}) {
  const { language } = props;
  return (
    <Sheet visible={props.visible} onClose={props.onClose} title={props.title}>
      <View style={styles.list}>
        {props.withNobody && (
          <Choice
            label={t(language, "task.nobody")}
            on={props.current === undefined}
            onPress={() => props.onPick(null)}
          />
        )}
        {props.members.map((m) => (
          <Choice
            key={m.login}
            label={m.reachable ? `@${m.login}` : `@${m.login} · ${t(language, "task.cantReach")}`}
            on={m.login === props.current}
            disabled={!m.reachable && m.login !== props.current}
            onPress={() => props.onPick(m.login)}
          />
        ))}
      </View>
    </Sheet>
  );
}

function Choice(props: { label: string; on: boolean; disabled?: boolean; onPress(): void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: props.on, disabled: props.disabled === true }}
      disabled={props.disabled}
      onPress={props.onPress}
      style={[
        styles.choice,
        props.on && styles.choiceOn,
        props.disabled === true && styles.disabled,
      ]}
    >
      <Text style={styles.choiceText} numberOfLines={1}>
        {props.label}
      </Text>
    </Pressable>
  );
}

/** Share with…: the conversation, the assignee and who owns it afterwards. */
export function ShareSheet(props: {
  visible: boolean;
  language: Language;
  title: string;
  targets: ShareTargets | undefined;
  draft: ShareDraft;
  deep: boolean;
  error: string | undefined;
  locked: boolean;
  busy: boolean;
  onConv(conv: string): void;
  onAssignee(login: string): void;
  onOwner(owner: "me" | "assignee"): void;
  onShare(): void;
  onClose(): void;
}) {
  const { language, draft } = props;
  const convs = props.targets?.convs ?? [];
  const members = convs.find((c) => c.conv === draft.conv)?.members ?? [];
  return (
    <Sheet
      visible={props.visible}
      onClose={props.onClose}
      title={t(language, "task.shareWith")}
      tall
    >
      <View style={styles.shareBody}>
        <Text style={styles.shareTitle} numberOfLines={2}>
          {props.title}
        </Text>
        <Text style={styles.hint}>{t(language, "task.shareSub")}</Text>
        {props.targets !== undefined && convs.length === 0 && (
          <Text style={styles.hint}>{t(language, "task.noConversations")}</Text>
        )}
        {convs.map((c) => (
          <Choice
            key={c.conv}
            label={`${c.title} · ${
              c.members.length === 1
                ? t(language, "task.directMessage")
                : t(language, "task.group", { count: c.members.length })
            }`}
            on={c.conv === draft.conv}
            onPress={() => props.onConv(c.conv)}
          />
        ))}
        {members.length > 0 && (
          <>
            <Text style={styles.rowLabel}>{t(language, "task.assignTo")}</Text>
            <View style={styles.list}>
              <Choice
                label={t(language, "task.nobody")}
                on={draft.assignee === ""}
                onPress={() => props.onAssignee("")}
              />
              {members.map((m) => (
                <Choice
                  key={m.login}
                  label={
                    m.reachable ? `@${m.login}` : `@${m.login} · ${t(language, "task.cantReach")}`
                  }
                  on={draft.assignee === m.login}
                  disabled={!m.reachable}
                  onPress={() => props.onAssignee(m.login)}
                />
              ))}
            </View>
            <Text style={styles.rowLabel}>{t(language, "task.ownerLabel")}</Text>
            <View style={styles.buttons}>
              <Choice
                label={t(language, "task.ownerMe")}
                on={draft.owner === "me"}
                onPress={() => props.onOwner("me")}
              />
              <Choice
                label={t(language, "task.ownerAssignee")}
                on={draft.owner === "assignee"}
                disabled={draft.assignee === ""}
                onPress={() => props.onOwner("assignee")}
              />
            </View>
          </>
        )}
        {props.deep && (
          <View style={styles.confirm}>
            <Text style={styles.confirmTitle}>{t(language, "task.deepTitle")}</Text>
            <Text style={styles.hint}>{t(language, "task.deepBody")}</Text>
          </View>
        )}
        {props.error !== undefined && <Text style={styles.error}>{props.error}</Text>}
        <View style={styles.buttons}>
          <Button label={t(language, "task.cancel")} onPress={props.onClose} />
          <Button
            tone="primary"
            label={t(language, props.deep ? "task.shareAnyway" : "task.share")}
            disabled={props.busy || props.locked || draft.conv === ""}
            onPress={props.onShare}
          />
        </View>
      </View>
    </Sheet>
  );
}

/** A shared point's chat thread: a bubble per reply, a routine change as one dim line. */
export function ThreadLines(props: {
  language: Language;
  lines: readonly ThreadLine[];
  self: string | undefined;
  now: Date;
}) {
  const { language } = props;
  return (
    <View style={styles.list}>
      {props.lines.map((line) =>
        line.quiet ? (
          <View key={line.id} style={styles.quiet}>
            <View style={styles.dot} />
            <Text style={[styles.quietText, userText]}>{line.text}</Text>
          </View>
        ) : (
          <View key={line.id} style={styles.bubble}>
            <Text style={styles.meta}>
              {line.from.toLowerCase() === props.self?.toLowerCase()
                ? t(language, "task.you")
                : `@${line.from}`}{" "}
              · {commentTime(line.at, props.now, language)}
            </Text>
            <Text style={[styles.body, userText]}>{line.text}</Text>
          </View>
        ),
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  rows: { gap: 6 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 32 },
  rowLabel: { ...theme.type.sectionLabel, color: theme.colors.textMuted, minWidth: 76 },
  rowValue: { ...theme.type.body, color: theme.colors.text, flexShrink: 1, ...userText },
  rowValueLink: { ...theme.type.body, color: theme.colors.accentText, flexShrink: 1, ...userText },
  rowButton: { minHeight: 44, justifyContent: "center", flexShrink: 1 },
  buttons: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  button: {
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: 16,
    borderRadius: theme.radius.control,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surfaceAlt,
  },
  buttonPrimary: { backgroundColor: theme.colors.accent, borderColor: theme.colors.accent },
  buttonText: { ...theme.type.button, color: theme.colors.accentText },
  primaryText: { color: theme.colors.primaryText },
  danger: { color: theme.colors.danger },
  disabled: { opacity: 0.5 },
  confirm: { gap: 8 },
  confirmText: { ...theme.type.body, color: theme.colors.text },
  confirmTitle: { ...theme.type.rowTitle, color: theme.colors.text },
  list: { gap: 8 },
  choice: {
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: 14,
    borderRadius: theme.radius.md,
    borderWidth: 1,
    borderColor: theme.colors.hairline,
    backgroundColor: theme.colors.surface,
  },
  choiceOn: { borderColor: theme.colors.accent, backgroundColor: theme.colors.accentSoft },
  choiceText: { ...theme.type.body, color: theme.colors.text, ...userText },
  shareBody: { gap: 10, paddingBottom: theme.spacing.sm },
  shareTitle: { ...theme.type.rowTitle, color: theme.colors.text, ...userText },
  hint: { ...theme.type.meta, color: theme.colors.textMuted, ...userText },
  error: { ...theme.type.body, color: theme.colors.danger },
  quiet: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 2 },
  dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: theme.colors.textDim },
  quietText: { ...theme.type.meta, color: theme.colors.textMuted, flex: 1 },
  bubble: {
    gap: 4,
    padding: 12,
    borderRadius: theme.radius.md,
    backgroundColor: theme.colors.surface,
  },
  meta: { ...theme.type.meta, color: theme.colors.textMuted },
  body: { ...theme.type.body, color: theme.colors.text, lineHeight: 21 },
});
