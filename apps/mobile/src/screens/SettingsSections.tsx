import { useEffect, useMemo, useState } from "react";
import { AppSwitch } from "@/components/AppSwitch";
import { connectedService } from "@/lib/connected-service";
import { ChatPrefsSection } from "./ChatPrefsSection";
import { LaptopSettingsSection } from "./LaptopSettingsSection";
import { UpdatesSection } from "./UpdatesSection";
import {
  AppState,
  Linking,
  Platform,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { PasskeyRegisterForm } from "@/components/PasskeyRegisterForm";
import { SETTINGS_CARD, SETTINGS_CARD_TITLE } from "@/components/SettingsCard";
import type { ClientPlatform } from "@/lib/client-platform";
import { platformKey, t, type Language } from "@/lib/i18n";
import { passkeys } from "@/lib/passkey";
import { IN_MACHINE_VIEW } from "@/lib/machine-view-env";
import { IDLE_LOCK_MINUTES } from "@/lib/prefs";
import {
  notificationsStatusKey,
  notificationsSwitchValue,
  showsNotificationsSetting,
} from "@/lib/push-screen";
import { machineStore } from "@/lib/machine-store-instance";
import {
  type SettingsScope,
  modeHelp,
  modeLine,
  notificationRows,
  sectionScope,
} from "@/lib/settings-sections";
import { connectionStateKey, type SettingsStore, type SettingsView } from "@/lib/settings-store";
import { theme } from "@/lib/theme";
import { textDirection } from "@/lib/voice-screen";

// Wraps the fingerprint tail's Latin hex characters so they don't reorder
// under Arabic bidi — U+2066 LEFT-TO-RIGHT ISOLATE and U+2069 POP
// DIRECTIONAL ISOLATE, written as `\u` escapes (not the raw invisible
// characters) so they survive an edit or a formatter pass intact.
const LRI = "\u2066";
const PDI = "\u2069";

type Props = {
  language: Language;
  platform: ClientPlatform;
  view: SettingsView;
  store: SettingsStore;
  wide: boolean;
  /** Wide layout: only one scope's sections, drawn as cards. */
  scope?: SettingsScope;
  onSpeakReplies(on: boolean): void;
  onValueChange(on: boolean): void;
  onLogout(): void;
  onUnpair(): void;
  /** The machine on screen is This phone: removed from its own screen, never unpaired here. */
  thisPhone?: boolean;
  /** The Updates section's y inside these sections, once laid out. */
  onUpdatesLayout?(y: number): void;
  /** "Show welcome": replays the first-launch welcome without touching the pairing. */
  onShowWelcome?(): void;
};

export function SettingsSections(props: Props): React.JSX.Element {
  // Names of the held laptops, only to say which one push comes from.
  const [laptopNames, setLaptopNames] = useState<ReadonlyMap<string, string>>(new Map());
  // The battery exemption is changed in a system page: read it again on coming back.
  const [batteryTick, setBatteryTick] = useState(0);
  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "active") setBatteryTick((n) => n + 1);
    });
    return () => sub.remove();
  }, []);
  void batteryTick;
  const battery = connectedService.battery();
  const batteryRows = notificationRows({
    platform: Platform.OS,
    moduleAvailable: battery !== undefined,
    ignoring: battery?.ignoring ?? true,
    manufacturer: (Platform.constants as { Manufacturer?: unknown } | undefined)?.Manufacturer,
  });
  const elsewhere = props.view.notifications.firebase?.mode === "elsewhere";
  useEffect(() => {
    if (!elsewhere) return;
    let cancelled = false;
    void machineStore
      .listReadable()
      .then((entries) => {
        if (cancelled) return;
        const names = new Map<string, string>();
        for (const e of entries) {
          const name = e.record.laptopName;
          if (name !== undefined && name !== "") names.set(e.id, name);
        }
        setLaptopNames(names);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [elsewhere]);
  // M10 Task 6, rule 3: the "error" phase's status line shows the
  // laptop's own bilingual text verbatim, in its own direction, when
  // present — same discipline as voice.tsx's server-text notice — and
  // falls back to the plain i18n key text (or nothing) otherwise.
  const notificationsKey = notificationsStatusKey(props.view.notifications);
  const notificationsServerText =
    props.view.notifications.phase === "error" ? props.view.notifications.serverText : undefined;
  const notificationsText =
    notificationsServerText !== undefined
      ? notificationsServerText
      : notificationsKey !== undefined
        ? t(props.language, notificationsKey)
        : undefined;
  const notificationsWritingDirection =
    notificationsServerText !== undefined && props.view.notifications.language !== undefined
      ? textDirection(props.view.notifications.language)
      : undefined;
  const lastFrameSeconds =
    props.view.lastFrameAgoMs === undefined
      ? undefined
      : Math.max(0, Math.round(props.view.lastFrameAgoMs / 1000));
  // M3: the paired-at date is formatted in the app's own chosen language,
  // not whatever the device's ambient locale happens to be.
  const pairedAtDate = useMemo(
    () =>
      props.view.laptop === undefined
        ? undefined
        : new Date(props.view.laptop.pairedAt).toLocaleDateString(
            props.language === "ar" ? "ar" : "en-US",
            { dateStyle: "medium" },
          ),
    [props.language, props.view.laptop],
  );
  const wide = props.wide;
  const shown = (id: string) => props.scope === undefined || sectionScope(id) === props.scope;
  const section = (id: string) => ({
    nativeID: id,
    style: wide ? [styles.section, SETTINGS_CARD] : styles.section,
  });
  const sectionTitle = wide ? SETTINGS_CARD_TITLE : styles.sectionTitle;

  return (
    <View style={[styles.sections, wide && styles.sectionsWide]}>
      {shown("general") && (
        <View {...section("general")}>
          <Text style={sectionTitle}>{t(props.language, "settings.language")}</Text>
          <View style={styles.row}>
            <TouchableOpacity
              style={[styles.langButton, props.view.language === "en" && styles.langButtonActive]}
              onPress={() => void props.store.setLanguage("en")}
            >
              <Text style={styles.langButtonText}>{t(props.language, "settings.language.en")}</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.langButton, props.view.language === "ar" && styles.langButtonActive]}
              onPress={() => void props.store.setLanguage("ar")}
            >
              <Text style={styles.langButtonText}>{t(props.language, "settings.language.ar")}</Text>
            </TouchableOpacity>
          </View>
        </View>
      )}

      {shown("general") && (
        <View style={wide ? [styles.section, SETTINGS_CARD] : styles.section}>
          <ChatPrefsSection language={props.language} />
        </View>
      )}

      {shown("general") && props.platform !== "web" && props.onShowWelcome !== undefined && (
        <View style={wide ? [styles.section, SETTINGS_CARD] : styles.section}>
          <Text style={styles.hint}>{t(props.language, "welcome.showHint")}</Text>
          <TouchableOpacity
            style={styles.button}
            accessibilityRole="button"
            onPress={props.onShowWelcome}
          >
            <Text style={styles.buttonText}>{t(props.language, "welcome.show")}</Text>
          </TouchableOpacity>
        </View>
      )}

      {shown("voice") && (
        <View {...section("voice")}>
          <Text style={sectionTitle}>{t(props.language, "settings.speakReplies")}</Text>
          <View style={styles.switchRow}>
            <Text style={styles.switchHint}>
              {t(props.language, platformKey("settings.speakRepliesHint", props.platform))}
            </Text>
            <AppSwitch
              value={props.view.speakReplies}
              accessibilityLabel={t(props.language, "settings.speakReplies")}
              onValueChange={props.onSpeakReplies}
            />
          </View>
        </View>
      )}

      {showsNotificationsSetting(props.platform) && shown("notifications") && (
        <View {...section("notifications")}>
          <Text style={sectionTitle}>{t(props.language, "settings.notifications")}</Text>
          <View style={styles.switchRow}>
            <Text style={styles.switchHint}>{t(props.language, "settings.notificationsHint")}</Text>
            <AppSwitch
              value={notificationsSwitchValue(props.view.notifications)}
              accessibilityLabel={t(props.language, "settings.notifications")}
              onValueChange={props.onValueChange}
            />
          </View>
          {notificationsText !== undefined && (
            <Text
              style={[
                styles.cardLine,
                notificationsWritingDirection !== undefined && {
                  writingDirection: notificationsWritingDirection,
                },
              ]}
            >
              {notificationsText}
            </Text>
          )}
          {props.view.notifications.phase === "on" && (
            <>
              <Text style={styles.cardLine}>
                {modeLine(props.view.notifications, laptopNames, props.language)}
              </Text>
              {modeHelp(props.view.notifications, props.language) !== undefined && (
                <Text style={styles.cardLine}>
                  {modeHelp(props.view.notifications, props.language)}
                </Text>
              )}
            </>
          )}
          {props.view.notifications.phase === "on" &&
            (props.view.notifications.connected === true ||
              props.view.notifications.via === "firebase") && (
              <>
                {props.view.notifications.connected === true && (
                  <Text style={styles.cardLine}>
                    {t(props.language, "settings.notifications.noPush")}
                  </Text>
                )}
                {Platform.OS === "android" && (
                  <View style={styles.switchRow}>
                    <Text style={styles.switchHint}>
                      {t(props.language, "settings.keepConnected")}
                    </Text>
                    <AppSwitch
                      value={props.view.keepConnected}
                      accessibilityLabel={t(props.language, "settings.keepConnected")}
                      onValueChange={(on) => void props.store.setKeepConnected(on)}
                    />
                  </View>
                )}
                {Platform.OS === "android" &&
                  connectedService.available() &&
                  !connectedService.canFullScreen() && (
                    <>
                      <Text style={styles.cardLine}>
                        {t(props.language, "settings.fullScreenCalls")}
                      </Text>
                      <TouchableOpacity
                        style={styles.button}
                        accessibilityRole="button"
                        onPress={() => connectedService.openFullScreenSettings()}
                      >
                        <Text style={styles.buttonText}>
                          {t(props.language, "settings.fullScreenCallsOpen")}
                        </Text>
                      </TouchableOpacity>
                    </>
                  )}
                {batteryRows.includes("battery") && battery !== undefined && (
                  <>
                    <Text style={styles.cardLine}>
                      {t(props.language, "settings.battery.hint")}
                    </Text>
                    <TouchableOpacity
                      style={styles.button}
                      accessibilityRole="button"
                      onPress={() => battery.request()}
                    >
                      <Text style={styles.buttonText}>
                        {t(props.language, "settings.battery.allow")}
                      </Text>
                    </TouchableOpacity>
                  </>
                )}
                {batteryRows.includes("samsung") && battery !== undefined && (
                  <TouchableOpacity
                    style={styles.button}
                    accessibilityRole="button"
                    onPress={() => battery.openSleepingApps()}
                  >
                    <Text style={styles.buttonText}>
                      {t(props.language, "settings.battery.samsung")}
                    </Text>
                  </TouchableOpacity>
                )}
                <View style={styles.switchRow}>
                  <Text style={styles.switchHint}>
                    {t(props.language, "settings.notificationPreviews")}
                  </Text>
                  <AppSwitch
                    value={props.view.notificationPreviews}
                    accessibilityLabel={t(props.language, "settings.notificationPreviews")}
                    onValueChange={(on) => void props.store.setNotificationPreviews(on)}
                  />
                </View>
              </>
            )}
          {props.view.hasOtherMachines && (
            <Text style={styles.cardLine}>{t(props.language, "settings.pushOtherMachines")}</Text>
          )}
          {props.view.notifications.phase === "blocked" && (
            <TouchableOpacity style={styles.button} onPress={() => void Linking.openSettings()}>
              <Text style={styles.buttonText}>
                {t(props.language, "settings.notifications.openSettings")}
              </Text>
            </TouchableOpacity>
          )}
        </View>
      )}

      {shown("paired-computer") && props.thisPhone !== true && (
        <View {...section("paired-computer")}>
          <Text style={sectionTitle}>{t(props.language, "settings.pairedLaptop")}</Text>
          {props.view.laptop === undefined ? (
            <Text style={styles.empty}>{t(props.language, "settings.notPaired")}</Text>
          ) : (
            <View style={styles.card}>
              <Text style={styles.cardLine}>
                {t(props.language, "settings.address", {
                  value: `${props.view.laptop.host}:${props.view.laptop.port}`,
                })}
              </Text>
              {props.view.fingerprintTail !== undefined && (
                <Text style={styles.cardLine}>
                  {t(props.language, "settings.fingerprintTail", {
                    tail: `${LRI}${props.view.fingerprintTail}${PDI}`,
                  })}
                </Text>
              )}
              <Text style={styles.cardLine}>
                {t(props.language, "settings.deviceId", { value: props.view.laptop.deviceId })}
              </Text>
              {pairedAtDate !== undefined && (
                <Text style={styles.cardLine}>
                  {t(props.language, "settings.pairedAt", { date: pairedAtDate })}
                </Text>
              )}
            </View>
          )}
        </View>
      )}

      {shown("laptop") &&
        (wide ? (
          <LaptopSettingsSection language={props.language} variant="cards" />
        ) : (
          <View {...section("laptop")}>
            <Text style={sectionTitle}>{t(props.language, "laptopSettings.title")}</Text>
            <LaptopSettingsSection language={props.language} variant="list" />
          </View>
        ))}

      {shown("connection") && (
        <View {...section("connection")}>
          <Text style={sectionTitle}>{t(props.language, "settings.connection")}</Text>
          <View style={styles.card}>
            <Text style={styles.cardLine}>
              {t(
                props.language,
                platformKey(connectionStateKey(props.view.connection), props.platform),
              )}
            </Text>
            {lastFrameSeconds !== undefined && (
              <Text style={styles.cardLine}>
                {t(props.language, "settings.lastFrame", { seconds: lastFrameSeconds })}
              </Text>
            )}
            <TouchableOpacity style={styles.button} onPress={() => props.store.reconnect()}>
              <Text style={styles.buttonText}>{t(props.language, "settings.reconnect")}</Text>
            </TouchableOpacity>
            {props.view.reconnectError && (
              <Text style={styles.errorText}>{t(props.language, "settings.reconnectFailed")}</Text>
            )}
          </View>
        </View>
      )}

      {shown("security") && (
        <View {...section("security")}>
          <Text style={sectionTitle}>{t(props.language, "settings.security")}</Text>
          {IN_MACHINE_VIEW ? (
            // A Jarvis window: always signed in, no idle lock to pick.
            <Text style={styles.hint}>{t(props.language, "auth.machineViewSignedIn")}</Text>
          ) : (
            <>
              <Text style={styles.hint}>{t(props.language, "settings.idleLock")}</Text>
              <View style={styles.row}>
                {IDLE_LOCK_MINUTES.map((minutes) => (
                  <TouchableOpacity
                    key={minutes}
                    style={[
                      styles.langButton,
                      props.view.idleLockMinutes === minutes && styles.langButtonActive,
                    ]}
                    onPress={() => void props.store.setIdleLockMinutes(minutes).catch(() => {})}
                  >
                    <Text style={styles.langButtonText}>
                      {t(props.language, "settings.idleLock.minutes", { minutes })}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
            </>
          )}
        </View>
      )}

      {shown("updates") && (
        <View
          {...section("updates")}
          onLayout={(event) => props.onUpdatesLayout?.(event.nativeEvent.layout.y)}
        >
          <Text style={sectionTitle}>{t(props.language, "updates.title")}</Text>
          <UpdatesSection language={props.language} />
        </View>
      )}

      {Platform.OS === "web" && shown("keep-signed-in") && (
        <>
          {/* A Jarvis window keeps its sign-in: the security section says so. */}
          {!IN_MACHINE_VIEW && (
            <View {...section("keep-signed-in")}>
              <Text style={wide ? sectionTitle : styles.cardLine}>
                {t(props.language, "auth.keepSignedIn")}
              </Text>
              <View style={styles.switchRow}>
                <Text style={styles.switchHint}>{t(props.language, "auth.keepSignedInHint")}</Text>
                <AppSwitch
                  value={props.view.keepSignedIn}
                  accessibilityLabel={t(props.language, "auth.keepSignedIn")}
                  // Bound to the store's view: a failed write leaves it as it was.
                  onValueChange={(on) => void props.store.setKeepSignedIn(on).catch(() => {})}
                />
              </View>
            </View>
          )}
          {passkeys.isSupported() && (
            <View {...section("passkeys")}>
              <Text style={sectionTitle}>{t(props.language, "settings.passkeys")}</Text>
              <Text style={styles.hint}>{t(props.language, "settings.passkeysHint")}</Text>
              <PasskeyRegisterForm />
            </View>
          )}
        </>
      )}

      {shown("remote-access") && (
        <View {...section("remote-access")}>
          {props.wide && (
            <Text style={sectionTitle}>{t(props.language, "settings.section.remoteAccess")}</Text>
          )}
          <TouchableOpacity style={styles.dangerButton} onPress={props.onLogout}>
            <Text style={styles.dangerButtonText}>{t(props.language, "settings.logout")}</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.dangerButton} onPress={props.onUnpair}>
            <Text style={styles.dangerButtonText}>
              {t(props.language, platformKey("settings.unpair", props.platform))}
            </Text>
          </TouchableOpacity>
          <Text style={styles.version}>
            {t(props.language, "settings.appVersion", { version: props.view.appVersion })}
          </Text>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  sectionNav: {
    flex: 1,
    paddingHorizontal: 12,
    paddingTop: 18,
    gap: 2,
  },
  navTitle: {
    color: theme.colors.text,
    fontFamily: theme.font.bold,
    fontSize: 15,
    paddingHorizontal: 10,
    paddingBottom: 10,
  },
  navLink: { minHeight: 36, justifyContent: "center", paddingHorizontal: 10, borderRadius: 8 },
  navLinkText: {
    color: theme.colors.textSecondary,
    fontFamily: theme.font.semibold,
    fontSize: 13,
  },
  sections: { flex: 1, gap: 8 },
  sectionsWide: { flexDirection: "row", flexWrap: "wrap", alignItems: "flex-start", gap: 20 },
  section: { gap: 8 },
  sectionTitle: {
    color: theme.colors.textDim,
    fontSize: 12,
    fontFamily: theme.font.bold,
    letterSpacing: 1.2,
    marginTop: 10,
  },
  row: { flexDirection: "row", gap: theme.spacing.sm },
  langButton: {
    flex: 1,
    borderColor: theme.colors.border,
    borderWidth: 1,
    height: 44,
    justifyContent: "center",
    borderRadius: 9,
    alignItems: "center",
  },
  langButtonActive: { backgroundColor: theme.colors.selected, borderColor: theme.colors.selected },
  langButtonText: { color: theme.colors.text, fontFamily: theme.font.bold, fontSize: 14 },
  notice: { color: theme.colors.warning, fontSize: theme.font.size.sm },
  empty: { color: theme.colors.textMuted, fontSize: theme.font.size.sm },
  switchRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing.sm,
  },
  // `switchHint` is for a row; in a column its `flex: 1` would take the card's whole height.
  hint: { color: theme.colors.textSecondary, fontSize: 14, lineHeight: 20 },
  switchHint: { flex: 1, color: theme.colors.textSecondary, fontSize: 14, lineHeight: 20 },
  card: {
    backgroundColor: theme.colors.surface,
    borderColor: theme.colors.hairline,
    borderWidth: 1,
    borderRadius: theme.radius.card,
    padding: theme.spacing.md,
    gap: theme.spacing.xs,
  },
  cardLine: { color: theme.colors.textDim, fontFamily: theme.font.mono, fontSize: 11 },
  button: {
    backgroundColor: theme.colors.primary,
    minHeight: 48,
    borderRadius: theme.radius.small,
    paddingHorizontal: 12,
    justifyContent: "center",
    alignItems: "center",
    marginTop: theme.spacing.xs,
  },
  buttonText: {
    color: theme.colors.primaryText,
    fontSize: theme.font.size.md,
    fontWeight: theme.font.weight.medium,
  },
  dangerButton: {
    borderColor: theme.colors.danger,
    borderWidth: 1,
    minHeight: 48,
    borderRadius: theme.radius.card,
    paddingVertical: 12,
    alignItems: "center",
    marginTop: theme.spacing.md,
  },
  dangerButtonText: {
    color: theme.colors.danger,
    fontSize: theme.font.size.md,
    fontWeight: theme.font.weight.medium,
  },
  errorText: {
    color: theme.colors.danger,
    fontSize: theme.font.size.sm,
    textAlign: "center",
    marginTop: theme.spacing.xs,
  },
  version: {
    color: theme.colors.textFaint,
    fontFamily: theme.font.mono,
    fontSize: 11,
    textAlign: "center",
    marginTop: theme.spacing.lg,
  },
});
