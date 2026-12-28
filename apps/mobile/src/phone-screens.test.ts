// Source scans for the beta 2 phone screens (device-test fixes). Layout is not unit testable in
// a node run, so each test pins what the fix promised: labels and descriptions, 48 dp targets,
// the live language switch, the empty states and the status entry point.
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { STRINGS } from "./lib/i18n";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (...p: string[]) => readFileSync(join(ROOT, ...p), "utf8");

describe("Collaboration screen", () => {
  const source = read("app", "collab.tsx");
  it("shows labeled rows with a description each, not two bare buttons", () => {
    for (const key of ["chat", "calls", "work", "inbox"]) {
      expect(source).toContain(`collab.nav.${key}"`);
      expect(source).toContain(`collab.nav.${key}Desc"`);
      expect(STRINGS[`collab.nav.${key}` as keyof typeof STRINGS].ar).not.toBe("");
      expect(STRINGS[`collab.nav.${key}Desc` as keyof typeof STRINGS].en.length).toBeGreaterThan(
        10,
      );
    }
    expect(source).not.toMatch(/t\(language, "work\.open"\)\}<\/Text>\s*<\/TouchableOpacity>/);
    expect(source).toMatch(/<NavRow[\s\S]*icon="chat"/);
    expect(source).toMatch(/icon="inbox"/);
    expect(source).not.toMatch(/icon="send"/);
  });
  it("NavRow is one accessible 72 dp row with an icon, title, description and chevron", () => {
    const row = read("src", "components", "NavRow.tsx");
    expect(row).toMatch(/minHeight: 72/);
    expect(row).toMatch(/accessibilityLabel=\{`\$\{props\.title\}\. \$\{props\.description\}`\}/);
    expect(row).toMatch(/chevronEnd/);
  });
});

describe("People", () => {
  const source = read("app", "(tabs)", "people.tsx");
  it("has Chats, Calls, Groups and Threads segments at the top", () => {
    expect(source).toMatch(/PEOPLE_SEGMENTS\.map/);
    expect(source).toMatch(/<ThreadsList/);
    expect(source).toMatch(/people\.seg\./);
  });
  it("my avatar opens the status sheet, with the status in its label", () => {
    expect(source).toMatch(/<StatusSheet/);
    expect(source).toMatch(/status\.myAvatar/);
    expect(source).toMatch(/width: 48, height: 48/);
  });
});

describe("Changes", () => {
  const source = read("src", "screens", "ChangesScreen.tsx");
  it("says Changes covers the sessions open on the laptop, with a button to Sessions", () => {
    expect(source).toContain("changes.noOpenSessions");
    expect(source).toContain("changes.goToSessions");
    expect(source).toMatch(/router\.push\("\/sessions"\)/);
    expect(STRINGS["changes.noOpenSessions"].en).toMatch(/open on your laptop/);
  });
});

describe("language switch", () => {
  it("is applied by the root: strings, native RTL flag and the root view's direction", () => {
    const layout = read("app", "_layout.tsx");
    expect(layout).toMatch(/ApplyLanguageContext\.Provider/);
    expect(layout).toMatch(/direction: rootDirection\(language\)/);
    expect(layout).toMatch(/I18nManager\.forceRTL\(isRtl\(next\)\)/);
    expect(read("app", "settings.tsx")).toMatch(/onLanguageApplied: applyLanguage/);
  });
  it("no longer shows the restart notice", () => {
    expect(read("src", "screens", "SettingsSections.tsx")).not.toMatch(/restartToApply/);
  });
});

describe("session transcripts", () => {
  it("render markdown instead of raw ** and ---", () => {
    const source = read("src", "screens", "TranscriptView.tsx");
    expect(source).toMatch(/<MarkdownText/);
    expect(source).not.toMatch(/styles\.body\}>\s*\{withLrmPrefixes/);
  });
});

describe("Inbox", () => {
  it("has loading and failed states and 48 dp action buttons", () => {
    const source = read("app", "inbox.tsx");
    expect(source).toContain("inbox.loading");
    expect(source).toContain("inbox.loadFailed");
    expect(source).toMatch(/minHeight: 48/);
  });
});

describe("UX review fixes (phone lane)", () => {
  const people = read("app", "(tabs)", "people.tsx");
  it("People uses real icons, 48 dp targets, status avatars and a Groups empty state", () => {
    expect(people).not.toMatch(/[☎▶⌕]/);
    expect(people).toMatch(/<Icon name="search"/);
    expect(people).toMatch(/<Icon name="phone"/);
    expect(people).toMatch(/people\.noGroups/);
    expect(people).toMatch(/people\.unreadA11y/);
    expect(people).toMatch(/minHeight: 48/);
  });
  it("Settings: a 48 dp back button that mirrors, one switch look", () => {
    const settings = read("app", "settings.tsx");
    expect(settings).toMatch(/<Icon name="back"/);
    expect(settings).toMatch(/width: 48, height: 48/);
    const sections = read("src", "screens", "SettingsSections.tsx");
    expect(sections).not.toMatch(/<Switch\b/);
    expect(sections).toMatch(/<AppSwitch/);
  });
  it("Workspace uses the shared SegmentTabs", () => {
    expect(read("app", "(tabs)", "workspace.tsx")).toMatch(/<SegmentTabs\s+tall/);
  });
  it("the status sheet has the one-tap clear chip and per-status glyph dots", () => {
    const sheet = read("src", "components", "StatusSheet.tsx");
    expect(sheet).toMatch(/status\.clearMessage/);
    expect(sheet).toMatch(/<StatusIcon/);
  });
  it("the shared date and time picker keeps out-of-month days at AA contrast", () => {
    expect(read("src", "components", "DateTimePicker.tsx")).toMatch(
      /dayOut: \{ color: theme\.colors\.textMuted/,
    );
  });
});

describe("device-test layout fixes", () => {
  it("status rows centre glyph and title-over-hint as one 56 dp block", () => {
    const sheet = read("src", "components", "StatusSheet.tsx");
    expect(sheet).toMatch(/minHeight: 56/);
    expect(sheet).toMatch(/rowText: \{ flex: 1, minWidth: 0, justifyContent: "center" \}/);
    // The title must not flex: it pushed the hint to the bottom of the row.
    expect(sheet).toMatch(/rowName: \{[^}]*\}/);
    expect(sheet).not.toMatch(/rowName: \{[^}]*flex/);
  });
  it("People's segmented bar sits inside the 16 dp screen padding", () => {
    expect(read("app", "(tabs)", "people.tsx")).toMatch(/segments: \{ marginHorizontal: 16/);
  });
});

describe("device-test polish (part 2)", () => {
  it("the shared Sheet scrolls a tall body and keeps a bottom floor above the nav bar", () => {
    const sheet = read("src", "components", "Sheet.tsx");
    expect(sheet).toMatch(/<ScrollView/);
    expect(sheet).toMatch(/Math\.max\(insets\.bottom, Platform\.OS === "android" \? 16 : 0\)/);
  });
  it("the copy pill is skipped on Android 13+ (the system shows its own) and floats above controls", () => {
    const c = read("src", "screens", "chat", "Conversation.tsx");
    expect(c).toMatch(/Number\(Platform\.Version\) >= 33/);
    expect(c).toMatch(/bottom: 64/);
    expect(c).toMatch(/r\.key === `r:\$\{m\.id\}`/);
  });
  it("the voice waveform flexes and the duration keeps its width", () => {
    const a = read("src", "components", "chat", "AttachmentCard.tsx");
    expect(a).toMatch(/wave: \{[^}]*flex: 1,[^}]*minWidth: 0/);
    expect(a).toMatch(/flexShrink: 0/);
  });
  it("Workspace shows the title before the segmented bar", () => {
    const w = read("app", "(tabs)", "workspace.tsx");
    expect(w.indexOf("styles.titleRow")).toBeLessThan(
      w.indexOf("<SectionSwitch section={section} language={language} onPick={setSection} />"),
    );
  });
  it("the Calls page uses the compact date and Collaboration uses the shared Avatar", () => {
    expect(read("app", "call.tsx")).toMatch(/compactWhen\(r\.endedAt/);
    expect(read("app", "collab.tsx")).toMatch(/<Avatar/);
    expect(read("app", "collab.tsx")).not.toMatch(/"●"/);
  });
  it("Home's tool chips are 48 dp and a terminal asks first", () => {
    expect(read("src", "components", "ProjectToolRow.tsx")).toMatch(/minHeight: 48/);
    expect(read("app", "(tabs)", "dashboard.tsx")).toMatch(/home\.terminalConfirm/);
  });
});

describe("review thread replies", () => {
  it("render through the markdown path, never as raw text", () => {
    const source = read("app", "reviews", "[pr].tsx");
    expect(source).not.toContain("{reply.comment.body}");
    expect(source).toMatch(/collapsedBody\(reply\.comment\.body/);
  });
});

describe("which machine work runs on", () => {
  it("is said on Home, Sessions, Workspace, a chat and a terminal", () => {
    expect(read("app", "(tabs)", "dashboard.tsx")).toMatch(/where=\{where\}/);
    expect(read("app", "(tabs)", "sessions.tsx")).toMatch(/side: row\.side/);
    expect(read("app", "(tabs)", "workspace.tsx")).toMatch(/<MachineHeading/);
    for (const screen of ["SessionDetail.tsx", "TerminalPane.tsx"]) {
      expect(read("src", "screens", screen)).toMatch(/<WhereRow project=/);
    }
  });
  it("stays out of the way of the keyboard", () => {
    for (const screen of ["SessionDetail.tsx", "TerminalPane.tsx"]) {
      expect(read("src", "screens", screen)).toMatch(/keyboardHeight === 0 && <WhereRow/);
    }
  });
  it("is chosen when a session starts", () => {
    const sheet = read("src", "components", "NewSessionSheet.tsx");
    expect(sheet).toMatch(/where\.runsOn"/);
    expect(sheet).toMatch(/accessibilityRole="radiogroup"/);
  });
});
