// What only a window could do with todos, offered on This phone, where there is
// no window: manage lists, delete a point, edit or delete a comment.
import { parseSessionList, type SessionRowView } from "@/lib/sessions-store";
import { dialogs } from "@/lib/dialog";
import { useEffect, useState } from "react";
import { Text, TextInput, View } from "react-native";
import { Sheet } from "@/components/Sheet";
import { Button, Label, trackerStyles as styles } from "@/components/tracker/parts";
import { ltr } from "@/lib/bidi";
import { t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { useMachineId, useRpcClient } from "@/lib/rpc-context";
import { theme } from "@/lib/theme";
import { isThisPhone } from "@/lib/this-phone";
import { sendNow } from "@/lib/tracker-client";

type Item = { id: string; text: string };

export function PhoneTodoAdmin(props: {
  lists?: readonly { id: string; name: string }[];
  pointId?: string;
  comments?: readonly { id: string; text: string }[];
  linked?: readonly { sessionId: string }[];
  onChanged(): void;
  /** The point is gone; leave its screen. */
  onDeleted?(): void;
}) {
  const language = useLanguage();
  const client = useRpcClient();
  const onPhone = isThisPhone(useMachineId());
  const [open, setOpen] = useState(false);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | undefined>(undefined);
  const [sessions, setSessions] = useState<SessionRowView[]>([]);
  useEffect(() => {
    if (!open || props.pointId === undefined) return;
    void client.call("sessions:list", []).then((reply) => {
      if (reply.ok) setSessions(parseSessionList(reply.value).slice(0, 8));
    });
  }, [open, props.pointId, client]);
  if (!onPhone) return null;

  const run = async (channel: string, args: unknown[]) => {
    setBusy(true);
    setFailed(undefined);
    const reply = await sendNow(client, channel, args);
    setBusy(false);
    if (!reply.ok) {
      setFailed(t(language, reply.key ?? "todos.updateFailed"));
      return false;
    }
    props.onChanged();
    return true;
  };
  const confirm = (question: string, action: () => void) =>
    dialogs.confirm({
      title: t(language, "todos.manage.delete"),
      message: question,
      cancelText: t(language, "tracker.cancel"),
      confirmText: t(language, "todos.manage.delete"),
      destructive: true,
      onConfirm: action,
    });

  const rows = (
    items: readonly Item[],
    edit: string,
    remove: string,
    ask = (text: string) => text,
  ) =>
    items.map((item) => (
      <View key={item.id} style={{ gap: theme.spacing.xs }}>
        <TextInput
          value={edits[item.id] ?? item.text}
          onChangeText={(text) => setEdits((current) => ({ ...current, [item.id]: text }))}
          accessibilityLabel={item.text}
          style={styles.input}
        />
        <View style={styles.row}>
          <Button
            grow
            label={t(language, "todos.manage.save")}
            disabled={busy || (edits[item.id] ?? item.text).trim() === item.text}
            onPress={() => void run(edit, [item.id, (edits[item.id] ?? item.text).trim()])}
          />
          <Button
            grow
            tone="danger"
            label={t(language, "todos.manage.delete")}
            accessibilityLabel={`${t(language, "todos.manage.delete")} ${item.text}`}
            disabled={busy}
            onPress={() => confirm(ask(item.text), () => void run(remove, [item.id]))}
          />
        </View>
      </View>
    ));

  const title = t(language, props.lists ? "todos.manage.lists" : "todos.manage.point");
  return (
    <>
      <Button label={title} onPress={() => setOpen(true)} />
      <Sheet visible={open} onClose={() => setOpen(false)} title={title} tall>
        <View style={{ gap: theme.spacing.sm }}>
          {failed !== undefined && <Text style={styles.error}>{failed}</Text>}
          {props.lists !== undefined && (
            <>
              <TextInput
                value={name}
                onChangeText={setName}
                placeholder={t(language, "todos.manage.newList")}
                accessibilityLabel={t(language, "todos.manage.newList")}
                placeholderTextColor={theme.colors.textDim}
                style={styles.input}
              />
              <Button
                tone="primary"
                label={t(language, "todos.manage.add")}
                disabled={busy || name.trim() === ""}
                onPress={() =>
                  void run("todos:createList", [name.trim()]).then((ok) => {
                    if (ok) setName("");
                  })
                }
              />
              {rows(
                props.lists.map((list) => ({ id: list.id, text: list.name })),
                "todos:renameList",
                "todos:deleteList",
                (name) => t(language, "todos.manage.deleteListAsk", { name: ltr(name) }),
              )}
            </>
          )}
          {props.comments !== undefined && props.comments.length > 0 && (
            <>
              <Label text={t(language, "todos.manage.comments")} />
              {rows(props.comments, "todos:editComment", "todos:deleteComment")}
            </>
          )}
          {props.pointId !== undefined && sessions.length > 0 && (
            <>
              <Label text={t(language, "todos.manage.sessions")} />
              {sessions.map((session) => {
                const linked = props.linked?.some((one) => one.sessionId === session.id);
                const label = t(language, linked ? "todos.manage.unlink" : "todos.manage.link");
                return (
                  <View key={session.id} style={styles.row}>
                    <Text style={[styles.body, styles.fill]} numberOfLines={1}>
                      {session.summary === "" ? session.label : session.summary}
                    </Text>
                    <Button
                      label={label}
                      accessibilityLabel={`${label} ${session.label}`}
                      disabled={busy}
                      onPress={() =>
                        void (linked
                          ? run("todos:unlink", [props.pointId, session.id])
                          : run("todos:link", [
                              {
                                pointId: props.pointId,
                                sessionId: session.id,
                                agentId: session.agentId,
                              },
                            ]))
                      }
                    />
                  </View>
                );
              })}
            </>
          )}
          {props.pointId !== undefined && (
            <Button
              tone="danger"
              label={t(language, "todos.manage.deletePoint")}
              disabled={busy}
              onPress={() =>
                confirm(t(language, "todos.manage.deletePoint"), () => {
                  void run("todos:deletePoint", [props.pointId]).then((ok) => {
                    if (ok) {
                      setOpen(false);
                      props.onDeleted?.();
                    }
                  });
                })
              }
            />
          )}
        </View>
      </Sheet>
    </>
  );
}
