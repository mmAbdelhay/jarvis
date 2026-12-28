// One conversation, or one thread of it (design/collab/beta2/phone-chat.html): header, pinned bar,
// the feed with grouped bubbles, day separators, receipts and the typing line, and the composer.
// All the actions (react, reply, pin, edit, delete, copy, ask my agent, search, send later, GIFs,
// attachments, voice notes) are wired here; the logic they need lives in src/lib (chat-model,
// chat-store, chat-upload) and is unit tested.
import * as Clipboard from "expo-clipboard";
import { useRouter } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  AccessibilityInfo,
  ActivityIndicator,
  FlatList,
  Keyboard,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Platform,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  type TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AttachmentCard } from "@/components/chat/AttachmentCard";
import { ChatHeader } from "@/components/chat/ChatHeader";
import { Composer } from "@/components/chat/Composer";
import { EmojiSheet } from "@/components/chat/EmojiSheet";
import { type MenuRow, MenuPopover } from "@/components/chat/MenuSheet";
import type { Anchor } from "@/components/chat/ChatHeader";
import { MessageBubble } from "@/components/chat/MessageBubble";
import { PrHeader } from "@/components/chat/PrBadges";
import { MessageSheet } from "@/components/chat/MessageSheet";
import { PinnedBar, PinnedSheet } from "@/components/chat/PinnedBar";
import { ProfileSheet } from "@/components/chat/ProfileSheet";
import { SearchPanel } from "@/components/chat/SearchPanel";
import { Icon } from "@/components/Icon";
import { agentAsk, agentMentions, askMyAgentText } from "@/lib/chat-agent";
import { chatLocal } from "@/lib/chat-local-file";
import { offersFixed, pendingPushFor, type PushResult } from "@/lib/pr-model";
import { useInbox } from "@/lib/use-inbox";
import { useTimeFormat } from "@/lib/use-time-format";
import { caughtUpAfterSend, FAR_FROM_BOTTOM, jumpPill, newSince } from "@/lib/jump-pill";
import { gifLine } from "@/lib/chat-markup";
import { createMediaCache, nativeMediaFiles } from "@/lib/chat-media";
import {
  attachmentView,
  headerStatus,
  isEditable,
  linkAttachments,
  messageActions,
  type MessageAction,
  oneLine,
  pinnedMessages,
  quoteOf,
  scheduleLabel,
  threadOf,
  typingLine,
} from "@/lib/chat-model";
import { clipboardImagePicker, sendPastedImage } from "@/lib/chat-paste";
import { CHAT_PICKERS } from "@/lib/chat-pickers";
import { createChatUploader, type UploadKind, type UploadState } from "@/lib/chat-upload";
import {
  conversationName,
  type ChatMessage,
  type ContactStatusInfo,
  type GifPick,
} from "@/lib/chat-store";
import { type ChatRow, chatRows, directPeer } from "@/lib/chat-view";
import { isOnline } from "@/lib/collab-ui";
import { selection } from "@/lib/haptics";
import { useMachineId } from "@/lib/rpc-context";
import { isThisPhone } from "@/lib/this-phone";
import { failureText } from "@/lib/task-share-model";
import { createAppTodosStore } from "@/lib/todos-shared";
import { dialogs } from "@/lib/dialog";
import type { PickedFile } from "@/lib/document-picker";
import { t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { keyboardAvoidingBehavior, keyboardBottomPadding } from "@/lib/keyboard-offset";
import { nativeRecordingFiles } from "@/lib/native-recording-files";
import { theme } from "@/lib/theme";
import { oooBanner } from "@/lib/status-model";
import { useContactStatus } from "@/lib/use-status";
import { useKeyboardHeight } from "@/lib/use-keyboard-height";
import { useReduceMotion } from "@/lib/use-reduce-motion";
import { plainText } from "@/lib/chat-markup";
import { KeyboardAvoidingView } from "react-native";
import type { useChatStores } from "./use-chat-stores";

type Stores = ReturnType<typeof useChatStores>;

export function Conversation(
  props: Stores & { thread?: string; fromRoute: boolean; wide: boolean; at?: string },
) {
  const { store, collab, work, view, collabView, workView, client } = props;
  const language = useLanguage();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const reduce = useReduceMotion();
  const keyboardHeight = useKeyboardHeight();
  const inThread = props.thread !== undefined;

  const [draft, setDraft] = useState("");
  const [editing, setEditing] = useState<string | undefined>();
  const [note, setNote] = useState<string | undefined>();
  const [picking, setPicking] = useState<
    { login: string; grants: { key: string; name: string }[] } | undefined
  >();
  const [actionFor, setActionFor] = useState<ChatMessage | undefined>();
  const [reactFor, setReactFor] = useState<ChatMessage | undefined>();
  const [menu, setMenu] = useState(false);
  const [anchor, setAnchor] = useState<Anchor | undefined>();
  const [pinnedOpen, setPinnedOpen] = useState(false);
  const [searching, setSearching] = useState(false);
  const [profile, setProfile] = useState(false);
  const [highlight, setHighlight] = useState<string | undefined>();
  const [refreshing, setRefreshing] = useState(false);
  const [offlineNote, setOfflineNote] = useState(false);
  const [local, setLocal] = useState(chatLocal.get());
  const [upload, setUpload] = useState<UploadState>({ phase: "idle" });
  const input = useRef<TextInput>(null);
  const scroll = useRef<FlatList<ChatRow>>(null);
  const [away, setAway] = useState(false);
  const [gap, setGap] = useState({ offset: 0, viewport: 0 });
  const seenAtLeave = useRef<ReadonlySet<string>>(new Set());
  const [toast, setToast] = useState<string | undefined>();
  const [toastOpen, setToastOpen] = useState<(() => void) | undefined>();
  const machineId = useMachineId();
  const onPhone = isThisPhone(machineId);
  const todos = useMemo(() => createAppTodosStore(client, machineId), [client, machineId]);

  useEffect(() => {
    const off = chatLocal.subscribe(setLocal);
    void chatLocal.load();
    return off;
  }, []);

  const open = view.open;
  const conv = open !== undefined && "conv" in open ? open.conv : undefined;
  const summary = conv === undefined ? undefined : view.conversations.find((c) => c.id === conv);
  const memberCount = summary?.members.length ?? 2;
  const peer = directPeer(open, summary, view.self);
  const members = summary?.members ?? (peer !== undefined ? [peer] : []);
  const online = peer === undefined ? undefined : isOnline(collabView.presence, peer);
  const peerContact =
    peer === undefined
      ? undefined
      : collabView.contacts.find((c) => c.login.toLowerCase() === peer.toLowerCase());
  const liveStatus = useContactStatus(peer);
  const peerStatus: ContactStatusInfo | undefined =
    liveStatus === undefined
      ? peer === undefined
        ? undefined
        : view.statuses[peer.toLowerCase()]
      : {
          status: liveStatus.status,
          ...(liveStatus.message?.text ? { text: liveStatus.message.text } : {}),
          ...(liveStatus.message?.emoji ? { emoji: liveStatus.message.emoji } : {}),
          ...(liveStatus.until === undefined ? {} : { until: liveStatus.until }),
        };
  const banner = oooBanner(liveStatus, Date.now());
  const title =
    peerContact?.name !== undefined && peerContact.name !== ""
      ? peerContact.name
      : summary !== undefined
        ? conversationName(summary, view.self)
        : open !== undefined && "to" in open
          ? `@${open.to}`
          : t(language, "chat.title");
  const muted = conv !== undefined && local.muted.includes(conv);
  const canCall = peer !== undefined && peerContact?.state === "active";

  // ---- the media cache and the uploader live as long as the store ----
  const cache = useMemo(
    () => createMediaCache({ fetch: (x) => store.media(x), files: nativeMediaFiles }),
    [store],
  );
  useEffect(() => () => cache.clear(), [cache]);
  const uploader = useMemo(
    () =>
      createChatUploader({
        client,
        files: nativeRecordingFiles,
        pickers: CHAT_PICKERS,
        offer: (id, voice) => store.offerUpload(id, voice, props.thread),
      }),
    [client, store, props.thread],
  );
  useEffect(() => {
    const off = uploader.subscribe(setUpload);
    return () => {
      off();
      uploader.dispose();
    };
  }, [uploader]);

  // ---- the feed ----
  const now = Date.now();
  const timeFormat = useTimeFormat();
  // biome-ignore lint/correctness/useExhaustiveDependencies: timeFormat re-draws the row times
  const rows = useMemo(
    () =>
      chatRows(
        view.messages,
        memberCount,
        Date.now(),
        language,
        props.thread === undefined ? {} : { thread: props.thread },
      ),
    [view.messages, memberCount, language, props.thread, timeFormat],
  );
  const attachments = useMemo(
    () => linkAttachments(view.messages, view.transfers),
    [view.messages, view.transfers],
  );
  const pinned = useMemo(() => pinnedMessages(view.messages), [view.messages]);
  const thread = props.thread === undefined ? undefined : threadOf(view.messages, props.thread);

  // The list is inverted: offset 0 is the newest message, so it opens there, and a new message
  // stays in view while I am near it (maintainVisibleContentPosition keeps my place when I am not).
  const listRows = useMemo(() => [...rows].reverse(), [rows]);
  const nearEnd = useRef(true);
  useEffect(() => {
    const sub = Keyboard.addListener(
      Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow",
      () => {
        if (nearEnd.current) scroll.current?.scrollToOffset({ offset: 0, animated: false });
      },
    );
    return () => sub.remove();
  }, []);
  const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const near = e.nativeEvent.contentOffset.y < 120;
    // Far from the bottom is re-judged only when it flips, to keep scrolling cheap.
    const far =
      e.nativeEvent.contentOffset.y >
      Math.max(e.nativeEvent.layoutMeasurement.height, FAR_FROM_BOTTOM);
    if (far !== gap.offset > Math.max(gap.viewport, FAR_FROM_BOTTOM)) {
      setGap({
        offset: e.nativeEvent.contentOffset.y,
        viewport: e.nativeEvent.layoutMeasurement.height,
      });
    }
    if (near !== nearEnd.current) {
      nearEnd.current = near;
      if (!near) seenAtLeave.current = new Set(view.messages.map((m) => m.id));
      setAway(!near);
    }
  };
  useEffect(() => {
    if (props.thread !== undefined) void store.loadThreads();
  }, [store, props.thread]);
  // Opening a thread reads it (and only it): its unread dot and count clear here.
  // A group thread I am not in is not in the list but its root still says it has unread replies.
  const threadUnreadHere =
    conv === undefined || props.thread === undefined
      ? 0
      : Math.max(
          view.threads.find((x) => x.conv === conv && x.root === props.thread)?.unread ?? 0,
          view.messages.find((x) => x.id === props.thread)?.threadUnread ?? 0,
        );
  useEffect(() => {
    if (conv !== undefined && props.thread !== undefined && threadUnreadHere > 0) {
      void store.markThreadRead(conv, props.thread);
    }
  }, [store, conv, props.thread, threadUnreadHere]);
  // A PR turn found by polling has no unread message: opening its thread still reads its
  // Activity lines (once per open).
  const {
    readActivityThread: readLines,
    activityTick,
    pushes,
    pushResults,
    pushHeads,
    decidePush,
    phase: inboxPhase,
  } = useInbox();
  useEffect(() => {
    // Again whenever the log changed (a PR turn found by polling while the thread is open).
    void activityTick;
    if (conv !== undefined && props.thread !== undefined) void readLines(conv, props.thread);
  }, [readLines, conv, props.thread, activityTick]);
  const unseen = newSince(view.messages, seenAtLeave.current, props.thread);
  const pill = jumpPill({ offset: gap.offset, viewport: gap.viewport, unseen, nearEnd: !away });
  const onScrollFail = (info: { index: number; averageItemLength: number }) => {
    scroll.current?.scrollToOffset({
      offset: info.averageItemLength * info.index,
      animated: false,
    });
    setTimeout(
      () =>
        scroll.current?.scrollToIndex({ index: info.index, viewPosition: 0.5, animated: false }),
      120,
    );
  };

  const jumpTo = (id: string) => {
    setSearching(false);
    setHighlight(id);
    setTimeout(() => setHighlight((h) => (h === id ? undefined : h)), 2600);
    const index = listRows.findIndex((r) => r.kind === "message" && r.key === id);
    if (index < 0) return;
    // The feed is laid out again when the search panel closes.
    setTimeout(
      () => scroll.current?.scrollToIndex({ index, viewPosition: 0.5, animated: !reduce }),
      80,
    );
  };

  // Opened from a todo's "From chat" link: scroll to that message once it is loaded.
  const jumpedAt = useRef<string | undefined>(undefined);
  const latestJump = useRef(jumpTo);
  latestJump.current = jumpTo;
  useEffect(() => {
    const at = props.at;
    if (at === undefined || jumpedAt.current === at || props.thread !== undefined) return;
    if (!view.messages.some((m) => m.id === at)) return;
    jumpedAt.current = at;
    // After the list has laid its rows out.
    const timer = setTimeout(() => latestJump.current(at), 300);
    return () => clearTimeout(timer);
  }, [props.at, props.thread, view.messages]);

  // A toast with an Open link (a message just became a todo).
  const sayWithOpen = (text: string, open: () => void) => {
    setToast(text);
    setToastOpen(() => open);
    AccessibilityInfo.announceForAccessibility(text);
    setTimeout(() => {
      setToast((x) => (x === text ? undefined : x));
      setToastOpen(undefined);
    }, 4500);
  };

  const say = (text: string, clipboard = false) => {
    // Android 13+ shows its own "Copied" toast: no second pill for the clipboard.
    if (!(clipboard && Platform.OS === "android" && Number(Platform.Version) >= 33)) setToast(text);
    AccessibilityInfo.announceForAccessibility(text);
    setTimeout(() => setToast((x) => (x === text ? undefined : x)), 2000);
  };

  // ---- sending ----
  // My own message always takes me to the bottom (the conversation and the thread screen alike),
  // and never counts toward the "new messages" pill.
  const toBottomAfterSend = () => {
    nearEnd.current = true;
    const caught = caughtUpAfterSend(view.messages);
    seenAtLeave.current = caught.seen;
    setAway(caught.away);
    const go = () => scroll.current?.scrollToOffset({ offset: 0, animated: false });
    go();
    // Again once my message is in the list (it lands after the send resolves).
    setTimeout(go, 150);
  };
  const sendText = async (text: string): Promise<boolean> => {
    const ok = await store.send(
      text,
      props.thread === undefined ? undefined : { thread: props.thread },
    );
    if (ok) toBottomAfterSend();
    return ok;
  };

  const sendDraft = (project?: string) => {
    const text = draft;
    setNote(undefined);
    if (editing !== undefined) {
      void store.edit(editing, text).then((ok) => {
        if (ok) {
          setEditing(undefined);
          setDraft("");
        }
      });
      return;
    }
    const agents = inThread ? [] : agentMentions(text, members, view.self);
    if (agents.length > 1) {
      setNote(t(language, "chat.agentOne"));
      return;
    }
    const login = agents[0];
    if (login === undefined) {
      void sendText(text).then((ok) => {
        if (ok) setDraft("");
      });
      return;
    }
    let key = project;
    if (key === undefined) {
      const ask = agentAsk(workView.grants, login, isOnline(collabView.presence, login) === true);
      if (ask.kind !== "ready") {
        setNote(
          t(
            language,
            ask.kind === "older"
              ? "chat.agentOlder"
              : ask.kind === "offline"
                ? "chat.agentOffline"
                : "chat.agentNoAccess",
            { login },
          ),
        );
        return;
      }
      if (ask.grants.length > 1) {
        setPicking({ login, grants: ask.grants });
        return;
      }
      key = ask.grants[0]?.key;
    }
    if (key === undefined) return;
    setPicking(undefined);
    void store.sendToAgent(text, login, key).then((r) => {
      if (r.ok) {
        setDraft("");
        work.refresh();
      } else if (r.reason === "empty") setNote(t(language, "chat.agentEmpty"));
    });
  };

  const sendGif = (g: GifPick) => {
    void sendText(gifLine({ url: g.url, width: g.width, height: g.height }));
  };
  const schedule = (input: { sendAt?: number; whenOnline?: boolean }) => {
    if (draft.trim() === "") {
      setNote(t(language, "chat.later.empty"));
      return;
    }
    void store
      .schedule({
        text: draft,
        ...input,
        ...(props.thread === undefined ? {} : { thread: props.thread }),
      })
      .then((ok) => {
        if (!ok) return;
        setDraft("");
        setNote(
          input.whenOnline === true
            ? t(language, "chat.later.doneOnline", { name: title })
            : t(language, "chat.later.done", {
                when: scheduleLabel(input.sendAt ?? Date.now(), Date.now(), language),
              }),
        );
      });
  };
  useEffect(() => {
    if (conv !== undefined) void store.loadScheduled();
  }, [conv, store]);

  const attach = (kind: UploadKind) => void uploader.start(kind);
  // The clipboard's image waits as a chip in the composer; Send uploads it, then sends the text.
  const [pasted, setPasted] = useState<PickedFile | undefined>(undefined);
  const pasteImage = () => {
    void clipboardImagePicker.pick().then(
      (file) =>
        file === undefined ? setNote(t(language, "chat.plus.pasteNone")) : setPasted(file),
      () => setNote(t(language, "chat.plus.pasteNone")),
    );
  };
  const sendAll = () => {
    const file = pasted;
    if (file === undefined || editing !== undefined) return sendDraft();
    // The image stays as a chip until its upload really starts.
    void sendPastedImage(uploader, file).then((result) => {
      if (result === "busy") {
        setNote(t(language, "chat.plus.pasteBusy"));
        return;
      }
      setPasted(undefined);
      if (result === "ok") toBottomAfterSend();
      // The text follows only when the picture went; a failed one shows its Retry.
      if (result === "ok" && draft.trim() !== "") sendDraft();
    });
  };
  const sendVoice = (file: PickedFile) => void uploader.start("voice", file);
  const request = () => {
    if (peer !== undefined) {
      setDraft((d) => `${d}${d !== "" && !d.endsWith(" ") ? " " : ""}@${peer}-agent `);
      setNote(t(language, "chat.request.hint"));
    } else setDraft((d) => `${d}@`);
    setTimeout(() => input.current?.focus(), 80);
  };

  // ---- message actions ----
  const toggleReaction = (id: string, emoji: string) => {
    selection();
    const m = view.messages.find((x) => x.id === id);
    const mine = m?.reactions.find((r) => r.emoji === emoji)?.mine === true;
    void store.react(id, emoji, !mine);
  };
  const doAction = (m: ChatMessage, a: Exclude<MessageAction, "react">) => {
    switch (a) {
      case "thread":
        if (conv !== undefined) router.push({ pathname: "/thread", params: { conv, root: m.id } });
        return;
      case "askAgent":
        void client
          .call("input:send", [askMyAgentText(m.from, plainText(m.text)), language], {
            whenNotOpen: "reject",
          })
          .then((r) => {
            if (r.ok) router.push("/voice");
            else setNote(t(language, "chat.err.action"));
          });
        return;
      case "trackPr":
        void store.prTrack(m.id, true);
        return;
      case "addTodo":
        if (conv === undefined) return;
        void todos.fromMessage(conv, m.id).then((r) => {
          if (!r.ok) {
            setNote(failureText(r, language));
            return;
          }
          sayWithOpen(t(language, "task.addedToTodos"), () =>
            router.push({ pathname: "/todos/[id]", params: { id: r.point.id } }),
          );
        });
        return;
      case "markUnread":
        if (conv !== undefined) void client.call("chat:markUnread", [{ conv, id: m.id }]);
        return;
      case "pin":
      case "unpin":
        void store.pin(m.id, a === "pin");
        return;
      case "copy":
        void Clipboard.setStringAsync(plainText(m.text))
          .then(() => say(t(language, "chat.copied"), true))
          .catch(() => setNote(t(language, "chat.err.action")));
        return;
      case "edit":
        setEditing(m.id);
        setDraft(m.text);
        setTimeout(() => input.current?.focus(), 80);
        return;
      case "delete":
        dialogs.confirm({
          title: t(language, "chat.delete.confirm"),
          cancelText: t(language, "chat.cancel"),
          confirmText: t(language, "chat.sheet.delete"),
          destructive: true,
          onConfirm: () => void store.remove(m.id),
        });
    }
  };
  const quoteReply = (m: ChatMessage) => {
    if (m.deleted) return;
    setDraft((d) => `${quoteOf(m)}${d}`);
    setTimeout(() => input.current?.focus(), 80);
  };

  const call = (kind: "audio" | "video") => {
    if (peer === undefined) return;
    if (!canCall) {
      setNote(t(language, "chat.callNeedsAccept", { name: title }));
      return;
    }
    if (online !== true) {
      void store.offlineCall(peer, kind).then((ok) => setOfflineNote(ok));
      return;
    }
    router.push({ pathname: "/call", params: { to: peer, kind } });
  };

  const goBack = () => {
    if (inThread) router.back();
    else if (open !== undefined && !props.fromRoute) {
      store.back();
      setDraft("");
    } else if (router.canGoBack()) router.back();
    else store.back();
  };

  // Typing in a thread shows in that thread's screen only; the main chat shows main typing only.
  const typers = props.thread === undefined ? view.typing : (view.threadTyping[props.thread] ?? []);
  const status = headerStatus({
    language,
    typing: typers,
    group: peer === undefined,
    memberCount,
    online,
    status: peerStatus,
  });

  const menuRows: MenuRow[] = [
    ...(peer !== undefined
      ? [
          {
            key: "request",
            label: t(language, "chat.menu.requestGeneric"),
            icon: "robot" as const,
            onPress: request,
          },
        ]
      : []),
    {
      key: "pinned",
      label: t(language, "chat.menu.pinned"),
      icon: "pin",
      onPress: () => setPinnedOpen(true),
    },
    {
      key: "search",
      label: t(language, "chat.menu.search"),
      icon: "search",
      onPress: () => setSearching(true),
    },
    ...(peer !== undefined
      ? [
          {
            key: "profile",
            label: t(language, "chat.menu.profile"),
            icon: "user" as const,
            onPress: () => setProfile(true),
          },
        ]
      : []),
    {
      key: "mute",
      label: t(language, muted ? "chat.menu.unmute" : "chat.menu.mute"),
      icon: "bellOff",
      onPress: () => conv !== undefined && chatLocal.toggleMuted(conv),
    },
  ];

  const askedBy = (id: string) => view.messages.find((x) => x.id === id);
  const reactEmoji = (m: ChatMessage) => m.reactions.filter((r) => r.mine).map((r) => r.emoji);
  const typing = typingLine(typers, language);
  // The header's line is the one live region; iOS ignores live regions, so say it once at the start.
  const typingNow = typers.length > 0;
  useEffect(() => {
    if (typingNow && Platform.OS === "ios")
      AccessibilityInfo.announceForAccessibility(typing ?? "");
  }, [typingNow, typing]);

  const refresh = () => {
    setRefreshing(true);
    store.refresh();
    collab.refresh();
    // Until the store answers (its state changes), or at most 4 s.
    setTimeout(() => setRefreshing(false), 4000);
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new view means the store answered.
  useEffect(() => setRefreshing(false), [view]);

  const renderRow = (row: ChatRow) => {
    if (row.kind === "day") {
      return (
        <Text key={row.key} style={styles.day}>
          {row.label}
        </Text>
      );
    }
    if (row.kind === "receipt") {
      return (
        <Text key={row.key} style={styles.receipt}>
          {row.text}
        </Text>
      );
    }
    const m = row.message;
    const sentReq = m.mine ? workView.sent.find((x) => x.chat?.msg === m.id) : undefined;
    const answered =
      sentReq !== undefined && view.messages.some((x) => parseReplyOf(x.text) === m.id);
    const link = attachments.get(m.id);
    return (
      <View key={row.key}>
        <MessageBubble
          message={m}
          language={language}
          {...(view.self === undefined ? {} : { self: view.self })}
          showSender={peer === undefined}
          first={row.first}
          // The receipt line under my newest message already carries the time.
          last={row.last && !rows.some((r) => r.kind === "receipt" && r.key === `r:${m.id}`)}
          highlighted={highlight === m.id}
          {...(m.att === undefined || m.deleted ? {} : { attachment: attachmentView(m, link) })}
          cache={cache}
          busy={link !== undefined && view.busy.includes(link.xfer)}
          {...(parseReplyOf(m.text) === undefined
            ? {}
            : { asked: askedBy(parseReplyOf(m.text) as string) })}
          {...(sentReq === undefined ? {} : { request: { sent: sentReq, answered } })}
          inThread={inThread}
          onOpenThread={(id) =>
            conv !== undefined && router.push({ pathname: "/thread", params: { conv, root: id } })
          }
          onToggleReaction={toggleReaction}
          onLongPress={setActionFor}
          onReply={quoteReply}
          onAccept={(x) => void store.accept(x)}
          onDecline={(x) => void store.decline(x)}
          onTrackPr={(root, on) => void store.prTrack(root, on)}
          onOpenTask={(id) => router.push({ pathname: "/todos/[id]", params: { id } })}
          {...(m.roomMarker === undefined ? {} : { room: roomProps(m) })}
        />
      </View>
    );
  };

  /** A fix-room line's decisions. Push / Not yet show only while the line's own request is the
   *  one waiting (the Inbox's live list says so once it has read; the thread's own PR view
   *  until then); "Fixed · re-review" is on a `done` line while the PR is open. */
  const roomProps = (m: ChatMessage) => {
    const marker = m.roomMarker as NonNullable<ChatMessage["roomMarker"]>;
    const pr = thread?.root?.pr;
    const pending =
      inboxPhase === "ready"
        ? pushes.find((p) => p.id === marker.pushId)
        : pendingPushFor(marker.pushId, pr?.fixRoom);
    const root = thread?.root;
    return {
      ...(pending === undefined ? {} : { pending }),
      ...(marker.pushId === undefined || pushResults[marker.pushId] === undefined
        ? {}
        : { result: pushResults[marker.pushId] as PushResult }),
      ...(marker.pushId === undefined || pushHeads[marker.pushId] === undefined
        ? {}
        : { head: pushHeads[marker.pushId] as string }),
      onDecide: (id: string, push: boolean) => void decidePush(id, push),
      ...(offersFixed(marker, pr) && root !== undefined
        ? { onFixed: () => void store.prSetState(root.id, "fixed") }
        : {}),
    };
  };

  const body = (
    <KeyboardAvoidingView
      behavior={keyboardAvoidingBehavior(Platform.OS)}
      style={[
        styles.container,
        props.wide ? undefined : { paddingTop: insets.top },
        { paddingBottom: keyboardBottomPadding(Platform.OS, keyboardHeight, insets.bottom) },
      ]}
    >
      {inThread ? (
        <View style={styles.threadHeader}>
          <Pressable
            style={styles.threadBack}
            accessibilityRole="button"
            accessibilityLabel={t(language, "chat.back")}
            onPress={goBack}
          >
            <Icon name="back" size={22} color={theme.colors.text} />
          </Pressable>
          <View style={styles.threadTitleBox}>
            <Text style={styles.threadTitle} numberOfLines={1} accessibilityRole="header">
              {t(language, "chat.thread.title")}
            </Text>
            <Text style={styles.threadSub} numberOfLines={1}>
              {title}
            </Text>
          </View>
        </View>
      ) : (
        <ChatHeader
          language={language}
          title={title}
          status={status}
          {...(peer === undefined ? {} : { peer })}
          {...(peerContact?.name === undefined ? {} : { peerName: peerContact.name })}
          {...(online === undefined ? {} : { online })}
          canCall={canCall}
          muted={muted}
          onBack={goBack}
          onProfile={() => peer !== undefined && setProfile(true)}
          onCall={call}
          onMore={(a) => {
            setAnchor(a);
            setMenu(true);
          }}
        />
      )}

      {searching && !inThread ? (
        <SearchPanel
          language={language}
          messages={view.messages}
          onJump={jumpTo}
          onClose={() => setSearching(false)}
        />
      ) : (
        <>
          {inThread &&
            thread?.root?.pr !== undefined &&
            (thread.root.pr.mode === "tracking" || thread.root.pr.mode === "offered") && (
              <PrHeader
                pr={thread.root.pr}
                rootText={thread.root.text}
                language={language}
                {...(view.self === undefined ? {} : { self: view.self })}
                onSetState={(state) => {
                  if (thread.root !== undefined) void store.prSetState(thread.root.id, state);
                }}
                onTrack={(on) => {
                  if (thread.root !== undefined) void store.prTrack(thread.root.id, on);
                }}
                onOpenRoom={(team, closed) =>
                  router.push({
                    pathname: "/rooms",
                    params: closed ? { fix: team, closed: "1" } : { fix: team },
                  })
                }
              />
            )}
          {!inThread && pinned.length > 0 && (
            <PinnedBar language={language} pinned={pinned} onOpen={() => setPinnedOpen(true)} />
          )}
          <View style={styles.list}>
            <FlatList
              ref={scroll}
              inverted
              style={styles.list}
              contentContainerStyle={styles.feed}
              data={listRows}
              keyExtractor={(r) => r.key}
              renderItem={({ item: row }) => renderRow(row)}
              initialNumToRender={20}
              windowSize={11}
              maxToRenderPerBatch={12}
              removeClippedSubviews={Platform.OS === "android"}
              keyboardShouldPersistTaps="handled"
              scrollEventThrottle={100}
              onScroll={onScroll}
              onScrollToIndexFailed={onScrollFail}
              maintainVisibleContentPosition={{
                minIndexForVisible: 0,
                autoscrollToTopThreshold: 80,
              }}
              ListHeaderComponent={
                <>
                  {/* Transfers that no message announces (an older Jarvis): shown as cards. */}
                  {(inThread ? [] : orphanTransfers(view.messages, view.transfers)).map((x) => (
                    <View
                      key={x.xfer}
                      style={x.direction === "out" ? styles.orphanMine : styles.orphan}
                    >
                      <AttachmentCard
                        view={attachmentView(
                          {
                            id: x.xfer,
                            from: x.peer,
                            at: 0,
                            text: "",
                            mine: x.direction === "out",
                            delivered: [],
                            read: [],
                            reactions: [],
                          },
                          x,
                        )}
                        message={{
                          id: x.xfer,
                          from: x.peer,
                          at: 0,
                          text: "",
                          mine: x.direction === "out",
                          delivered: [],
                          read: [],
                          reactions: [],
                        }}
                        language={language}
                        cache={cache}
                        busy={view.busy.includes(x.xfer)}
                        onAccept={(id) => void store.accept(id)}
                        onDecline={(id) => void store.decline(id)}
                        onLongPress={() => undefined}
                      />
                    </View>
                  ))}
                  {typing !== undefined && <Text style={styles.typing}>{typing}</Text>}
                </>
              }
              ListFooterComponent={
                <>
                  {view.error !== undefined && (
                    <Text selectable style={styles.error} accessibilityLiveRegion="polite">
                      {t(language, view.error)}
                    </Text>
                  )}
                  {banner !== undefined && !inThread && (
                    <Text style={styles.ooo}>
                      {banner.until === undefined
                        ? t(language, "status.oooBanner", { who: title })
                        : t(language, "status.oooBannerUntil", {
                            who: title,
                            date: scheduleLabel(banner.until, now, language),
                          })}
                    </Text>
                  )}
                  {peer !== undefined && online === false && !inThread && (
                    <Text style={styles.offline}>
                      {t(language, "chat.offlineNote", { login: peer })}
                    </Text>
                  )}
                  {offlineNote && peer !== undefined && (
                    <Text style={styles.offline}>
                      {t(language, "chat.missedLeft", { login: peer })}
                    </Text>
                  )}
                  {(summary?.unreachable ?? []).map((login) => (
                    <Text key={login} style={styles.error}>
                      {t(language, "chat.unreachable", { login })}
                    </Text>
                  ))}
                  {(summary?.cantReach ?? []).map((r) => (
                    <Text key={`${r.from}>${r.to}`} style={styles.error}>
                      {t(language, "chat.cantReach", r)}
                    </Text>
                  ))}
                  {view.phase === "loading" && view.messages.length === 0 && (
                    <ActivityIndicator style={styles.loading} color={theme.colors.primary} />
                  )}
                  {view.phase === "ready" &&
                    conv !== undefined &&
                    view.messages.length === 0 &&
                    view.error === undefined && (
                      <Text style={styles.empty}>{t(language, "chat.emptyChat")}</Text>
                    )}
                  {inThread && thread?.root === undefined && view.messages.length > 0 && (
                    <Text style={styles.empty}>{t(language, "chat.thread.gone")}</Text>
                  )}
                </>
              }
              refreshControl={
                <RefreshControl
                  refreshing={refreshing}
                  onRefresh={refresh}
                  tintColor={theme.colors.primary}
                />
              }
            />
            {pill !== undefined && (
              <Pressable
                style={styles.pill}
                accessibilityRole="button"
                accessibilityLabel={t(language, "chat.jumpNewest")}
                onPress={() => {
                  scroll.current?.scrollToOffset({ offset: 0, animated: !reduce });
                }}
              >
                <Text style={styles.pillText}>
                  {pill.kind === "new"
                    ? t(language, "chat.newMessages", { count: String(pill.count) })
                    : t(language, "chat.jumpLatest")}
                </Text>
              </Pressable>
            )}
            {toast !== undefined && (
              <View
                style={styles.toast}
                accessibilityLiveRegion="polite"
                pointerEvents={toastOpen === undefined ? "none" : "auto"}
              >
                <Text style={styles.toastText}>{toast}</Text>
                {toastOpen !== undefined && (
                  <Pressable accessibilityRole="button" onPress={toastOpen} hitSlop={12}>
                    <Text style={[styles.toastText, styles.toastLink]}>
                      {t(language, "task.open")}
                    </Text>
                  </Pressable>
                )}
              </View>
            )}
          </View>

          {picking !== undefined && (
            <View style={styles.pickRow}>
              <Text style={styles.pickTitle}>
                {t(language, "chat.agentPick", { login: picking.login })}
              </Text>
              {picking.grants.map((g) => (
                <Pressable
                  key={g.key}
                  style={styles.pickBtn}
                  accessibilityRole="button"
                  onPress={() => sendDraft(g.key)}
                >
                  <Text style={styles.pickText}>{g.name}</Text>
                </Pressable>
              ))}
              <Pressable
                style={styles.pickBtn}
                accessibilityRole="button"
                onPress={() => setPicking(undefined)}
              >
                <Text style={styles.pickText}>{t(language, "chat.cancel")}</Text>
              </Pressable>
            </View>
          )}

          {open !== undefined && (
            <View
              style={[
                styles.composerWrap,
                { paddingBottom: props.wide || keyboardHeight > 0 ? 0 : insets.bottom },
              ]}
            >
              <Composer
                language={language}
                draft={draft}
                setDraft={setDraft}
                placeholder={
                  inThread
                    ? t(language, "chat.thread.placeholder")
                    : peer !== undefined
                      ? t(language, "chat.messageTo", { login: peer })
                      : t(language, "chat.placeholder")
                }
                sending={view.sending}
                members={members}
                {...(view.self === undefined ? {} : { self: view.self })}
                store={store}
                onSend={sendAll}
                {...(pasted === undefined || editing !== undefined ? {} : { pasted })}
                onClearPasted={() => {
                  if (pasted !== undefined) nativeMediaFiles.remove(pasted.uri);
                  setPasted(undefined);
                }}
                onSchedule={schedule}
                onTyping={() => store.typing(props.thread)}
                onSendGif={sendGif}
                upload={upload}
                onAttach={attach}
                clipboardHasImage={() => clipboardImagePicker.available()}
                onPasteImage={pasteImage}
                onVoice={sendVoice}
                onRetryUpload={() => void uploader.retry()}
                onCancelUpload={() => uploader.cancel()}
                onDismissUpload={() => uploader.dismiss()}
                onRequest={request}
                {...(peer === undefined ? {} : { onlineName: title })}
                editing={editing !== undefined}
                onCancelEdit={() => {
                  setEditing(undefined);
                  setDraft("");
                }}
                scheduledCount={view.scheduled.length}
                onShowScheduled={() => {
                  const first = view.scheduled[0];
                  if (first === undefined) return;
                  dialogs.confirm({
                    title: t(language, "chat.later.cancel"),
                    message: `${oneLine(first.text, 80)}${first.sendAt === undefined ? "" : ` · ${scheduleLabel(first.sendAt, Date.now(), language)}`}`,
                    cancelText: t(language, "chat.cancel"),
                    confirmText: t(language, "chat.later.cancel"),
                    destructive: true,
                    onConfirm: () => void store.cancelScheduled(first.sid),
                  });
                }}
                {...(note === undefined ? {} : { note })}
                inputRef={input}
              />
            </View>
          )}
        </>
      )}

      <MessageSheet
        visible={actionFor !== undefined}
        language={language}
        actions={
          actionFor === undefined
            ? []
            : [
                ...messageActions(actionFor, {
                  inThread,
                  editable: isEditable(actionFor),
                  canAskAgent: actionFor.att === undefined,
                }),
                // A laptop keeps this at its window.
                ...(onPhone && !actionFor.mine && !actionFor.deleted
                  ? (["markUnread"] as const)
                  : []),
              ]
        }
        {...(actionFor === undefined || actionFor.deleted
          ? {}
          : { preview: { text: oneLine(actionFor.text, 240), mine: actionFor.mine } })}
        mine={actionFor === undefined ? [] : reactEmoji(actionFor)}
        onReact={(e) => actionFor !== undefined && toggleReaction(actionFor.id, e)}
        onMoreEmoji={() => setReactFor(actionFor)}
        onAction={(a) => actionFor !== undefined && doAction(actionFor, a)}
        onClose={() => setActionFor(undefined)}
      />
      <EmojiSheet
        visible={reactFor !== undefined}
        language={language}
        onClose={() => setReactFor(undefined)}
        onPick={(e) => {
          const m = reactFor;
          setReactFor(undefined);
          if (m !== undefined && !m.reactions.some((r) => r.emoji === e && r.mine))
            void store.react(m.id, e, true);
        }}
      />
      <MenuPopover visible={menu} anchor={anchor} rows={menuRows} onClose={() => setMenu(false)} />
      <PinnedSheet
        visible={pinnedOpen}
        language={language}
        pinned={pinned}
        onJump={jumpTo}
        onClose={() => setPinnedOpen(false)}
      />
      {peer !== undefined && (
        <ProfileSheet
          visible={profile}
          language={language}
          login={peer}
          {...(peerContact?.name === undefined ? {} : { name: peerContact.name })}
          presence={t(language, online === true ? "people.online" : "people.offline")}
          {...(peerStatus?.text === undefined
            ? {}
            : {
                status: peerStatus.emoji
                  ? `${peerStatus.emoji} ${peerStatus.text}`
                  : peerStatus.text,
              })}
          canCall={canCall}
          onCall={call}
          onRequest={request}
          onClose={() => setProfile(false)}
        />
      )}
    </KeyboardAvoidingView>
  );
  return body;
}

const REPLY_RE = /^\[Agent reply ([A-Za-z0-9_-]{8,64})\]\n/;
const parseReplyOf = (text: string): string | undefined => REPLY_RE.exec(text)?.[1];

/** Transfers no message announces (a file from an older Jarvis, which sends no message line). */
function orphanTransfers(
  messages: readonly ChatMessage[],
  transfers: readonly import("@/lib/chat-store").Transfer[],
) {
  const linked = linkAttachments(messages, transfers);
  const claimed = new Set([...linked.values()].map((x) => x.xfer));
  return transfers.filter((x) => !claimed.has(x.xfer));
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: theme.colors.ground },
  list: { flex: 1 },
  pill: {
    position: "absolute",
    bottom: 12,
    end: 12,
    minHeight: 40,
    paddingHorizontal: 14,
    borderRadius: 20,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: theme.colors.raised,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  pillText: { color: theme.colors.text, fontFamily: theme.font.semibold, fontSize: 13 },
  toast: {
    position: "absolute",
    // Above the newest message's controls and the "new messages" pill, never over them.
    bottom: 64,
    alignSelf: "center",
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 18,
    backgroundColor: theme.colors.raised,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  toastText: { color: theme.colors.text, fontFamily: theme.font.semibold, fontSize: 13 },
  toastLink: { color: theme.colors.accentText },
  composerWrap: { backgroundColor: theme.colors.surfaceDim },
  feed: { paddingHorizontal: 12, paddingVertical: 10 },
  threadHeader: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 56,
    backgroundColor: theme.colors.ground,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.hairline,
  },
  threadBack: { width: 48, height: 48, alignItems: "center", justifyContent: "center" },
  threadTitleBox: { flex: 1, minWidth: 0 },
  threadTitle: { color: theme.colors.text, fontFamily: theme.font.bold, fontSize: 15 },
  threadSub: { color: theme.colors.textMuted, fontFamily: theme.font.body, fontSize: 12 },
  day: {
    alignSelf: "center",
    color: theme.colors.textDim,
    fontFamily: theme.font.bold,
    fontSize: 10.5,
    letterSpacing: 1.1,
    textTransform: "uppercase",
    marginVertical: 8,
  },
  receipt: {
    alignSelf: "flex-end",
    color: theme.colors.textDim,
    fontFamily: theme.font.mono,
    fontSize: 10.5,
    marginTop: 2,
    marginHorizontal: 4,
  },
  typing: {
    color: theme.colors.textDim,
    fontFamily: theme.font.body,
    fontSize: 12,
    paddingHorizontal: 4,
    paddingTop: 6,
  },
  error: {
    color: theme.colors.danger,
    fontFamily: theme.font.body,
    fontSize: 12.5,
    paddingVertical: 4,
  },
  offline: {
    color: theme.colors.warning,
    fontFamily: theme.font.body,
    fontSize: 12.5,
    paddingVertical: 4,
  },
  ooo: {
    backgroundColor: theme.colors.oooGround,
    color: theme.colors.oooText,
    fontFamily: theme.font.body,
    fontSize: 12.5,
    borderRadius: 10,
    paddingVertical: 8,
    paddingHorizontal: 12,
    marginBottom: 6,
    overflow: "hidden",
  },
  empty: {
    color: theme.colors.textMuted,
    fontFamily: theme.font.body,
    fontSize: 13.5,
    textAlign: "center",
    padding: 24,
  },
  loading: { padding: 24 },
  orphan: {
    alignSelf: "flex-start",
    marginTop: 8,
    maxWidth: "86%",
    padding: 10,
    borderRadius: 14,
    backgroundColor: theme.colors.surfaceAlt,
  },
  orphanMine: {
    alignSelf: "flex-end",
    marginTop: 8,
    maxWidth: "86%",
    padding: 10,
    borderRadius: 14,
    backgroundColor: theme.colors.chatMine,
  },
  pickRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  pickTitle: {
    width: "100%",
    color: theme.colors.textMuted,
    fontFamily: theme.font.semibold,
    fontSize: 12,
  },
  pickBtn: {
    minHeight: 44,
    paddingHorizontal: 12,
    borderRadius: 10,
    justifyContent: "center",
    backgroundColor: theme.colors.surfaceAlt,
  },
  pickText: { color: theme.colors.text, fontFamily: theme.font.semibold, fontSize: 13 },
});
