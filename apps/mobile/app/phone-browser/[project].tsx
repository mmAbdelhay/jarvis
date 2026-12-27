// The browser in This phone's Linux: its picture, and what
// is done to it. Decisions live in phone-browser-store.ts; this file is layout and wiring.
import * as Clipboard from "expo-clipboard";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  AppState,
  Image,
  PanResponder,
  PixelRatio,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ActionSheet } from "@/components/ActionSheet";
import { IconButton } from "@/components/IconButton";
import { ScreenHeader } from "@/components/ScreenHeader";
import { dialogs } from "@/lib/dialog";
import { type MessageKey, t } from "@/lib/i18n";
import { keyboardBottomPadding } from "@/lib/keyboard-offset";
import { useLanguage } from "@/lib/language-context";
import { type BrowserView, createPhoneBrowserStore, toPage } from "@/lib/phone-browser-store";
import { useMachineId, useRpcClient } from "@/lib/rpc-context";
import { theme } from "@/lib/theme";
import { isThisPhone } from "@/lib/this-phone";
import { useKeyboardHeight } from "@/lib/use-keyboard-height";

/** Further than this and a touch is a scroll, not a tap. */
const TAP_SLOP = 8;

const NOTICES: Record<string, MessageKey> = {
  certificate: "phoneBrowser.certificate",
  "load-failed": "phoneBrowser.loadFailed",
  blocked: "phoneBrowser.blocked",
  downloaded: "phoneBrowser.downloaded",
  "download-failed": "phoneBrowser.downloadFailed",
};

export default function PhoneBrowserRoute() {
  const language = useLanguage();
  const router = useRouter();
  const onThisPhone = isThisPhone(useMachineId());
  const { project } = useLocalSearchParams<{ project: string }>();
  // Already decoded by expo-router (sidecars/[project].tsx's note).
  const name = typeof project === "string" ? project : "";
  const leave = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace("/");
  }, [router]);
  return (
    <View style={styles.root}>
      <ScreenHeader title={t(language, "phoneBrowser.title")} subtitle={name} onBack={leave} />
      {onThisPhone ? (
        <Browser key={name} project={name} />
      ) : (
        <Message text={t(language, "phoneBrowser.onlyThisPhone")} />
      )}
    </View>
  );
}

function Message(props: { text: string; action?: string; onAction?(): void; busy?: boolean }) {
  return (
    <View style={styles.message}>
      {props.busy && <ActivityIndicator color={theme.colors.primary} />}
      <Text style={styles.messageText}>{props.text}</Text>
      {props.action !== undefined && (
        <Chip label={props.action} onPress={() => props.onAction?.()} />
      )}
    </View>
  );
}

function Chip(props: {
  label: string;
  onPress(): void;
  text?: string;
  disabled?: boolean;
  selected?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityState={{
        disabled: props.disabled === true,
        selected: props.selected === true,
      }}
      disabled={props.disabled}
      onPress={props.onPress}
      style={[styles.chip, props.selected && styles.selected, props.disabled && styles.disabled]}
    >
      <Text style={styles.chipText} numberOfLines={1}>
        {props.text ?? props.label}
      </Text>
    </Pressable>
  );
}

function Browser({ project }: { project: string }) {
  const language = useLanguage();
  const router = useRouter();
  const client = useRpcClient();
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboardHeight();
  const store = useMemo(() => createPhoneBrowserStore({ client, project }), [client, project]);
  const [view, setView] = useState<BrowserView>(store.view);
  const [more, setMore] = useState(false);
  // The typing box takes rows from the page, so it is there only while asked for.
  const [typing, setTyping] = useState(false);

  useEffect(() => {
    setView(store.view());
    const unsubscribe = store.subscribe(() => setView(store.view()));
    return () => {
      unsubscribe();
    };
  }, [store]);

  useFocusEffect(
    useCallback(() => {
      store.start();
      const appState = AppState.addEventListener("change", (next) => {
        if (next === "active") store.start();
        else store.pause();
      });
      return () => {
        appState.remove();
        store.pause();
      };
    }, [store]),
  );

  const state = view.state;
  const clear = () =>
    dialogs.confirm({
      title: t(language, "phoneBrowser.clearTitle"),
      message: t(language, "phoneBrowser.clearBody"),
      cancelText: t(language, "common.cancel"),
      confirmText: t(language, "phoneBrowser.clearConfirm"),
      destructive: true,
      onConfirm: () => void store.clear(),
    });

  if (view.mode === "refused") {
    if (view.reason === "no-pack") {
      return (
        <Message
          text={t(language, "phoneBrowser.noPack")}
          action={t(language, "phoneBrowser.openPacks")}
          onAction={() => router.push("/this-phone")}
        />
      );
    }
    if (view.reason === "in-use") {
      return <Message busy text={t(language, "phoneBrowser.inUse")} />;
    }
    return (
      <Message
        text={t(language, "phoneBrowser.failed")}
        action={t(language, "common.retry")}
        onAction={store.start}
      />
    );
  }

  return (
    <View
      style={[
        styles.body,
        {
          paddingBottom:
            keyboardBottomPadding(Platform.OS, keyboard, insets.bottom) || insets.bottom,
        },
      ]}
    >
      <AddressBar
        url={state?.url ?? ""}
        canBack={state?.canBack === true}
        canForward={state?.canForward === true}
        typing={typing}
        onGo={(url) => void store.navigate(url)}
        onHistory={(action) => void store.history(action)}
        onTyping={() => setTyping((open) => !open)}
        onMore={() => setMore(true)}
      />
      {state !== undefined && state.tabs.length > 1 && (
        <ScrollView
          horizontal
          keyboardShouldPersistTaps="handled"
          style={styles.tabs}
          contentContainerStyle={styles.tabsContent}
        >
          {state.tabs.map((tab) => {
            const current = tab.id === state.activeTab;
            const title =
              tab.url === "about:blank"
                ? t(language, "phoneBrowser.blankTab")
                : tab.title || tab.url;
            return (
              <View key={tab.id} style={styles.tab}>
                <Chip
                  label={title}
                  selected={current}
                  onPress={() => void store.tab("select", tab.id)}
                />
                {current && (
                  <Chip
                    label={t(language, "phoneBrowser.closeTab")}
                    text="×"
                    onPress={() => void store.tab("close", tab.id)}
                  />
                )}
              </View>
            );
          })}
        </ScrollView>
      )}
      <Notice view={view} />
      {view.mode === "stopped" ? (
        <Message
          text={t(language, "phoneBrowser.stopped")}
          action={t(language, "phoneBrowser.start")}
          onAction={store.start}
        />
      ) : (
        <Page store={store} view={view} />
      )}
      {state?.dialog && <PageDialog key={state.dialog.message} store={store} view={view} />}
      {state?.chooser && <FileChooser store={store} multiple={state.chooser.multiple} />}
      {view.mode === "ready" && typing && <Typing store={store} />}
      <ActionSheet
        visible={more}
        title={t(language, "phoneBrowser.more")}
        onClose={() => setMore(false)}
        actions={[
          ...(view.mode === "ready"
            ? [
                {
                  key: "new-tab",
                  label: t(language, "phoneBrowser.newTab"),
                  onPress: () => void store.tab("new"),
                },
                {
                  key: "zoom",
                  label: t(language, "phoneBrowser.zoom", { value: `${store.zoom()}×` }),
                  onPress: store.cycleZoom,
                },
                {
                  key: "keep",
                  label: t(language, state?.kept ? "phoneBrowser.unkeep" : "phoneBrowser.keep"),
                  onPress: () => void store.keep(!state?.kept),
                },
                {
                  key: "stop",
                  label: t(language, "phoneBrowser.stop"),
                  onPress: () => void store.stop(),
                },
              ]
            : []),
          { key: "clear", label: t(language, "phoneBrowser.clear"), onPress: clear },
        ]}
      />
    </View>
  );
}

function AddressBar(props: {
  url: string;
  canBack: boolean;
  canForward: boolean;
  typing: boolean;
  onGo(url: string): void;
  onHistory(action: "back" | "forward" | "reload"): void;
  onTyping(): void;
  onMore(): void;
}) {
  const language = useLanguage();
  const [draft, setDraft] = useState<string | undefined>(undefined);
  return (
    <View style={styles.bar}>
      <IconButton
        icon="back"
        size={40}
        label={t(language, "phoneBrowser.back")}
        disabled={!props.canBack}
        onPress={() => props.onHistory("back")}
      />
      <IconButton
        icon="chevronEnd"
        size={40}
        label={t(language, "phoneBrowser.forward")}
        disabled={!props.canForward}
        onPress={() => props.onHistory("forward")}
      />
      <IconButton
        icon="refresh"
        size={40}
        label={t(language, "phoneBrowser.reload")}
        onPress={() => props.onHistory("reload")}
      />
      <TextInput
        style={styles.address}
        accessibilityLabel={t(language, "phoneBrowser.address")}
        placeholder={t(language, "phoneBrowser.address")}
        placeholderTextColor={theme.colors.textMuted}
        value={draft ?? (props.url === "about:blank" ? "" : props.url)}
        onChangeText={setDraft}
        onFocus={() => setDraft(props.url === "about:blank" ? "" : props.url)}
        onBlur={() => setDraft(undefined)}
        onSubmitEditing={() => {
          if (draft) props.onGo(draft);
          setDraft(undefined);
        }}
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="url"
        returnKeyType="go"
        selectTextOnFocus
      />
      <IconButton
        icon="keyboard"
        size={40}
        label={t(language, "phoneBrowser.keyboard")}
        selected={props.typing}
        onPress={props.onTyping}
      />
      <IconButton
        icon="more"
        size={40}
        label={t(language, "phoneBrowser.more")}
        onPress={props.onMore}
      />
    </View>
  );
}

function Notice({ view }: { view: BrowserView }) {
  const language = useLanguage();
  const notice = view.state?.notice;
  const [dismissed, setDismissed] = useState(0);
  if (view.reason !== undefined && view.mode === "ready") {
    return (
      <Text style={styles.error}>
        {t(language, view.reason === "invalid" ? "phoneBrowser.badAddress" : "phoneBrowser.failed")}
      </Text>
    );
  }
  const key = notice ? NOTICES[notice.kind] : undefined;
  if (!notice || !key || notice.id === dismissed) return null;
  return (
    <Pressable onPress={() => setDismissed(notice.id)}>
      <Text style={notice.kind === "downloaded" ? styles.notice : styles.error}>
        {t(language, key, { name: notice.detail })}
      </Text>
    </Pressable>
  );
}

type Store = ReturnType<typeof createPhoneBrowserStore>;

function Page({ store, view }: { store: Store; view: BrowserView }) {
  const language = useLanguage();
  const size = useRef({ width: 0, height: 0 });
  const frame = useRef(view.frame);
  frame.current = view.frame;
  const drag = useRef({ x: 0, y: 0, dx: 0, dy: 0, moved: false });
  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: (event) => {
          const { locationX, locationY } = event.nativeEvent;
          drag.current = { x: locationX, y: locationY, dx: 0, dy: 0, moved: false };
        },
        onPanResponderMove: (_event, gesture) => {
          const from = drag.current;
          if (!from.moved && Math.hypot(gesture.dx, gesture.dy) < TAP_SLOP) return;
          from.moved = true;
          const at = frame.current && toPage(from.x, from.y, size.current, frame.current);
          if (!at || size.current.height === 0) return;
          // A finger going up moves the page down.
          store.scroll(
            at.x,
            at.y,
            (from.dx - gesture.dx) / size.current.width,
            (from.dy - gesture.dy) / size.current.height,
          );
          from.dx = gesture.dx;
          from.dy = gesture.dy;
        },
        onPanResponderRelease: () => {
          const from = drag.current;
          if (from.moved || !frame.current) return;
          const at = toPage(from.x, from.y, size.current, frame.current);
          if (at) void store.tap(at.x, at.y);
        },
      }),
    [store],
  );
  return (
    <View
      style={styles.page}
      accessibilityLabel={t(language, "phoneBrowser.page")}
      onLayout={(event) => {
        const { width, height } = event.nativeEvent.layout;
        size.current = { width, height };
        if (width > 0 && height > 0) {
          store.setArea({ width, height, scale: Math.min(2, PixelRatio.get()) });
        }
      }}
      {...responder.panHandlers}
    >
      {view.frame ? (
        <View pointerEvents="none" style={StyleSheet.absoluteFill}>
          <Image
            source={{ uri: view.frame.uri }}
            style={styles.picture}
            resizeMode="contain"
            fadeDuration={0}
          />
        </View>
      ) : (
        <Message busy text={t(language, "phoneBrowser.starting")} />
      )}
      {view.state?.loading && <View style={styles.loading} pointerEvents="none" />}
    </View>
  );
}

/**
 * The soft keyboard types here and each edit is repeated in the page, so composing keyboards,
 * Arabic included, work as they do in any box. What is typed stays in this box only.
 */
function Typing({ store }: { store: Store }) {
  const language = useLanguage();
  const [text, setText] = useState("");
  const [hidden, setHidden] = useState(false);
  const key = (name: "Enter" | "Tab" | "Backspace" | "Escape") => {
    void store.key(name);
    if (name !== "Backspace") setText("");
  };
  return (
    <View style={styles.typing}>
      <View style={styles.bar}>
        <TextInput
          style={styles.address}
          accessibilityLabel={t(language, "phoneBrowser.type")}
          placeholder={t(language, "phoneBrowser.type")}
          placeholderTextColor={theme.colors.textMuted}
          value={text}
          onChangeText={(next) => {
            store.typed(text, next);
            setText(next);
          }}
          onKeyPress={(event) => {
            // With the box empty there is no edit to repeat.
            if (event.nativeEvent.key === "Backspace" && text === "") void store.key("Backspace");
          }}
          onSubmitEditing={() => key("Enter")}
          submitBehavior="submit"
          autoFocus
          secureTextEntry={hidden}
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="off"
          importantForAutofill="no"
        />
        <Chip
          label={t(language, hidden ? "phoneBrowser.showTyping" : "phoneBrowser.hideTyping")}
          text="••"
          selected={hidden}
          onPress={() => {
            setHidden(!hidden);
            setText("");
          }}
        />
      </View>
      <ScrollView
        horizontal
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.tabsContent}
      >
        <Chip
          label={t(language, "phoneBrowser.paste")}
          onPress={() =>
            void Clipboard.getStringAsync().then((copied) => {
              void store.paste(copied);
              setText("");
            })
          }
        />
        <Chip label={t(language, "phoneBrowser.enter")} onPress={() => key("Enter")} />
        <Chip label={t(language, "phoneBrowser.tab")} onPress={() => key("Tab")} />
        <Chip label={t(language, "phoneBrowser.erase")} onPress={() => key("Backspace")} />
        <Chip label={t(language, "phoneBrowser.escape")} onPress={() => key("Escape")} />
      </ScrollView>
    </View>
  );
}

function PageDialog({ store, view }: { store: Store; view: BrowserView }) {
  const language = useLanguage();
  const dialog = view.state?.dialog;
  const [answer, setAnswer] = useState(dialog?.defaultPrompt ?? "");
  if (!dialog) return null;
  return (
    <View style={styles.panel}>
      <Text style={styles.messageText}>
        {dialog.type === "beforeunload" ? t(language, "phoneBrowser.dialogLeave") : dialog.message}
      </Text>
      {dialog.type === "prompt" && (
        <TextInput style={styles.field} value={answer} onChangeText={setAnswer} />
      )}
      <View style={styles.bar}>
        <Chip
          label={t(language, "phoneBrowser.dialogOk")}
          onPress={() => void store.dialog(true, dialog.type === "prompt" ? answer : undefined)}
        />
        {dialog.type !== "alert" && (
          <Chip label={t(language, "common.cancel")} onPress={() => void store.dialog(false)} />
        )}
      </View>
    </View>
  );
}

function FileChooser({ store, multiple }: { store: Store; multiple: boolean }) {
  const language = useLanguage();
  const [dir, setDir] = useState("");
  const [files, setFiles] = useState<{ name: string; dir: boolean }[]>([]);
  const [picked, setPicked] = useState<string[]>([]);
  useEffect(() => {
    let gone = false;
    void store.files(dir).then((list) => {
      if (!gone) setFiles(list);
    });
    return () => {
      gone = true;
    };
  }, [store, dir]);
  return (
    <View style={styles.panel}>
      <Text style={styles.messageText}>{t(language, "phoneBrowser.chooseFile")}</Text>
      <ScrollView style={styles.files}>
        {dir !== "" && (
          <Chip
            label={t(language, "phoneBrowser.upFolder")}
            onPress={() => setDir(dir.split("/").slice(0, -1).join("/"))}
          />
        )}
        {files.map((file) => {
          const path = dir === "" ? file.name : `${dir}/${file.name}`;
          return (
            <Chip
              key={path}
              label={file.dir ? `${file.name}/` : file.name}
              selected={picked.includes(path)}
              onPress={() => {
                if (file.dir) setDir(path);
                else if (!multiple) void store.chooseFiles([path]);
                else {
                  setPicked(
                    picked.includes(path) ? picked.filter((p) => p !== path) : [...picked, path],
                  );
                }
              }}
            />
          );
        })}
      </ScrollView>
      <View style={styles.bar}>
        {multiple && (
          <Chip
            label={t(language, "phoneBrowser.upload")}
            disabled={picked.length === 0 || picked.length > 10}
            onPress={() => void store.chooseFiles(picked)}
          />
        )}
        <Chip label={t(language, "common.cancel")} onPress={() => void store.chooseFiles([])} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: theme.colors.background },
  body: { flex: 1, gap: theme.spacing.xs },
  bar: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing.xs,
    paddingHorizontal: theme.spacing.sm,
  },
  chip: {
    minHeight: 44,
    minWidth: 36,
    maxWidth: 200,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: theme.spacing.sm,
    borderRadius: theme.radius.control,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  chipText: { color: theme.colors.textSecondary, ...theme.type.button },
  selected: { backgroundColor: theme.colors.surface, borderColor: theme.colors.primary },
  disabled: { opacity: 0.4 },
  // An address reads left to right in either language.
  address: {
    flex: 1,
    minWidth: 0,
    minHeight: 44,
    paddingHorizontal: theme.spacing.sm,
    borderRadius: theme.radius.control,
    borderWidth: 1,
    borderColor: theme.colors.border,
    color: theme.colors.text,
  },
  field: {
    minHeight: 44,
    paddingHorizontal: theme.spacing.sm,
    borderRadius: theme.radius.control,
    borderWidth: 1,
    borderColor: theme.colors.border,
    color: theme.colors.text,
  },
  tabs: { flexGrow: 0 },
  tabsContent: { gap: theme.spacing.xs, paddingHorizontal: theme.spacing.sm },
  tab: { flexDirection: "row", gap: theme.spacing.xs },
  page: { flex: 1, overflow: "hidden" },
  picture: { width: "100%", height: "100%" },
  loading: {
    position: "absolute",
    top: 0,
    start: 0,
    end: 0,
    height: 2,
    backgroundColor: theme.colors.primary,
  },
  typing: { gap: theme.spacing.xs, paddingBottom: theme.spacing.xs },
  panel: {
    gap: theme.spacing.sm,
    padding: theme.spacing.md,
    borderTopWidth: 1,
    borderColor: theme.colors.hairline,
    backgroundColor: theme.colors.surface,
  },
  files: { maxHeight: 220 },
  message: { flex: 1, alignItems: "center", justifyContent: "center", gap: theme.spacing.md },
  messageText: { color: theme.colors.textSecondary, ...theme.type.body, textAlign: "center" },
  notice: {
    color: theme.colors.textSecondary,
    ...theme.type.meta,
    paddingHorizontal: theme.spacing.md,
  },
  error: { color: theme.colors.danger, ...theme.type.meta, paddingHorizontal: theme.spacing.md },
});
