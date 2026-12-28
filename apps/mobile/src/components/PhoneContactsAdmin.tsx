// Invites, blocking and groups on This phone: the laptop does these from its
// window, and This phone has none.
import * as Clipboard from "expo-clipboard";
import { dialogs } from "@/lib/dialog";
import { useEffect, useState } from "react";
import { Share, Text, TextInput, View } from "react-native";
import { Sheet } from "@/components/Sheet";
import { Button, Chip, Label, trackerStyles as styles } from "@/components/tracker/parts";
import { ltr } from "@/lib/bidi";
import { t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { useMachineId, useRpcClient } from "@/lib/rpc-context";
import { theme } from "@/lib/theme";
import { isThisPhone } from "@/lib/this-phone";
import { sendNow } from "@/lib/tracker-client";

type Contact = { login: string; displayLogin: string; state: string };
type Prefs = {
  previews: boolean;
  sounds: boolean;
  images: boolean;
  timeFormat: "auto" | "12h" | "24h";
};

export function PhoneContactsAdmin() {
  const language = useLanguage();
  const client = useRpcClient();
  const onPhone = isThisPhone(useMachineId());
  const [open, setOpen] = useState(false);
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [invite, setInvite] = useState<string | undefined>(undefined);
  const [members, setMembers] = useState<ReadonlySet<string>>(new Set());
  const [groupName, setGroupName] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | undefined>(undefined);

  const [prefs, setPrefs] = useState<Prefs | undefined>(undefined);

  const savePrefs = async (change: Partial<Prefs>) => {
    const reply = await sendNow(client, "chat:setPrefs", [change]);
    if (reply.ok) setPrefs(reply.value as Prefs);
    else setFailed(t(language, reply.key ?? "people.manage.failed"));
  };
  const load = async () => {
    const chat = await client.call("chat:prefs", []);
    if (chat.ok && typeof chat.value === "object" && chat.value !== null) {
      setPrefs(chat.value as Prefs);
    }
    const reply = await client.call("collab:contacts", []);
    if (reply.ok && Array.isArray(reply.value)) setContacts(reply.value as Contact[]);
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: loaded each time the sheet opens.
  useEffect(() => {
    if (open) void load();
  }, [open]);
  if (!onPhone) return null;

  const run = async (channel: string, input: unknown) => {
    setBusy(true);
    setFailed(undefined);
    const reply = await sendNow(client, channel, [input]);
    setBusy(false);
    if (!reply.ok) {
      setFailed(t(language, reply.key ?? "people.manage.failed"));
      return undefined;
    }
    await load();
    return { value: reply.value };
  };
  const confirm = (label: string, login: string, channel: string) =>
    dialogs.confirm({
      title: label,
      message: ltr(login),
      cancelText: t(language, "tracker.cancel"),
      confirmText: label,
      destructive: true,
      onConfirm: () => void run(channel, { login }),
    });
  const title = t(language, "people.manage.title");
  const accepted = contacts.filter((contact) => contact.state !== "blocked");

  return (
    <>
      <View style={{ marginHorizontal: 16, marginBottom: 8 }}>
        <Button label={title} onPress={() => setOpen(true)} />
      </View>
      <Sheet visible={open} onClose={() => setOpen(false)} title={title} tall>
        <View style={{ gap: theme.spacing.sm }}>
          {failed !== undefined && <Text style={styles.error}>{failed}</Text>}
          <Button
            tone="primary"
            label={t(language, "people.manage.invite")}
            disabled={busy}
            onPress={() =>
              void run("collab:createInvite", {}).then((done) => {
                const uri = (done?.value as { uri?: unknown } | undefined)?.uri;
                if (typeof uri === "string") setInvite(uri);
              })
            }
          />
          {invite !== undefined && (
            <>
              <Text selectable style={[styles.mono, { writingDirection: "ltr" }]}>
                {invite}
              </Text>
              <View style={styles.row}>
                <Button
                  grow
                  label={t(language, "people.manage.copy")}
                  onPress={() => void Clipboard.setStringAsync(invite)}
                />
                <Button
                  grow
                  label={t(language, "people.manage.share")}
                  onPress={() => void Share.share({ message: invite })}
                />
              </View>
            </>
          )}
          {prefs !== undefined && (
            <>
              <Label text={t(language, "chat.prefs.title")} />
              <View style={styles.wrap}>
                {(["previews", "sounds", "images"] as const).map((key) => (
                  <Chip
                    key={key}
                    label={t(language, `chat.prefs.${key}`)}
                    on={prefs[key]}
                    onPress={() => void savePrefs({ [key]: !prefs[key] })}
                  />
                ))}
              </View>
              <View style={styles.wrap}>
                {(["auto", "12h", "24h"] as const).map((format) => (
                  <Chip
                    key={format}
                    label={format === "auto" ? t(language, "chat.prefs.auto") : format}
                    on={prefs.timeFormat === format}
                    onPress={() => void savePrefs({ timeFormat: format })}
                  />
                ))}
              </View>
            </>
          )}
          <Label text={t(language, "people.manage.contacts")} />
          {contacts.map((contact) => (
            <View key={contact.login} style={styles.row}>
              <Text style={[styles.body, styles.fill]} numberOfLines={1}>
                {ltr(contact.displayLogin)}
              </Text>
              {contact.state === "blocked" ? (
                <Button
                  label={t(language, "people.manage.unblock")}
                  disabled={busy}
                  onPress={() => void run("collab:unblock", { login: contact.login })}
                />
              ) : (
                <>
                  <Button
                    label={t(language, "people.manage.remove")}
                    disabled={busy}
                    onPress={() =>
                      confirm(
                        t(language, "people.manage.remove"),
                        contact.login,
                        "collab:removeContact",
                      )
                    }
                  />
                  <Button
                    tone="danger"
                    label={t(language, "people.manage.block")}
                    disabled={busy}
                    onPress={() =>
                      confirm(t(language, "people.manage.block"), contact.login, "collab:block")
                    }
                  />
                </>
              )}
            </View>
          ))}
          {accepted.length > 1 && (
            <>
              <Label text={t(language, "people.manage.group")} />
              <View style={styles.wrap}>
                {accepted.map((contact) => (
                  <Chip
                    key={contact.login}
                    label={ltr(contact.displayLogin)}
                    on={members.has(contact.login)}
                    onPress={() =>
                      setMembers((current) => {
                        const next = new Set(current);
                        if (!next.delete(contact.login)) next.add(contact.login);
                        return next;
                      })
                    }
                  />
                ))}
              </View>
              <TextInput
                value={groupName}
                onChangeText={setGroupName}
                placeholder={t(language, "people.manage.groupName")}
                accessibilityLabel={t(language, "people.manage.groupName")}
                placeholderTextColor={theme.colors.textDim}
                style={styles.input}
              />
              <Button
                label={t(language, "people.manage.createGroup")}
                disabled={busy || members.size < 2}
                onPress={() =>
                  void run("chat:createGroup", {
                    members: [...members],
                    ...(groupName.trim() === "" ? {} : { title: groupName.trim() }),
                  }).then((done) => {
                    if (done === undefined) return;
                    setMembers(new Set());
                    setGroupName("");
                    setOpen(false);
                  })
                }
              />
            </>
          )}
        </View>
      </Sheet>
    </>
  );
}
