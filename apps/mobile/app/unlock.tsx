// Phase 0 owner login: the screen the root layout pushes whenever the
// connection is locked (or the phone locked itself). It tries the stored
// refresh token first — reading it raises the biometric prompt — and
// offers the owner password as the fallback. It closes itself once the
// connection is open again. The decisions live in unlock-screen.ts and
// auth-session.ts; this file is layout and wiring.
import { useIsFocused, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  BackHandler,
  KeyboardAvoidingView,
  Platform,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { UnlockOutcome } from "@/lib/auth-session";
import { MachineSwitcherButton } from "@/components/MachineSwitcher";
import { AuthCard, useAuthCardContentTop, useAuthCardRootStyle } from "@/components/WidePanel";
import { createDeviceAuth } from "@/lib/device-auth";
import { t } from "@/lib/i18n";
import type { MessageKey } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { offlineTodosUnlock, offlineTodosUnlockAllowed } from "@/lib/offline-todos-unlock";
import { useAuthSession, useConnectionStore, useMachineId, useReconnect } from "@/lib/rpc-context";
import { phoneVault } from "@/lib/todos-cache-file";
import { hasCachedTodos } from "@/lib/todos-shared";
import { connectionStateKey } from "@/lib/settings-store";
import { isThisPhone } from "@/lib/this-phone";
import { useThisPhone } from "@/lib/this-phone-context";
import { theme } from "@/lib/theme";
import {
  lockCauseKey,
  shouldCloseUnlock,
  unlockCanRetryConnection,
  unlockMessageKey,
} from "@/lib/unlock-screen";

// Wide layout: a centred card instead of a full-screen page (the logic
// below is the same on every screen size).
export default function UnlockScreenRoute() {
  return (
    <AuthCard>
      <UnlockScreen />
    </AuthCard>
  );
}

function UnlockScreen() {
  const cardRoot = useAuthCardRootStyle();
  const insets = useSafeAreaInsets();
  const contentTop = useAuthCardContentTop(insets.top + 48);
  const language = useLanguage();
  const router = useRouter();
  const focused = useIsFocused();
  const auth = useAuthSession();
  const connection = useConnectionStore();
  const reconnect = useReconnect();

  const [connectionView, setConnectionView] = useState(connection.get());
  const [authView, setAuthView] = useState(auth.get());
  const [password, setPassword] = useState("");
  const [working, setWorking] = useState(false);
  const [message, setMessage] = useState<MessageKey | undefined>(undefined);

  useEffect(() => connection.subscribe(setConnectionView), [connection]);
  useEffect(() => auth.subscribe(setAuthView), [auth]);

  // The lock cannot be backed out of (Android's back button).
  useEffect(() => {
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => true);
    return () => subscription.remove();
  }, []);

  const locked = connectionView.state === "locked";

  // Unlocked: close, back to wherever the owner was.
  useEffect(() => {
    if (!shouldCloseUnlock(connectionView.state, authView.lockedLocally, focused)) return;
    if (router.canGoBack()) router.back();
    else router.replace("/dashboard");
  }, [connectionView.state, authView.lockedLocally, focused, router]);

  const finish = useCallback((outcome: UnlockOutcome) => {
    setMessage(unlockMessageKey(outcome));
    setWorking(false);
  }, []);

  // This phone has no password the user knows: the screen lock opens it, through its own login.
  const unlockMachineId = useMachineId();
  const thisPhone = useThisPhone();
  const phone = isThisPhone(unlockMachineId) ? thisPhone : undefined;

  const tryBiometric = useCallback(async () => {
    setWorking(true);
    setMessage(undefined);
    finish(phone === undefined ? await auth.unlockWithStoredRefresh() : await phone.signIn(auth));
  }, [auth, finish, phone]);

  // The device-owner check raises itself only at launch and on a return
  // to the foreground (`autoPrompt`, consumed by the attempt) — never
  // after an in-app idle lock, where the button is there instead — and
  // only once the connection can take it and no automatic resume runs.
  useEffect(() => {
    if (!locked || authView.busy || authView.biometricUnavailable || !authView.autoPrompt) {
      return;
    }
    void tryBiometric();
  }, [locked, authView.busy, authView.biometricUnavailable, authView.autoPrompt, tryBiometric]);

  async function submitPassword(): Promise<void> {
    if (password === "" || working) return;
    setWorking(true);
    setMessage(undefined);
    const outcome = await auth.unlockWithPassword(password);
    // Never keep the password around longer than the attempt.
    setPassword("");
    finish(outcome);
  }

  // Offline todos: with no connection and a cache for this machine, the same
  // device-owner check as the stored token opens /todos from the lock screen.
  // The flag is in memory only (offline-todos-unlock.ts); the laptop's own
  // lock is untouched.
  const machineId = useMachineId();
  const deviceAuth = useMemo(
    () => createDeviceAuth(() => t(language, "auth.biometricPrompt")),
    [language],
  );
  const [hasCache, setHasCache] = useState(false);
  const [deviceCheckAvailable, setDeviceCheckAvailable] = useState(false);
  const [grace, setGrace] = useState<"open" | "locked" | "unavailable">("unavailable");
  useEffect(() => {
    let cancelled = false;
    setHasCache(false);
    setGrace("unavailable");
    if (machineId !== null) {
      // The cache first: reading an earlier build's starts its grace.
      void (async () => {
        const has = await hasCachedTodos(machineId);
        const state = await phoneVault.grace.check(machineId);
        if (cancelled) return;
        setHasCache(has);
        setGrace(state);
      })().catch(() => undefined);
    }
    return () => {
      cancelled = true;
    };
  }, [machineId]);
  useEffect(() => {
    let cancelled = false;
    void deviceAuth
      .hasPasscode()
      .then((has) => {
        if (!cancelled) setDeviceCheckAvailable(has);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [deviceAuth]);
  const offlineTodosOffered = offlineTodosUnlockAllowed({
    state: connectionView.state,
    hasCache,
    deviceCheckAvailable,
    graceOpen: grace === "open",
  });
  // Said out loud, or the button would just be gone.
  const offlineTodosExpired = hasCache && grace === "locked" && connectionView.state !== "open";

  async function openOfflineTodos(): Promise<void> {
    if (working || machineId === null) return;
    setWorking(true);
    setMessage(undefined);
    // Asked again: this screen may have been up for days.
    const state = await phoneVault.grace.check(machineId);
    if (state !== "open") {
      setGrace(state);
      setWorking(false);
      return;
    }
    let passed = false;
    try {
      passed = await deviceAuth.authenticate();
    } catch {
      passed = false;
    }
    setWorking(false);
    if (!passed) return;
    offlineTodosUnlock.unlock();
    router.push("/todos");
  }

  const causeKey = lockCauseKey(authView.lockCause);
  const canSubmit = locked && !working && password !== "";

  return (
    <KeyboardAvoidingView
      style={[styles.container, cardRoot]}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      <View style={[styles.content, { paddingTop: contentTop }]}>
        <Text style={styles.title}>{t(language, "auth.title")}</Text>
        {causeKey !== undefined && <Text style={styles.cause}>{t(language, causeKey)}</Text>}
        {!locked &&
          (unlockCanRetryConnection(connectionView.state) ? (
            <TouchableOpacity accessibilityRole="button" onPress={() => void reconnect()}>
              <Text style={styles.status}>{t(language, connectionStateKey(connectionView))}</Text>
            </TouchableOpacity>
          ) : (
            <Text style={styles.status}>{t(language, connectionStateKey(connectionView))}</Text>
          ))}

        {phone !== undefined && (
          <>
            <Text style={styles.hint}>
              {t(
                language,
                authView.biometricUnavailable ? "thisPhone.unlockNoLock" : "thisPhone.unlockHint",
              )}
            </Text>
            <TouchableOpacity
              style={[styles.button, (!locked || working) && styles.buttonDisabled]}
              disabled={!locked || working}
              onPress={() => void tryBiometric()}
            >
              {working ? (
                <ActivityIndicator color={theme.colors.primaryText} />
              ) : (
                <Text style={styles.buttonText}>{t(language, "auth.unlock")}</Text>
              )}
            </TouchableOpacity>
          </>
        )}
        {phone === undefined && (
          <>
            <Text style={styles.hint}>{t(language, "auth.passwordHint")}</Text>
            <TextInput
              style={styles.input}
              value={password}
              onChangeText={setPassword}
              placeholder={t(language, "auth.password")}
              placeholderTextColor={theme.colors.textMuted}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="current-password"
              textContentType="password"
              returnKeyType="go"
              editable={!working}
              onSubmitEditing={() => void submitPassword()}
            />
            <TouchableOpacity
              style={[styles.button, !canSubmit && styles.buttonDisabled]}
              disabled={!canSubmit}
              onPress={() => void submitPassword()}
            >
              {working ? (
                <ActivityIndicator color={theme.colors.primaryText} />
              ) : (
                <Text style={styles.buttonText}>{t(language, "auth.unlock")}</Text>
              )}
            </TouchableOpacity>

            {authView.biometricUnavailable ? (
              <Text style={styles.note}>{t(language, "auth.noBiometric")}</Text>
            ) : (
              <TouchableOpacity
                style={styles.secondary}
                disabled={!locked || working}
                onPress={() => void tryBiometric()}
              >
                <Text style={styles.secondaryText}>{t(language, "auth.useBiometric")}</Text>
              </TouchableOpacity>
            )}
          </>
        )}

        {offlineTodosOffered && (
          <TouchableOpacity
            style={styles.secondary}
            accessibilityRole="button"
            disabled={working}
            onPress={() => void openOfflineTodos()}
          >
            <Text style={styles.secondaryText}>{t(language, "todos.openOffline")}</Text>
          </TouchableOpacity>
        )}

        {offlineTodosExpired && (
          <Text style={styles.note}>{t(language, "todos.offlineExpired")}</Text>
        )}

        {message !== undefined && <Text style={styles.error}>{t(language, message)}</Text>}

        {/* Never disabled: an owner who cannot unlock this machine, or a prompt
            that is up, must not trap them on it. */}
        <MachineSwitcherButton variant="link" />
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: {
    // Not `flex: 1`: a wide screen's card overrides these (WidePanel.tsx).
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 0,
    backgroundColor: theme.colors.background,
  },
  content: { paddingHorizontal: theme.spacing.gutter, gap: theme.spacing.md },
  title: { color: theme.colors.text, fontSize: theme.font.size.xl, fontFamily: theme.font.bold },
  cause: { color: theme.colors.warning, fontSize: theme.font.size.md },
  status: { color: theme.colors.textMuted, fontSize: theme.font.size.sm },
  hint: { color: theme.colors.textSecondary, fontSize: theme.font.size.md },
  input: {
    minHeight: 48,
    color: theme.colors.text,
    borderColor: theme.colors.border,
    borderWidth: 1,
    borderRadius: theme.radius.control,
    paddingHorizontal: theme.spacing.md,
    fontSize: theme.font.size.md,
  },
  button: {
    backgroundColor: theme.colors.primary,
    minHeight: 48,
    borderRadius: theme.radius.control,
    justifyContent: "center",
    alignItems: "center",
  },
  buttonDisabled: { opacity: 0.5 },
  buttonText: {
    color: theme.colors.primaryText,
    fontSize: theme.font.size.md,
    fontFamily: theme.font.bold,
  },
  secondary: { minHeight: 44, justifyContent: "center", alignItems: "center" },
  secondaryText: { color: theme.colors.accentText, fontSize: theme.font.size.md },
  note: { color: theme.colors.textMuted, fontSize: theme.font.size.sm },
  error: { color: theme.colors.danger, fontSize: theme.font.size.sm },
});
