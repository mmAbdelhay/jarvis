// Important 9: main.ts previously invented its own English-only lane of
// user-facing strings beside @jarvis/core's bilingual MESSAGES table
// (orchestrator.ts). The user's primary language is Arabic, so every
// string a person can actually see or hear must follow the same
// language-in, string-out pattern core already uses — not duplicate an
// English-only one.
//
// None of these events carry a language signal of their own (a hotkey
// collision is discovered at startup, before any utterance; a broken
// recording or transcription pipeline means no language was ever
// detected), so callers pass the user's configured primary language.
// The user's primary language, shared by both the main process (which
// picks it for strings fired before any utterance is heard, or after the
// language signal itself is lost) and the renderer (which cannot import
// main.ts — that would pull Electron into a browser-side bundle). This is
// the one definition both sides read; do not duplicate it.
//
// English by the user's own instruction ("make all default at english
// layout"). This is only the FALLBACK: it decides the chrome and any
// string fired before a language signal exists. It never overrides a
// detected utterance — an Arabic sentence still gets an Arabic reply, and
// Arabic session/project text still renders RTL via detectLanguage().
import type { FirebaseErrorCode } from "./core/push-firebase.js";
import type { PrerequisiteId } from "@jarvis/platform";
import type {
  BindKind,
  DesktopNoticeKind,
  RemoteErrorCode,
  RemoteProblem,
  RemoteStatus,
} from "@jarvis/remote";
import type { AuthChannel, CopyRefusal, PushKind } from "@jarvis/wire";
import type { RemoteWebState } from "./remote-web.js";
import type { RunningCounts, UpdateError } from "./updater.js";
import type { AwakeStatus } from "./keep-awake.js";
import type { TaskLoud } from "@jarvis/core";
import type * as Tracker from "@jarvis/core/tracker";
import type { TaskLineKey } from "./core/collab-tasks.js";
import type { NewTabKind } from "./new-tab-menu.js";

export const PRIMARY_LANGUAGE = "en";

// A literal token, never derived from the name being inserted — see the
// comment above remotePairWaiting for why splitting on the *template*
// rather than on the substituted string matters.
const NAME_PLACEHOLDER = "{name}";

const REMOTE_PAIR_WAITING_TEMPLATE: Record<"ar" | "en", string> = {
  en: `Waiting for you to confirm ${NAME_PLACEHOLDER}…`,
  ar: `بانتظار تأكيدك لجهاز «${NAME_PLACEHOLDER}»…`,
};

const REMOTE_CONFIRM_BODY_TEMPLATE: Record<"ar" | "en", string> = {
  en: `${NAME_PLACEHOLDER} is asking to pair with this machine. Once approved, it can run commands as you.`,
  ar: `يطلب الجهاز ${NAME_PLACEHOLDER} الاقتران بهذا الحاسوب. بعد الموافقة سيتمكن من تشغيل أوامر باسمك.`,
};

function splitOnNamePlaceholder(template: string): { before: string; after: string } {
  const index = template.indexOf(NAME_PLACEHOLDER);
  if (index === -1) return { before: template, after: "" };
  return {
    before: template.slice(0, index),
    after: template.slice(index + NAME_PLACEHOLDER.length),
  };
}

type Bi = { ar: string; en: string };

const TASK_UI = {
  shared: { en: "Shared", ar: "مشتركة" },
  fromLogin: { en: "from @{login}", ar: "من @{login}" },
  withLogin: { en: "with @{login}", ar: "مع @{login}" },
  waiting: { en: "waiting", ar: "بالانتظار" },
  cantReach: { en: "can't reach", ar: "لا يمكن الوصول" },
  shareWith: { en: "Share with…", ar: "شارك مع…" },
  makeOwner: { en: "Make owner", ar: "اجعله المالك" },
  stopSharing: { en: "Stop sharing", ar: "أوقف المشاركة" },
  addToTodos: { en: "Add to Todos", ar: "أضف إلى المهام" },
  fromChat: { en: "From chat", ar: "من المحادثة" },
  privateNotes: { en: "Private notes", ar: "ملاحظات خاصة" },
  tasks: { en: "Tasks", ar: "المهام" },
  waitingOnMe: { en: "Waiting on me", ar: "بانتظاري" },
  waitingOnThem: { en: "Waiting on them", ar: "بانتظارهم" },
  done: { en: "Done", ar: "منجزة" },
  owner: { en: "Owner", ar: "المالك" },
  makeLoginOwner: { en: "Make @{login} the owner", ar: "اجعل @{login} المالك" },
  confirmStop: { en: "Stop sharing for everyone?", ar: "إيقاف المشاركة للجميع؟" },
  you: { en: "you", ar: "أنت" },
  assignee: { en: "Assignee", ar: "المُسنَد إليه" },
  nobody: { en: "Nobody", ar: "لا أحد" },
  source: { en: "Source", ar: "المصدر" },
  stoppedSharing: { en: "Stopped sharing", ar: "توقفت المشاركة" },
  stoppedNote: {
    en: "Stopped sharing. This point is read-only.",
    ar: "توقفت المشاركة. هذه المهمة للقراءة فقط.",
  },
  replyInThread: { en: "Reply in thread", ar: "الرد في النقاش" },
  shareTitle: { en: 'Share "{title}"', ar: "مشاركة «{title}»" },
  shareSub: {
    en: "Posts a task card in the conversation you pick.",
    ar: "ينشر بطاقة مهمة في المحادثة التي تختارها.",
  },
  directMessage: { en: "Direct message", ar: "رسالة مباشرة" },
  group: { en: "Group", ar: "مجموعة" },
  noConversations: {
    en: "No conversations to share into yet.",
    ar: "لا محادثات للمشاركة فيها بعد.",
  },
  assignTo: { en: "Assign to", ar: "أسند إلى" },
  ownerMe: { en: "Me", ar: "أنا" },
  ownerAssignee: { en: "The assignee", ar: "المُسنَد إليه" },
  share: { en: "Share", ar: "شارك" },
  shareAnyway: { en: "Share anyway", ar: "شارك على أي حال" },
  deepTitle: { en: "Deeper sub-tasks stay private", ar: "المهام الفرعية الأعمق تبقى خاصة" },
  task: { en: "Task", ar: "مهمة" },
  statusLabel: { en: "Status", ar: "الحالة" },
  statusTodo: { en: "To do", ar: "للتنفيذ" },
  statusDoing: { en: "Doing", ar: "قيد التنفيذ" },
  statusBlocked: { en: "Blocked", ar: "معلّقة" },
  statusDone: { en: "Done", ar: "منجزة" },
  due: { en: "Due", ar: "الموعد" },
  fromYou: { en: "from you", ar: "منك" },
  waitingOnYou: { en: "Waiting on you", ar: "بانتظارك" },
  waitingOnLogin: { en: "Waiting on @{login}", ar: "بانتظار @{login}" },
  notDelivered: {
    en: "@{login} hasn't got this yet. It is delivered when they are back online.",
    ar: "لم تصل هذه إلى @{login} بعد. تُسلَّم عندما يعود متصلًا.",
  },
  openInTodos: { en: "Open in Todos", ar: "افتح في المهام" },
  assignEllipsis: { en: "Assign…", ar: "أسند…" },
  subTasks: { en: "Sub-tasks", ar: "المهام الفرعية" },
  addedToTodos: { en: "Added to Todos", ar: "أُضيفت إلى المهام" },
  open: { en: "Open", ar: "افتح" },
  noTasks: { en: "No tasks.", ar: "لا مهام." },
  deepBody: {
    en: "Only the first level of sub-tasks is shared. Deeper sub-tasks stay on your laptop and are not sent.",
    ar: "يُشارَك المستوى الأول من المهام الفرعية فقط. الأعمق يبقى على جهازك ولا يُرسَل.",
  },
} satisfies Record<string, Bi>;
export type TaskUiKey = keyof typeof TASK_UI;

const TASK_REFUSALS = {
  conv: { en: "You are not in that conversation.", ar: "لست في هذه المحادثة." },
  assignee: { en: "That person is not in the conversation.", ar: "هذا الشخص ليس في المحادثة." },
  unreachable: {
    en: "Jarvis cannot reach that person.",
    ar: "لا يستطيع جارفيس الوصول إلى هذا الشخص.",
  },
  shared: { en: "This point is already shared.", ar: "هذه المهمة مشتركة بالفعل." },
  subtask: {
    en: "A sub-task cannot be shared on its own.",
    ar: "لا يمكن مشاركة مهمة فرعية وحدها.",
  },
  deep: {
    en: "Only one level of sub-tasks is shared. Deeper ones stay private.",
    ar: "يُشارَك مستوى واحد من المهام الفرعية. الأعمق يبقى خاصًا.",
  },
  notShared: { en: "This point is not shared.", ar: "هذه المهمة غير مشتركة." },
  notOwner: { en: "Only the owner can do that.", ar: "المالك وحده يستطيع ذلك." },
  self: { en: "Sign in to share.", ar: "سجّل الدخول للمشاركة." },
  tooLarge: { en: "This point is too large to share.", ar: "هذه المهمة أكبر من أن تُشارَك." },
  title: { en: "The title is too long to share.", ar: "العنوان أطول من أن يُشارَك." },
  notes: { en: "The notes are too long to share.", ar: "الملاحظات أطول من أن تُشارَك." },
  subtasks: { en: "Too many sub-tasks to share.", ar: "المهام الفرعية أكثر من أن تُشارَك." },
  subTitle: {
    en: "A sub-task title is too long to share.",
    ar: "عنوان مهمة فرعية أطول من أن يُشارَك.",
  },
  tags: { en: "Too many tags to share.", ar: "الوسوم أكثر من أن تُشارَك." },
} satisfies Record<string, Bi>;
export type TaskRefusalReason = keyof typeof TASK_REFUSALS;

/** [English, Arabic] for each refusal of copy:* and sessionCopy:*. */
const COPY_REFUSALS: Record<CopyRefusal, readonly [string, string]> = {
  invalid: ["That request is not valid.", "هذا الطلب غير صالح."],
  "not-allowed": ["That is not allowed on this machine.", "هذا غير مسموح على هذا الجهاز."],
  "no-access": [
    "This project's access level does not allow that.",
    "مستوى الوصول لهذا المشروع لا يسمح بذلك.",
  ],
  "no-project": ["There is no such project here.", "لا يوجد مشروع بهذا الاسم هنا."],
  "not-a-repo": ["This project is not a git repository.", "هذا المشروع ليس مستودع git."],
  exists: ["A folder with that name is already there.", "يوجد مجلد بهذا الاسم بالفعل."],
  "not-found": ["That is no longer available. Start again.", "لم يعد ذلك متاحًا. ابدأ من جديد."],
  "too-large": ["That is too large to copy.", "هذا أكبر من أن يُنسخ."],
  "bad-hash": ["The data arrived damaged. Send it again.", "وصلت البيانات تالفة. أعد إرسالها."],
  "bad-bundle": [
    "The commits could not be read. Send the whole project again.",
    "تعذّرت قراءة الالتزامات. أرسل المشروع كاملًا من جديد.",
  ],
  nothing: ["There is nothing to copy.", "لا يوجد ما يُنسخ."],
  dirty: ["Commit or discard your changes first.", "احفظ تغييراتك في التزام أو تجاهلها أولًا."],
  conflicts: ["Merging would cause conflicts.", "الدمج سيسبب تعارضات."],
  detached: ["No branch is checked out.", "لا يوجد فرع مفعّل حاليًا."],
  "branch-exists": ["A branch with that name already exists.", "يوجد فرع بهذا الاسم بالفعل."],
  moved: [
    "The branch changed since you looked. Look again.",
    "تغيّر الفرع منذ اطّلعت عليه. راجعه من جديد.",
  ],
  unsent: ["Some commits are only on this phone.", "بعض الالتزامات موجودة على هذا الهاتف فقط."],
  uncommitted: ["There are changes that are not committed.", "هناك تغييرات لم تُحفظ في التزام."],
  running: ["That conversation is still running.", "هذه المحادثة ما زالت تعمل."],
  "choose-agent": ["Choose which Claude account gets it.", "اختر حساب Claude الذي سيستلمها."],
  "no-gh": ["gh is not signed in to that GitHub account.", "أداة gh غير مسجّلة الدخول بهذا الحساب."],
  busy: ["Claude is still working on this project.", "ما زال Claude يعمل على هذا المشروع."],
  question: [
    "Claude is waiting for your answer in this project.",
    "ينتظر Claude إجابتك في هذا المشروع.",
  ],
  "mid-merge": [
    "A merge or rebase is not finished here. Finish or cancel it first.",
    "يوجد دمج أو إعادة تأسيس لم يكتمل هنا. أكمله أو ألغه أولًا.",
  ],
  "in-the-way": [
    "Files that git does not know are in the way here. Move or rename them first.",
    "توجد ملفات لا يعرفها git في الطريق. انقلها أو غيّر أسماءها أولًا.",
  ],
  failed: ["That did not work.", "تعذّر تنفيذ ذلك."],
};

export const MESSAGES = {
  // copy:* and sessionCopy:* (moving projects and conversations to the phone and back).
  copyRefused: (language: "ar" | "en", reason: CopyRefusal): string =>
    COPY_REFUSALS[reason][language === "ar" ? 1 : 0],
  copyPlainClaude: (language: "ar" | "en"): string =>
    language === "ar"
      ? "لا يمكن تجهيز وكيل هذا المشروع على الهاتف، لذا سيُستخدم claude العادي."
      : "This project's agent cannot be set up on the phone, so it uses plain claude.",
  copyKeptBoth: (language: "ar" | "en"): string =>
    language === "ar"
      ? "المحادثة الموجودة هنا أحدث أو مختلفة، فاحتُفظ بالاثنتين."
      : "The conversation here is newer or different, so both were kept.",
  planPanelLabel: (language: "ar" | "en"): string =>
    language === "ar" ? "لوحة الخطة" : "Plan panel",
  // Task 8 fix round 1: the palette's own toggle for it — the file
  // sidebar's matching action stays a plain English literal in
  // terminal-pane.ts (that one is out of scope here), but this one is new
  // and goes through MESSAGES from the start.
  explorerToggle: (language: "ar" | "en"): string =>
    language === "ar" ? "تبديل الشريط الجانبي للملفات" : "Toggle file sidebar",
  terminalClearButton: (language: "ar" | "en"): string =>
    language === "ar" ? "مسح الطرفية" : "Clear terminal",
  agentSwitchLabel: (language: "ar" | "en"): string =>
    language === "ar" ? "عرض الوكيل" : "Agent view",
  agentChatTab: (language: "ar" | "en"): string => (language === "ar" ? "محادثة" : "Chat"),
  agentTermTab: (language: "ar" | "en"): string => (language === "ar" ? "الطرفية" : "Term"),
  agentChatFeedLabel: (language: "ar" | "en"): string =>
    language === "ar" ? "المحادثة" : "Conversation",
  agentChatEmpty: (language: "ar" | "en"): string =>
    language === "ar" ? "لا توجد رسائل بعد." : "No messages yet.",
  agentChatWorking: (language: "ar" | "en"): string => (language === "ar" ? "يعمل…" : "Working…"),
  agentChatQuestionLabel: (language: "ar" | "en"): string =>
    language === "ar" ? "سؤال من الوكيل" : "Question from the agent",
  agentChatComposer: (language: "ar" | "en"): string =>
    language === "ar" ? "اكتب رسالة للوكيل…" : "Message the agent…",
  agentChatSend: (language: "ar" | "en"): string => (language === "ar" ? "إرسال" : "Send"),
  agentChatNeedsTerm: (language: "ar" | "en"): string =>
    language === "ar" ? "الوكيل يسأل شيئاً." : "The agent is asking something.",
  agentChatNeedsTermButton: (language: "ar" | "en"): string =>
    language === "ar" ? "افتح الطرفية" : "Switch to Term",
  // The Office (office-activity.ts): a desktop notification when an agent
  // raises a hand. The title names the project (or the Lounge); the body is
  // the agent's name only — never the question.
  officeMenuLabel: (language: "ar" | "en"): string =>
    language === "ar" ? "عروض مساحة العمل" : "Workspace views",
  officeMoreLabel: (language: "ar" | "en"): string =>
    language === "ar" ? "عروض مساحة العمل" : "Workspace views",
  officeMoreLabelHands: (hands: number, language: "ar" | "en"): string =>
    language === "ar"
      ? `عروض مساحة العمل، ${hands} أيدٍ مرفوعة`
      : `Workspace views, ${hands} ${hands === 1 ? "hand" : "hands"} raised`,
  officeMenuTabs: (language: "ar" | "en"): string => (language === "ar" ? "التبويبات" : "Tabs"),
  officeMenuOffice: (language: "ar" | "en"): string => (language === "ar" ? "المكتب" : "Office"),
  // The Office view (renderer/office-view.ts).
  officeTitle: (language: "ar" | "en"): string => (language === "ar" ? "المكتب" : "Office"),
  officeShowAll: (language: "ar" | "en"): string =>
    language === "ar" ? "إظهار المكتب كله" : "Show whole office",
  officeProjectsHint: (language: "ar" | "en"): string =>
    language === "ar" ? "المشاريع، والأيدي المرفوعة أولاً" : "Projects, raised hands first",
  officeSidebarLabel: (language: "ar" | "en"): string =>
    language === "ar" ? "مشاريع المكتب" : "Office projects",
  officeStageLabel: (language: "ar" | "en"): string =>
    language === "ar" ? "أرضية المكتب" : "Office floor",
  officeMinimapLabel: (language: "ar" | "en"): string =>
    language === "ar" ? "خريطة مصغرة للمكتب" : "Office minimap",
  officeSummary: (
    employees: number,
    open: number,
    closed: number,
    language: "ar" | "en",
  ): string =>
    language === "ar"
      ? `${employees} موظفاً، ${open} مشاريع مفتوحة، ${closed} مغلقة`
      : `${employees} ${employees === 1 ? "employee" : "employees"}, ${open} open ${open === 1 ? "project" : "projects"}, ${closed} closed`,
  officeHandsPill: (hands: number, language: "ar" | "en"): string =>
    language === "ar" ? `${hands} أيدٍ مرفوعة` : `${hands} ${hands === 1 ? "hand" : "hands"} raised`,
  officeHandsText: (hands: number, language: "ar" | "en"): string =>
    language === "ar"
      ? `${hands} ${hands === 1 ? "يد" : "أيدٍ"}`
      : `${hands} ${hands === 1 ? "hand" : "hands"}`,
  officeClosedWord: (language: "ar" | "en"): string => (language === "ar" ? "مغلق" : "closed"),
  officeZoomIn: (language: "ar" | "en"): string => (language === "ar" ? "تكبير" : "Zoom in"),
  officeZoomOut: (language: "ar" | "en"): string => (language === "ar" ? "تصغير" : "Zoom out"),
  officeEmptyTitle: (language: "ar" | "en"): string =>
    language === "ar" ? "لا أحد هنا بعد" : "Nobody is in yet",
  officeEmptyAction: (language: "ar" | "en"): string =>
    language === "ar" ? "افتح تبويباً" : "Open a tab",
  officePose: (pose: string, language: "ar" | "en"): string => {
    const names: Record<string, [string, string]> = {
      typing: ["working", "يعمل"],
      hand: ["needs you", "يحتاجك"],
      idle: ["idle", "خامل"],
      walking: ["arriving", "يصل"],
      done: ["done", "انتهى"],
      dead: ["stopped", "توقف"],
      asleep: ["asleep", "نائم"],
    };
    const pair = names[pose] ?? names["idle"] ?? ["idle", "خامل"];
    return language === "ar" ? pair[1] : pair[0];
  },
  officeKind: (kind: string, language: "ar" | "en"): string => {
    const names: Record<string, [string, string]> = {
      claude: ["Claude", "Claude"],
      codex: ["Codex", "Codex"],
      copilot: ["Copilot", "Copilot"],
      agent: ["Agent", "وكيل"],
      terminal: ["Terminal", "طرفية"],
      editor: ["Editor", "محرر"],
      browser: ["Browser", "متصفح"],
      database: ["Database", "قاعدة بيانات"],
      api: ["API", "API"],
      cluster: ["Cluster", "عنقود"],
      docker: ["Docker", "Docker"],
      chat: ["Chat", "دردشة"],
    };
    const pair = names[kind] ?? names["agent"] ?? ["Agent", "وكيل"];
    return language === "ar" ? pair[1] : pair[0];
  },
  officeSeatLabel: (
    kind: string,
    label: string,
    room: string,
    pose: string,
    language: "ar" | "en",
  ): string =>
    language === "ar"
      ? `${MESSAGES.officeKind(kind, language)}: ${label} في ${room}، ${MESSAGES.officePose(pose, language)}`
      : `${MESSAGES.officeKind(kind, language)}: ${label} in ${room}, ${MESSAGES.officePose(pose, language)}`,
  officeRoomLabel: (name: string, count: number, hands: number, language: "ar" | "en"): string =>
    language === "ar"
      ? `${name}، ${count} موظفاً${hands > 0 ? `، ${hands} أيدٍ مرفوعة` : ""}`
      : `${name}, ${count} ${count === 1 ? "employee" : "employees"}${hands > 0 ? `, ${hands} ${hands === 1 ? "hand" : "hands"} raised` : ""}`,
  officeCardProject: (language: "ar" | "en"): string => (language === "ar" ? "المشروع" : "Project"),
  officeCardAgent: (language: "ar" | "en"): string => (language === "ar" ? "الوكيل" : "Agent"),
  officeCardDoing: (language: "ar" | "en"): string => (language === "ar" ? "يفعل" : "Doing"),
  officeCardLast: (language: "ar" | "en"): string => (language === "ar" ? "آخر عمل" : "Last"),
  officeCardBranch: (language: "ar" | "en"): string => (language === "ar" ? "الفرع" : "Branch"),
  officeCardChanges: (language: "ar" | "en"): string =>
    language === "ar" ? "التغييرات" : "Changes",
  officeCardLastActive: (language: "ar" | "en"): string =>
    language === "ar" ? "آخر نشاط" : "Last active",
  officeCardQuestion: (language: "ar" | "en"): string =>
    language === "ar" ? "السؤال" : "Question",
  officeCardOpenTab: (language: "ar" | "en"): string =>
    language === "ar" ? "انقر لفتح هذا التبويب" : "Click to open this tab",
  officeCardOpenPane: (language: "ar" | "en"): string =>
    language === "ar" ? "انقر لفتح هذه اللوحة" : "Click to open this pane",
  officeCardOpenSession: (language: "ar" | "en"): string =>
    language === "ar" ? "انقر لفتح هذه الجلسة" : "Click to open this session",
  officePreviewUnavailable: (language: "ar" | "en"): string =>
    language === "ar" ? "المعاينة غير متاحة" : "Preview unavailable",
  officePreviewAsleep: (language: "ar" | "en"): string =>
    language === "ar" ? "لا معاينة أثناء النوم" : "No preview while asleep",
  officePreviewPane: (index: number, language: "ar" | "en"): string =>
    language === "ar" ? `اللوحة ${index}` : `Pane ${index}`,
  officePreviewScreen: (language: "ar" | "en"): string =>
    language === "ar" ? "الشاشة الآن" : "Screen right now",
  officeLounge: (language: "ar" | "en"): string => (language === "ar" ? "الاستراحة" : "Lounge"),
  officeHandTitle: (project: string, language: "ar" | "en"): string =>
    language === "ar" ? `رُفعت يد في ${project}` : `Hand raised in ${project}`,
  officeAnAgent: (language: "ar" | "en"): string => (language === "ar" ? "وكيل" : "An agent"),
  agentChatModeDefault: (language: "ar" | "en"): string =>
    language === "ar" ? "افتراضي" : "Default",
  agentChatModeAuto: (language: "ar" | "en"): string => (language === "ar" ? "تلقائي" : "Auto"),
  agentChatModePlan: (language: "ar" | "en"): string => (language === "ar" ? "خطة" : "Plan"),
  agentChatModeAcceptEdits: (language: "ar" | "en"): string =>
    language === "ar" ? "قبول التعديلات" : "Accept edits",
  agentChatSendPrompt: (language: "ar" | "en"): string =>
    language === "ar"
      ? "الوكيل ينتظر إجابة. أجب عنه أولاً."
      : "The agent is waiting for an answer. Answer it first.",
  agentChatSendDraft: (language: "ar" | "en"): string =>
    language === "ar"
      ? "في صندوق الوكيل نص مكتوب بالفعل. امسحه في الطرفية أولاً."
      : "The agent's own input line already has typed text. Clear it in Term first.",
  agentChatSendGone: (language: "ar" | "en"): string =>
    language === "ar"
      ? "لا يعمل أي وكيل في هذه اللوحة بعد الآن."
      : "No agent is running in this pane any more.",
  agentChatSendInvalid: (language: "ar" | "en"): string =>
    language === "ar" ? "الرسالة فارغة أو طويلة جداً." : "That message is empty or too long.",
  agentChatSendFailed: (language: "ar" | "en"): string =>
    language === "ar" ? "تعذر الإرسال. حاول مرة أخرى." : "Could not send. Try again.",
  agentChatAnswerGone: (language: "ar" | "en"): string =>
    language === "ar" ? "هذا السؤال لم يعد مفتوحاً." : "That question is no longer open.",
  agentChatAnswerChanged: (language: "ar" | "en"): string =>
    language === "ar"
      ? "تغيّر السؤال. اقرأه واختر مجدداً."
      : "The question changed. Read it and choose again.",
  agentChatAgentDone: (language: "ar" | "en"): string => (language === "ar" ? "انتهى" : "Done"),
  agentChatAgentDoneIn: (language: "ar" | "en"): string =>
    language === "ar" ? "انتهى خلال {time}" : "Done in {time}",
  agentChatAgentFailed: (language: "ar" | "en"): string => (language === "ar" ? "فشل" : "Failed"),
  agentChatAgentRunning: (language: "ar" | "en"): string =>
    language === "ar" ? "يعمل" : "Running",
  agentChatAgentRunningFor: (language: "ar" | "en"): string =>
    language === "ar" ? "يعمل منذ {time}" : "Running {time}",
  agentChatAttach: (language: "ar" | "en"): string =>
    language === "ar" ? "إرفاق ملفات" : "Attach files",
  agentChatAttachFailed: (language: "ar" | "en"): string =>
    language === "ar" ? "تعذر إرفاق الملف." : "The file could not be attached.",
  agentChatAttachInvalid: (language: "ar" | "en"): string =>
    language === "ar"
      ? "لا يمكن إرفاق هذا النوع من الملفات."
      : "That file type cannot be attached.",
  agentChatAttachTooLarge: (language: "ar" | "en"): string =>
    language === "ar" ? "هذا الملف أكبر من 25 ميغابايت." : "That file is over 25 MB.",
  agentChatAttachTooMany: (language: "ar" | "en"): string =>
    language === "ar" ? "يمكن إرفاق {n} ملفات كحد أقصى." : "At most {n} files can be attached.",
  agentChatBusyNoQueue: (language: "ar" | "en"): string =>
    language === "ar"
      ? "لا يستقبل هذا الوكيل رسائل أثناء عمله. انتظره أو أوقفه."
      : "This agent cannot take a message while it works. Wait for it or stop it.",
  agentChatChipContext: (language: "ar" | "en"): string =>
    language === "ar" ? "السياق" : "Context",
  agentChatChipOf: (language: "ar" | "en"): string =>
    language === "ar" ? "{done} من {total}" : "{done} of {total}",
  agentChatChipTodo: (language: "ar" | "en"): string => (language === "ar" ? "المهام" : "To-do"),
  agentChatCommandBusy: (language: "ar" | "en"): string =>
    language === "ar"
      ? "الوكيل يعمل. حاول مجدداً عندما يتوقف."
      : "The agent is working. Try again when it stops.",
  agentChatCommandInvalid: (language: "ar" | "en"): string =>
    language === "ar" ? "لا يمكن إرسال هذا الأمر." : "That command cannot be sent.",
  agentChatComposerLabel: (language: "ar" | "en"): string =>
    language === "ar" ? "رسالة إلى الوكيل" : "Message to the agent",
  agentChatComposerLocked: (language: "ar" | "en"): string =>
    language === "ar"
      ? "الوكيل يسأل سؤالاً. أجب عنه أعلاه."
      : "The agent is asking a question. Answer it above.",
  agentChatCommandsCount: (language: "ar" | "en"): string =>
    language === "ar" ? "{n} أمر" : "{n} commands",
  agentChatCommandsOne: (language: "ar" | "en"): string =>
    language === "ar" ? "أمر واحد" : "1 command",
  agentChatSourceAccount: (language: "ar" | "en"): string =>
    language === "ar" ? "الحساب" : "Account",
  agentChatSourceBuiltIn: (language: "ar" | "en"): string =>
    language === "ar" ? "مدمج" : "Built-in",
  agentChatSourcePlugin: (language: "ar" | "en"): string =>
    language === "ar" ? "إضافة" : "Plugin",
  agentChatSourceProject: (language: "ar" | "en"): string =>
    language === "ar" ? "المشروع" : "Project",
  agentChatSourceSkill: (language: "ar" | "en"): string => (language === "ar" ? "مهارة" : "Skill"),
  agentChatContextLeft: (language: "ar" | "en"): string =>
    language === "ar" ? "السياق: متبقٍ {n}" : "Context {n} left",
  agentChatContextUsed: (language: "ar" | "en"): string =>
    language === "ar" ? "السياق: استُخدم {n} رمزاً" : "Context {n} tokens used",
  agentChatCopied: (language: "ar" | "en"): string => (language === "ar" ? "تم النسخ" : "Copied"),
  agentChatCopy: (language: "ar" | "en"): string => (language === "ar" ? "نسخ" : "Copy"),
  agentChatDictate: (language: "ar" | "en"): string =>
    language === "ar" ? "إملاء بالصوت" : "Dictate",
  agentChatDictateFinish: (language: "ar" | "en"): string =>
    language === "ar" ? "إنهاء الإملاء" : "Finish dictation",
  agentChatDictateTip: (language: "ar" | "en"): string =>
    language === "ar" ? "{label}، {keys}" : "{label} ({keys})",
  agentChatDictateRecording: (language: "ar" | "en"): string =>
    language === "ar" ? "جارٍ التسجيل" : "Recording",
  agentChatDictateDone: (language: "ar" | "en"): string => (language === "ar" ? "تم" : "Done"),
  agentChatDictateCancel: (language: "ar" | "en"): string =>
    language === "ar" ? "إلغاء" : "Cancel",
  agentChatDictateWriting: (language: "ar" | "en"): string =>
    language === "ar" ? "جارٍ الكتابة…" : "Writing it down…",
  agentChatDictateStarted: (language: "ar" | "en"): string =>
    language === "ar"
      ? "بدأ التسجيل. اضغط تم عند الانتهاء."
      : "Recording started. Choose Done when you finish.",
  agentChatDictateInserted: (language: "ar" | "en"): string =>
    language === "ar" ? "أُضيف النص إلى الرسالة." : "The text was added to your message.",
  agentChatDictateBusy: (language: "ar" | "en"): string =>
    language === "ar"
      ? "الميكروفون مشغول الآن. حاول بعد قليل."
      : "The microphone is busy. Try again in a moment.",
  agentChatDictateSilence: (language: "ar" | "en"): string =>
    language === "ar"
      ? "لم يُسمع شيء. تحقق من الميكروفون وإذنه."
      : "Nothing heard. Check the microphone and its permission.",
  agentChatDictateFailed: (language: "ar" | "en"): string =>
    language === "ar"
      ? "فشل الإملاء. تحقق من الميكروفون وإذنه ثم حاول مرة أخرى."
      : "Dictation failed. Check the microphone and its permission, then try again.",
  agentChatDictateNoRecorder: (language: "ar" | "en"): string =>
    language === "ar"
      ? "تعذّر على الإملاء العثور على ffmpeg. انظر الإعدادات > الأدوات."
      : "Dictation could not find ffmpeg. See Settings > Tools.",
  agentChatDictateNoWhisper: (language: "ar" | "en"): string =>
    language === "ar"
      ? "تعذّر على الإملاء العثور على whisper أو نموذجه. انظر الإعدادات > الأدوات."
      : "Dictation could not find whisper or its model. See Settings > Tools.",
  agentChatCurrent: (language: "ar" | "en"): string => (language === "ar" ? "الحالي" : "Current"),
  agentChatDeriving: (language: "ar" | "en"): string =>
    language === "ar" ? "جارٍ قراءة الجلسة كاملة…" : "Reading the whole session…",
  agentChatDetails: (language: "ar" | "en"): string => (language === "ar" ? "التفاصيل" : "Details"),
  agentChatDiffLines: (language: "ar" | "en"): string =>
    language === "ar" ? "التغييرات، {n} سطراً" : "Changes, {n} lines",
  agentChatEventAgentDone: (language: "ar" | "en"): string =>
    language === "ar" ? "أنهى وكيل فرعي عمله" : "A sub-agent finished",
  agentChatEventAgentDoneNamed: (language: "ar" | "en"): string =>
    language === "ar" ? "أنهى {label} عمله" : "{label} finished",
  agentChatEventCompacted: (language: "ar" | "en"): string =>
    language === "ar" ? "جرى تلخيص المحادثة" : "Conversation compacted",
  agentChatEventInterrupted: (language: "ar" | "en"): string =>
    language === "ar" ? "أُوقف" : "Interrupted",
  agentChatGroupRead1: (language: "ar" | "en"): string =>
    language === "ar" ? "قرأ ملفاً واحداً" : "Read 1 file",
  agentChatGroupReadN: (language: "ar" | "en"): string =>
    language === "ar" ? "قرأ {n} ملفات" : "Read {n} files",
  agentChatGroupSearch1: (language: "ar" | "en"): string =>
    language === "ar" ? "بحث مرة واحدة" : "searched once",
  agentChatGroupSearchN: (language: "ar" | "en"): string =>
    language === "ar" ? "بحث {n} مرات" : "searched {n} times",
  agentChatHidePanel: (language: "ar" | "en"): string =>
    language === "ar" ? "إخفاء اللوحة" : "Hide panel",
  agentChatHideTerminal: (language: "ar" | "en"): string =>
    language === "ar" ? "إخفاء الطرفية" : "Hide terminal",
  agentChatImages: (language: "ar" | "en"): string =>
    language === "ar" ? "{n} صورة مرفقة" : "{n} image(s) attached",
  agentChatJumpLatest: (language: "ar" | "en"): string =>
    language === "ar" ? "الانتقال إلى الأحدث" : "Jump to latest",
  agentChatLoadOlder: (language: "ar" | "en"): string =>
    language === "ar" ? "تحميل رسائل أقدم" : "Load older messages",
  agentChatLoadingOlder: (language: "ar" | "en"): string =>
    language === "ar" ? "جارٍ تحميل رسائل أقدم…" : "Loading older messages…",
  agentChatModeDraft: (language: "ar" | "en"): string =>
    language === "ar"
      ? "امسح سطر إدخال الوكيل في الطرفية قبل تغيير الوضع."
      : "Clear the agent's input line in Term before changing mode.",
  agentChatModeMenu: (language: "ar" | "en"): string => (language === "ar" ? "الوضع" : "Mode"),
  agentChatModeNoteAcceptEdits: (language: "ar" | "en"): string =>
    language === "ar" ? "يعدّل دون سؤال" : "Edits without asking",
  agentChatModeNoteAuto: (language: "ar" | "en"): string =>
    language === "ar" ? "يقرر بنفسه" : "Decides for itself",
  agentChatModeNoteDefault: (language: "ar" | "en"): string =>
    language === "ar" ? "يسأل قبل كل تغيير" : "Asks before each change",
  agentChatModeNotePlan: (language: "ar" | "en"): string =>
    language === "ar" ? "قراءة فقط" : "Reads only",
  agentChatModeStuck: (language: "ar" | "en"): string =>
    language === "ar"
      ? "لم يتغير الوضع. حاول مجدداً أو استخدم الطرفية."
      : "The mode did not change. Try again or use Term.",
  agentChatModeUnreadable: (language: "ar" | "en"): string =>
    language === "ar"
      ? "لا يمكن قراءة الوضع من الشاشة الآن."
      : "The mode cannot be read from the screen right now.",
  agentChatModeUnsupported: (language: "ar" | "en"): string =>
    language === "ar" ? "لا يملك هذا الوكيل وضعاً للتبديل." : "This agent has no mode to switch.",
  agentChatModel: (language: "ar" | "en"): string => (language === "ar" ? "النموذج" : "Model"),
  agentChatModelMenu: (language: "ar" | "en"): string => (language === "ar" ? "النموذج" : "Model"),
  agentChatNeedsAnswer: (language: "ar" | "en"): string =>
    language === "ar" ? "يحتاج إجابتك" : "Needs your answer",
  agentChatNoSuggestions: (language: "ar" | "en"): string =>
    language === "ar" ? "لا شيء مطابق." : "Nothing matches.",
  agentChatOpenFailed: (language: "ar" | "en"): string =>
    language === "ar" ? "تعذر فتح هذا الملف." : "That file could not be opened.",
  agentChatOpenFile: (language: "ar" | "en"): string => (language === "ar" ? "فتح" : "Open"),
  agentChatOutput: (language: "ar" | "en"): string => (language === "ar" ? "الخرج" : "Output"),
  agentChatOutputCut: (language: "ar" | "en"): string =>
    language === "ar" ? "تم اختصار الخرج." : "The output was shortened.",
  agentChatPanelAgents: (language: "ar" | "en"): string =>
    language === "ar" ? "الوكلاء الفرعيون" : "Sub-agents",
  agentChatPanelFiles: (language: "ar" | "en"): string =>
    language === "ar" ? "الملفات المعدّلة" : "Changed files",
  agentChatPanelLabel: (language: "ar" | "en"): string =>
    language === "ar" ? "تفاصيل الجلسة" : "Session details",
  agentChatPanelTodo: (language: "ar" | "en"): string =>
    language === "ar" ? "المهام، {done} من {total}" : "To-do, {done} of {total}",
  agentChatProgress: (language: "ar" | "en"): string =>
    language === "ar" ? "التقدم {done} من {total}" : "Progress {done} of {total}",
  agentChatProgressItem: (language: "ar" | "en"): string =>
    language === "ar" ? "التقدم {done} من {total}: {item}" : "Progress {done} of {total}: {item}",
  agentChatProgressAllDone: (language: "ar" | "en"): string =>
    language === "ar" ? "اكتملت كل المهام" : "All done",
  agentChatQuestionDetails: (language: "ar" | "en"): string =>
    language === "ar" ? "ما سأله الوكيل" : "What the agent asked",
  agentChatQuestionInTerm: (language: "ar" | "en"): string =>
    language === "ar" ? "أجب عنه في الطرفية أدناه." : "Answer it in the terminal below.",
  agentChatQuestionMulti: (language: "ar" | "en"): string =>
    language === "ar" ? "عدة اختيارات" : "Several choices",
  agentChatQueue: (language: "ar" | "en"): string =>
    language === "ar" ? "إضافة للطابور" : "Queue",
  agentChatReadFailed: (language: "ar" | "en"): string =>
    language === "ar"
      ? "تعذرت قراءة الوكيل الآن. يُعرض آخر عرض."
      : "Could not read the agent just now. Showing the last view.",
  agentChatRemoveAttachment: (language: "ar" | "en"): string =>
    language === "ar" ? "إزالة {name}" : "Remove {name}",
  agentChatSearchClose: (language: "ar" | "en"): string =>
    language === "ar" ? "إغلاق البحث" : "Close search",
  agentChatSearchCount: (language: "ar" | "en"): string =>
    language === "ar" ? "{n} من {total}" : "{n} of {total}",
  agentChatSearchLabel: (language: "ar" | "en"): string =>
    language === "ar" ? "البحث في هذه المحادثة" : "Search this chat",
  agentChatSearchLoading: (language: "ar" | "en"): string =>
    language === "ar" ? "جارٍ تحميل رسائل أقدم للبحث…" : "Loading older messages to search…",
  agentChatSearchNext: (language: "ar" | "en"): string =>
    language === "ar" ? "النتيجة التالية" : "Next match",
  agentChatSearchNone: (language: "ar" | "en"): string =>
    language === "ar" ? "لا نتائج" : "No matches",
  agentChatSearchOpen: (language: "ar" | "en"): string =>
    language === "ar" ? "البحث في هذه المحادثة" : "Search this chat",
  agentChatSearchPlaceholder: (language: "ar" | "en"): string =>
    language === "ar" ? "بحث" : "Search",
  agentChatSearchPrevious: (language: "ar" | "en"): string =>
    language === "ar" ? "النتيجة السابقة" : "Previous match",
  agentChatSearchStop: (language: "ar" | "en"): string => (language === "ar" ? "إيقاف" : "Stop"),
  agentChatSearchStopped: (language: "ar" | "en"): string =>
    language === "ar"
      ? "توقف قبل بداية المحادثة."
      : "Stopped before the start of the conversation.",
  agentChatShowAll: (language: "ar" | "en"): string =>
    language === "ar" ? "عرض كل {n} سطراً" : "Show all {n} lines",
  agentChatShowLess: (language: "ar" | "en"): string =>
    language === "ar" ? "عرض أقل" : "Show less",
  agentChatShowPanel: (language: "ar" | "en"): string =>
    language === "ar" ? "إظهار اللوحة" : "Show panel",
  agentChatShowTerminal: (language: "ar" | "en"): string =>
    language === "ar" ? "إظهار الطرفية" : "Show terminal",
  agentChatContextPercent: (language: "ar" | "en"): string =>
    language === "ar" ? "السياق: استُخدم {n}" : "Context {n} used",
  agentChatFieldAccount: (language: "ar" | "en"): string =>
    language === "ar" ? "الحساب" : "Account",
  agentChatFieldBranch: (language: "ar" | "en"): string => (language === "ar" ? "الفرع" : "Branch"),
  agentChatFieldFolder: (language: "ar" | "en"): string =>
    language === "ar" ? "المجلد" : "Folder",
  agentChatListShowAll: (language: "ar" | "en"): string =>
    language === "ar" ? "عرض الكل ({n})" : "Show all {n}",
  agentChatShowFewer: (language: "ar" | "en"): string =>
    language === "ar" ? "عرض أقل" : "Show fewer",
  agentChatShowDone: (language: "ar" | "en"): string =>
    language === "ar" ? "عرض المنجزة ({n})" : "Show {n} done",
  agentChatSummaryRunning: (language: "ar" | "en"): string =>
    language === "ar" ? "{n} قيد التشغيل" : "{n} running",
  agentChatSummaryDone: (language: "ar" | "en"): string =>
    language === "ar" ? "{n} منتهية" : "{n} done",
  agentChatSummaryFailed: (language: "ar" | "en"): string =>
    language === "ar" ? "{n} فاشلة" : "{n} failed",
  agentChatPanelRaw: (language: "ar" | "en"): string =>
    language === "ar" ? "سطر الحالة" : "Status line",
  agentChatPanelSession: (language: "ar" | "en"): string =>
    language === "ar" ? "الجلسة" : "Session",
  agentChatValueLeft: (language: "ar" | "en"): string =>
    language === "ar" ? "متبقٍ {n}" : "{n} left",
  agentChatValueTokens: (language: "ar" | "en"): string =>
    language === "ar" ? "استُخدم {n} رمزاً" : "{n} tokens used",
  agentChatValueUsed: (language: "ar" | "en"): string =>
    language === "ar" ? "استُخدم {n}" : "{n} used",
  agentChatLimitAlmostOut: (language: "ar" | "en"): string =>
    language === "ar" ? "أوشك على النفاد" : "Almost out",
  agentChatLimitHigh: (language: "ar" | "en"): string => (language === "ar" ? "مرتفع" : "High"),
  agentChatLimitResets: (language: "ar" | "en"): string =>
    language === "ar" ? "يتجدد {when}" : "resets {when}",
  agentChatLimitUsed: (language: "ar" | "en"): string =>
    language === "ar" ? "استُخدم {n}%" : "{n}% used",
  agentChatPanelLimits: (language: "ar" | "en"): string =>
    language === "ar" ? "حدود الاستخدام" : "Usage limits",
  agentChatStatusLabel: (language: "ar" | "en"): string =>
    language === "ar" ? "حالة الوكيل" : "Agent status",
  agentChatStop: (language: "ar" | "en"): string => (language === "ar" ? "إيقاف" : "Stop"),
  agentChatStopDraft: (language: "ar" | "en"): string =>
    language === "ar"
      ? "في سطر إدخال الوكيل نص، فلا يمكن معرفة إن كان يعمل. امسحه في الطرفية."
      : "The agent's input line has text, so it cannot be told whether it is working. Clear it in Term.",
  agentChatStopFailed: (language: "ar" | "en"): string =>
    language === "ar" ? "تعذر إيقاف الوكيل." : "Could not stop the agent.",
  agentChatStopIdle: (language: "ar" | "en"): string =>
    language === "ar" ? "الوكيل لا يعمل." : "The agent is not working.",
  agentChatStopUnsupported: (language: "ar" | "en"): string =>
    language === "ar"
      ? "لا يمكن إيقاف هذا الوكيل من هنا."
      : "This agent cannot be stopped from here.",
  agentChatSuggestions: (language: "ar" | "en"): string =>
    language === "ar" ? "اقتراحات" : "Suggestions",
  agentChatTodoActive: (language: "ar" | "en"): string =>
    language === "ar" ? "قيد التنفيذ" : "in progress",
  agentChatTodoDone: (language: "ar" | "en"): string => (language === "ar" ? "منتهية" : "done"),
  agentChatTodoOpen: (language: "ar" | "en"): string =>
    language === "ar" ? "لم تبدأ" : "not started",
  agentChatToolFailed: (language: "ar" | "en"): string => (language === "ar" ? "فشلت" : "Failed"),
  agentChatToolOk: (language: "ar" | "en"): string => (language === "ar" ? "انتهت" : "Finished"),
  agentChatToolRunning: (language: "ar" | "en"): string => (language === "ar" ? "تعمل" : "Running"),
  agentChatUploadFailed: (language: "ar" | "en"): string => (language === "ar" ? "فشل" : "Failed"),
  agentChatUploading: (language: "ar" | "en"): string =>
    language === "ar" ? "جارٍ الرفع…" : "Uploading…",
  agentChatWaitUpload: (language: "ar" | "en"): string =>
    language === "ar" ? "انتظر حتى ينتهي رفع الملفات." : "Wait for the files to finish uploading.",
  agentChatOpenPath: (language: "ar" | "en"): string =>
    language === "ar" ? "فتح الملف {path}" : "Open file {path}",
  agentChatTableLabel: (language: "ar" | "en"): string => (language === "ar" ? "جدول" : "Table"),
  agentChatTaskDone: (language: "ar" | "en"): string => (language === "ar" ? "منجز" : "Done"),
  agentChatTaskOpen: (language: "ar" | "en"): string =>
    language === "ar" ? "غير منجز" : "Not done",
  agentChatWidth: (language: "ar" | "en"): string =>
    language === "ar" ? "عرض المحادثة: {width}" : "Chat width: {width}",
  agentChatWidthFull: (language: "ar" | "en"): string => (language === "ar" ? "كامل" : "Full"),
  agentChatWidthNormal: (language: "ar" | "en"): string => (language === "ar" ? "عادي" : "Normal"),
  agentChatWidthWide: (language: "ar" | "en"): string => (language === "ar" ? "واسع" : "Wide"),
  agentChatWorkedFor: (language: "ar" | "en"): string =>
    language === "ar" ? "عمل لمدة {time}" : "Worked for {time}",
  agentChatComposerHint: (language: "ar" | "en"): string =>
    language === "ar"
      ? "اكتب رسالة للوكيل، / للأوامر، @ للملفات"
      : "Message the agent, / for commands, @ for files",
  agentChatModelMore: (language: "ar" | "en"): string =>
    language === "ar" ? "نماذج أخرى…" : "More models\u2026",
  agentChatNoFiles: (language: "ar" | "en"): string =>
    language === "ar" ? "لا ملفات مطابقة." : "No files found",
  agentChatModeLocked: (language: "ar" | "en"): string =>
    language === "ar"
      ? "الوكيل ينتظر إجابة، فلا يمكن تغيير الوضع الآن."
      : "The agent is waiting for an answer, so the mode cannot change now.",
  agentChatQuestionWait: (language: "ar" | "en"): string =>
    language === "ar"
      ? "ظهر السؤال للتو. انتظر لحظة ثم اختر."
      : "The question just appeared. Wait a moment, then choose.",
  agentChatAnswerInTerminal: (language: "ar" | "en"): string =>
    language === "ar" ? "الإجابة في الطرفية" : "Answer in terminal",
  planPanelToggle: (language: "ar" | "en"): string =>
    language === "ar" ? "تبديل لوحة الخطة" : "Toggle plan panel",
  // ---- Reviews (Task 12): the Terminal tab's dock, its PR link chip and
  // the Settings section. Comment bodies never pass through here.
  reviewsDockToggle: (language: "ar" | "en"): string =>
    language === "ar" ? "تبديل لوحة المراجعات" : "Toggle reviews dock",
  reviewsDockToggleText: (language: "ar" | "en"): string =>
    language === "ar" ? "المراجعات" : "Reviews",
  reviewsDockHeading: (number: number, language: "ar" | "en"): string =>
    language === "ar" ? `طلب الدمج #${number} · التعليقات` : `PR #${number} · COMMENTS`,
  reviewsDockOpenInReviews: (language: "ar" | "en"): string =>
    language === "ar" ? "فتح في المراجعات" : "Open in Reviews",
  reviewsDockClose: (language: "ar" | "en"): string => (language === "ar" ? "إغلاق" : "Close"),
  reviewsDockEmpty: (language: "ar" | "en"): string =>
    language === "ar"
      ? "لا يوجد طلب دمج مرتبط بهذا التبويب."
      : "No pull request is linked to this tab.",
  reviewsDockEmptyHint: (language: "ar" | "en"): string =>
    language === "ar"
      ? "يرتبط التبويب تلقائيًا عندما يطابق فرعه أحد طلبات الدمج المفتوحة لديك."
      : "A tab links itself when its branch matches one of your open PRs.",
  reviewsDockNoComments: (language: "ar" | "en"): string =>
    language === "ar" ? "لا توجد تعليقات بعد." : "No comments yet.",
  reviewsDockWait: (
    reason:
      | "no-link"
      | "ambiguous"
      | "unsupported"
      | "no-agent"
      | "approval-prompt"
      | "busy"
      | "typing"
      | "batching"
      | "paused",
    language: "ar" | "en",
  ): string => {
    const ar = language === "ar";
    switch (reason) {
      case "no-link":
        return ar ? "لا يوجد تبويب مرتبط. التعليقات تنتظر." : "No tab is linked. Comments wait.";
      case "ambiguous":
        return ar
          ? "أكثر من تبويب على هذا الفرع. اختر واحدًا."
          : "More than one tab is on this branch. Pick one.";
      case "unsupported":
        return ar ? "الوكيل غير مدعوم للتسليم التلقائي" : "agent not supported for auto-delivery";
      case "no-agent":
        return ar
          ? "لا يعمل وكيل في هذا التبويب. التعليقات تنتظر."
          : "No agent is running in this tab. Comments wait.";
      case "approval-prompt":
        return ar
          ? "الوكيل ينتظر ردك بنعم/لا. يُلصق التعليق التالي بعد هذا الدور."
          : "Agent is waiting on your y/n. The next comment pastes after this turn.";
      case "busy":
        return ar
          ? "الوكيل يعمل. تُلصق التعليقات عندما ينتظر إدخالك."
          : "Agent is working. Comments paste when it waits for input.";
      case "typing":
        return ar
          ? "أنت تكتب في هذا التبويب. تُلصق التعليقات بعد توقفك."
          : "You are typing in this tab. Comments paste once you stop.";
      case "batching":
        return ar
          ? "في انتظار تعليقات أخرى لإرسالها في رسالة واحدة."
          : "Waiting for more comments to send in one message.";
      case "paused":
        return ar ? "الإرسال متوقف مؤقتًا لهذا التبويب." : "Delivery is paused for this tab.";
      default:
        // A wait reason newer than this table (e.g. an agent whose idle
        // state cannot be read).
        return ar ? "التعليقات تنتظر." : "Comments wait.";
    }
  },
  reviewsDockStateDelivered: (time: string, language: "ar" | "en"): string =>
    language === "ar" ? `✓ أُرسل ${time}` : `✓ delivered ${time}`,
  reviewsDockStateQueued: (language: "ar" | "en"): string =>
    language === "ar" ? "في الانتظار" : "queued",
  reviewsDockStateHistory: (language: "ar" | "en"): string =>
    language === "ar" ? "سابق" : "earlier",
  reviewsDockStateOwn: (language: "ar" | "en"): string => (language === "ar" ? "أنت" : "you"),
  reviewsDockDeliverNow: (language: "ar" | "en"): string =>
    language === "ar" ? "أرسل الآن" : "Deliver now",
  reviewsDockChipLabel: (number: number, paused: boolean, language: "ar" | "en"): string => {
    if (language === "ar") return `طلب #${number} · ${paused ? "متوقف" : "مرتبط"} ▾`;
    return `PR #${number} · ${paused ? "paused" : "linked"} ▾`;
  },
  reviewsDockTabBadge: (number: number, language: "ar" | "en"): string =>
    language === "ar" ? `طلب #${number}` : `PR #${number}`,
  reviewsDockChipMenu: (language: "ar" | "en"): string =>
    language === "ar" ? "ربط طلب الدمج" : "PR link",
  reviewsDockChipHow: (how: "auto" | "manual", number: number, language: "ar" | "en"): string => {
    if (language === "ar") {
      return how === "auto"
        ? `مرتبط تلقائيًا: الفرع يطابق الطلب #${number}`
        : `ربطته أنت بالطلب #${number}`;
    }
    return how === "auto"
      ? `Auto-linked: branch matches PR #${number}`
      : `Linked by you to PR #${number}`;
  },
  reviewsDockChipLinkOther: (language: "ar" | "en"): string =>
    language === "ar" ? "ربط بطلب آخر…" : "Link to another PR…",
  reviewsDockChipNoOther: (language: "ar" | "en"): string =>
    language === "ar" ? "لا توجد طلبات دمج أخرى." : "No other pull requests.",
  reviewsDockChipPause: (paused: boolean, language: "ar" | "en"): string => {
    if (language === "ar") return paused ? "استئناف الإرسال" : "إيقاف الإرسال مؤقتًا";
    return paused ? "Resume delivery" : "Pause delivery";
  },
  reviewsDockChipUnlink: (language: "ar" | "en"): string =>
    language === "ar" ? "إلغاء الربط" : "Unlink",
  // Keep awake (Task 18): Settings' section and the topbar button.
  awakeSettingsTitle: (language: "ar" | "en"): string =>
    language === "ar" ? "إبقاء الجهاز مستيقظًا" : "Keep awake",
  awakeSettingsMode: (language: "ar" | "en"): string =>
    language === "ar" ? "إبقاء الشاشة والجهاز يعملان" : "keep the screen and machine on",
  awakeModeName: (mode: AwakeStatus["mode"], language: "ar" | "en"): string => {
    const ar = language === "ar";
    switch (mode) {
      case "off":
        return ar ? "متوقف" : "Off";
      case "on":
        return ar ? "دائمًا" : "Always";
      case "agents":
        return ar ? "أثناء عمل وكيل" : "While an agent is running";
    }
  },
  awakeSettingsSimulate: (language: "ar" | "en"): string =>
    language === "ar"
      ? "محاكاة النشاط أيضًا إن انطفأت الشاشة رغم ذلك (يضغط Shift عندما تكون خاملًا؛ macOS، يحتاج إذن تسهيلات الاستخدام)"
      : "Also simulate activity if the screen still turns off (presses Shift when you're idle; macOS, needs Accessibility)",
  awakeSettingsMacOnly: (language: "ar" | "en"): string =>
    language === "ar" ? "على macOS فقط" : "macOS only",
  awakeSettingsIdle: (language: "ar" | "en"): string =>
    language === "ar" ? "ثواني الخمول قبل الضغط" : "idle seconds before the press",
  awakeSettingsIdleNote: (language: "ar" | "en"): string =>
    language === "ar" ? "من 60 إلى 3600." : "60 to 3600.",
  awakeSettingsStatus: (status: AwakeStatus, language: "ar" | "en"): string => {
    const ar = language === "ar";
    let line: string;
    switch (status.reason) {
      case "off":
        line = ar
          ? "متوقف: قد تنام الشاشة والجهاز كالمعتاد."
          : "Off: the screen and machine sleep as usual.";
        break;
      case "on":
        line = ar
          ? "يعمل: الشاشة والجهاز يبقيان مستيقظين."
          : "On: the screen and machine stay awake.";
        break;
      case "agent-running":
        line = ar
          ? "يعمل: وكيل يعمل في طرفية، فيبقى الجهاز مستيقظًا."
          : "On: an agent is running in a terminal, so the machine stays awake.";
        break;
      case "no-agent":
        line = ar
          ? "في الانتظار: لا يوجد وكيل يعمل في أي طرفية."
          : "Waiting: no agent is running in any terminal.";
        break;
    }
    if (!status.simulateInput) return line;
    switch (status.inputState) {
      case "needs-permission":
        return ar
          ? `${line} محاكاة النشاط متوقفة: امنح Jarvis إذن تسهيلات الاستخدام (إعدادات النظام ← الخصوصية والأمان ← تسهيلات الاستخدام) ثم أعد تفعيلها.`
          : `${line} Simulated activity stopped: give Jarvis the Accessibility permission (System Settings → Privacy & Security → Accessibility), then turn it on again.`;
      case "ok":
        return ar ? `${line} محاكاة النشاط تعمل.` : `${line} Simulated activity is working.`;
      case "unsupported":
        return ar
          ? `${line} محاكاة النشاط على macOS فقط.`
          : `${line} Simulated activity is macOS only.`;
      case "idle":
        return line;
    }
  },
  // The topbar's machine switcher (renderer/machine-switcher.ts): other
  // Jarvis machines on the tailnet, opened full-window.
  machineThisMachine: (language: "ar" | "en"): string =>
    language === "ar" ? "هذا الجهاز" : "This machine",
  machineSwitcherLabel: (label: string, language: "ar" | "en"): string =>
    language === "ar" ? `الجهاز: ${label} — اختر جهازًا آخر` : `Machine: ${label} — choose another`,
  machineLooking: (language: "ar" | "en"): string =>
    language === "ar" ? "جارٍ البحث عن أجهزتك الأخرى…" : "Looking for your other machines…",
  machineNoCli: (language: "ar" | "en"): string =>
    language === "ar"
      ? "ثبّت Tailscale لترى أجهزتك الأخرى."
      : "Install Tailscale to see your other machines.",
  machineNotRunning: (language: "ar" | "en"): string =>
    language === "ar" ? "Tailscale لا يعمل." : "Tailscale is not running.",
  machineNoneFound: (language: "ar" | "en"): string =>
    language === "ar" ? "لم يُعثر على أجهزة Jarvis أخرى." : "No other Jarvis machines found.",
  machineLoading: (label: string, language: "ar" | "en"): string =>
    language === "ar" ? `جارٍ فتح ${label}…` : `Opening ${label}…`,
  machineOffline: (language: "ar" | "en"): string =>
    language === "ar" ? "لا يمكن الوصول إلى ذلك الجهاز." : "That machine is not reachable.",
  machineCertificate: (language: "ar" | "en"): string =>
    language === "ar"
      ? "تعذّر التحقق من شهادة ذلك الجهاز."
      : "That machine's certificate could not be checked.",
  machineVersion: (language: "ar" | "en"): string =>
    language === "ar" ? "حدّث Jarvis على ذلك الجهاز." : "Update Jarvis on that machine.",
  machineBack: (language: "ar" | "en"): string =>
    language === "ar" ? "العودة إلى هذا الجهاز" : "Back to this machine",
  machineClose: (label: string, language: "ar" | "en"): string =>
    language === "ar" ? `إغلاق ${label}` : `Close ${label}`,
  awakeButtonLabel: (status: AwakeStatus, language: "ar" | "en"): string => {
    if (language === "ar") {
      return status.mode === "off"
        ? "إبقاء الجهاز مستيقظًا: متوقف — انقر للتشغيل"
        : `إبقاء الجهاز مستيقظًا: ${status.active ? "يعمل" : "في الانتظار"} — انقر للإيقاف`;
    }
    return status.mode === "off"
      ? "Keep awake: off — click to turn on"
      : `Keep awake: ${status.active ? "on" : "waiting for an agent"} — click to turn off`;
  },
  // The topbar's battery chip (topbar-status.ts).
  batteryLabel: (percent: number, charging: boolean, language: "ar" | "en"): string =>
    language === "ar"
      ? `البطارية ${percent}%${charging ? " — قيد الشحن" : ""}`
      : `Battery ${percent}%${charging ? " — charging" : ""}`,
  reviewsSettingsTitle: (language: "ar" | "en"): string =>
    language === "ar" ? "المراجعات" : "Reviews",
  reviewsSettingsGhLabel: (language: "ar" | "en"): string =>
    language === "ar" ? "حساب GitHub" : "GitHub login",
  reviewsSettingsGhState: (
    state: "unknown" | "no-gh" | "logged-out" | "unreachable" | "ok",
    login: string,
    language: "ar" | "en",
  ): string => {
    const ar = language === "ar";
    switch (state) {
      case "unknown":
        return ar ? "جارٍ فحص gh…" : "Checking gh…";
      case "no-gh":
        return ar ? "gh غير مثبت" : "gh is not installed";
      case "logged-out":
        return ar ? "gh غير مسجل الدخول" : "gh not signed in";
      case "unreachable":
        return ar ? "تعذّر الوصول إلى GitHub" : "can't reach GitHub";
      case "ok":
        return ar ? `مسجل الدخول باسم ${login}` : `signed in as ${login}`;
    }
  },
  reviewsSettingsRunLogin: (language: "ar" | "en"): string =>
    language === "ar" ? "تشغيل gh auth login" : "Run gh auth login",
  reviewsSettingsCheckAgain: (language: "ar" | "en"): string =>
    language === "ar" ? "فحص مجددًا" : "Check again",
  reviewsSettingsNoProject: (language: "ar" | "en"): string =>
    language === "ar"
      ? "أضف مشروعًا أولًا — يعمل الأمر في طرفية أحد المشاريع."
      : "Add a project first — the command runs in one of its terminals.",
  reviewsSettingsGhNote: (language: "ar" | "en"): string =>
    language === "ar"
      ? "تستخدم المراجعات تسجيل دخول gh. لا يخزن Jarvis أي رمز. «تشغيل» يفتح تبويب طرفية فيه الأمر."
      : 'Reviews uses your gh login. Jarvis stores no token. "Run" opens a Terminal tab with the command.',
  reviewsSettingsListen: (language: "ar" | "en"): string =>
    language === "ar" ? "الاستماع للتعليقات" : "listen for comments",
  reviewsSettingsOnOff: (on: boolean, language: "ar" | "en"): string => {
    if (language === "ar") return on ? "يعمل" : "متوقف";
    return on ? "On" : "Off";
  },
  reviewsSettingsInterval: (language: "ar" | "en"): string =>
    language === "ar" ? "الفحص كل (ثانية)" : "check every (seconds)",
  reviewsSettingsRepos: (language: "ar" | "en"): string =>
    language === "ar" ? "المستودعات المراقبة" : "watched repos",
  reviewsSettingsReposEmpty: (language: "ar" | "en"): string =>
    language === "ar" ? "لم يُرصد أي مستودع GitHub بعد." : "No GitHub repository seen yet.",
  reviewsSettingsReposNote: (language: "ar" | "en"): string =>
    language === "ar"
      ? "المشاريع التي لها مستودع على GitHub. أضف المزيد من المشاريع."
      : "Projects with a GitHub remote. Add more under Projects.",
  reviewsSettingsAuthors: (language: "ar" | "en"): string =>
    language === "ar" ? "فقط من" : "only from",
  reviewsSettingsAuthorsNote: (language: "ar" | "en"): string =>
    language === "ar"
      ? "فارغ = أي شخص عداك. أسماء مستخدمي GitHub مفصولة بفواصل."
      : "Empty = anyone except you. Comma-separated GitHub logins.",
  reviewsSettingsRequire: (language: "ar" | "en"): string =>
    language === "ar" ? "فقط إن احتوى على" : "only if it contains",
  reviewsSettingsIgnoreBots: (language: "ar" | "en"): string =>
    language === "ar" ? "تجاهل الروبوتات" : "ignore bots",
  reviewsSettingsAutoLink: (language: "ar" | "en"): string =>
    language === "ar" ? "ربط الطرفية تلقائيًا حسب الفرع" : "auto-link terminal by branch",
  reviewsSettingsDeliveryNote: (seconds: number, language: "ar" | "en"): string =>
    language === "ar"
      ? `تُلصق التعليقات فقط عندما ينتظر الوكيل إدخالًا. التعليقات خلال ${seconds} ث تُرسل في رسالة واحدة.`
      : `Comments are pasted only when the agent is waiting for input. Comments within ${seconds} s go in one message.`,
  reviewsSettingsPush: (language: "ar" | "en"): string =>
    language === "ar" ? "الإشعارات" : "push notifications",
  reviewsSettingsPushNote: (language: "ar" | "en"): string =>
    language === "ar"
      ? "تعليق جديد، تعليق ينتظر بلا جلسة، طلب مراجعة. لا يحمل الإشعار نص التعليق أبدًا."
      : "New comment, comment waiting with no session, review requested. A notification never carries the comment text.",
  reviewsSettingsNotifyCi: (language: "ar" | "en"): string =>
    language === "ar" ? "إشعار عند فشل CI في طلباتي" : "Notify when CI fails on my PRs",
  reviewsSettingsNotifyApproved: (language: "ar" | "en"): string =>
    language === "ar" ? "إشعار عند الموافقة على طلباتي" : "Notify when my PRs are approved",
  reviewsSettingsNotifyConflicts: (language: "ar" | "en"): string =>
    language === "ar" ? "إشعار عند ظهور تعارضات في طلباتي" : "Notify when my PRs get conflicts",
  reviewsSettingsNotifyStale: (language: "ar" | "en"): string =>
    language === "ar"
      ? "إشعار بطلبات المراجعة المتأخرة"
      : "Notify about review requests waiting too long",
  reviewsSettingsQuietHours: (language: "ar" | "en"): string =>
    language === "ar" ? "ساعات الهدوء" : "Quiet hours",
  reviewsSettingsQuietFrom: (language: "ar" | "en"): string => (language === "ar" ? "من" : "From"),
  reviewsSettingsQuietTo: (language: "ar" | "en"): string => (language === "ar" ? "إلى" : "To"),
  reviewsSettingsQuietNote: (language: "ar" | "en"): string =>
    language === "ar"
      ? "خلال ساعات الهدوء لا يصلك إشعار؛ تصلك رسالة واحدة بالعدد بعدها."
      : "During quiet hours nothing is sent; you get one count afterwards.",
  // ---- end Reviews (Task 12)
  planEmptyTitle: (language: "ar" | "en"): string =>
    language === "ar" ? "لا توجد خطة لهذه الجلسة بعد" : "No plan for this session yet",
  planEmptyHint: (language: "ar" | "en"): string =>
    language === "ar"
      ? "ابدأ وضع الخطة في الجلسة لعرضها هنا."
      : "Start plan mode in the session to see it here.",
  planSourceSession: (language: "ar" | "en"): string =>
    language === "ar" ? "هذه الجلسة · وضع الخطة" : "This session · plan mode",
  planSourceMode: (language: "ar" | "en"): string =>
    language === "ar" ? "وضع الخطة" : "Plan mode",
  planSourceRepo: (language: "ar" | "en"): string => (language === "ar" ? "المستودع" : "Repo"),
  planKindSpec: (language: "ar" | "en"): string => (language === "ar" ? "مواصفات" : "spec"),
  planKindPlan: (language: "ar" | "en"): string => (language === "ar" ? "خطة" : "plan"),
  planSourceToggle: (language: "ar" | "en"): string => (language === "ar" ? "المصدر" : "Source"),
  planClose: (language: "ar" | "en"): string => (language === "ar" ? "إغلاق الخطة" : "Close plan"),
  planUpdated: (language: "ar" | "en"): string => (language === "ar" ? "حُدِّثت" : "Updated"),
  planDone: (language: "ar" | "en"): string => (language === "ar" ? "منجزة" : "done"),
  planPickerOpen: (language: "ar" | "en"): string =>
    language === "ar" ? "اختر خطة" : "Choose a plan",
  planPickerSearch: (language: "ar" | "en"): string =>
    language === "ar" ? "ابحث عن خطة" : "Search plans",
  planPickerSession: (language: "ar" | "en"): string =>
    language === "ar" ? "هذه الجلسة" : "This session",
  planPickerRecent: (language: "ar" | "en"): string =>
    language === "ar" ? "وضع الخطة · حديثة" : "Plan mode · recent",
  planPickerRepo: (language: "ar" | "en"): string =>
    language === "ar" ? "المستودع · docs/superpowers" : "Repo · docs/superpowers",
  planComment: (language: "ar" | "en"): string => (language === "ar" ? "تعليق" : "Comment"),
  planCommentPlaceholder: (language: "ar" | "en"): string =>
    language === "ar" ? "اكتب تعليقًا…" : "Write a comment…",
  planAddComment: (language: "ar" | "en"): string =>
    language === "ar" ? "أضف تعليقًا" : "Add comment",
  planCancel: (language: "ar" | "en"): string => (language === "ar" ? "إلغاء" : "Cancel"),
  planEdit: (language: "ar" | "en"): string => (language === "ar" ? "تعديل" : "Edit"),
  planDelete: (language: "ar" | "en"): string => (language === "ar" ? "حذف" : "Delete"),
  planSave: (language: "ar" | "en"): string => (language === "ar" ? "حفظ" : "Save"),
  planCommentNumber: (language: "ar" | "en"): string => (language === "ar" ? "التعليق" : "Comment"),
  planCommentOnBlock: (language: "ar" | "en"): string =>
    language === "ar" ? "علّق على هذا القسم" : "Comment on this section",
  planComments: (language: "ar" | "en"): string => (language === "ar" ? "تعليقات" : "comments"),
  planQueued: (language: "ar" | "en"): string => (language === "ar" ? "في الانتظار" : "queued"),
  planSent: (language: "ar" | "en"): string => (language === "ar" ? "أُرسلت" : "sent"),
  planShowAll: (language: "ar" | "en"): string => (language === "ar" ? "إظهار الكل" : "Show all"),
  planKeepLater: (language: "ar" | "en"): string =>
    language === "ar" ? "احتفظ بها لوقت لاحق" : "Keep for later",
  // The Changes view's branch and sync row (changes.ts).
  changesNewBranch: (language: "ar" | "en"): string =>
    language === "ar" ? "فرع جديد" : "New branch",
  changesNewBranchPlaceholder: (language: "ar" | "en"): string =>
    language === "ar" ? "اسم الفرع، ثم Enter" : "Branch name, then Enter",
  changesBranchLabel: (language: "ar" | "en"): string => (language === "ar" ? "الفرع" : "Branch"),
  changesPull: (language: "ar" | "en"): string => (language === "ar" ? "سحب" : "Pull"),
  changesPush: (language: "ar" | "en"): string => (language === "ar" ? "دفع" : "Push"),
  changesPullRequest: (language: "ar" | "en"): string =>
    language === "ar" ? "طلب سحب" : "Pull request",
  changesNoUpstream: (language: "ar" | "en"): string =>
    language === "ar" ? "ليس على البعيد بعد" : "not on a remote yet",
  changesPulled: (language: "ar" | "en"): string => (language === "ar" ? "تم السحب." : "Pulled."),
  changesUpToDate: (language: "ar" | "en"): string =>
    language === "ar" ? "محدّث بالفعل." : "Already up to date.",
  changesPushed: (language: "ar" | "en"): string => (language === "ar" ? "تم الدفع." : "Pushed."),
  changesSwitched: (language: "ar" | "en"): string =>
    language === "ar" ? "تم تبديل الفرع." : "Switched branch.",
  changesPullRequestOpened: (language: "ar" | "en"): string =>
    language === "ar" ? "فُتح طلب السحب في المتصفح." : "Opened the pull request in the browser.",
  changesPullRequestReady: (language: "ar" | "en"): string =>
    language === "ar" ? "طلب السحب جاهز:" : "Pull request ready:",
  changesWorking: (language: "ar" | "en"): string => (language === "ar" ? "جارٍ…" : "Working…"),
  worktreeInUse: (language: "ar" | "en"): string =>
    language === "ar"
      ? "لا يزال الوكيل يعمل في هذه الـ worktree. أوقف الجلسة أولًا."
      : "The agent is still working in this worktree. Stop the session first.",
  changesWorktree: (language: "ar" | "en"): string =>
    language === "ar" ? "worktree منفصلة" : "Own worktree",
  changesMergeInto: (branch: string, language: "ar" | "en"): string =>
    language === "ar" ? `ادمج في ${branch}` : `Merge into ${branch}`,
  changesRemoveWorktree: (language: "ar" | "en"): string =>
    language === "ar" ? "أزل الـ worktree" : "Remove worktree",
  changesMerged: (branch: string, language: "ar" | "en"): string =>
    language === "ar" ? `تم الدمج في ${branch}.` : `Merged into ${branch}.`,
  changesWorktreeRemoved: (language: "ar" | "en"): string =>
    language === "ar"
      ? "أُزيلت الـ worktree، وبقي فرعها."
      : "Removed the worktree; its branch is kept.",
  promptChanged: (language: "ar" | "en"): string =>
    language === "ar"
      ? "تغيّر السؤال قبل الإجابة، فلم يُكتب شيء. انظر مجددًا."
      : "That prompt changed before the answer reached it, so nothing was typed. Look again.",
  // Settings → General → Updates (update-settings.ts).
  updateCheckNow: (language: "ar" | "en"): string =>
    language === "ar" ? "تحقّق الآن" : "Check now",
  updateBetas: (language: "ar" | "en"): string =>
    language === "ar" ? "استلام الإصدارات التجريبية" : "get beta versions",
  updateBetasNote: (language: "ar" | "en"): string =>
    language === "ar"
      ? "تصلك الميزات الجديدة قبل غيرك، وقد تكون بها أخطاء. عند إيقافه لا تُعرض عليك إلا الإصدارات النهائية."
      : "New features before everyone else, with rough edges. Off, only finished versions are offered.",
  updateChecking: (language: "ar" | "en"): string =>
    language === "ar" ? "جارٍ التحقق…" : "Checking…",
  updateVersion: (version: string, language: "ar" | "en"): string =>
    language === "ar" ? `إصدارك الحالي ${version}` : `Jarvis ${version}`,
  updateLastChecked: (ago: string, language: "ar" | "en"): string =>
    language === "ar" ? `آخر تحقق ${ago}` : `last checked ${ago}`,
  updateCurrent: (version: string, language: "ar" | "en"): string =>
    language === "ar"
      ? `هذا أحدث إصدار (${version}).`
      : `You're on the latest version (${version}).`,
  updateNewer: (latest: string, current: string, language: "ar" | "en"): string =>
    language === "ar"
      ? `الإصدار ${latest} متاح، ولديك ${current}.`
      : `Jarvis ${latest} is available; you have ${current}.`,
  updateFullNotes: (language: "ar" | "en"): string =>
    language === "ar" ? "الملاحظات كاملة" : "Full notes",
  updateInstall: (language: "ar" | "en"): string =>
    language === "ar" ? "ثبّت التحديث" : "Install update",
  updateDownloading: (received: string, total: string, language: "ar" | "en"): string =>
    language === "ar"
      ? `جارٍ التنزيل: ${received} من ${total}`
      : `Downloading ${received} of ${total}`,
  updateVerifying: (language: "ar" | "en"): string =>
    language === "ar" ? "جارٍ التحقق من الملف…" : "Checking the download…",
  updateCancel: (language: "ar" | "en"): string => (language === "ar" ? "إلغاء" : "Cancel"),
  /** The confirm before a restart. Without counts (the core did not
   *  answer) it still warns, without numbers. Arabic puts each count in
   *  brackets after its noun, which reads naturally for any number. */
  updateRestartEnds: (counts: RunningCounts | undefined, language: "ar" | "en"): string => {
    if (counts === undefined) {
      return language === "ar"
        ? "سيُعاد تشغيل Jarvis، وستتوقف الطرفيات والوكلاء العاملة."
        : "Jarvis will restart, ending any running terminals and agents.";
    }
    if (language === "ar") {
      return `ستُنهي إعادة التشغيل الطرفيات العاملة (${counts.terminals}) والوكلاء العاملين (${counts.agents}).`;
    }
    const terminals = `${counts.terminals} running ${counts.terminals === 1 ? "terminal" : "terminals"}`;
    const agents = `${counts.agents} ${counts.agents === 1 ? "agent" : "agents"}`;
    return `Restarting ends ${terminals} and ${agents}.`;
  },
  updateReady: (latest: string, language: "ar" | "en"): string =>
    language === "ar"
      ? `نُزِّل الإصدار ${latest} وتم التحقق منه.`
      : `Jarvis ${latest} is downloaded and verified.`,
  updateNavDot: (language: "ar" | "en"): string =>
    language === "ar" ? "يوجد تحديث لـ Jarvis" : "A Jarvis update is available",
  updateInstallNow: (language: "ar" | "en"): string =>
    language === "ar" ? "ثبّت الآن" : "Install now",
  updateLater: (language: "ar" | "en"): string => (language === "ar" ? "لاحقًا" : "Later"),
  updateInstalling: (language: "ar" | "en"): string =>
    language === "ar" ? "جارٍ التثبيت… سيُعاد تشغيل Jarvis." : "Installing… Jarvis will restart.",
  /** One line per UpdateError (updater.ts). Every failure leaves the
   *  installed app as it was. */
  updateError: (error: UpdateError, language: "ar" | "en"): string => {
    const ar = language === "ar";
    switch (error) {
      case "offline":
        return ar
          ? "فشل آخر تحقق: تعذّر الوصول إلى GitHub."
          : "Last check failed: couldn't reach GitHub.";
      case "no-asset":
        return ar
          ? "لا توجد نسخة لهذا الجهاز في هذا الإصدار."
          : "No build for this computer in this release.";
      case "no-sums":
        return ar
          ? "الإصدار بلا ملف بصمات (SHA256SUMS)، فلم يُنزَّل."
          : "The release has no checksums (SHA256SUMS), so nothing was installed.";
      case "mismatch":
        return ar
          ? "الملف المُنزَّل لا يطابق بصمته، فحُذف."
          : "The download didn't match its checksum and was deleted.";
      case "download":
        return ar ? "فشل التنزيل. حاول مرة أخرى." : "The download failed. Try again.";
      case "read-only":
        return ar
          ? "انقل Jarvis إلى مجلد تستطيع الكتابة فيه، مثل Applications، ثم حاول مجددًا."
          : "Move Jarvis to a folder you can write to, such as Applications, then try again.";
      case "translocated":
        return ar
          ? "انقل Jarvis إلى مجلد Applications أولًا، ثم حاول مجددًا."
          : "Move Jarvis to the Applications folder first, then try again.";
      case "not-appimage":
        return ar
          ? "لا يُحدِّث نفسه إلا إصدار AppImage."
          : "Only the AppImage build can update itself.";
      case "dev-build":
        return ar
          ? "لا تُثبَّت التحديثات إلا في النسخة المُجمَّعة من التطبيق."
          : "Updates install only in the packaged app.";
      case "swap":
        return ar
          ? "فشل التثبيت، وبقي هذا الإصدار كما هو."
          : "Installing failed; this version is unchanged.";
    }
  },
  // The API tab's find in response (api-response.ts).
  apiFindInResponse: (language: "ar" | "en"): string =>
    language === "ar" ? "ابحث في الاستجابة" : "Find in response",
  apiFindPrevious: (language: "ar" | "en"): string =>
    language === "ar" ? "التطابق السابق" : "Previous match",
  apiFindNext: (language: "ar" | "en"): string =>
    language === "ar" ? "التطابق التالي" : "Next match",
  // The Dashboard's usage charts (usage-charts.ts).
  capacityHistoryLabel: (language: "ar" | "en"): string =>
    language === "ar" ? "المتبقي خلال آخر ٢٤ ساعة" : "Left over the last 24 hours",
  capacityPointLeft: (time: string, left: number, language: "ar" | "en"): string =>
    language === "ar" ? `${time} · متبقٍّ ${left}٪` : `${time} · ${left}% left`,
  sessionsHistoryLabel: (total: number, language: "ar" | "en"): string =>
    language === "ar"
      ? `الجلسات في آخر ١٤ يومًا: ${total}`
      : `Sessions over the last 14 days: ${total}`,
  // The file sidebar's own writes (terminal-explorer.ts).
  explorerNewFile: (language: "ar" | "en"): string => (language === "ar" ? "ملف جديد" : "New file"),
  explorerNewFolder: (language: "ar" | "en"): string =>
    language === "ar" ? "مجلد جديد" : "New folder",
  explorerOpenInEditor: (language: "ar" | "en"): string =>
    language === "ar" ? "فتح في المحرر" : "Open in editor",
  explorerCopyPath: (language: "ar" | "en"): string =>
    language === "ar" ? "نسخ المسار" : "Copy path",
  explorerCopyRelativePath: (language: "ar" | "en"): string =>
    language === "ar" ? "نسخ المسار النسبي" : "Copy relative path",
  explorerRename: (language: "ar" | "en"): string => (language === "ar" ? "إعادة تسمية" : "Rename"),
  explorerTrash: (language: "ar" | "en"): string =>
    language === "ar" ? "نقل إلى سلة المهملات" : "Move to Trash",
  explorerErrorExists: (language: "ar" | "en"): string =>
    language === "ar"
      ? "يوجد ملف أو مجلد بهذا الاسم بالفعل."
      : "Something with that name is already there.",
  explorerErrorInvalidName: (language: "ar" | "en"): string =>
    language === "ar" ? "لا يمكن استخدام هذا الاسم." : "That name can't be used.",
  explorerErrorOutside: (language: "ar" | "en"): string =>
    language === "ar" ? "هذا خارج المشروع." : "That's outside the project.",
  explorerErrorFailed: (language: "ar" | "en"): string =>
    language === "ar" ? "تعذّر تنفيذ ذلك." : "That didn't work.",
  planSendClaude: (language: "ar" | "en"): string =>
    language === "ar" ? "إرسال إلى Claude" : "Send to Claude",
  planSectionChanged: (language: "ar" | "en"): string =>
    language === "ar" ? "تغيّر القسم" : "Section changed",
  // Fix round 1, I3: loadDocument's PlanResult failure reasons, translated
  // by reason rather than shown as a swallowed error. Closed table —
  // plan-panel.ts's planErrorKey() switch is a compile error if a reason
  // is ever added here without a case there.
  planErrorForbidden: (language: "ar" | "en"): string =>
    language === "ar"
      ? "لا تملك صلاحية الوصول إلى هذا الملف."
      : "You don't have access to this file.",
  planErrorNotFound: (language: "ar" | "en"): string =>
    language === "ar" ? "لم يعد هذا الملف موجودًا." : "This file no longer exists.",
  planErrorTooLarge: (language: "ar" | "en"): string =>
    language === "ar" ? "هذا الملف كبير جدًا ليُفتح." : "This file is too large to open.",
  planErrorConflict: (language: "ar" | "en"): string =>
    language === "ar"
      ? "تغيّر هذا الملف على القرص. أعد فتحه لرؤية أحدث نسخة."
      : "This file changed on disk. Reopen it to see the latest version.",
  planErrorMissingBlock: (language: "ar" | "en"): string =>
    language === "ar"
      ? "لم يعد هذا القسم موجودًا في الملف."
      : "This section no longer exists in the file.",
  planErrorIo: (language: "ar" | "en"): string =>
    language === "ar" ? "تعذّرت قراءة هذا الملف." : "Could not read this file.",
  // Generic fallback for a rejected promise or plansSend's own reasons —
  // the async click handlers (save/edit/delete/send/refreshList) have no
  // more specific detail to translate than "that didn't work".
  planActionError: (language: "ar" | "en"): string =>
    language === "ar" ? "حدث خطأ ما. حاول مرة أخرى." : "Something went wrong. Try again.",
  planSendErrorBusy: (language: "ar" | "en"): string =>
    language === "ar"
      ? "الوكيل مشغول — حاول مجددًا عندما يصبح جاهزًا"
      : "Agent busy — try again when idle",
  planSendErrorApproval: (language: "ar" | "en"): string =>
    language === "ar"
      ? "الوكيل ينتظر موافقة — أجب عنها في الطرفية أولًا"
      : "The agent is waiting for an approval — answer it in the terminal first",
  planSendErrorNoAgent: (language: "ar" | "en"): string =>
    language === "ar" ? "لا يوجد وكيل يعمل في هذه اللوحة" : "No agent is running in this pane",
  planSendAnyway: (language: "ar" | "en"): string =>
    language === "ar" ? "إرسال على أي حال" : "Send anyway",
  planSendErrorNoComments: (language: "ar" | "en"): string =>
    language === "ar" ? "لا يوجد شيء في الانتظار لإرساله." : "There is nothing queued to send.",
  planSendErrorForbidden: (language: "ar" | "en"): string =>
    language === "ar"
      ? "إرسال التعليقات غير مسموح به هنا."
      : "Sending comments is not allowed here.",
  planSendErrorNoPane: (language: "ar" | "en"): string =>
    language === "ar"
      ? "تعذّر العثور على الجلسة لإرسال التعليقات إليها."
      : "Could not find the session to send to.",
  planDraftOrphaned: (language: "ar" | "en"): string =>
    language === "ar"
      ? "تغيّر القسم المرتبط بهذه المسودة."
      : "The section this draft was on has changed.",
  // Task 7b: in-place block editing. The header's own dirty indicator —
  // shown while the block being edited has a real, unsaved change (an
  // `input` event fired and the result isn't a no-op against the block's
  // source) — and the badge shown instead of an immediate reload when
  // notifyChanged fires for the open document while that edit is still
  // dirty (plan-panel.ts defers the reload until the edit is saved or
  // discarded, so it never clobbers text the user is mid-typing).
  planUnsavedIndicator: (language: "ar" | "en"): string =>
    language === "ar" ? "غير محفوظ · ⌘S" : "Unsaved · ⌘S",
  planUpdatedOnDisk: (language: "ar" | "en"): string =>
    language === "ar" ? "تحدّث على القرص" : "Updated on disk",
  // The hint under an editing block (D2) — Esc discards the in-progress
  // edit and exits; ⌘S writes it without exiting.
  planEditHint: (language: "ar" | "en"): string =>
    language === "ar" ? "Esc إلغاء · ⌘S لحفظ القسم" : "Esc cancel · ⌘S save block",
  // The formatting toolbar's own accessible names — B/I/</>/🔗 are the
  // visible glyphs (same discipline as the existing ×/+ buttons in this
  // panel); this is what a screen reader says instead.
  planFormatBold: (language: "ar" | "en"): string => (language === "ar" ? "غامق" : "Bold"),
  planFormatItalic: (language: "ar" | "en"): string => (language === "ar" ? "مائل" : "Italic"),
  planFormatCode: (language: "ar" | "en"): string =>
    language === "ar" ? "كود مضمّن" : "Inline code",
  planFormatLink: (language: "ar" | "en"): string => (language === "ar" ? "رابط" : "Link"),
  planLinkUrlPlaceholder: (language: "ar" | "en"): string =>
    language === "ar" ? "الصق رابطًا…" : "Paste a link…",
  // writeBlock's conflict/missing-block reasons, from inside an active edit
  // (distinct from planErrorConflict/planErrorMissingBlock, which cover a
  // failed *read*): the doc has already been reloaded from the failed
  // write's own `doc`, and the user's text is kept in a textarea rather
  // than discarded.
  planEditConflictNotice: (language: "ar" | "en"): string =>
    language === "ar"
      ? "تغيّر هذا الملف على القرص — أتريد إعادة تطبيق تعديلك؟"
      : "Changed on disk — reapply your edit?",
  // Final fix wave I3: a block save that failed for a reason other than a
  // conflict — the notice keeps the typed text, with the reason under it.
  planEditSaveFailed: (language: "ar" | "en"): string =>
    language === "ar"
      ? "تعذّر حفظ تعديلك — نصّك محفوظ أدناه."
      : "Couldn't save your edit — your text is kept below.",
  planApply: (language: "ar" | "en"): string => (language === "ar" ? "تطبيق" : "Apply"),
  planDiscard: (language: "ar" | "en"): string => (language === "ar" ? "تجاهل" : "Discard"),
  // Fix round 1, I4: the label above the conflict notice's read-only
  // preview of what Apply would actually overwrite.
  planEditConflictCurrent: (language: "ar" | "en"): string =>
    language === "ar" ? "حاليًا:" : "Currently:",
  // Apply's own last-resort failure: the reloaded doc has neither the
  // original block id nor anything left at its old position (fix round 1,
  // I4: or something of a different kind entirely), so there is nothing
  // left to write the edit back onto.
  planEditConflictGone: (language: "ar" | "en"): string =>
    language === "ar"
      ? "لم يعد هذا القسم موجودًا — تعديلك محفوظ أدناه، لكن لا يمكن حفظه."
      : "This section is gone — your edit is kept below, but can't be saved.",
  // S1: relative-time units composed by plan-panel.ts as `${count}${unit}`
  // — t() takes no interpolation args, so the count/unit split stays here.
  planRelativeNow: (language: "ar" | "en"): string => (language === "ar" ? "الآن" : "now"),
  planRelativeMinute: (language: "ar" | "en"): string => (language === "ar" ? "د" : "m"),
  planRelativeHour: (language: "ar" | "en"): string => (language === "ar" ? "س" : "h"),
  planRelativeDay: (language: "ar" | "en"): string => (language === "ar" ? "ي" : "d"),
  hotkeyCollision: (combo: string, language: "ar" | "en"): string =>
    language === "ar"
      ? `تعذر تسجيل اختصار ${combo} — يبدو أن تطبيقًا آخر يستخدمه بالفعل.`
      : `Could not register the ${combo} shortcut — another app is probably already using it.`,
  // Nothing is installed that can speak at all. Distinct from the Arabic-only
  // case below: telling someone their Arabic voice is missing when no voice
  // of any kind is installed sends them to fix the wrong thing.
  noVoiceInstalled: (language: "ar" | "en"): string =>
    language === "ar"
      ? "لا يوجد صوت مثبَّت — ثبِّت Piper وحمِّل نموذجًا، أو أوقف النطق من الإعدادات."
      : "No voice is installed — install Piper and download a model, or turn speech off in Settings.",
  // Linux has no `say`, so an Arabic reply needs an Arabic Piper model. The
  // reply is already on screen; only the audio is missing, and the user is
  // told which key would fix it rather than left with a voice that answers in
  // one language and not the other.
  arabicVoiceUnavailable: (language: "ar" | "en"): string =>
    language === "ar"
      ? "لا يوجد صوت عربي مثبَّت — حمِّل نموذج Piper عربيًا وحدِّد مساره في voice.piperArabicModel."
      : "No Arabic voice is installed — download an Arabic Piper model and set voice.piperArabicModel.",
  // A different cause from hotkeyCollision, and different advice. Wayland
  // gives no application a way to grab a key system-wide at all, so telling a
  // Wayland user to look for a conflicting app sends them hunting for
  // something that does not exist.
  hotkeyUnavailableWayland: (combo: string, language: "ar" | "en"): string =>
    language === "ar"
      ? `اختصار ${combo} لا يعمل على Wayland — استخدم زر الميكروفون، أو اربط الاختصار من إعدادات لوحة المفاتيح في سطح المكتب.`
      : `The ${combo} shortcut does not work on Wayland — use the microphone button, or bind it in your desktop's own keyboard settings.`,
  // The first-run prerequisites screen.
  //
  // Each tool gets a name and one line saying what it unlocks, because "what
  // is dbgate-serve" is the question a first-run screen exists to answer. The
  // wording lives here rather than in the catalogue so both languages stay
  // together, and prerequisites.test.ts asserts that every id has both.
  prerequisiteName: (id: PrerequisiteId, language: "ar" | "en"): string =>
    PREREQUISITE_TEXT[id][language].name,
  prerequisiteUnlocks: (id: PrerequisiteId, language: "ar" | "en"): string =>
    PREREQUISITE_TEXT[id][language].unlocks,
  setupTitle: (language: "ar" | "en"): string =>
    language === "ar" ? "جارفيس يحتاج بعض الأدوات" : "Jarvis needs a few tools",
  setupIntro: (language: "ar" | "en"): string =>
    language === "ar"
      ? "لن يُثبَّت شيء حتى تختار. ما يحتاج صلاحيات الجذر يُعرض كأمر تنسخه بنفسك."
      : "Nothing is installed until you choose. Anything needing root is shown as a command to copy.",
  setupRequired: (language: "ar" | "en"): string => (language === "ar" ? "مطلوب" : "Required"),
  setupOptional: (language: "ar" | "en"): string => (language === "ar" ? "اختياري" : "Optional"),
  setupInstalled: (language: "ar" | "en"): string => (language === "ar" ? "مثبَّت" : "Installed"),
  setupUnavailable: (language: "ar" | "en"): string =>
    language === "ar" ? "غير متاح على هذا النظام" : "Not available on this platform",
  // Two different things end up in this slot: a command for a package
  // manager, and a page for a tool that has no package. Labelling a URL "run
  // this in a terminal" is wrong, and wrong instructions are how a reader
  // learns to stop reading them.
  setupCopyHint: (language: "ar" | "en"): string =>
    language === "ar" ? "شغِّل هذا في الطرفية" : "Run this in a terminal",
  setupOpenHint: (language: "ar" | "en"): string =>
    language === "ar" ? "افتح هذه الصفحة" : "Open this page",
  setupInstallCount: (count: number, language: "ar" | "en"): string =>
    language === "ar" ? `ثبِّت ${arabicToolsCount(count)}` : `Install ${count} selected`,
  setupInstalling: (language: "ar" | "en"): string =>
    language === "ar" ? "جارٍ التثبيت…" : "Installing…",
  setupSkip: (language: "ar" | "en"): string => (language === "ar" ? "تخطَّ" : "Skip"),
  setupDone: (language: "ar" | "en"): string => (language === "ar" ? "تم" : "Done"),
  setupFailed: (id: PrerequisiteId, detail: string, language: "ar" | "en"): string =>
    language === "ar"
      ? `تعذّر تثبيت ${PREREQUISITE_TEXT[id].ar.name}: ${detail}`
      : `Could not install ${PREREQUISITE_TEXT[id].en.name}: ${detail}`,
  /** One line of the welcome wizard, with `{n}`, `{m}`, `{name}` and `{key}` filled in. */
  welcomeText: (
    key: WelcomeKey,
    language: "ar" | "en",
    values: { n?: number; m?: number; name?: string; key?: string; stop?: string } = {},
  ): string => {
    // A counted line in Arabic has its own singular, dual and plural forms.
    const counted = language === "ar" ? ARABIC_COUNTED[key] : undefined;
    if (counted !== undefined && values.n !== undefined) return counted(values.n);
    const digits = (n: number | undefined): string =>
      n === undefined ? "" : language === "ar" ? arabicDigits(n) : String(n);
    // Function replacers: a GitHub display name may contain `$&` or `$'`,
    // which a string replacement would interpret.
    return WELCOME_TEXT[key][language]
      .replace("{n}", () => digits(values.n))
      .replace("{m}", () => digits(values.m))
      .replace("{name}", () => values.name ?? "")
      .replace("{stop}", () => values.stop ?? "{stop}")
      .replace("{key}", () => values.key ?? "{key}");
  },
  setupVoiceSize: (language: "ar" | "en"): string =>
    language === "ar" ? "نحو ٦١ ميجابايت للتنزيل" : "about 61 MB to download",
  /** Windows only: the primary pair was taken and a second one is live. */
  hotkeyFallback: (combo: string, replacement: string, language: "ar" | "en"): string =>
    language === "ar"
      ? `اختصار ${combo} يستخدمه تطبيق آخر، لذا سيعمل ${replacement} بدلًا منه.`
      : `The ${combo} shortcut is taken by another app, so ${replacement} works instead.`,
  recordingFailed: (message: string, language: "ar" | "en"): string =>
    language === "ar" ? `تعذر تسجيل الصوت: ${message}` : `Recording failed: ${message}`,
  // M12 Task 7 (ruling 10, "voice leak"): `turn:new` reaches every
  // subscribed client, remote-paired phones included, so this no longer
  // carries a detail argument — a desktop-origin transcription failure's
  // own message (a wav path, a dependency's stderr) belongs only in the
  // laptop's own log line (voice-turn.ts's `log`), never in a broadcast
  // payload. Previously `transcriptionFailed(message, language)`.
  transcriptionFailed: (language: "ar" | "en"): string =>
    language === "ar" ? "فشل تحويل الصوت إلى نص." : "Transcription failed.",
  // Moved verbatim from main.ts's inline strings — the "recorded but heard
  // nothing" notice, distinct from transcriptionFailed (a broken pipeline)
  // above.
  nothingHeard: (language: "ar" | "en"): string =>
    language === "ar" ? "لم يُسمع شيء" : "Didn't catch that",
  // Ruling 17: generic, on purpose. A phone gets no filesystem path or
  // whisper/ffmpeg detail — that goes to the laptop console only
  // (voice-turn.ts's `log`). The desktop's own transcriptionFailed above,
  // which does carry the detail, is unchanged for desktop origin.
  voiceTurnFailed: (language: "ar" | "en"): string =>
    language === "ar"
      ? "تعذر فهم التسجيل على الحاسوب — حاول مرة أخرى."
      : "Couldn't understand the recording on the laptop — try again.",
  // remote:uploadAudio's own rejections (voice-upload.ts): a blob header
  // whose meta or bytes fail validation, before any temp dir or memory
  // entry is ever created.
  voiceUploadInvalid: (language: "ar" | "en"): string =>
    language === "ar" ? "تسجيل غير صالح." : "Invalid recording.",
  // One pending voice turn per device (ruling 9) — this is what the second,
  // still-in-flight upload or Retry gets back.
  voiceUploadBusy: (language: "ar" | "en"): string =>
    language === "ar"
      ? "جارٍ معالجة تسجيل سابق — انتظر قليلًا."
      : "Still working on an earlier recording — wait a moment.",
  // remote:uploadFile's own rejections (file-upload.ts): a blob header whose
  // meta or bytes fail validation, before any disk write or quota
  // reservation is ever made.
  fileUploadInvalid: (language: "ar" | "en"): string =>
    language === "ar" ? "ملف غير صالح." : "Invalid file.",
  // MAX_DEVICE_UPLOAD_BYTES / MAX_DEVICE_UPLOAD_FILES (file-upload.ts) — this
  // device already holds as much staged as it is allowed to at once.
  fileUploadQuotaExceeded: (language: "ar" | "en"): string =>
    language === "ar"
      ? "بلغ هذا الجهاز الحد الأقصى للملفات المؤقتة."
      : "This device already has the maximum amount staged.",
  // A disk-level failure staging the upload (never the dependency's own
  // message or a path — same discipline as voiceTurnFailed).
  tooManyPanes: (language: "ar" | "en"): string =>
    language === "ar"
      ? "لا يمكن فتح أكثر من ٨ أجزاء في تبويب واحد."
      : "A tab can have at most 8 panes.",
  splitFailed: (language: "ar" | "en"): string =>
    language === "ar" ? "تعذّر تقسيم الطرفية." : "Could not split the terminal.",
  fileUploadFailed: (language: "ar" | "en"): string =>
    language === "ar" ? "تعذّر حفظ الملف." : "Could not stage the file.",
  // resolve()/readJson()'s one shared failure for every reason a staged
  // file cannot be read back: unknown, expired, owned by another device, or
  // swapped for a symlink since it was written — deliberately
  // indistinguishable to the phone (file-upload.ts).
  fileUploadNotFound: (language: "ar" | "en"): string =>
    language === "ar" ? "لم يُعثر على الملف، أو انتهت صلاحيته." : "File not found, or it expired.",
  // Shared by remote:readJsonUpload's decode (malformed JSON, over
  // MAX_JSON_UPLOAD_BYTES, or past validateRemoteImport's depth/node/key
  // bounds) and a remote api:importPostman call that fails the same bounds
  // or MAX_IMPORT_REQUESTS once converted — one sentence for what is, to the
  // person reading it, the same fact either way.
  remoteImportRejected: (language: "ar" | "en"): string =>
    language === "ar"
      ? "هذا الملف كبير جدًا أو غير صالح للاستيراد."
      : "This file is too large or not valid to import.",
  // Task 4: prepareRemoteApiRequest's one shared rejection for every reason
  // a remote api:send/api:save call cannot run as sent — too large, an
  // unsupported auth mode (oauth2 above all), a collection over its row
  // cap, or a multipart file value that is not a clean upload-id reference
  // — deliberately indistinguishable to the phone, same discipline as
  // remoteImportRejected and fileUploadNotFound above.
  remoteApiRejected: (language: "ar" | "en"): string =>
    language === "ar"
      ? "هذا الطلب لا يمكن تنفيذه من جهاز عن بُعد."
      : "This request cannot run from a remote device.",
  remoteApiResponseTooLarge: (language: "ar" | "en"): string =>
    language === "ar" ? "استجابة الخادم كبيرة جدًا." : "The server response is too large.",
  // M12 Task 12 minor: the runner's own kind: "timeout" (http-runner.ts) —
  // the request never got a response within the configured timeout — for a
  // remote call, same discipline as remoteApiResponseTooLarge above: this
  // sentence, never the runner's raw abort text.
  remoteApiTimedOut: (language: "ar" | "en"): string =>
    language === "ar" ? "انتهت مهلة الطلب." : "The request timed out.",
  // The renderer's history-panel badge (`${n} sessions`) — pulled through
  // here rather than left as an inline English template literal both for
  // the language-in/string-out pattern above and because English's
  // one/many split ("1 session" vs "2 sessions") doesn't carry over to
  // Arabic: MSA counted nouns have distinct singular (1), dual (2),
  // plural (3-10), and a reversion to singular for 11+.
  sessionsCount: (count: number, language: "ar" | "en"): string =>
    language === "ar"
      ? arabicSessionsCount(count)
      : `${count} ${count === 1 ? "session" : "sessions"}`,
  // sessionId is renderer-supplied and echoed straight into the sentence;
  // capped so a caller passing something unbounded (accidentally or not)
  // cannot blow up the size of a string that ends up rendered in the UI.
  unknownSession: (sessionId: string, language: "ar" | "en"): string => {
    const id = sessionId.length > 100 ? `${sessionId.slice(0, 100)}…` : sessionId;
    return language === "ar"
      ? `لا أعرف جلسة بهذا المعرّف: ${id}`
      : `I don't know a session with that id: ${id}`;
  },
  // Shown when an IPC call arrives with an argument of the wrong type (a
  // buggy renderer caller, not necessarily a malicious one) — never echoes
  // the bad value back, since its shape/type is exactly what's untrusted.
  invalidArgument: (language: "ar" | "en"): string =>
    language === "ar" ? "طلب غير صالح." : "Invalid request.",
  // Shown for the whole time an Editor tab is waiting on code-server to
  // boot. Measured at 1.9-2.3s with the binaries warm and 9-13s cold, and
  // it used to be spent with an empty toolbar — the app looked frozen. The
  // wait belongs to code-server and cannot be removed, so it is stated.
  editorStarting: (language: "ar" | "en"): string =>
    language === "ar" ? "جارٍ تشغيل المحرر…" : "Starting the editor…",
  // The same, for DbGate. Its cold start was measured at 21.6s, so this is
  // the message a user is most likely to sit and read.
  databaseStarting: (language: "ar" | "en"): string =>
    language === "ar" ? "جارٍ تشغيل متصفح قواعد البيانات…" : "Starting the database browser…",
  // Shown when a code-server instance fails to start or become ready for
  // an Editor tab — the one caller left of what used to be the doc
  // viewer's shared failure text.
  editorUnavailable: (language: "ar" | "en"): string =>
    language === "ar" ? "تعذّر فتح المحرر." : "Could not open the editor.",
  // Shown when a DbGate instance fails to start or become ready for a
  // Database tab. Covers both "dbgate-serve is not installed" and "it never
  // began listening": the manager's own detail (a missing binary, a port
  // that was never announced) is developer-facing and rides underneath,
  // same split as editorUnavailable above.
  databaseUnavailable: (language: "ar" | "en"): string =>
    language === "ar" ? "تعذّر فتح قاعدة البيانات." : "Could not open the database browser.",
  // The Tracker's store would not open (a corrupt or newer tracker.db, a
  // folder in its place): every Tracker call rejects with this, the store's
  // own error after it. The rest of Jarvis keeps working.
  trackerUnavailable: (language: "ar" | "en"): string =>
    language === "ar" ? "تعذّر على المتتبّع فتح بياناته." : "The Tracker could not open its data.",
  // Shown when a headlamp-server instance fails to start or become ready
  // for a Cluster tab. Covers "the binary is not installed", "it never
  // began listening" and "the context is gone from the kubeconfig" alike:
  // the manager's own detail rides underneath, same split as
  // editorUnavailable and databaseUnavailable.
  clusterUnavailable: (language: "ar" | "en"): string =>
    language === "ar" ? "تعذّر فتح متصفّح العنقود." : "Could not open the cluster browser.",
  // Covers both halves of "main will not open that": a project it does not
  // know, and a chat name the project does not declare. There is nothing
  // spawned behind a chat tab, so unlike the three above this headline
  // never has a manager's detail underneath it.
  chatUnavailable: (language: "ar" | "en"): string =>
    language === "ar" ? "تعذّر فتح تلك المحادثة." : "Could not open that chat.",
  // Shown when ensureAwsSession's wait for saml2aws login to finish (typed
  // into a Workspace Terminal tab) runs out the clock — the terminal is left
  // open rather than closed out from under the user mid-login.
  clusterLoginTimedOut: (language: "ar" | "en"): string =>
    language === "ar"
      ? "لم تكتمل عملية الدخول إلى AWS في الوقت المحدد. تحقّق من الطرفية وحاول مرة أخرى."
      : "AWS login did not finish in time. Check the terminal and try again.",
  dockerNotInstalled: (language: "ar" | "en"): string =>
    language === "ar"
      ? "دوكر غير مثبّت، أو غير موجود في مسار الصدفة."
      : "Docker is not installed, or is not on the shell PATH.",
  dockerDaemonDown: (language: "ar" | "en"): string =>
    language === "ar" ? "خدمة دوكر لا تعمل." : "The Docker daemon is not running.",
  dockerNoContainers: (language: "ar" | "en"): string =>
    language === "ar"
      ? "لا توجد حاويات مهيأة لهذا المشروع"
      : "No containers configured for this project",
  dockerUnknownContainer: (language: "ar" | "en"): string =>
    language === "ar"
      ? "هذه الحاوية غير مهيأة لهذا المشروع."
      : "That container is not configured for this project.",
  // docker:follow's per-device cap (docker-followers.ts,
  // MAX_REMOTE_FOLLOWERS_PER_DEVICE = 4) — a phone that already has that
  // many Docker log tabs open is told to close one, rather than the
  // desktop silently spawning a fifth unbounded `docker logs -f` child for
  // that device.
  dockerFollowLimit: (language: "ar" | "en"): string =>
    language === "ar"
      ? "بلغ هذا الجهاز الحد الأقصى لعدد سجلات دوكر المتابَعة في آن واحد."
      : "This device already has the maximum number of Docker logs open at once.",
  // Distinct from dockerNoContainers: this project *has* containers, they
  // simply do not form one compose stack, so up and down have no target.
  dockerNoComposeProject: (language: "ar" | "en"): string =>
    language === "ar"
      ? "هذه الحاويات لا تنتمي إلى حزمة compose واحدة."
      : "These containers do not belong to a single compose project.",
  // Distinct again from dockerNoComposeProject: the containers *do* share one
  // compose project, but none of them carries the
  // com.docker.compose.project.working_dir label, so `compose up` has no
  // directory to run in. `down` still works — it needs only the project name.
  dockerNoComposeWorkingDir: (language: "ar" | "en"): string =>
    language === "ar"
      ? "لا يُعرف مجلد ملف compose لهذه الحزمة، فتعذّر تشغيلها."
      : "The compose file's directory for this stack is unknown, so it cannot be brought up.",
  // The row actions are glyphs, so their accessible name is the only thing
  // that says what they do — carried on both `title` and `aria-label`, for
  // the pointer and for a screen reader.
  dockerActionStart: (language: "ar" | "en"): string =>
    language === "ar" ? "تشغيل الحاوية" : "Start the container",
  dockerActionStop: (language: "ar" | "en"): string =>
    language === "ar" ? "إيقاف الحاوية" : "Stop the container",
  dockerActionRestart: (language: "ar" | "en"): string =>
    language === "ar" ? "إعادة تشغيل الحاوية" : "Restart the container",
  dockerActionShell: (language: "ar" | "en"): string =>
    language === "ar" ? "فتح صدفة داخل الحاوية" : "Open a shell inside the container",
  /** The count line under the pane's heading. "of N" rather than a
   *  running/stopped split because a container declared in `docker:` that
   *  Docker does not have is neither — and the total stays honest when one
   *  goes missing. */
  dockerRunningCount: (running: number, total: number, language: "ar" | "en"): string =>
    language === "ar" ? `${running} من ${total} تعمل` : `${running} of ${total} running`,
  dockerNoSelection: (language: "ar" | "en"): string =>
    language === "ar" ? "لم تُحدَّد حاوية" : "No container selected",
  dockerHeading: (language: "ar" | "en"): string => (language === "ar" ? "الحاويات" : "Containers"),
  terminalLinkConfirm: (url: string, language: "ar" | "en"): string =>
    language === "ar" ? `فتح هذا الرابط؟\n\n${url}` : `Open this link?\n\n${url}`,
  dockerConfirmStop: (name: string, language: "ar" | "en"): string =>
    language === "ar" ? `إيقاف ${name}؟` : `Stop ${name}?`,
  dockerConfirmRestart: (name: string, language: "ar" | "en"): string =>
    language === "ar" ? `إعادة تشغيل ${name}؟` : `Restart ${name}?`,
  dockerConfirmComposeDown: (project: string, language: "ar" | "en"): string =>
    language === "ar"
      ? `إيقاف حزمة ${project} وإزالة حاوياتها؟`
      : `Take down the ${project} stack? This removes its containers.`,
  // headlamp-server was measured at roughly twelve seconds cold — longer
  // than code-server, shorter than DbGate — so the toolbar says so for the
  // whole wait rather than leaving the app looking frozen.
  clusterStarting: (language: "ar" | "en"): string =>
    language === "ar" ? "جارٍ تشغيل متصفّح العنقود…" : "Starting the cluster browser…",
  // A project that declares no `clusters:` has nothing for the button to
  // open, which is most projects and always the personal browser. Its own
  // reason rather than personalHasNoDirectory: a cluster is not rooted in a
  // directory, so "no directory on disk" would be a false explanation.
  noClustersConfigured: (language: "ar" | "en"): string =>
    language === "ar"
      ? "لا توجد عناقيد مُعرَّفة لهذا المشروع."
      : "No clusters configured for this project.",
  // Follows noClustersConfigured exactly, and for the same reason: a chat
  // is not rooted in a directory either, so the personal browser's own
  // explanation would be the wrong one here.
  noChatConfigured: (language: "ar" | "en"): string =>
    language === "ar"
      ? "لا توجد محادثات مُعرَّفة لهذا المشروع."
      : "No chat configured for this project.",
  // The API tab's failures: a collection that could not be read, a request
  // that could not be saved, a runner that threw. The runner's own detail
  // (a refused connection, a DNS failure) is developer-facing and rides
  // underneath, same split as editorUnavailable.
  apiUnavailable: (language: "ar" | "en"): string =>
    language === "ar" ? "تعذّر تنفيذ الطلب." : "Could not run the request.",
  apiNoCollections: (language: "ar" | "en"): string =>
    language === "ar"
      ? "لا توجد مجموعات في هذا المشروع. أنشئ مجلدًا يحتوي على bruno.json."
      : "No collections in this project. Create a folder containing bruno.json.",
  apiDiscardEdits: (language: "ar" | "en"): string =>
    language === "ar" ? "تجاهل التعديلات غير المحفوظة؟" : "Discard unsaved changes?",
  apiUnresolved: (names: string, language: "ar" | "en"): string =>
    language === "ar" ? `متغيرات بلا قيمة: ${names}` : `No value for: ${names}`,
  // Scripts are preserved on save but never executed here, so a request that
  // carries one behaves differently than it would under `bru run`. Saying so
  // beats letting someone trust a green result.
  apiScriptsNotRun: (language: "ar" | "en"): string =>
    language === "ar"
      ? "لم تُنفَّذ السكربتات الخاصة بهذا الطلب."
      : "This request carries a script, which is not run here.",
  apiNewRequest: (language: "ar" | "en"): string =>
    language === "ar" ? "طلب جديد" : "New request",
  apiNewFolder: (language: "ar" | "en"): string => (language === "ar" ? "مجلد جديد" : "New folder"),
  apiNewCollection: (language: "ar" | "en"): string =>
    language === "ar" ? "مجموعة جديدة" : "New collection",
  apiImport: (language: "ar" | "en"): string =>
    language === "ar" ? "استيراد من Postman" : "Import from Postman",
  apiRename: (language: "ar" | "en"): string => (language === "ar" ? "إعادة تسمية" : "Rename"),
  apiDelete: (language: "ar" | "en"): string => (language === "ar" ? "حذف" : "Delete"),
  apiConfirmDelete: (name: string, language: "ar" | "en"): string =>
    language === "ar" ? `حذف ${name}؟` : `Delete ${name}?`,
  apiCopyCurl: (language: "ar" | "en"): string =>
    language === "ar" ? "نسخ كـ cURL" : "Copy as cURL",
  apiCopied: (language: "ar" | "en"): string => (language === "ar" ? "تم النسخ" : "Copied"),
  apiNoRequest: (language: "ar" | "en"): string =>
    language === "ar" ? "اختر طلبًا من القائمة." : "Pick a request from the list.",
  apiSending: (language: "ar" | "en"): string => (language === "ar" ? "جارٍ الإرسال…" : "Sending…"),
  // Assertions are evaluated here; scripts are not. The two live in the same
  // file and it must be clear which of them actually ran.
  apiTestsPassed: (passed: number, total: number, language: "ar" | "en"): string =>
    language === "ar" ? `نجح ${passed} من ${total}` : `${passed} of ${total} passed`,
  apiNoHistory: (language: "ar" | "en"): string =>
    language === "ar" ? "لا يوجد سجل بعد." : "Nothing sent yet.",
  apiNoCookies: (language: "ar" | "en"): string =>
    language === "ar" ? "لا توجد كوكيز محفوظة." : "No cookies stored.",
  apiNoConsole: (language: "ar" | "en"): string =>
    language === "ar" ? "لم تطبع السكربتات شيئًا." : "The scripts printed nothing.",
  apiNoTests: (language: "ar" | "en"): string =>
    language === "ar" ? "لا توجد تحققات لهذا الطلب." : "This request has no assertions.",
  // The bookmark store's failures (a disk write that failed, mainly) —
  // never echoes the store's own developer-facing detail.
  bookmarksUnavailable: (language: "ar" | "en"): string =>
    language === "ar" ? "تعذّر حفظ العلامات المرجعية." : "Could not save bookmarks.",
  /** The pencil on a bookmark chip and on an essential tile, and the label
   *  on the row it opens. */
  renameBookmark: (language: "ar" | "en"): string =>
    language === "ar" ? "إعادة تسمية الإشارة المرجعية" : "Rename bookmark",
  /** The store refuses a rename to nothing; this is the only place that
   *  turns its "blank-title" token into words. The chip shows the raw url
   *  when a title is empty, so a blank rename would read as a broken
   *  bookmark rather than as a rename that did what it was told. */
  bookmarkBlankTitle: (language: "ar" | "en"): string =>
    language === "ar" ? "اسم الإشارة المرجعية لا يمكن أن يكون فارغًا." : "A bookmark needs a name.",
  /** The store refuses a thirteenth pin; this is the only place that turns
   *  its "pin-limit" token into words. */
  bookmarkPinLimit: (limit: number, language: "ar" | "en"): string =>
    language === "ar"
      ? `لا يمكن تثبيت أكثر من ${limit} إشارة في الشبكة.`
      : `The grid holds ${limit} bookmarks; unpin one first.`,
  // Stands in the bookmarks list when the selected project has none. An
  // empty column in the sidebar reads as a rendering glitch rather than as
  // an empty list, and the star that fills it is two elements away in the
  // same chrome.
  noBookmarks: (language: "ar" | "en"): string =>
    language === "ar"
      ? "لا توجد علامات مرجعية — احفظ صفحة بالنجمة ★"
      : "No bookmarks yet — save a page with the ★",
  /** The accessible name of the pin control on a listed row — the click and
   *  keyboard path to the essentials grid, beside the drag one. */
  pinBookmark: (language: "ar" | "en"): string =>
    language === "ar" ? "تثبيت في الشبكة" : "Pin to the grid",
  /** The accessible name of the unpin action on a grid tile — the way back
   *  out of the grid without a drag. */
  unpinBookmark: (language: "ar" | "en"): string =>
    language === "ar" ? "إلغاء التثبيت" : "Unpin from the grid",
  /** Stands in the essentials grid while nothing is pinned. The grid keeps
   *  its height either way (it is the drop target for a dragged row), so
   *  without this it is a blank band with no explanation. */
  noEssentials: (language: "ar" | "en"): string =>
    language === "ar"
      ? "اسحب علامة مرجعية إلى هنا لتثبيتها"
      : "Drag a bookmark here, or use its pin",
  /** The ☰ button beside the address bar: the sidebar's own toggle. */
  toggleBookmarksSidebar: (language: "ar" | "en"): string =>
    language === "ar"
      ? "إظهار أو إخفاء شريط العلامات الجانبي"
      : "Show or hide the bookmarks sidebar",
  // Why a Resume button refused. One message for every reason — the agent
  // gone from the config, the recorded directory deleted, the spawn itself
  // failing — because to the reader they are the same fact: this
  // conversation cannot be picked back up, and the transcript above is
  // still readable either way.
  cannotResumeSession: (language: "ar" | "en"): string =>
    language === "ar" ? "تعذّر استئناف هذه الجلسة." : "This session cannot be resumed.",
  unknownProject: (language: "ar" | "en"): string =>
    language === "ar" ? "لا أعرف مشروعًا بهذا الاسم." : "I don't know a project by that name.",
  // Bug 7 ("edit any session record"): the agent select on the edit form
  // only ever offers a registry id, but the IPC handler validates again
  // rather than trusting the renderer.
  unknownAgent: (language: "ar" | "en"): string =>
    language === "ar" ? "لا أعرف وكيلًا بهذا المعرّف." : "I don't know an agent by that id.",
  // Bug 7: SessionManager owns state for a session it is currently running
  // — the pty observes it directly — so an edit cannot override state
  // while the row is live; project/agentId/model/summary can still change.
  cannotEditLiveSessionState: (language: "ar" | "en"): string =>
    language === "ar"
      ? "لا يمكن تغيير حالة جلسة قيد التشغيل."
      : "Can't change the state of a session that is still running.",
  // The personal browser's name in the project selector. Its *key* is the
  // reserved "__personal__" (see personal.ts) — never shown; this is what
  // the user reads, beside project names they chose themselves.
  personalProject: (language: "ar" | "en"): string => (language === "ar" ? "شخصي" : "Personal"),
  // Why Editor / Database / Terminal / API are dead while the personal
  // browser is selected. A disabled control with no stated reason reads as
  // a bug, so this goes into the tool status line beside them.
  personalHasNoDirectory: (language: "ar" | "en"): string =>
    language === "ar"
      ? "المتصفح الشخصي بلا مجلد على القرص — لا محرر ولا قاعدة بيانات ولا طرفية ولا واجهة برمجة."
      : "The personal browser has no folder on disk — no editor, database, terminal or API.",
  // Why the same buttons are dead for a project removed or renamed in Settings
  // that still has tabs open.
  projectNotInSettings: (language: "ar" | "en"): string =>
    language === "ar"
      ? "لم يعد هذا المشروع في الإعدادات. تبويباته المفتوحة تبقى حتى تغلقها."
      : "This project is no longer in Settings. Its open tabs stay until you close them.",
  // The Picture-in-Picture button, shown only while the page actually has a
  // video playing.
  pictureInPicture: (language: "ar" | "en"): string =>
    language === "ar" ? "شغّل الفيديو في نافذة عائمة" : "Float this video above everything",
  // The DevTools toggle in the address bar. Right-click is the only way back
  // from an undocked window, so the tooltip has to say it exists.
  devToolsToggle: (language: "ar" | "en"): string =>
    language === "ar"
      ? "أدوات المطوّر لهذه الصفحة — انقر بزر الفأرة الأيمن لاختيار مكانها"
      : "DevTools for this page — right-click to choose where they dock",
  devToolsDock: (side: "undocked" | "left" | "bottom" | "right", language: "ar" | "en"): string => {
    const ar = {
      undocked: "في نافذة منفصلة",
      left: "على اليسار",
      bottom: "في الأسفل",
      right: "على اليمين",
    };
    const en = {
      undocked: "Undock into a separate window",
      left: "Dock to left",
      bottom: "Dock to bottom",
      right: "Dock to right",
    };
    return language === "ar" ? `ثبّت أدوات المطوّر ${ar[side]}` : en[side];
  },
  devToolsClose: (language: "ar" | "en"): string =>
    language === "ar" ? "أغلق أدوات المطوّر" : "Close DevTools",
  // Settings' save flow. The headline is bilingual per the Global
  // Constraint every other view follows; parseConfig's own thrown message
  // (English, developer-facing — e.g. "Config `agents.x.command` must be a
  // string") is shown underneath it verbatim, the same headline-plus-
  // technical-detail split the Changes view and Providers panel already use.
  settingsSaveFailed: (language: "ar" | "en"): string =>
    language === "ar"
      ? "تعذّر حفظ الإعدادات — التفاصيل أدناه."
      : "Couldn't save settings — see below.",
  // Settings' path fields: the button that opens the native folder or file
  // picker, and the one refusal it can raise before anything is saved.
  settingsBrowse: (language: "ar" | "en"): string => (language === "ar" ? "استعراض…" : "Browse…"),
  settingsBrowseOutsideProject: (project: string, language: "ar" | "en"): string =>
    language === "ar"
      ? `اختر مجلدًا داخل المشروع ${project}.`
      : `Choose a folder inside the ${project} project.`,
  // Settings → Docker. The checklist offers only containers Settings does
  // not list yet, and files a container under a project only when its
  // compose directory is inside that project or the user picked it.
  settingsDockerFind: (language: "ar" | "en"): string =>
    language === "ar" ? "+ إضافة من Docker" : "+ Add from Docker",
  settingsDockerAddManually: (language: "ar" | "en"): string =>
    language === "ar" ? "إضافة بالاسم" : "Add by name",
  settingsDockerPickerHint: (language: "ar" | "en"): string =>
    language === "ar"
      ? "الحاويات الموجودة على هذا الجهاز وغير المضافة بعد. اختر لكل حاوية مشروعها."
      : "Containers on this machine that aren't in Settings yet. Pick the project each one belongs to.",
  settingsDockerPickerEmpty: (language: "ar" | "en"): string =>
    language === "ar"
      ? "كل الحاويات الموجودة على هذا الجهاز مضافة بالفعل."
      : "Every container on this machine is already in Settings.",
  settingsDockerChooseProject: (language: "ar" | "en"): string =>
    language === "ar" ? "اختر مشروعًا…" : "Choose a project…",
  settingsDockerPickerConfirm: (language: "ar" | "en"): string =>
    language === "ar" ? "إضافة المحدَّد" : "Add selected",
  settingsDockerPickerCancel: (language: "ar" | "en"): string =>
    language === "ar" ? "إلغاء" : "Cancel",
  settingsDockerNeedsProject: (names: readonly string[], language: "ar" | "en"): string =>
    language === "ar"
      ? `اختر مشروعًا لـ ${names.join("، ")}.`
      : `Choose a project for ${names.join(", ")}.`,
  settingsUndo: (language: "ar" | "en"): string =>
    language === "ar" ? "تراجع عن آخر تغيير" : "Undo last change",
  // The headings over each group of links in Settings' own nav.
  settingsNavGroup: (
    group: "app" | "agents" | "projects" | "voice" | "devices",
    language: "ar" | "en",
  ): string => {
    const names = {
      app: { ar: "التطبيق", en: "App" },
      agents: { ar: "الوكلاء", en: "Agents" },
      projects: { ar: "أدوات المشروع", en: "Project tools" },
      voice: { ar: "الصوت", en: "Voice" },
      devices: { ar: "الأجهزة", en: "Devices" },
    } as const;
    return names[group][language];
  },
  settingsUnfinishedRow: (language: "ar" | "en"): string =>
    language === "ar"
      ? "لم يُحفظ بعد: هناك صف ينقصه حقل مطلوب. أكمله ليُحفظ."
      : "Not saved yet: a row is missing a required value. Fill it in and it saves.",
  // Settings → General, the Workspace's tab layout.
  settingsWorkspaceLayout: (language: "ar" | "en"): string =>
    language === "ar" ? "تخطيط مساحة العمل" : "Workspace layout",
  settingsWorkspaceLayoutOption: (
    layout: "horizontal" | "vertical",
    language: "ar" | "en",
  ): string => {
    const names = {
      horizontal: { ar: "تبويبات أفقية", en: "Horizontal tabs" },
      vertical: { ar: "شجرة عمودية", en: "Vertical tree" },
    } as const;
    return names[layout][language];
  },
  settingsTreeScale: (language: "ar" | "en"): string =>
    language === "ar" ? "حجم الشجرة" : "Tree size",
  settingsTreeScaleOption: (percent: number, language: "ar" | "en"): string =>
    language === "ar" ? `${percent}٪` : `${percent}%`,
  settingsTreeScaleNote: (language: "ar" | "en"): string =>
    language === "ar"
      ? "للشاشات الكبيرة: يكبّر أو يصغّر كل ما في عمود الشجرة."
      : "For large screens: makes everything in the tree's column larger or smaller.",
  // The few config keys that would read as code if shown as they are. Any
  // other key is shown unchanged, so this answers undefined for it.
  settingsFieldCaption: (field: string, language: "ar" | "en"): string | undefined => {
    const captions: Record<string, { ar: string; en: string }> = {
      id: { ar: "المعرّف", en: "ID" },
      args: { ar: "المعطيات", en: "arguments" },
      configDir: { ar: "مجلد الإعدادات", en: "config directory" },
      passwordEnv: { ar: "متغيّر كلمة المرور", en: "password variable" },
      default: { ar: "الافتراضي", en: "Default" },
    };
    return Object.hasOwn(captions, field) ? captions[field]?.[language] : undefined;
  },
  settingsUndone: (language: "ar" | "en"): string =>
    language === "ar" ? "تم التراجع عن التغيير." : "Change undone.",
  settingsSavePaused: (language: "ar" | "en"): string =>
    language === "ar"
      ? "لم يُحفظ هذا التغيير: تعذّر تحديث هذه الصفحة. أعد فتح الإعدادات."
      : "This change is not saved: this page could not refresh. Reopen Settings.",
  settingsSaved: (language: "ar" | "en"): string => (language === "ar" ? "تم الحفظ." : "Saved."),
  settingsSavedLive: (language: "ar" | "en"): string =>
    language === "ar" ? "تم الحفظ. التغييرات مفعّلة الآن." : "Saved. Changes are active now.",
  // Task 23: Settings → General, "Keep Jarvis running in the background".
  daemonTitle: (language: "ar" | "en"): string =>
    language === "ar" ? "إبقاء جارفيس يعمل في الخلفية" : "Keep Jarvis running in the background",
  daemonGeneral: (language: "ar" | "en"): string => (language === "ar" ? "عام" : "General"),
  daemonDescription: (language: "ar" | "en"): string =>
    language === "ar"
      ? "تبقى الطرفيات وتشغيلات الوكلاء تعمل بعد إغلاق التطبيق، ويبقى الوصول من الهاتف متاحًا."
      : "Terminals and agent runs keep going after you quit the app, and your phone can still reach this machine.",
  daemonConfirmEnableTitle: (language: "ar" | "en"): string =>
    language === "ar" ? "تشغيل جارفيس في الخلفية؟" : "Run Jarvis in the background?",
  daemonConfirmEnable: (language: "ar" | "en"): string =>
    language === "ar"
      ? "ستُغلق الطرفيات المفتوحة في هذه النافذة، وكذلك تشغيلات الوكلاء الجارية. بعد ذلك تبقى الطرفيات الجديدة تعمل حتى بعد إغلاق التطبيق."
      : "Open terminals in this window will close, and so will running agents. After that, new terminals keep running even when you quit the app.",
  daemonConfirmDisableTitle: (language: "ar" | "en"): string =>
    language === "ar" ? "إيقاف التشغيل في الخلفية؟" : "Stop running in the background?",
  daemonConfirmDisable: (language: "ar" | "en"): string =>
    language === "ar"
      ? "ستُغلق الطرفيات التي تعمل في الخلفية، ثم يُعاد تشغيل جارفيس داخل التطبيق."
      : "Terminals running in the background will close, and Jarvis restarts inside the app.",
  daemonContinue: (language: "ar" | "en"): string => (language === "ar" ? "متابعة" : "Continue"),
  daemonCancel: (language: "ar" | "en"): string => (language === "ar" ? "إلغاء" : "Cancel"),
  daemonStateOff: (language: "ar" | "en"): string =>
    language === "ar" ? "متوقف. يعمل جارفيس داخل التطبيق." : "Off. Jarvis runs inside the app.",
  daemonStateOffSession: (language: "ar" | "en"): string =>
    language === "ar"
      ? "متوقف لهذه الجلسة فقط. يعمل جارفيس داخل التطبيق حتى يُعاد تشغيله."
      : "Stopped for this session. Jarvis runs inside the app until it restarts.",
  daemonStateStarting: (language: "ar" | "en"): string =>
    language === "ar" ? "جارٍ التشغيل…" : "Starting…",
  daemonStateRunning: (pid: number, uptime: string, language: "ar" | "en"): string =>
    language === "ar"
      ? `يعمل (العملية ${pid}، منذ ${uptime}).`
      : `Running (pid ${pid}, up ${uptime}).`,
  daemonStateFailed: (reason: string, language: "ar" | "en"): string =>
    language === "ar" ? `تعذّر التشغيل: ${reason}` : `Not running: ${reason}`,
  daemonLastLogLine: (line: string, language: "ar" | "en"): string =>
    language === "ar" ? `آخر سطر في السجل: ${line}` : `Last log line: ${line}`,
  daemonUptime: (ms: number, language: "ar" | "en"): string => {
    const seconds = Math.max(0, Math.floor(ms / 1000));
    const [d, h, m] = [
      Math.floor(seconds / 86_400),
      Math.floor((seconds % 86_400) / 3_600),
      Math.floor((seconds % 3_600) / 60),
    ];
    const unit = (value: number, en: string, ar: string) =>
      language === "ar" ? `${value} ${ar}` : `${value}${en}`;
    if (d > 0) return `${unit(d, "d", "ي")} ${unit(h, "h", "س")}`;
    if (h > 0) return `${unit(h, "h", "س")} ${unit(m, "m", "د")}`;
    if (m > 0) return unit(m, "m", "د");
    return unit(seconds, "s", "ث");
  },
  daemonRestart: (language: "ar" | "en"): string =>
    language === "ar" ? "إعادة تشغيل الخدمة" : "Restart daemon",
  daemonStopNow: (language: "ar" | "en"): string =>
    language === "ar" ? "إيقاف الآن (لهذه الجلسة)" : "Stop now (this session only)",
  daemonChangeFailed: (detail: string, language: "ar" | "en"): string =>
    language === "ar" ? `تعذّر التغيير: ${detail}` : `Couldn't change it: ${detail}`,
  daemonBusy: (language: "ar" | "en"): string =>
    language === "ar" ? "ما زال تغيير آخر قيد التنفيذ." : "Another change is still running.",
  daemonFallbackTitle: (language: "ar" | "en"): string =>
    language === "ar"
      ? "تعذّر الوصول إلى خدمة جارفيس في الخلفية"
      : "Jarvis couldn't reach its background service",
  daemonFallback: (
    reason: string,
    lastLogLine: string | undefined,
    language: "ar" | "en",
  ): string =>
    [
      language === "ar"
        ? `لم تستجب الخدمة في الخلفية (${reason}).`
        : `The background service didn't answer (${reason}).`,
      ...(lastLogLine === undefined
        ? []
        : [
            language === "ar"
              ? `آخر سطر في السجل: ${lastLogLine}`
              : `Last log line: ${lastLogLine}`,
          ]),
    ].join("\n"),
  daemonStuckTitle: (language: "ar" | "en"): string =>
    language === "ar"
      ? "خدمة جارفيس في الخلفية لا تتوقف"
      : "Jarvis's background service won't stop",
  daemonStuck: (language: "ar" | "en"): string =>
    language === "ar"
      ? "بدأت خدمة jarvisd ولم تتوقف، فلن يشغّل جارفيس نسخة ثانية داخل التطبيق. أغلق جارفيس، وأوقف jarvisd (أو أعد تشغيل الجهاز)، ثم افتحه من جديد."
      : "jarvisd started and won't stop, so Jarvis won't run a second copy inside the app. Quit Jarvis, stop jarvisd (or restart the computer), then open Jarvis again.",
  daemonNotAttached: (language: "ar" | "en"): string =>
    language === "ar"
      ? "لا يعمل جارفيس في الخلفية الآن."
      : "Jarvis isn't running in the background right now.",
  daemonMoveToApplications: (language: "ar" | "en"): string =>
    language === "ar"
      ? "يعمل جارفيس من نسخة مؤقتة وضعها macOS. انقل جارفيس إلى مجلد التطبيقات ثم افتحه من هناك، لتبقى الخدمة في الخلفية مرتبطة بمكان ثابت."
      : "Jarvis is running from a temporary copy macOS made. Move Jarvis to the Applications folder and open it from there, so the background service points at a fixed place.",
  daemonNotService: (language: "ar" | "en"): string =>
    language === "ar"
      ? "لم تبدأ خدمة الخلفية هذه النسخة من jarvisd، فلا يستطيع جارفيس إعادة تشغيلها. أعد تشغيلها حيث تعمل."
      : "This jarvisd wasn't started by the background service, so Jarvis can't restart it. Restart it where it runs.",
  daemonStateAttached: (pid: number, uptime: string, language: "ar" | "en"): string =>
    language === "ar"
      ? `متصل بخدمة jarvisd كانت تعمل مسبقًا (العملية ${pid}، منذ ${uptime}). الإعداد متوقف، فلن تبدأ عند تسجيل الدخول.`
      : `Attached to a jarvisd that was already running (pid ${pid}, up ${uptime}). The setting is off, so it won't start at login.`,
  daemonRunInApp: (language: "ar" | "en"): string =>
    language === "ar" ? "التشغيل داخل التطبيق هذه المرة" : "Run inside the app this time",
  daemonQuit: (language: "ar" | "en"): string => (language === "ar" ? "إنهاء" : "Quit"),
  daemonRestartManualTitle: (language: "ar" | "en"): string =>
    language === "ar" ? "أعد تشغيل خدمة جارفيس" : "Restart the Jarvis daemon",
  daemonRestartManual: (language: "ar" | "en"): string =>
    language === "ar"
      ? "تعمل خدمة jarvisd بدون مدير خدمات، فلا يمكنها إعادة تشغيل نفسها. أوقفها ثم شغّلها يدويًا لتطبيق الإعدادات."
      : "jarvisd runs without a service manager, so it can't restart itself. Stop it and start it again to apply the settings.",
  settingsSavedRestart: (language: "ar" | "en"): string =>
    language === "ar"
      ? "تم الحفظ. أعد التشغيل لتطبيق تغييرات خدمات البدء."
      : "Saved. Restart to apply startup-service changes.",
  reloadJarvis: (language: "ar" | "en"): string =>
    language === "ar" ? "إعادة تحميل جارفيس" : "Reload Jarvis",
  deleteBlock: (language: "ar" | "en"): string =>
    language === "ar" ? "حذف الكتلة" : "Delete block",
  deleteBlockTitle: (language: "ar" | "en"): string =>
    language === "ar" ? "احذف هذه الكتلة" : "Delete this block",
  prayerHeading: (language: "ar" | "en"): string =>
    language === "ar" ? "مواقيت الصلاة" : "Prayer times",
  prayerShow: (language: "ar" | "en"): string =>
    language === "ar" ? "اعرض الصلاة القادمة في الرأس" : "show next prayer in header",
  prayerLatitude: (language: "ar" | "en"): string => (language === "ar" ? "خط العرض" : "latitude"),
  prayerLongitude: (language: "ar" | "en"): string =>
    language === "ar" ? "خط الطول" : "longitude",
  prayerUseLocation: (language: "ar" | "en"): string =>
    language === "ar" ? "استخدم موقعي" : "Use my location",
  prayerNotifyBefore: (language: "ar" | "en"): string =>
    language === "ar" ? "التنبيه قبل الصلاة" : "notify before prayer",
  prayerNotifyBeforeMinutes: (language: "ar" | "en"): string =>
    language === "ar" ? "الدقائق" : "minutes",
  prayerNotifyAtTime: (language: "ar" | "en"): string =>
    language === "ar" ? "التنبيه عند وقت الصلاة" : "notify at prayer time",
  prayerLocationNote: (language: "ar" | "en"): string =>
    language === "ar"
      ? "تُستخدم طريقة الحساب المصرية. يطلب macOS الموقع عبر CoreLocation. على Linux وWindows قد يتصل Chromium بخدمة الموقع من Google وقد يفشل بلا مفتاح. يمكنك إدخال الإحداثيات يدويًا."
      : "Uses the Egyptian calculation method. macOS asks CoreLocation. On Linux and Windows, Chromium may contact Google's location service and can fail without a key. You can enter coordinates manually.",
  prayerAlexandria: (language: "ar" | "en"): string =>
    language === "ar" ? "الإسكندرية" : "Alexandria",
  prayerCustomLocation: (language: "ar" | "en"): string =>
    language === "ar" ? "موقع مخصص" : "Custom location",
  prayerName: (name: string, language: "ar" | "en"): string => {
    if (language === "en") return name === "Prayer" ? "Prayer" : name;
    return (
      (
        {
          Fajr: "الفجر",
          Dhuhr: "الظهر",
          Asr: "العصر",
          Maghrib: "المغرب",
          Isha: "العشاء",
          Prayer: "الصلاة",
        } as Record<string, string>
      )[name] ?? name
    );
  },
  prayerDuration: (hours: number, minutes: number, language: "ar" | "en"): string =>
    language === "ar"
      ? hours > 0
        ? `${hours} س ${minutes} د`
        : `${minutes} د`
      : hours > 0
        ? `${hours}h ${minutes}m`
        : `${minutes}m`,
  prayerUnavailable: (language: "ar" | "en"): string =>
    language === "ar"
      ? "الموقع غير متاح؛ تُستخدم الإسكندرية"
      : "Location unavailable; using Alexandria",
  prayerLocating: (language: "ar" | "en"): string =>
    language === "ar" ? "جارٍ تحديد الموقع…" : "Locating…",
  prayerCurrentLocation: (language: "ar" | "en"): string =>
    language === "ar" ? "الموقع الحالي" : "Current location",
  prayerDenied: (name: string, language: "ar" | "en"): string =>
    language === "ar" ? `رُفض الموقع؛ يُستخدم ${name}` : `Location denied; using ${name}`,
  // Bug 5: shown after navigator.geolocation has already failed and the
  // main-process IP lookup (ip-locate.ts) succeeded instead — names the
  // source so a coarse, IP-derived location is never mistaken for GPS.
  prayerLocatedByIp: (name: string, language: "ar" | "en"): string =>
    language === "ar" ? `تحديد الموقع عبر IP: ${name}` : `Located by IP: ${name}`,
  prayerNext: (name: string, duration: string, language: "ar" | "en"): string =>
    language === "ar" ? `${name} بعد ${duration}` : `${name} in ${duration}`,
  // The 5 minutes right after a prayer's own time — the header names it
  // rather than counting down to whatever comes next (prayer.ts's own
  // "justPassed" window).
  prayerNow: (name: string, language: "ar" | "en"): string =>
    language === "ar" ? `${name} الآن` : `${name} now`,
  prayerTitle: (location: string, name: string, language: "ar" | "en"): string =>
    language === "ar"
      ? `${location} · الصلاة القادمة ${name}`
      : `${location} · next prayer ${name}`,
  // board 0's topbar carries no numbers any more — the Dashboard SYSTEM
  // panel is the only place CPU/RAM/DISK render — but a machine in real
  // trouble still needs a signal from every route, so a small danger dot
  // takes their place, named in its own tooltip instead of a number. Takes
  // which readings are critical rather than a pre-joined string, so the
  // Arabic "and" is never spliced onto an English word list.
  topbarDangerTitle: (
    cpuCritical: boolean,
    diskCritical: boolean,
    language: "ar" | "en",
  ): string => {
    const cpu = language === "ar" ? "المعالج" : "CPU";
    const disk = language === "ar" ? "القرص" : "disk";
    const and = language === "ar" ? "و" : " and ";
    const names = [cpuCritical ? cpu : undefined, diskCritical ? disk : undefined]
      .filter((name): name is string => name !== undefined)
      .join(and);
    return language === "ar" ? `${names} مرتفع جدًا` : `${names} critically high`;
  },
  renameTab: (language: "ar" | "en"): string =>
    language === "ar" ? "إعادة تسمية علامة التبويب" : "Rename tab",
  // The chip's own tooltip — double-click is the fast path, but nothing on
  // the chip itself said so until the right-click menu below existed to
  // explain it from.
  tabRenameHint: (language: "ar" | "en"): string =>
    language === "ar" ? "انقر نقرًا مزدوجًا لإعادة التسمية" : "Double-click to rename",
  // The right-click menu's own three items — short, unlike renameTab above
  // (that one labels the rename input itself, not a menu row beside Reload
  // and Close).
  tabMenuRename: (language: "ar" | "en"): string => (language === "ar" ? "إعادة تسمية" : "Rename"),
  tabMenuReload: (language: "ar" | "en"): string => (language === "ar" ? "إعادة تحميل" : "Reload"),
  tabMenuClose: (language: "ar" | "en"): string => (language === "ar" ? "إغلاق" : "Close"),
  // Task 8: the tab menu's fourth item, opening this tab's own plan panel.
  tabMenuPlans: (language: "ar" | "en"): string => (language === "ar" ? "الخطط" : "Plans"),
  tabMenuPopOut: (language: "ar" | "en"): string =>
    language === "ar" ? "فتح في نافذة جديدة" : "Open in new window",
  tabMenuPopIn: (language: "ar" | "en"): string =>
    language === "ar" ? "العودة إلى النافذة الرئيسية" : "Return to main window",
  tabMenuDebugCopy: (language: "ar" | "en"): string =>
    language === "ar" ? "فتح نسخة تصحيح" : "Open debug copy",
  // The rows of the project tree's "+" menu (new-tab-menu.ts).
  newTabKind: (kind: NewTabKind, language: "ar" | "en"): string => {
    const names: Record<NewTabKind, [string, string]> = {
      claude: ["Claude session", "جلسة Claude"],
      terminal: ["Terminal", "طرفية"],
      editor: ["Editor", "محرر"],
      room: ["Room", "غرفة"],
      database: ["Database", "قاعدة بيانات"],
      api: ["API", "واجهة API"],
      agent: ["Start agent", "بدء وكيل"],
      changes: ["Git changes", "تغييرات Git"],
      cluster: ["Cluster", "عنقود"],
      docker: ["Docker", "حاويات Docker"],
      chat: ["Chat", "دردشة"],
      web: ["Web page", "صفحة ويب"],
    };
    return names[kind][language === "ar" ? 1 : 0];
  },
  // The project tree (renderer/workspace-tree.ts). A row's status is a drawn
  // mark, so these words are all a screen reader has of it.
  treeLabel: (language: "ar" | "en"): string =>
    language === "ar" ? "المشاريع وعلامات التبويب" : "Projects and tabs",
  treeStatus: (status: "waiting" | "done" | "working" | "idle", language: "ar" | "en"): string => {
    const words: Record<typeof status, [string, string]> = {
      waiting: ["Waiting for you", "بانتظارك"],
      done: ["Done, not seen yet", "انتهى ولم تره بعد"],
      working: ["Working", "يعمل"],
      idle: ["Idle", "خامل"],
    };
    return words[status][language === "ar" ? 1 : 0];
  },
  treeStatusUnavailable: (language: "ar" | "en"): string =>
    language === "ar" ? "الحالة غير متاحة" : "Status unavailable",
  treeTabs: (count: number, language: "ar" | "en"): string =>
    language === "ar" ? arabicTabsCount(count) : `${count} ${count === 1 ? "tab" : "tabs"}`,
  treeUnread: (count: number, language: "ar" | "en"): string =>
    language === "ar" ? `غير المقروءة: ${count}` : `${count} unread`,
  treeNewTab: (project: string, language: "ar" | "en"): string =>
    language === "ar" ? `علامة تبويب جديدة في ${project}` : `New tab in ${project}`,
  /** A row's whole accessible name: what it is, then what is true of it. */
  treeRowName: (parts: readonly string[], language: "ar" | "en"): string =>
    parts.join(language === "ar" ? "، " : ", "),
  // The column the tree stands in, and the thin strip it shrinks to
  // (renderer/workspace-column.ts). `keys` is the shortcut, as written.
  columnShrink: (keys: string, language: "ar" | "en"): string =>
    language === "ar" ? `تصغير العمود (${keys})` : `Shrink the column (${keys})`,
  columnExpand: (keys: string, language: "ar" | "en"): string =>
    language === "ar" ? `توسيع العمود (${keys})` : `Expand the column (${keys})`,
  columnWidth: (language: "ar" | "en"): string =>
    language === "ar" ? "عرض العمود" : "Column width",
  columnProjects: (language: "ar" | "en"): string => (language === "ar" ? "المشاريع" : "Projects"),
  // The topbar screenshot button, its native menu and its result popover.
  screenshotButtonLabel: (language: "ar" | "en"): string =>
    language === "ar" ? "لقطة شاشة" : "Screenshot",
  screenshotMenuArea: (language: "ar" | "en"): string =>
    language === "ar" ? "تحديد منطقة" : "Select an area",
  screenshotMenuWindow: (language: "ar" | "en"): string =>
    language === "ar" ? "هذه النافذة" : "This window",
  screenshotMenuScreen: (language: "ar" | "en"): string =>
    language === "ar" ? "الشاشة كاملة" : "Whole screen",
  screenshotCopied: (language: "ar" | "en"): string =>
    language === "ar" ? "نُسخت إلى الحافظة" : "Copied to clipboard",
  screenshotSaveAs: (language: "ar" | "en"): string =>
    language === "ar" ? "حفظ باسم…" : "Save as…",
  screenshotDismiss: (language: "ar" | "en"): string => (language === "ar" ? "إغلاق" : "Dismiss"),
  screenshotPreviewAlt: (language: "ar" | "en"): string =>
    language === "ar" ? "معاينة لقطة الشاشة" : "Screenshot preview",
  screenshotSaved: (name: string, language: "ar" | "en"): string =>
    language === "ar" ? `تم الحفظ: ${name}` : `Saved ${name}`,
  screenshotPermission: (language: "ar" | "en"): string =>
    language === "ar"
      ? "اسمح لجارفيس بتسجيل الشاشة من إعدادات النظام ‏> الخصوصية والأمان ‏> تسجيل الشاشة، ثم أعد المحاولة."
      : "Allow Jarvis to record the screen in System Settings > Privacy & Security > Screen Recording, then try again.",
  screenshotBusy: (language: "ar" | "en"): string =>
    language === "ar" ? "لقطة أخرى قيد التنفيذ." : "Another screenshot is in progress.",
  screenshotFailed: (detail: string, language: "ar" | "en"): string =>
    language === "ar"
      ? `تعذّر التقاط الشاشة: ${detail}`
      : `Could not take the screenshot: ${detail}`,
  screenshotSaveFailed: (detail: string, language: "ar" | "en"): string =>
    language === "ar" ? `تعذّر حفظ اللقطة: ${detail}` : `Could not save the screenshot: ${detail}`,
  screenshotGone: (language: "ar" | "en"): string =>
    language === "ar" ? "لم تعد هذه اللقطة متاحة." : "That screenshot is no longer available.",
  popoutPlaceholderTitle: (language: "ar" | "en"): string =>
    language === "ar" ? "مفتوح في نافذة أخرى" : "Open in another window",
  popoutShowWindow: (language: "ar" | "en"): string =>
    language === "ar" ? "إظهار النافذة" : "Show window",
  popoutBringBack: (language: "ar" | "en"): string =>
    language === "ar" ? "إعادته إلى هنا" : "Bring back here",
  popoutTabMark: (language: "ar" | "en"): string =>
    language === "ar" ? "مفتوح في نافذة أخرى" : "In another window",
  // Ruling P22: gitChanges() always reads the repository's current working
  // tree, never a per-session snapshot. For a session that has already
  // ended, showing that data under its name would repeat exactly the lie
  // ruling P21 removed from the session badge — so the Changes view says
  // so plainly instead of pretending the file list is that session's own
  // work. Task 16's per-session recorded git metadata retires this notice.
  changesShowCurrentState: (agentId: string, language: "ar" | "en"): string =>
    language === "ar"
      ? `انتهت هذه الجلسة — ما يظهر أدناه هو الحالة الحالية للمستودع، وليس بالضرورة ما كتبه ${agentId}.`
      : `This session has ended — what's shown below is the repository's current state, not necessarily ${agentId}'s work.`,
  // GitFileDiff.binary: git itself (or a NUL-byte read) confirmed the file
  // is not text, so there is no line-by-line diff to draw at all.
  //
  // Ruling P25: the pane and the voice lane (core's gitDiffOpenedText,
  // packages/core/src/git/messages.ts) describe the same condition in the
  // same moment for the same file, so they use the same wording — this is
  // that sentence minus its trailing `: ${path}` clause, since the pane
  // already shows the filename in its own header and does not need it
  // repeated inside the note.
  diffBinaryFile: (language: "ar" | "en"): string =>
    language === "ar" ? "هذا ملف ثنائي ولا يمكن عرض فروقه." : "Binary file — no diff to show.",
  // GitFileDiff.tooLarge (ruling P8): the file or its diff exceeded the
  // provider's size cap and was never read, so this is deliberately a
  // different sentence from diffBinaryFile — "too big to show" is not the
  // same fact as "not text", and conflating them was Task 14's first-draft
  // mistake this message exists to avoid repeating. Wording reused from
  // core's gitDiffOpenedText per ruling P25, same as diffBinaryFile above.
  diffTooLarge: (language: "ar" | "en"): string =>
    language === "ar" ? "الملف كبير جدًا لعرض الفروق." : "Too large to show a diff for.",
  // hunks.length === 0 with binary and tooLarge both false: a real diff
  // read that simply found nothing to show (e.g. a mode-only change, or
  // the file picked from the list has since gone back to matching HEAD).
  diffNoChanges: (language: "ar" | "en"): string =>
    language === "ar" ? "لا توجد تغييرات لعرضها." : "No changes to show.",
  // I2: the Changes view shipped as an English-only lane in an
  // Arabic-primary app (Global Constraints names this exact defect — it was
  // a real phase-1 regression). Every string below routes through here
  // instead of a literal in changes.ts/index.html.
  //
  // "Commit N files" is the sharpest case: a counted noun, not a sentence
  // with a number dropped in — exactly what arabicSessionsCount above
  // exists for. It uses a table of its own (arabicFilesCount below), *not*
  // arabicSessionsCount's: see the comment on arabicFilesCount for why the
  // two must stay separate despite looking identical in shape.
  //
  // count === 0 is a case of its own rather than arabicFilesCount("لا ملفات"
  // etc.): "حفظ" (Save/Commit) is a transitive verbal noun, and "Save no
  // files" is not a grammatical verb-object phrase in Arabic any more than
  // it reads naturally in English — there is no noun for it to govern. The
  // button is disabled at zero anyway, so the bare verb is what's shown.
  commitButtonLabel: (count: number, language: "ar" | "en"): string =>
    language === "ar"
      ? count === 0
        ? "حفظ"
        : `حفظ ${arabicFilesCount(count)}`
      : `Commit ${count} ${count === 1 ? "file" : "files"}`,
  // `ago` is formatAgo()'s own already-localised output; this just joins it
  // to the agent id as one label/value pair, same shape as the rest of this
  // table.
  writtenBy: (agentId: string, ago: string, language: "ar" | "en"): string =>
    language === "ar" ? `بواسطة ${agentId} · ${ago}` : `written by ${agentId} · ${ago}`,
  navDashboard: (language: "ar" | "en"): string => (language === "ar" ? "اللوحة" : "Dashboard"),
  navChanges: (language: "ar" | "en"): string => (language === "ar" ? "التغييرات" : "Changes"),
  navSession: (language: "ar" | "en"): string => (language === "ar" ? "الجلسات" : "Sessions"),
  navPeople: (language: "ar" | "en"): string => (language === "ar" ? "الأشخاص" : "People"),
  navReviews: (language: "ar" | "en"): string =>
    language === "ar" ? "مراجعات السحب" : "PR reviews",
  navTracker: (language: "ar" | "en"): string => (language === "ar" ? "المتتبّع" : "Tracker"),
  navTodos: (language: "ar" | "en"): string => (language === "ar" ? "المهام" : "Todos"),
  todosToday: (language: "ar" | "en"): string => (language === "ar" ? "اليوم" : "Today"),
  todosUpcoming: (language: "ar" | "en"): string => (language === "ar" ? "القادمة" : "Upcoming"),
  todosProjects: (language: "ar" | "en"): string => (language === "ar" ? "المشاريع" : "Projects"),
  todosArchived: (language: "ar" | "en"): string => (language === "ar" ? "المؤرشفة" : "Archived"),
  todosArchivedListLabel: (name: string, language: "ar" | "en"): string =>
    language === "ar" ? `${name} (مؤرشفة)` : `${name} (archived)`,
  todosLists: (language: "ar" | "en"): string => (language === "ar" ? "القوائم" : "Lists"),
  todosNewList: (language: "ar" | "en"): string =>
    language === "ar" ? "+ قائمة جديدة" : "+ New list",
  todosNewListLabel: (language: "ar" | "en"): string =>
    language === "ar" ? "اسم القائمة الجديدة" : "New list name",
  todosGroupBy: (language: "ar" | "en"): string => (language === "ar" ? "تجميع حسب" : "Group by"),
  todosByUrgency: (language: "ar" | "en"): string =>
    language === "ar" ? "حسب الاستعجال" : "By urgency",
  todosByProject: (language: "ar" | "en"): string =>
    language === "ar" ? "حسب المشروع" : "By project",
  todosQuickAddLabel: (language: "ar" | "en"): string =>
    language === "ar" ? "إضافة سريعة" : "Quick add",
  todosQuickAddPlaceholder: (language: "ar" | "en"): string =>
    language === "ar"
      ? "أضف نقطة…  مثال: «إصلاح تحديث الرمز #Payments !p1 due fri»"
      : "Add a point…  e.g. “Fix token refresh #Payments !p1 due fri”",
  todosGroupOverdue: (language: "ar" | "en"): string => (language === "ar" ? "متأخرة" : "Overdue"),
  todosGroupToday: (language: "ar" | "en"): string =>
    language === "ar" ? "مستحقة اليوم" : "Due today",
  todosGroupDoing: (language: "ar" | "en"): string =>
    language === "ar" ? "قيد التنفيذ" : "In progress",
  todosGroupBlocked: (language: "ar" | "en"): string => (language === "ar" ? "معطّلة" : "Blocked"),
  todosGroupOpen: (language: "ar" | "en"): string => (language === "ar" ? "مفتوحة" : "Open"),
  todosGroupDone: (language: "ar" | "en"): string => (language === "ar" ? "منجزة" : "Done"),
  todosStatusTodo: (language: "ar" | "en"): string => (language === "ar" ? "للتنفيذ" : "To do"),
  todosStatusDoing: (language: "ar" | "en"): string =>
    language === "ar" ? "قيد التنفيذ" : "Doing",
  todosStatusBlocked: (language: "ar" | "en"): string => (language === "ar" ? "معطّلة" : "Blocked"),
  todosStatusDone: (language: "ar" | "en"): string => (language === "ar" ? "منجزة" : "Done"),
  todosPriorityLabel: (language: "ar" | "en"): string =>
    language === "ar" ? "الأولوية" : "Priority",
  todosStatusLabel: (language: "ar" | "en"): string => (language === "ar" ? "الحالة" : "Status"),
  todosDueLabel: (language: "ar" | "en"): string =>
    language === "ar" ? "تاريخ الاستحقاق" : "Due date",
  todosDueToday: (language: "ar" | "en"): string => (language === "ar" ? "اليوم" : "Today"),
  todosDueTomorrow: (language: "ar" | "en"): string => (language === "ar" ? "غدًا" : "Tomorrow"),
  todosDueYesterday: (language: "ar" | "en"): string => (language === "ar" ? "أمس" : "Yesterday"),
  todosEmpty: (language: "ar" | "en"): string =>
    language === "ar" ? "لا شيء هنا بعد." : "Nothing here yet.",
  todosEmptyDetail: (language: "ar" | "en"): string =>
    language === "ar" ? "اختر نقطة لعرض تفاصيلها." : "Select a point to see its details.",
  todosTitleLabel: (language: "ar" | "en"): string => (language === "ar" ? "العنوان" : "Title"),
  todosNotes: (language: "ar" | "en"): string => (language === "ar" ? "ملاحظات" : "Notes"),
  todosNotesPlaceholder: (language: "ar" | "en"): string =>
    language === "ar" ? "أضف ملاحظات…" : "Add notes…",
  todosSubtasks: (language: "ar" | "en"): string =>
    language === "ar" ? "المهام الفرعية" : "Sub-tasks",
  todosAddSubtask: (language: "ar" | "en"): string =>
    language === "ar" ? "أضف مهمة فرعية…" : "Add a sub-task…",
  todosLinkedSessions: (language: "ar" | "en"): string =>
    language === "ar" ? "الجلسات المرتبطة" : "Linked sessions",
  todosThread: (language: "ar" | "en"): string => (language === "ar" ? "النقاش" : "Thread"),
  todosCommentPlaceholder: (language: "ar" | "en"): string =>
    language === "ar" ? "اكتب تعليقًا…" : "Write a comment…",
  todosSend: (language: "ar" | "en"): string => (language === "ar" ? "إرسال" : "Send"),
  todosNoComments: (language: "ar" | "en"): string =>
    language === "ar" ? "لا تعليقات بعد." : "No comments yet.",
  todosDelete: (language: "ar" | "en"): string => (language === "ar" ? "حذف" : "Delete"),
  todosConfirmDelete: (language: "ar" | "en"): string =>
    language === "ar" ? "اضغط مرة أخرى للحذف" : "Click again to delete",
  todosBack: (language: "ar" | "en"): string =>
    language === "ar" ? "العودة إلى الأصل" : "Back to parent",
  todosClose: (language: "ar" | "en"): string => (language === "ar" ? "إغلاق" : "Close"),
  todosDeleteComment: (language: "ar" | "en"): string =>
    language === "ar" ? "حذف التعليق" : "Delete comment",
  todosError: (language: "ar" | "en"): string =>
    language === "ar" ? "لم تنجح العملية. حاول مجددًا." : "That did not work. Try again.",
  todosMe: (language: "ar" | "en"): string => (language === "ar" ? "أنت" : "you"),
  todosStale: (count: number, language: "ar" | "en"): string =>
    language === "ar" ? `${count} بلا تحديث منذ 7 أيام أو أكثر` : `${count} untouched for 7+ days`,
  todosSubtitle: (open: number, overdue: number, language: "ar" | "en"): string =>
    language === "ar"
      ? `${open} مستحقة اليوم · ${overdue} متأخرة`
      : `${open} due today · ${overdue} overdue`,
  todosMarkDone: (title: string, done: boolean, language: "ar" | "en"): string =>
    language === "ar"
      ? `${done ? "إعادة فتح" : "إنجاز"}: ${title}`
      : `${done ? "Reopen" : "Mark done"}: ${title}`,
  todosSubtaskProgress: (done: number, total: number): string => `${done}/${total}`,
  todosLinkSession: (language: "ar" | "en"): string =>
    language === "ar" ? "ربط جلسة" : "Link a session",
  todosNoSessionsToLink: (language: "ar" | "en"): string =>
    language === "ar" ? "لا توجد جلسات للربط." : "No sessions to link.",
  todosUnlink: (language: "ar" | "en"): string => (language === "ar" ? "فصل" : "Unlink"),
  todosSessionMissing: (language: "ar" | "en"): string =>
    language === "ar" ? "الجلسة غير موجودة" : "Session not found",
  todosSessionRunning: (language: "ar" | "en"): string =>
    language === "ar" ? "قيد التشغيل" : "Running",
  todosSessionEnded: (language: "ar" | "en"): string => (language === "ar" ? "انتهت" : "Ended"),
  todosAgentAccount: (language: "ar" | "en"): string =>
    language === "ar" ? "حساب الوكيل" : "Agent account",
  todosNoAccount: (language: "ar" | "en"): string =>
    language === "ar" ? "بلا حساب" : "No account",
  todosAddToTodo: (language: "ar" | "en"): string =>
    language === "ar" ? "أضف إلى المهام" : "Add to todo",
  todosLinkedTo: (titles: string, language: "ar" | "en"): string =>
    language === "ar" ? `مرتبطة بـ: ${titles}` : `Linked to: ${titles}`,
  todosNewFromSession: (language: "ar" | "en"): string =>
    language === "ar" ? "نقطة جديدة من هذه الجلسة" : "New point from this session",
  todosLinkExisting: (language: "ar" | "en"): string =>
    language === "ar" ? "ربط بنقطة موجودة…" : "Link to existing point…",
  todosSearchPoints: (language: "ar" | "en"): string =>
    language === "ar" ? "ابحث في النقاط" : "Search points",
  todosNoMatchingPoints: (language: "ar" | "en"): string =>
    language === "ar" ? "لا نقاط مطابقة." : "No matching points.",
  todosUnavailable: (language: "ar" | "en"): string =>
    language === "ar"
      ? "المهام غير متاحة: تعذّر فتح قاعدة بياناتها."
      : "Todos unavailable: its database could not be opened.",
  todosRenameList: (language: "ar" | "en"): string =>
    language === "ar" ? "إعادة تسمية القائمة" : "Rename list",
  todosRenameListLabel: (language: "ar" | "en"): string =>
    language === "ar" ? "اسم القائمة" : "List name",
  todosDeleteList: (language: "ar" | "en"): string =>
    language === "ar" ? "حذف القائمة" : "Delete list",
  todosConfirmDeleteList: (name: string, count: number, language: "ar" | "en"): string =>
    language === "ar"
      ? `حذف القائمة "${name}" و${count} نقطة فيها؟`
      : `Delete the list "${name}" and its ${count} ${count === 1 ? "point" : "points"}?`,
  todosConfirmYesDelete: (language: "ar" | "en"): string =>
    language === "ar" ? "نعم، احذف" : "Yes, delete",
  todosCancel: (language: "ar" | "en"): string => (language === "ar" ? "إلغاء" : "Cancel"),
  todosEditComment: (language: "ar" | "en"): string =>
    language === "ar" ? "تعديل التعليق" : "Edit comment",
  todosSaveComment: (language: "ar" | "en"): string => (language === "ar" ? "حفظ" : "Save"),
  todosEditCommentLabel: (language: "ar" | "en"): string =>
    language === "ar" ? "نص التعليق" : "Comment text",
  todosConfirmDeleteComment: (language: "ar" | "en"): string =>
    language === "ar" ? "حذف هذا التعليق؟" : "Delete this comment?",
  todosSearchSessions: (language: "ar" | "en"): string =>
    language === "ar" ? "ابحث في الجلسات" : "Search sessions",
  todosNoMatchingSessions: (language: "ar" | "en"): string =>
    language === "ar" ? "لا جلسات مطابقة." : "No matching sessions.",
  todosSessionPointFallback: (agentId: string, language: "ar" | "en"): string =>
    language === "ar" ? `جلسة ${agentId}` : `${agentId} session`,
  // Todos v2: tags, search, expandable rows, resizable detail.
  todosPriorityName: (priority: 1 | 2 | 3, language: "ar" | "en"): string =>
    priority === 1
      ? language === "ar"
        ? "عالية"
        : "High"
      : priority === 2
        ? language === "ar"
          ? "متوسطة"
          : "Medium"
        : language === "ar"
          ? "منخفضة"
          : "Low",
  todosPoint: (language: "ar" | "en"): string => (language === "ar" ? "نقطة" : "Point"),
  todosZoom: (language: "ar" | "en"): string => (language === "ar" ? "حجم المهام" : "Todos size"),
  todosZoomHint: (keys: string, language: "ar" | "en"): string =>
    language === "ar"
      ? `${keys} أثناء عرض هذه الصفحة. يتغير حجم المهام فقط.`
      : `${keys} while this page is open. Only Todos changes size.`,
  todosWiden: (language: "ar" | "en"): string =>
    language === "ar" ? "توسيع اللوحة" : "Widen the panel",
  todosRestoreWidth: (language: "ar" | "en"): string =>
    language === "ar" ? "استعادة العرض" : "Restore the width",
  todosResizeLabel: (language: "ar" | "en"): string =>
    language === "ar" ? "تغيير عرض لوحة التفاصيل" : "Resize the detail panel",
  todosShowSubtasks: (language: "ar" | "en"): string =>
    language === "ar" ? "عرض المهام الفرعية" : "Show sub-tasks",
  todosHideSubtasks: (language: "ar" | "en"): string =>
    language === "ar" ? "إخفاء المهام الفرعية" : "Hide sub-tasks",
  todosTags: (language: "ar" | "en"): string => (language === "ar" ? "الوسوم" : "Tags"),
  todosAddTag: (language: "ar" | "en"): string => (language === "ar" ? "+ إضافة" : "+ add"),
  todosAddTagLabel: (language: "ar" | "en"): string =>
    language === "ar" ? "أضف وسمًا" : "Add a tag",
  todosRemoveTag: (tag: string, language: "ar" | "en"): string =>
    language === "ar" ? `إزالة الوسم ${tag}` : `Remove the tag ${tag}`,
  todosBadTag: (language: "ar" | "en"): string =>
    language === "ar"
      ? "الوسم كلمة واحدة: حروف وأرقام و - أو _ (حتى 32)، وفيه حرف."
      : "A tag is one word: letters, numbers, - or _ (up to 32), with a letter in it.",
  todosTooManyTags: (language: "ar" | "en"): string =>
    language === "ar" ? "الحد الأقصى 10 وسوم." : "At most 10 tags.",
  todosSubtasksOf: (done: number, total: number, language: "ar" | "en"): string =>
    language === "ar" ? `${done} من ${total}` : `${done} of ${total}`,
  todosLinkShort: (language: "ar" | "en"): string => (language === "ar" ? "+ ربط" : "+ Link"),
  todosSearchScope: (language: "ar" | "en"): string =>
    language === "ar" ? "نطاق البحث" : "Search scope",
  todosScopeList: (language: "ar" | "en"): string =>
    language === "ar" ? "هذه القائمة" : "This list",
  todosScopeAll: (language: "ar" | "en"): string =>
    language === "ar" ? "كل القوائم" : "All lists",
  todosMatches: (count: number, language: "ar" | "en"): string =>
    language === "ar" ? `${count} نتيجة` : count === 1 ? "1 match" : `${count} matches`,
  todosFilterOn: (tag: string, on: boolean, language: "ar" | "en"): string =>
    language === "ar"
      ? on
        ? `إزالة تصفية الوسم ${tag}`
        : `تصفية بالوسم ${tag}`
      : on
        ? `Remove the ${tag} tag filter`
        : `Filter by the ${tag} tag`,
  todosAddSubtaskHint: (language: "ar" | "en"): string =>
    language === "ar" ? "أضف مهمة فرعية… (+وسم)" : "Add a sub-task… (+tag works too)",
  navWorkspace: (language: "ar" | "en"): string =>
    language === "ar" ? "مساحة العمل" : "Workspace",
  navSettings: (language: "ar" | "en"): string => (language === "ar" ? "الإعدادات" : "Settings"),
  // Top bar: inbox bell, my status and the online-contacts stack.
  inboxButtonLabel: (count: number, language: "ar" | "en"): string =>
    count === 0
      ? language === "ar"
        ? "صندوق الوارد"
        : "Inbox"
      : language === "ar"
        ? `صندوق الوارد، ${count} بانتظارك`
        : `Inbox, ${count} waiting`,
  presenceStackLabel: (names: string, language: "ar" | "en"): string =>
    language === "ar" ? `متصلون: ${names}` : `Online: ${names}`,
  /** The top bar's presence stack: "2 online". */
  presenceCount: (count: number, language: "ar" | "en"): string => {
    if (language !== "ar") return `${count} online`;
    // Arabic counts: singular, dual, 3–10 (plural genitive), 11+ (singular accusative).
    if (count === 1) return "متصل واحد";
    if (count === 2) return "متصلان";
    if (count >= 3 && count <= 10) return `${count} متصلين`;
    return `${count} متصلًا`;
  },
  presenceOnline: (language: "ar" | "en"): string => (language === "ar" ? "متصل" : "online"),
  presenceOffline: (language: "ar" | "en"): string => (language === "ar" ? "غير متصل" : "offline"),
  presenceConnecting: (language: "ar" | "en"): string =>
    language === "ar" ? "جارٍ الاتصال" : "connecting",
  // The top bar's avatar, its account menu and the Sign in chip (account-menu.ts), and the
  // bottom status bar's own label.
  accountMenuUi: (language: "ar" | "en") => {
    const ar = language === "ar";
    return {
      /** The avatar button: "@alice, Available. Account menu". */
      button: (login: string, status: string): string =>
        ar ? `@${login}، ${status}. قائمة الحساب` : `@${login}, ${status}. Account menu`,
      menu: ar ? "الحساب" : "Account",
      status: ar ? "الحالة" : "Status",
      available: ar ? "متاح" : "Available",
      dnd: ar ? "عدم الإزعاج" : "Do Not Disturb",
      dndHint: ar ? "بلا رنين" : "no ringing",
      verified: ar ? "موثّق على GitHub" : "Verified on GitHub",
      notPublished: ar ? "المفتاح غير منشور" : "Key not published",
      deviceKey: ar ? "مفتاح الجهاز" : "Device key",
      copy: ar ? "نسخ" : "Copy",
      copied: ar ? "تم النسخ" : "Copied",
      copyKey: ar ? "نسخ بصمة المفتاح كاملة" : "Copy the full key fingerprint",
      addPerson: ar ? "إضافة شخص" : "Add person",
      settings: ar ? "إعدادات التعاون" : "Collaboration settings",
      github: ar ? "عرض على GitHub" : "View on GitHub",
      signOut: ar ? "تسجيل الخروج" : "Sign out",
      signIn: ar ? "تسجيل الدخول" : "Sign in",
      signInLabel: ar ? "تسجيل الدخول عبر GitHub" : "Sign in with GitHub",
      statusBar: ar ? "الحالة" : "Status",
    };
  },
  // Presence statuses (status-ui.ts, status-dialog.ts; design/collab/beta2/statuses.html).
  statusUi: (language: "ar" | "en") => {
    const ar = language === "ar";
    return {
      available: ar ? "متاح" : "Available",
      busy: ar ? "مشغول" : "Busy",
      dnd: ar ? "عدم الإزعاج" : "Do not disturb",
      brb: ar ? "سأعود قريبًا" : "Be right back",
      away: ar ? "بالخارج" : "Away",
      appearAway: ar ? "الظهور بالخارج" : "Appear away",
      offline: ar ? "غير متصل" : "Offline",
      appearOffline: ar ? "الظهور غير متصل" : "Appear offline",
      ooo: ar ? "خارج المكتب" : "Out of office",
      inCall: ar ? "في مكالمة" : "In a call",
      online: ar ? "متصل" : "Online",
      busyHint: ar ? "المكالمات ترنّ" : "calls still ring",
      dndHint: ar ? "بلا رنين" : "no rings",
      autoIdle: ar ? "تلقائيًا بعد ١٠ دقائق خمول" : "automatically, after 10 minutes idle",
      autoCall: ar ? "تلقائيًا أثناء المكالمة" : "automatically, during a call",
      setMessage: ar ? "تعيين رسالة الحالة…" : "Set status message…",
      reset: ar ? "إعادة ضبط الحالة" : "Reset status",
      clearMessage: ar ? "مسح رسالة الحالة" : "Clear status message",
      /** "Out of office · 🌴 Back on Sunday" */
      line: (status: string, message: string): string =>
        message === "" ? status : `${status} · ${message}`,
      // The dialog
      dialogLabel: (status: string): string =>
        ar ? `رسالة الحالة: ${status}` : `Status message: ${status}`,
      message: ar ? "رسالة الحالة" : "Status message",
      emoji: ar ? "رمز تعبيري" : "Emoji",
      messagePlaceholder: ar ? "ما الذي تفعله؟" : "What's happening?",
      clearAfter: ar ? "المسح بعد" : "Clear after",
      endsAt: ar ? "ينتهي في" : "Ends",
      hour: ar ? "ساعة" : "1 hour",
      today: ar ? "اليوم" : "Today",
      week: ar ? "هذا الأسبوع" : "This week",
      pick: ar ? "اختيار تاريخ…" : "Pick a date…",
      never: ar ? "أبدًا" : "Never",
      pickLabel: ar ? "التاريخ والوقت" : "Date and time",
      autoReply: ar ? "الرد التلقائي (اختياري)" : "Automatic reply (optional)",
      autoReplyPlaceholder: ar
        ? "أنا خارج المكتب حتى الأحد. للأمور العاجلة اسأل وكيلي."
        : "I'm out until Sunday. For urgent things, ask my agent.",
      autoReplySwitch: ar
        ? "إرسال الرد مرة واحدة لكل شخص، فقط عندما يراسلني"
        : "Send the reply once per person, only when they message me",
      cancel: ar ? "إلغاء" : "Cancel",
      save: ar ? "حفظ" : "Save",
      tooLong: ar ? "الرسالة أطول من ١٠٠ حرف." : "The message is longer than 100 characters.",
      badDate: ar ? "اختر وقتًا في المستقبل." : "Choose a time in the future.",
      failed: ar ? "تعذّر حفظ الحالة." : "Couldn't save the status.",
      // Out of office banner in a chat: "Muhammad is out of office until Sun 7 Dec".
      oooBanner: (who: string, until: string | undefined): string =>
        until === undefined
          ? ar
            ? `${who} خارج المكتب`
            : `${who} is out of office`
          : ar
            ? `${who} خارج المكتب حتى ${until}`
            : `${who} is out of office until ${until}`,
      oooStillArrive: ar ? "الرسائل تصل كالمعتاد." : "Messages still arrive.",
      // Settings → Collaboration → Availability
      current: ar ? "حالتك" : "Your status",
      change: ar ? "تغيير…" : "Change…",
      dndShortcut: ar
        ? "اختصار لحالة «عدم الإزعاج»: لا ترنّ المكالمات."
        : "A shortcut for the Do not disturb status: calls don't ring.",
    };
  },
  // The Session view's empty state, before the agent has printed anything.
  // Distinct from "this session produced no output at all": a just-started
  // process routinely sits here for a second or two.
  sessionNoOutput: (language: "ar" | "en"): string =>
    language === "ar" ? "لا يوجد إخراج بعد…" : "No output yet…",
  // Shown when no session has been started, so there is nothing to open.
  sessionNone: (language: "ar" | "en"): string =>
    language === "ar" ? "لا توجد جلسة مفتوحة." : "No session open.",
  // The Refresh button's aria-label, in both the Sessions view header and
  // the Dashboard SESSIONS card header — one label, since both trigger the
  // same sessions:refresh scan.
  refreshSessions: (language: "ar" | "en"): string =>
    language === "ar" ? "تحديث الجلسات" : "Refresh sessions",
  // A row process-scan.ts found running outside Jarvis — the chip that
  // marks it read-only in both the session table and its own header.
  sessionOutsideJarvis: (language: "ar" | "en"): string =>
    language === "ar" ? "خارج جارفيس" : "outside Jarvis",
  // An external row's summary before any transcript has been matched to it
  // (session-import.ts's own comment applies here too: liveness is a guess
  // no file can prove, so this says only that the process exists, never
  // that it is "running" in a sense Jarvis observed).
  sessionRunningOutsideJarvis: (language: "ar" | "en"): string =>
    language === "ar" ? "قيد التشغيل خارج جارفيس" : "Running outside Jarvis",
  // An external row whose agent the user typed into one of Jarvis's own
  // Terminal panes — not a session Jarvis started, but not outside it
  // either. The chip, and the summary before a transcript is matched.
  sessionInJarvisTerminal: (language: "ar" | "en"): string =>
    language === "ar" ? "في طرفية جارفيس" : "in Jarvis terminal",
  sessionRunningInJarvisTerminal: (language: "ar" | "en"): string =>
    language === "ar" ? "قيد التشغيل في طرفية جارفيس" : "Running in a Jarvis terminal",
  // Shown when an external row's process was found but no transcript could
  // be matched to it — distinct from sessionNone, which means no session is
  // open at all.
  sessionNoTranscript: (language: "ar" | "en"): string =>
    language === "ar"
      ? "لا يوجد نص محادثة لهذه الجلسة بعد."
      : "No transcript found for this session yet.",
  // Where speech lands while a session's terminal is open. Named
  // explicitly because it is the one thing about voice the terminal itself
  // cannot show, and being wrong about it means talking to another agent.
  voiceGoesHere: (language: "ar" | "en"): string =>
    language === "ar" ? "⌥Space يتحدث إلى هذه الجلسة" : "⌥Space talks to this session",
  voiceListeningHere: (language: "ar" | "en"): string =>
    language === "ar" ? "يستمع… إلى هذه الجلسة" : "Listening… to this session",
  changedFilesLabel: (language: "ar" | "en"): string =>
    language === "ar" ? "الملفات المعدّلة" : "CHANGED FILES",
  // The header's repo-path/branch separator ("~/projects/acme on
  // feat/checkout-retry"). Both neighbouring values are technical tokens
  // (a filesystem path, a git ref) that stay LTR regardless of language, so
  // this is the same preposition English uses, not a sentence to reorder.
  pathBranchSeparator: (language: "ar" | "en"): string => (language === "ar" ? "على" : "on"),
  sideBySideLabel: (language: "ar" | "en"): string =>
    language === "ar" ? "جنبًا إلى جنب" : "Side by side",
  unifiedLabel: (language: "ar" | "en"): string => (language === "ar" ? "موحّد" : "Unified"),
  beforeColumnLabel: (language: "ar" | "en"): string => (language === "ar" ? "قبل" : "BEFORE"),
  afterColumnLabel: (language: "ar" | "en"): string => (language === "ar" ? "بعد" : "AFTER"),
  testsGroupLabel: (language: "ar" | "en"): string => (language === "ar" ? "الاختبارات" : "TESTS"),
  commitMessagePlaceholder: (language: "ar" | "en"): string =>
    language === "ar" ? "رسالة الحفظ…" : "Commit message…",
  stageFileLabel: (language: "ar" | "en"): string =>
    language === "ar" ? "تجهيز الملف" : "Stage file",
  unstageFileLabel: (language: "ar" | "en"): string =>
    language === "ar" ? "إلغاء تجهيز الملف" : "Unstage file",
  // Providers panel chrome (Task 9). The account-status *sentences*
  // (providerStatusLine et al.) belong to @jarvis/core's own messages.ts —
  // these are only the panel's own labels, same split as everywhere else
  // in this file (I2: no English-only lane beside a bilingual table).
  //
  // The panel header itself stays the hardcoded literal "Providers" in
  // index.html, consistent with the other four hardcoded English panel
  // titles (System, Sessions, Conversation, History) — translating this
  // one alone is a product decision about the whole dashboard, not this
  // feature's to make (ruling S22).
  providersEmpty: (language: "ar" | "en"): string =>
    language === "ar" ? "لا توجد حسابات مُعرّفة." : "No providers are configured.",
  // The row's own label. "LEFT", not "USED": the System panel above shows
  // consumption, this shows headroom, and the label is what makes the
  // meter's direction unambiguous.
  capacityLeftLabel: (language: "ar" | "en"): string => (language === "ar" ? "المتبقي" : "LEFT"),
  // Three different facts, never collapsed into one "unknown".
  capacityUnsupported: (language: "ar" | "en"): string =>
    language === "ar" ? "لا يوفّر قراءة للسعة" : "no capacity reading available",
  // Every source is free (a snapshot file, Codex's logs, the signed-in gh —
  // SETUP.md §5): unavailable means that account's source has produced
  // nothing yet, so the row says where to look.
  capacityUnavailable: (language: "ar" | "en"): string =>
    language === "ar"
      ? "لا توجد قراءة استخدام بعد — راجع الإعداد §5"
      : "no usage reading yet — see Setup §5",
  capacityNeverRead: (language: "ar" | "en"): string =>
    language === "ar" ? "لم تُقرأ السعة بعد" : "capacity not checked yet",
  // `clock` is an already-formatted HH:MM value, interpolated at the tail.
  // Ruling P30: never "resets in 3 hours" — an absolute time needs no
  // counted noun in Arabic and stays true as the reading ages.
  capacityResetsAt: (clock: string, language: "ar" | "en"): string =>
    language === "ar" ? `يتجدد ${clock}` : `resets ${clock}`,
  capacityAsOf: (clock: string, language: "ar" | "en"): string =>
    language === "ar" ? `حتى ${clock}` : `as of ${clock}`,
  refreshProviders: (language: "ar" | "en"): string =>
    language === "ar" ? "تحديث حالة الحسابات" : "Refresh provider status",
  providerHealth: (state: "degraded" | "outage" | "unknown", language: "ar" | "en"): string => {
    if (state === "degraded") return language === "ar" ? "الخدمة متعثرة" : "service degraded";
    if (state === "outage") return language === "ar" ? "الخدمة متوقفة" : "service down";
    return language === "ar" ? "حالة الخدمة غير معروفة" : "service status unknown";
  },

  // The Dashboard's core stage (design/DashboardBrain.dc.html): the PROJECTS
  // label sits beside a live filter and a running/waiting readout, unlike the
  // other four panel titles (System/Sessions/Providers/Conversation), which
  // stay the hardcoded English literals ruling S22 fixed them as — those are
  // static chrome, but this label shares a line with genuinely dynamic,
  // already-bilingual text (the filter placeholder, the counts), so it goes
  // through the same table rather than being the one English word among them.
  dashboardProjectsLabel: (language: "ar" | "en"): string =>
    language === "ar" ? "المشاريع" : "PROJECTS",
  dashboardFilterPlaceholder: (language: "ar" | "en"): string =>
    language === "ar" ? "تصفية…" : "Filter…",
  // The filter input's own accessible name — visually hidden, same pattern
  // as design/DashboardBrain.dc.html's `<label for="pf">`.
  dashboardFilterLabel: (language: "ar" | "en"): string =>
    language === "ar" ? "تصفية المشاريع" : "Filter projects",
  // Shared by the core stage's own readout and the SESSIONS card header,
  // which show the identical "N running · M waiting" fact in two places
  // (design/DashboardBrain.dc.html rows 1 and 3) — one table entry keeps them
  // from drifting apart in wording.
  dashboardRunningWaiting: (running: number, waiting: number, language: "ar" | "en"): string =>
    language === "ar"
      ? `${running} قيد التشغيل · ${waiting} في الانتظار`
      : `${running} running · ${waiting} waiting`,
  dashboardAllSessions: (language: "ar" | "en"): string =>
    language === "ar" ? "كل الجلسات" : "All sessions",
  // A project node's own per-project badge, distinct from the header's
  // combined running-and-waiting count above.
  dashboardNodeRunning: (count: number, language: "ar" | "en"): string =>
    language === "ar" ? `${count} قيد التشغيل` : `${count} running`,
  dashboardNodeWaiting: (language: "ar" | "en"): string =>
    language === "ar" ? "قيد الانتظار" : "waiting",
  // An idle node's status line: the word alone, or the word plus whatever the
  // project row already knows (its dirty file count — no new IPC invents a
  // richer fact than that for this redesign).
  dashboardIdle: (language: "ar" | "en"): string => (language === "ar" ? "خامل" : "idle"),
  dashboardIdleDirty: (files: number, language: "ar" | "en"): string =>
    language === "ar" ? `${files} ملفات معدّلة` : `${files} changed`,
  dashboardNoProjects: (language: "ar" | "en"): string =>
    language === "ar"
      ? "لا مشاريع معدّة. أضف واحدًا من الإعدادات."
      : "No projects configured. Add one in Settings.",
  dashboardNoMatches: (language: "ar" | "en"): string =>
    language === "ar" ? "لا توجد مشاريع مطابقة." : "No matching projects.",
  dashboardNoSessions: (language: "ar" | "en"): string =>
    language === "ar" ? "لا توجد جلسات بعد." : "No sessions yet.",
  // A project node's four icon-only shortcuts (design/DashboardBrain.dc.html's
  // `.actions`) — aria-label and title both, since the button carries no
  // visible text of its own (round 4: it used to be the label itself,
  // rendered as unbounded text that overflowed the card).
  dashboardActionTerminal: (language: "ar" | "en"): string =>
    language === "ar" ? "الطرفية" : "Terminal",
  dashboardActionEditor: (language: "ar" | "en"): string =>
    language === "ar" ? "المحرر" : "Editor",
  dashboardActionBrowser: (language: "ar" | "en"): string =>
    language === "ar" ? "المتصفح" : "Browser",
  dashboardActionDocker: (language: "ar" | "en"): string => (language === "ar" ? "دوكر" : "Docker"),

  // Settings → Collaboration (collab-settings.ts): identity, network, Do Not Disturb, blocked.
  // Settings → Collaboration (design/collab/beta2/collab-settings.html). A string array is a
  // sentence with bold parts: every odd item is drawn bold (collab-settings.ts rich()).
  // The tray icon's menu and tooltip (tray.ts). The statuses' own names are statusUi's.
  tray: (language: "ar" | "en") => {
    const ar = language === "ar";
    const unread = (n: number): string => {
      const count = n > 99 ? "99+" : String(n);
      return ar ? `${count} غير مقروء` : `${count} unread`;
    };
    return {
      open: ar ? "فتح Jarvis" : "Open Jarvis",
      unread,
      /** A part that is zero is left out. */
      agents: (working: number, waiting: number): string =>
        [
          ...(working > 0 ? [ar ? `${working} قيد العمل` : `${working} working`] : []),
          ...(waiting > 0 ? [ar ? `${waiting} بانتظارك` : `${waiting} waiting for you`] : []),
        ].join(ar ? "، " : ", "),
      setStatus: ar ? "تعيين الحالة" : "Set status",
      outOfOffice: ar ? "خارج المكتب…" : "Out of office…",
      settings: ar ? "الإعدادات…" : "Settings…",
      quit: ar ? "إنهاء Jarvis" : "Quit Jarvis",
      tooltip: (n: number): string => (n > 0 ? `Jarvis: ${unread(n)}` : "Jarvis"),
    };
  },
  /** Native collaboration alerts (desktop-alerts.ts). */
  collabAlerts: (language: "ar" | "en") => {
    const ar = language === "ar";
    return {
      accept: ar ? "قبول" : "Accept",
      decline: ar ? "رفض" : "Decline",
      test: "Jarvis",
      testBody: ar ? "الإشعارات تعمل." : "Notifications are working.",
    };
  },

  // Tracker P4 (D13): the native notifications for the action events that need the user
  // (tracker-action-events.ts builds them, main's tracker-alerts.ts shows them). The approval
  // request is PT's own wording ("<kind> on <repo>, asked by <agent>."); Arabic isolates the repo
  // label and the agent name, which are Latin-script names.
  trackerActionKind: (kind: string, language: "ar" | "en"): string => {
    const labels: Record<string, [en: string, ar: string]> = {
      "test-noop": ["Test action", "إجراء تجريبي"],
      "send-to-environment": ["Send to environment", "الإرسال إلى بيئة"],
      "continue-conflict": ["Continue conflict", "متابعة التعارض"],
      "sync-copy": ["Sync copy", "مزامنة النسخة"],
      "merge-stack-next": ["Merge next in stack", "دمج التالي في الحزمة"],
      "rebase-stack-child": ["Rebase stack child", "إعادة تأسيس فرع الحزمة"],
      "delete-branches": ["Delete branches", "حذف الفروع"],
      "restore-branch": ["Restore branch", "استعادة الفرع"],
    };
    const label = Object.hasOwn(labels, kind) ? labels[kind] : undefined;
    if (label === undefined) return kind;
    return language === "ar" ? label[1] : label[0];
  },
  trackerAlert: (
    kind: "approval" | "succeeded" | "failed" | "conflict",
    parts: {
      /** trackerActionKind's label. */
      action: string;
      repository?: string;
      /** Who confirmed it: an agent (by name when it gave one) or the user. */
      asker: { type: "user" } | { type: "agent"; name?: string };
    },
    language: "ar" | "en",
  ): { title: string; body: string } => {
    const ar = language === "ar";
    const where =
      parts.repository === undefined
        ? ""
        : ar
          ? ` على ${isolateName(parts.repository)}`
          : ` on ${parts.repository}`;
    const what = `${parts.action}${where}`;
    switch (kind) {
      case "approval": {
        const asker =
          parts.asker.type === "user"
            ? ar
              ? "أنت"
              : "you"
            : parts.asker.name === undefined
              ? ar
                ? "وكيل"
                : "an agent"
              : ar
                ? isolateName(parts.asker.name)
                : parts.asker.name;
        return ar
          ? { title: "المتتبّع: مطلوبة موافقتك", body: `${what}، طلبه ${asker}.` }
          : { title: "Tracker: approval needed", body: `${what}, asked by ${asker}.` };
      }
      case "succeeded":
        return ar
          ? { title: "المتتبّع: انتهى الإجراء", body: `انتهى ${what}.` }
          : { title: "Tracker: action finished", body: `${what} finished.` };
      case "failed":
        return ar
          ? { title: "المتتبّع: فشل الإجراء", body: `فشل ${what}.` }
          : { title: "Tracker: action failed", body: `${what} failed.` };
      case "conflict":
        return ar
          ? {
              title: "المتتبّع: أُبقي تعارض",
              body: `توقّف ${what} عند تعارض؛ أُبقيت شجرة العمل لمتابعته أو إلغائه.`,
            }
          : {
              title: "Tracker: conflict kept",
              body: `${what} stopped on a conflict; its worktree is kept to continue or abort.`,
            };
    }
  },

  // Settings → Projects: the Tracker button on each project row (renderer/settings-project-tracker.ts).
  projectTrackerUi: (language: "ar" | "en") => {
    const ar = language === "ar";
    return {
      setUp: ar ? "إعداد المتتبّع" : "Set up tracker",
      open: ar ? "المتتبّع" : "Tracker",
      inOther: (holder: string): string =>
        ar ? `في متتبّع ${isolateName(holder)}` : `In ${holder}'s tracker`,
      makeThis: ar ? "اجعله متتبّع المشروع" : "Make this the project's tracker",
      noOrigin: ar ? "لا يوجد أصل GitHub لهذا المشروع" : "This project has no GitHub origin",
      notGithub: (host: string): string =>
        ar
          ? `أصل هذا المشروع على ${isolateName(host)}، وهو ليس GitHub. أضف ملفًا شخصيًا مضيف SSH فيه ${isolateName(host)}.`
          : `This project's origin is on ${host}, not GitHub. Or add a profile whose SSH host is ${host}.`,
      unsaved: ar ? "احفظ الإعدادات أولًا" : "Save settings first",
      pickProfile: ar ? "ملف الحساب" : "Account profile",
      confirmSetUp: ar ? "إعداد" : "Set up",
      cancel: ar ? "إلغاء" : "Cancel",
      failed: (message: string): string =>
        ar ? `تعذّر إعداد المتتبّع: ${message}` : `Tracker failed: ${message}`,
      addProfileFirst: (project: string): string =>
        ar
          ? `أضف ملف حساب أولًا ثم أعدّ متتبع ${isolateName(project)}.`
          : `Add an account profile first, then set up ${project}'s tracker.`,
    };
  },

  // Settings → Tracker (renderer/settings-tracker.ts; PR Tracker port Task 10). English is PR
  // Tracker's own wording (PT catalog §4.11-4.15). Core's validation and refusal messages arrive
  // already worded and are shown as they come.
  trackerSettingsUi: (language: "ar" | "en") => {
    const ar = language === "ar";
    type Part = "app" | "profiles" | "repositories" | "environments" | "workspaces";
    type Card = "sync" | "thresholds" | "branches" | "kinds" | "agents";
    type Kind = "feature" | "bug" | "hotfix";
    type AppKey =
      | "syncIntervalMinutes"
      | "firstSyncWindowDays"
      | "staleAfterDays"
      | "doneAfterDays"
      | "patchIdOverlapThreshold"
      | "branchExclusions"
      | "copyBranchPattern"
      | "kindLabelMap"
      | "kindBranchPrefixes"
      | "agentWriteApproval";
    const partNames: Record<Part, { en: string; ar: string; enLower: string; arLower: string }> = {
      app: { en: "App settings", ar: "إعدادات التطبيق", enLower: "settings", arLower: "الإعدادات" },
      profiles: {
        en: "Profiles",
        ar: "الملفات الشخصية",
        enLower: "profiles",
        arLower: "الملفات الشخصية",
      },
      repositories: {
        en: "Repositories",
        ar: "المستودعات",
        enLower: "repositories",
        arLower: "المستودعات",
      },
      environments: {
        en: "Environments",
        ar: "البيئات",
        enLower: "environments",
        arLower: "البيئات",
      },
      workspaces: {
        en: "Project",
        ar: "المشروع",
        enLower: "trackers",
        arLower: "المتتبّعات",
      },
    };
    const cardText: Record<
      Card,
      { title: [string, string]; description: [string, string]; saved: [string, string] }
    > = {
      sync: {
        title: ["Sync", "المزامنة"],
        description: [
          "How often the tracker syncs with GitHub, and how far back a repo's first sync looks.",
          "كم مرة يزامن المتتبّع مع GitHub، وإلى أي مدى تعود أول مزامنة لمستودع.",
        ],
        saved: ["Sync settings saved.", "حُفظت إعدادات المزامنة."],
      },
      thresholds: {
        title: ["Thresholds", "العتبات"],
        description: [
          "When a branch counts as stale, when a feature turns done, and how much overlap makes a copy.",
          "متى يُعدّ الفرع قديمًا، ومتى تصبح الميزة منتهية، وكم من التداخل يجعلها نسخة.",
        ],
        saved: ["Thresholds saved.", "حُفظت العتبات."],
      },
      branches: {
        title: ["Branches", "الفروع"],
        description: [
          "Branches the tracker leaves out, and how it names the copy branches it makes.",
          "الفروع التي يتجاهلها المتتبّع، وكيف يسمّي فروع النسخ التي ينشئها.",
        ],
        saved: ["Branch settings saved.", "حُفظت إعدادات الفروع."],
      },
      kinds: {
        title: ["Kind guessing", "تخمين النوع"],
        description: [
          "How a new feature gets its kind: first from its pull request's labels, then from its branch name's prefix.",
          "كيف تأخذ الميزة الجديدة نوعها: أولًا من وسوم طلب الدمج، ثم من بادئة اسم فرعها.",
        ],
        saved: ["Kind rules saved.", "حُفظت قواعد الأنواع."],
      },
      // P4 (PT agents-card.vue).
      agents: {
        title: ["Agents", "الوكلاء"],
        description: [
          "Who approves a write an AI agent asks for. Writes you start in the app are approved by your own click. Overriding the force-push guard on a teammate's branch always needs you.",
          "من يوافق على كتابة يطلبها وكيل ذكاء اصطناعي. الكتابات التي تبدؤها في التطبيق توافق عليها بنقرتك أنت. تجاوز حماية الدفع القسري على فرع زميل يحتاجك دائمًا.",
        ],
        saved: ["Agent settings saved.", "حُفظت إعدادات الوكلاء."],
      },
    };
    const fields: Record<
      AppKey,
      { label: [string, string]; hint: [string, string]; name: [string, string] }
    > = {
      syncIntervalMinutes: {
        label: ["Sync interval", "فاصل المزامنة"],
        hint: ["Whole minutes, from 1 to 1440 (a day).", "دقائق كاملة، من 1 إلى 1440 (يوم)."],
        name: ["sync interval", "فاصل المزامنة"],
      },
      firstSyncWindowDays: {
        label: ["First sync window", "نافذة المزامنة الأولى"],
        hint: [
          "Whole days, from 1 to 3650: how far back the first GitHub sync of a repo looks.",
          "أيام كاملة، من 1 إلى 3650: إلى أي مدى تعود أول مزامنة لمستودع مع GitHub.",
        ],
        name: ["first sync window", "نافذة المزامنة الأولى"],
      },
      staleAfterDays: {
        label: ["Stale after", "قديم بعد"],
        hint: [
          "Whole days, at least 1, with no activity before a branch is listed in Cleanup.",
          "أيام كاملة، يوم على الأقل، بلا نشاط قبل أن يظهر الفرع في التنظيف.",
        ],
        name: ["stale after", "قديم بعد"],
      },
      doneAfterDays: {
        label: ["Done after", "منتهية بعد"],
        hint: [
          "Whole days, at least 1, with no activity before a feature in every target environment becomes done.",
          "أيام كاملة، يوم على الأقل، بلا نشاط قبل أن تصبح الميزة الموجودة في كل بيئة مستهدفة منتهية.",
        ],
        name: ["done after", "منتهية بعد"],
      },
      patchIdOverlapThreshold: {
        label: ["Patch-id overlap", "تداخل patch-id"],
        hint: [
          "Above 0% and up to 100%: the share of a branch's commits that must match another feature's to count as a copy.",
          "أكثر من 0% وحتى 100%: نسبة إيداعات الفرع التي يجب أن تطابق إيداعات ميزة أخرى لتُعدّ نسخة.",
        ],
        name: ["patch-id overlap", "تداخل patch-id"],
      },
      branchExclusions: {
        label: ["Branch exclusions", "الفروع المستثناة"],
        hint: [
          "Glob patterns, up to 200 characters each. A pattern like dependabot/* keeps matching branches out of features.",
          "أنماط glob، حتى 200 حرف لكل منها. نمط مثل dependabot/* يُبقي الفروع المطابقة خارج الميزات.",
        ],
        name: ["branch exclusions", "الفروع المستثناة"],
      },
      copyBranchPattern: {
        label: ["Copy branch pattern", "نمط فرع النسخة"],
        hint: [
          "Names a copy branch, up to 200 characters: {branch} is the source branch, {env} the environment. Use both, e.g. {branch}--{env}.",
          "يسمّي فرع النسخة، حتى 200 حرف: ‎{branch}‎ هو الفرع المصدر و‎{env}‎ البيئة. استخدم الاثنين، مثل ‎{branch}--{env}‎.",
        ],
        name: ["copy branch pattern", "نمط فرع النسخة"],
      },
      kindLabelMap: {
        label: ["Label map", "خريطة الوسوم"],
        hint: [
          "A pull request with this label gets this kind. Labels match ignoring case, up to 50 characters.",
          "طلب الدمج الذي يحمل هذا الوسم يأخذ هذا النوع. تُطابق الوسوم دون اعتبار لحالة الأحرف، حتى 50 حرفًا.",
        ],
        name: ["label map", "خريطة الوسوم"],
      },
      kindBranchPrefixes: {
        label: ["Branch prefixes", "بادئات الفروع"],
        hint: ["", ""],
        name: ["branch prefixes", "بادئات الفروع"],
      },
      agentWriteApproval: {
        label: ["Agent write approval", "الموافقة على كتابات الوكلاء"],
        hint: ["", ""],
        name: ["agent write approval", "الموافقة على كتابات الوكلاء"],
      },
    };
    const kinds: Record<Kind, [string, string]> = {
      feature: ["Feature", "ميزة"],
      bug: ["Bug", "خلل"],
      hotfix: ["Hotfix", "إصلاح عاجل"],
    };
    const pick = (pair: readonly [string, string]): string => (ar ? pair[1] : pair[0]);
    const enCount = (n: number, one: string, many: string): string =>
      `${n} ${n === 1 ? one : many}`;
    return {
      title: ar ? "المتتبّع" : "Tracker",
      intro: ar
        ? "المتتبّع يحفظ إعداداته في مخزنه الخاص، لا في jarvis.yaml: كل بطاقة وزر هنا يحفظ فورًا."
        : "The tracker keeps its settings in its own store, not in jarvis.yaml: each card and button here saves at once.",
      partTitle: (part: Part): string => (ar ? partNames[part].ar : partNames[part].en),
      loading: (part: Part): string =>
        ar ? `جارٍ تحميل ${partNames[part].arLower}` : `Loading the ${partNames[part].enLower}`,
      loadFailed: (part: Part): string =>
        ar
          ? `تعذّر تحميل ${partNames[part].arLower}`
          : `Could not load the ${partNames[part].enLower}`,
      reloadFailed: (part: Part): string =>
        ar
          ? `تعذّرت إعادة تحميل ${partNames[part].arLower}؛ يظهر آخر ما حُمّل`
          : `Could not reload the ${partNames[part].enLower}; showing the last ones loaded`,
      tryAgain: ar ? "أعد المحاولة" : "Try again",
      save: ar ? "حفظ" : "Save",
      saving: ar ? "جارٍ الحفظ…" : "Saving…",
      cancel: ar ? "إلغاء" : "Cancel",
      edit: ar ? "تعديل" : "Edit",
      remove: ar ? "إزالة" : "Remove",
      removing: ar ? "جارٍ الإزالة…" : "Removing…",
      rename: ar ? "إعادة تسمية" : "Rename",
      delete: ar ? "حذف" : "Delete",
      create: ar ? "إنشاء" : "Create",
      none: ar ? "لا شيء" : "None",
      nothingChanged: ar ? "لم يتغير شيء." : "Nothing changed.",
      editNamed: (name: string): string => (ar ? `تعديل ${name}` : `Edit ${name}`),
      removeNamed: (name: string): string => (ar ? `إزالة ${name}` : `Remove ${name}`),
      renameNamed: (name: string): string => (ar ? `إعادة تسمية ${name}` : `Rename ${name}`),
      deleteNamed: (name: string): string => (ar ? `حذف ${name}` : `Delete ${name}`),
      newNameFor: (name: string): string =>
        ar ? `الاسم الجديد لـ ${name}` : `New name for ${name}`,
      listItem: (legend: string, item: string, n: number): string =>
        `${legend}: ${item} ${ar ? arabicDigits(n) : n}`,
      removeItem: (item: string, which: string): string =>
        ar ? `إزالة ${item} ${which}` : `Remove ${item} ${which}`,
      addItem: (item: string): string => (ar ? `أضف ${item}` : `Add ${item}`),

      // App settings
      appIntro: ar
        ? "كل بطاقة تحفظ وحدها. تغيير الاستثناءات وقواعد الأنواع والعتبات يعيد تجميع الميزات ويحدّث حالتها."
        : "Each card saves on its own. Changes to exclusions, kind rules and thresholds regroup features and update their status.",
      cardTitle: (card: Card): string => pick(cardText[card].title),
      cardDescription: (card: Card): string => pick(cardText[card].description),
      cardSaved: (card: Card): string => pick(cardText[card].saved),
      fieldLabel: (key: AppKey): string => pick(fields[key].label),
      fieldHint: (key: AppKey): string => pick(fields[key].hint),
      settingName: (key: AppKey): string => pick(fields[key].name),
      changedSince: (names: string[]): string =>
        ar
          ? `تغيّر منذ فتحت هذا: ${names.join("، ")}. الحفظ يستبدله.`
          : `Changed since you opened this: ${names.join(", ")}. Saving replaces it.`,
      unitMinutes: ar ? "دقائق" : "minutes",
      unitDays: ar ? "أيام" : "days",
      enterNumber: ar ? "أدخل رقمًا." : "Enter a number.",
      labelTwice: (label: string): string =>
        ar ? `الوسم "${label}" مذكور لنوعين` : `Label "${label}" is listed for two kinds`,
      itemPattern: ar ? "نمط" : "pattern",
      itemPrefix: ar ? "بادئة" : "prefix",
      itemIdentity: ar ? "هوية" : "identity",
      exclusionsEmpty: ar
        ? "لا استثناءات: كل فرع يمكن أن ينضم إلى ميزة."
        : "No exclusions: every branch can join a feature.",
      labelsEmpty: ar
        ? "لا وسوم: الأنواع تأتي من بادئات الفروع فقط."
        : "No labels: kinds come from branch prefixes only.",
      labelN: (n: number): string => (ar ? `الوسم ${arabicDigits(n)}` : `Label ${n}`),
      kindForLabel: (label: string): string =>
        ar ? `نوع الوسم ${label}` : `Kind for label ${label}`,
      removeLabel: (label: string): string =>
        ar ? `إزالة الوسم ${label}` : `Remove label ${label}`,
      addLabel: ar ? "أضف وسمًا" : "Add label",
      kindName: (kind: Kind): string => pick(kinds[kind]),
      branchPrefixes: ar ? "بادئات الفروع" : "Branch prefixes",
      prefixesLegend: (kind: Kind): string =>
        ar ? `بادئات ${pick(kinds[kind])}` : `${pick(kinds[kind])} prefixes`,
      prefixesHint: (kind: Kind): string =>
        ar
          ? `الفرع الذي يبدأ بإحداها من نوع ${pick(kinds[kind])}. حتى 100 حرف، بلا مسافات؛ كل بادئة لنوع واحد.`
          : `A branch starting with one of these is a ${kind}. Up to 100 characters, no spaces; each prefix belongs to one kind.`,

      // Agents and approval overrides (P4; PT agents-card.vue, approval-overrides-card.vue).
      approvalOption: (mode: "user" | "self"): { label: string; explanation: string } =>
        mode === "user"
          ? ar
            ? {
                label: "اسألني (الافتراضي)",
                explanation: "تنتظر كتابة الوكيل على GitHub حتى توافق عليها في التطبيق.",
              }
            : {
                label: "Ask me (default)",
                explanation: "An agent's GitHub write waits until you approve it in the app.",
              }
          : ar
            ? {
                label: "الوكلاء يوافقون على كتاباتهم",
                explanation: "الوكيل الذي يؤكد خطته بنفسه تُنفَّذ كتابته فورًا.",
              }
            : {
                label: "Agents approve their own",
                explanation: "An agent that confirms its own plan runs the write straight away.",
              },
      approvalMode: (mode: "user" | "self"): string =>
        mode === "user"
          ? ar
            ? "اسألني"
            : "Ask me"
          : ar
            ? "الوكلاء يوافقون على كتاباتهم"
            : "Agents approve their own",
      overridesTitle: ar ? "استثناءات الموافقة" : "Approval overrides",
      overridesDescription: ar
        ? "اضبط وضع موافقة مختلفًا لمستودع واحد أو لنوع واحد من الإجراءات؛ الأكثر تحديدًا يغلب (نوع الإجراء، ثم المستودع، ثم الوضع العام أعلاه)."
        : "Set a different approval mode for one repo or one kind of action; the most specific wins (action kind, then repo, then the global mode above).",
      overridesSaved: ar ? "حُفظت استثناءات الموافقة." : "Approval overrides saved.",
      overridesLoading: ar ? "جارٍ تحميل الاستثناءات…" : "Loading the overrides…",
      overridesLoadFailed: ar
        ? "تعذّر تحميل استثناءات الموافقة"
        : "Could not load the approval overrides",
      overridesPerRepo: ar ? "لكل مستودع" : "Per repo",
      overridesPerKind: ar ? "لكل نوع إجراء" : "Per action kind",
      overridesNoRepos: ar ? "لا مستودعات بعد." : "No repositories yet.",
      overridesNoKinds: ar
        ? "لا إجراءات GitHub بعد؛ تظهر أنواعها هنا عندما توجد."
        : "No GitHub actions exist yet; their kinds appear here when they do.",
      sameAsGlobal: ar ? "مثل الوضع العام" : "Same as the global mode",
      sameAsRepo: ar ? "مثل المستودع" : "Same as the repo",
      overridesForcePush: ar
        ? "تجاوز حماية الدفع القسري على فرع زميل يحتاجك دائمًا، مهما ضُبط هنا."
        : "Overriding the force-push guard on a teammate's branch always needs you, whatever is set here.",
      overrideKindName: (kind: string): string => {
        const labels: Record<string, [string, string]> = {
          "test-noop": ["Test action", "إجراء تجريبي"],
          "send-to-environment": ["Send to environment", "الإرسال إلى بيئة"],
          "continue-conflict": ["Continue a conflicted copy", "متابعة نسخة متعارضة"],
          "sync-copy": ["Sync copy branch", "مزامنة فرع النسخة"],
          "merge-stack-next": ["Merge next in a stack", "دمج التالي في حزمة"],
          "rebase-stack-child": ["Rebase a stack branch", "إعادة تأسيس فرع في حزمة"],
          "delete-branches": ["Delete branches", "حذف الفروع"],
          "restore-branch": ["Restore a deleted branch", "استعادة فرع محذوف"],
        };
        const label = Object.hasOwn(labels, kind) ? labels[kind] : undefined;
        return label === undefined ? kind : pick(label);
      },
      overrideKindHint: (kind: string): string | undefined =>
        kind === "continue-conflict"
          ? ar
            ? "يُطبَّق الأشد بين هذا ونوع الإجراء الأصلي: متابعة إرسالٍ يحتاجك تحتاجك أيضًا."
            : "The stricter of this and the original action's kind applies: a continue of a send that needs you needs you too."
          : kind === "rebase-stack-child"
            ? ar
              ? "إعادة تأسيس فرع زميل تنتظر تجاوزك دائمًا، مهما ضُبط هنا."
              : "A rebase of a teammate's branch always waits for your override, whatever is set here."
            : undefined,

      // Profiles
      profilesIntro: ar
        ? "كل مستودع يستخدم ملفًا شخصيًا واحدًا: حساب GitHub والرمز ومفتاح SSH وهوية الإيداع التي يعمل بها المتتبّع. الرموز لا تُعرض أبدًا؛ يمكنك فقط استبدالها أو مسحها."
        : "Each repository uses one profile: the GitHub account, token, SSH key and commit identity the tracker works with. Tokens are never shown; you can only replace or clear them.",
      addProfile: ar ? "أضف ملفًا شخصيًا" : "Add a profile",
      profilesEmptyTitle: ar ? "لا ملفات شخصية بعد" : "No profiles yet",
      profilesEmptyBody: ar
        ? "أضف واحدًا لكل حساب GitHub تستخدمه، ثم وجّه مستودعاتك إليه."
        : "Add one for each GitHub account you use, then point your repositories at it.",
      profileAdded: (label: string): string =>
        ar ? `أُضيف الملف الشخصي ${label}.` : `Profile ${label} added.`,
      profileSaved: (label: string): string =>
        ar ? `حُفظ الملف الشخصي ${label}.` : `Profile ${label} saved.`,
      profileRemoved: (label: string): string =>
        ar ? `أُزيل الملف الشخصي ${label}.` : `Profile ${label} removed.`,
      githubLogin: ar ? "اسم الدخول في GitHub" : "GitHub login",
      tokenSource: ar ? "مصدر الرمز" : "Token source",
      tokenSourceName: (source: "gh" | "keychain"): string =>
        source === "gh"
          ? ar
            ? "من gh"
            : "From gh"
          : ar
            ? "ملصق في هذا التطبيق"
            : "Pasted in this app",
      tokenSourceHint: (source: "gh" | "keychain"): string =>
        source === "gh"
          ? ar
            ? "رمز GitHub CLI لهذا الحساب (gh auth login)."
            : "The GitHub CLI's token for this login (gh auth login)."
          : ar
            ? "رمز تلصقه هنا، يُحفظ في ملف على هذا الجهاز لا يقرؤه غيرك."
            : "A token you paste here, kept in a file on this machine only you can read.",
      sshHost: ar ? "مضيف SSH" : "SSH host",
      commitsAs: ar ? "يودِع باسم" : "Commits as",
      meIdentities: ar ? "هوياتي" : "Me identities",
      usedBy: ar ? "يستخدمه" : "Used by",
      noRepositories: ar ? "لا مستودعات" : "No repositories",
      removeProfileTitle: (label: string): string =>
        ar ? `إزالة الملف الشخصي ${label}؟` : `Remove the profile ${label}?`,
      removeProfileBody: (label: string, login: string, users: string[]): string => {
        const base = ar
          ? `يخرج ${label} (${login}) من المتتبّع، مع رمزه الملصق إن كان محفوظًا.`
          : `${label} (${login}) goes from the tracker, with its pasted token if one is stored.`;
        if (users.length === 0) return base;
        return ar
          ? `${base} يستخدمه ${users.join("، ")}: انقل تلك المستودعات إلى ملف شخصي آخر أولًا، وإلا يرفض المتتبّع.`
          : `${base} It is used by ${users.join(", ")}: move those repositories to another profile first, or the tracker refuses.`;
      },
      tokenChecking: ar ? "جارٍ فحص الرمز…" : "Checking the token…",
      tokenUnknownGh: ar ? "امسحه، فيُستخدم رمز gh." : "Clear it, then gh's token is used.",
      tokenFromGh: ar ? "الرمز من gh" : "Token from gh",
      tokenFromGhLeftover: ar
        ? "الرمز من gh. هناك رمز ملصق محفوظ أيضًا لكنه غير مستخدم."
        : "Token from gh. A pasted token is also stored but not used.",
      tokenStoredState: ar ? "الرمز محفوظ" : "Token stored",
      tokenNone: ar ? "لا رمز" : "No token",
      pasteToken: ar ? "ألصق رمزًا" : "Paste a token",
      replaceToken: ar ? "استبدل الرمز" : "Replace the token",
      saveToken: ar ? "احفظ الرمز" : "Save token",
      clearToken: ar ? "امسح الرمز" : "Clear token",
      clearPastedToken: ar ? "امسح الرمز الملصق" : "Clear the pasted token",
      clearing: ar ? "جارٍ المسح…" : "Clearing…",
      tokenStored: ar ? "حُفظ الرمز." : "Token stored.",
      enterToken: ar ? "أدخل رمزًا" : "Enter a token",
      tokenCleared: ar ? "مُسح الرمز." : "Token cleared.",
      tokenNotStored: ar
        ? "لم يُحفظ الرمز. تحقّق منه والصقه مجددًا."
        : "The token was not stored. Check it and paste it again.",
      profileFormDescription: ar
        ? "حساب GitHub ومفتاح SSH وهوية الإيداع التي يستخدمها المتتبّع لمستودع."
        : "The GitHub account, SSH key and commit identity the tracker uses for a repo.",
      profileField: (
        key: "label" | "githubLogin" | "sshHost" | "commitName" | "commitEmail",
      ): string => {
        const names = {
          label: ["Label", "الاسم"],
          githubLogin: ["GitHub login", "اسم الدخول في GitHub"],
          sshHost: ["SSH host", "مضيف SSH"],
          commitName: ["Commit name", "اسم الإيداع"],
          commitEmail: ["Commit email", "بريد الإيداع"],
        } as const;
        return pick(names[key]);
      },
      profileLabelHint: ar
        ? "اسم قصير لهذا الملف الشخصي، مثل work."
        : "A short name for this profile, e.g. work.",
      tokenFieldset: ar ? "الرمز" : "Token",
      sshHostHint: ar
        ? "github.com، أو اسم Host بديل من ‎~/.ssh/config‎ مثل github-work."
        : "github.com, or a Host alias from ~/.ssh/config such as github-work.",
      identitiesHintAdd: ar
        ? "أسماء دخول وعناوين بريد تُعدّ أنت. اتركها فارغة لاستخدام اسم الدخول وبريد الإيداع."
        : "Logins and emails that count as you. Leave empty to use the login and commit email.",
      identitiesHintEdit: ar
        ? "أسماء دخول وعناوين بريد تُعدّ أنت."
        : "Logins and emails that count as you.",
      identitiesEmpty: ar ? "لا شيء مذكور." : "None listed.",
      identitiesPlaceholder: ar ? "اسم دخول أو بريد" : "login or email",
      ghPick: ar ? "اختر من حسابات gh" : "Pick from gh accounts",
      ghAsking: ar ? "جارٍ سؤال gh…" : "Asking gh…",
      ghAccounts: ar ? "حسابات gh" : "gh accounts",
      ghActive: ar ? "نشط" : "active",
      ghState: (state: string): string => `gh: ${state}`,
      ghFailed: (error: string): string =>
        ar ? `تعذّر سرد حسابات gh: ${error}` : `Could not list gh accounts: ${error}`,
      ghNone: ar
        ? "gh غير مسجَّل الدخول إلى أي حساب github.com. شغّل gh auth login، أو اكتب اسم الدخول."
        : "gh isn't logged in to any github.com account. Run gh auth login, or type the login.",

      // Repositories
      repositoriesIntro: ar
        ? "المستودعات التي يتابعها المتتبّع، كل منها عبر ملف شخصي، مع الفرع الذي يحمل كل بيئة. لا يُزامَن المستودع إلا وهو مفعّل، وتفعيله يعني اجتياز «اختبار الاتصال»: الرمز ومفتاح SSH والمصدر البعيد، ولا تُفحص إلا حين تضغط الزر."
        : "The repositories the tracker follows, each through one profile, with the branch that holds each environment. A repository syncs only while it's on, and switching it on means passing Test connection: the token, the SSH key and the remote, checked only when you press the button.",
      repositoriesWorkspace: (name: string): string =>
        ar
          ? `المتتبّع ${isolateName(name)}: منتقي المشروع في أعلى الصفحة يختار غيره.`
          : `Tracker ${name}: the project picker at the top of this page picks another.`,
      addRepository: ar ? "أضف مستودعًا" : "Add a repository",
      needsProfile: ar
        ? "المستودع يحتاج ملفًا شخصيًا أولًا: أضف واحدًا في «الإعدادات العامة ← الملفات الشخصية»."
        : "A repository needs a profile first: add one under Global settings → Profiles.",
      repositoriesEmptyTitle: ar ? "لا مستودعات بعد" : "No repositories yet",
      repositoriesEmptyBody: ar
        ? "أضف كل مستودع GitHub تريد تتبّع فروعه."
        : "Add each GitHub repository whose branches you want to track.",
      on: ar ? "مفعّل" : "On",
      off: ar ? "متوقف" : "Off",
      environmentBranches: ar ? "فروع البيئات" : "Environment branches",
      environmentBranchesOf: (label: string): string =>
        ar ? `فروع بيئات ${label}` : `Environment branches of ${label}`,
      repository: ar ? "المستودع" : "Repository",
      profile: ar ? "الملف الشخصي" : "Profile",
      unknownProfile: ar ? "ملف شخصي غير معروف" : "Unknown profile",
      order: ar ? "الترتيب" : "Order",
      remote: ar ? "المصدر البعيد" : "Remote",
      fromProfile: ar ? "من الملف الشخصي" : "From the profile",
      branches: ar ? "الفروع" : "Branches",
      lastSync: ar ? "آخر مزامنة" : "Last sync",
      notSynced: ar ? "لم يُزامَن بعد" : "Not synced yet",
      mirror: ar ? "النسخة المحلية" : "Mirror",
      account: ar ? "الحساب" : "Account",
      testConnection: ar ? "اختبار الاتصال" : "Test connection",
      switchOn: ar ? "فعّل (يشغّل اختبار الاتصال)" : "Switch on (runs Test connection)",
      checking: ar ? "جارٍ الفحص…" : "Checking…",
      switchOff: ar ? "أوقف" : "Switch off",
      switchingOff: ar ? "جارٍ الإيقاف…" : "Switching off…",
      checkingHint: ar
        ? "جارٍ فحص الرمز ومفتاح SSH والمصدر البعيد؛ قد يستغرق ذلك بضع ثوانٍ."
        : "Checking the token, SSH key and remote; this can take a few seconds.",
      checkReading: ar ? "جارٍ قراءة آخر اختبار اتصال…" : "Reading the last Test connection…",
      checkNever: ar
        ? "لم يُختبر قط. اختبار الاتصال يفحص الرمز ومفتاح SSH والمصدر البعيد."
        : "Never tested. Test connection checks the token, the SSH key and the remote.",
      checkUnreadable: (message: string): string =>
        ar
          ? `تعذّرت قراءة آخر اختبار اتصال: ${message}`
          : `Couldn't read the last Test connection: ${message}`,
      passedAt: (when: string): string => (ar ? `نجح ${when}` : `Passed ${when}`),
      failedAt: (when: string): string => (ar ? `فشل ${when}` : `Failed ${when}`),
      checkOutdated: ar
        ? "هذه النتيجة أقدم من آخر تغيير؛ شغّل اختبار الاتصال مجددًا."
        : "This result predates the last change; run Test connection again.",
      checkPart: (part: "api" | "ssh" | "remote"): string =>
        part === "api"
          ? ar
            ? "واجهة GitHub"
            : "GitHub API"
          : part === "ssh"
            ? ar
              ? "مفتاح SSH"
              : "SSH key"
            : ar
              ? "المصدر البعيد (git ls-remote)"
              : "Remote (git ls-remote)",
      partPassed: ar ? " نجح،" : " passed,",
      partFailed: ar ? " فشل،" : " failed,",
      checkPassed: (label: string): string =>
        ar
          ? `نجح اختبار الاتصال، ففُعّل ${label}.`
          : `Test connection passed, so ${label} is switched on.`,
      checkFailedOff: (label: string): string =>
        ar
          ? `فشل اختبار الاتصال، فأُوقف ${label}. أصلح ما فشل أدناه، ثم شغّله مجددًا.`
          : `Test connection failed, so ${label} is switched off. Fix what failed below, then run it again.`,
      checkFailedStays: (label: string): string =>
        ar
          ? `فشل اختبار الاتصال، فيبقى ${label} متوقفًا. أصلح ما فشل أدناه، ثم شغّله مجددًا.`
          : `Test connection failed, so ${label} stays off. Fix what failed below, then run it again.`,
      switchedOff: (label: string): string =>
        ar
          ? `أُوقف ${label}؛ المزامنات تتخطاه. تفعيله يشغّل اختبار الاتصال.`
          : `${label} is switched off; syncs skip it. Switching it on runs Test connection.`,
      removeRepositoryTitle: (label: string): string =>
        ar ? `إزالة المستودع ${label}؟` : `Remove the repository ${label}?`,
      removeRepositoryBody: (fullName: string): string =>
        ar
          ? `يخرج ${fullName} من المتتبّع مع كل ما عرفه عنه: فروع بيئاته، ونتيجة اختبار الاتصال، وطلبات الدمج والفروع المتتبَّعة، ونسخته المحلية. تغادر فروعه كل ميزة رُبطت بها، بما فيها الروابط اليدوية؛ وتبقى الميزات نفسها. لا يتغير شيء على GitHub، ويمكنك إضافته مجددًا لاحقًا من البداية.`
          : `${fullName} goes from the tracker with everything it knew about it: its environment branches, its Test connection result, its pull requests and tracked branches, and its local mirror. Its branches leave every feature they were linked to, manual links included; the features themselves stay. Nothing changes on GitHub, and you can add it again later, starting fresh.`,
      repositoryRemoved: (label: string): string =>
        ar ? `أُزيل المستودع ${label}.` : `Repository ${label} removed.`,
      repositoryAdded: (label: string): string =>
        ar ? `أُضيف المستودع ${label}.` : `Repository ${label} added.`,
      repositorySaved: (label: string): string =>
        ar ? `حُفظ المستودع ${label}.` : `Repository ${label} saved.`,
      staysOff: (label: string): string =>
        ar
          ? `يبقى ${label} متوقفًا حتى ينجح اختبار الاتصال.`
          : `${label} stays off until Test connection passes.`,
      addRepositoryDescription: ar
        ? "المستودع الجديد يبقى متوقفًا، ولا يُزامَن، حتى ينجح اختبار الاتصال."
        : "A new repository stays off, and isn't synced, until Test connection passes.",
      formWorkspace: (name: string): string =>
        ar ? `المتتبّع: ${isolateName(name)}` : `Tracker: ${name}`,
      fromProject: ar ? "من مشروع في Jarvis" : "From a Jarvis project",
      fromProjectHint: ar
        ? "يملأ المالك والاسم والتسمية من المصدر origin لمشروع Jarvis على github.com."
        : "Fills in the owner, name and label from a Jarvis project's github.com origin.",
      pickProject: ar ? "اختر مشروعًا" : "Pick a project",
      repositoryField: (key: "owner" | "name" | "label" | "order" | "remoteUrl"): string => {
        const names = {
          owner: ["Owner", "المالك"],
          name: ["Name", "الاسم"],
          label: ["Label", "التسمية"],
          order: ["Order", "الترتيب"],
          remoteUrl: ["Remote URL", "عنوان المصدر البعيد"],
        } as const;
        return pick(names[key]);
      },
      ownerHint: ar ? "مستخدم GitHub أو المنظمة." : "The GitHub user or organisation.",
      labelHint: ar
        ? "اسم قصير يظهر في التطبيق، مثل backend."
        : "A short name shown across the app, e.g. backend.",
      profileHintAdd: ar
        ? "حساب GitHub والرمز ومفتاح SSH المستخدمة لهذا المستودع."
        : "The GitHub account, token and SSH key used for this repository.",
      profileHintEdit: ar
        ? "تغييره يوقف المستودع حتى ينجح اختبار الاتصال."
        : "Changing it switches the repository off until Test connection passes.",
      pickProfile: ar ? "اختر ملفًا شخصيًا" : "Pick a profile",
      orderHint: ar
        ? "اختياري. المستودعات ذات الترتيب تأتي أولًا، الأصغر أولًا، مثل backend قبل portal."
        : "Optional. Repositories with an order come first, lowest first, e.g. backend before portal.",
      orderError: ar
        ? "أدخل عددًا صحيحًا، أو اتركه فارغًا"
        : "Enter a whole number, or leave it empty",
      remoteHintKnown: (url: string): string =>
        ar
          ? `اختياري، SSH فقط. اتركه فارغًا لاستخدام ${url}.`
          : `Optional, SSH only. Leave it empty to use ${url}.`,
      remoteHintHost: (host: string): string =>
        ar
          ? `اختياري، SSH فقط. اتركه فارغًا لاستخدام مضيف SSH للملف الشخصي: git@${host}:<owner>/<name>.git.`
          : `Optional, SSH only. Leave it empty to use the profile's SSH host: git@${host}:<owner>/<name>.git.`,
      remoteHintEdit: ar
        ? "المصدر الجديد يجعل المزامنة التالية تستنسخ النسخة المحلية من جديد."
        : "A new remote makes the next sync clone the local mirror again.",
      renameNote: ar
        ? "المالك أو الاسم الجديد مستودع مختلف بالنسبة إلى المتتبّع: ينسى تجميع هذا، ويسأل أولًا."
        : "A new owner or name is a different repository to the tracker: it forgets this one's grouping, and asks first.",
      renameTitle: (from: string): string => (ar ? `إعادة تسمية ${from}؟` : `Rename ${from}?`),
      renameBody: (from: string, to: string): string =>
        ar
          ? `يصبح ${from} هو ${to}. يعامل المتتبّع ذلك مستودعًا مختلفًا وينسى ما عرفه بالاسم القديم: طلبات الدمج والفروع المتتبَّعة وpatch-ids، وكل رابط ميزة لفروعه، بما فيها اليدوية، مع أدلة الربط، وفك الروابط اليدوي، والاقتراحات المفتوحة والمرفوضة. تبقى الميزات نفسها. يُوقف حتى ينجح اختبار الاتصال. لا يتغير شيء على GitHub.`
          : `${from} becomes ${to}. The tracker treats that as a different repository and forgets what it knew under the old name: its pull requests, tracked branches and patch-ids, and every feature link of its branches, manual ones included, with its link evidence, manual unlinks, and open and dismissed suggestions. The features themselves stay. It is switched off until Test connection passes. Nothing changes on GitHub.`,
      renamedTo: (
        fullName: string,
        wiped: {
          members: number;
          manualMembers: number;
          unlinks: number;
          dismissedSuggestions: number;
        },
      ): string => {
        const nothing = wiped.members + wiped.unlinks + wiped.dismissedSuggestions === 0;
        if (ar) {
          // Zero reads "لا …" in Arabic, not a bare "٠" before a noun form.
          const counted = (
            n: number,
            zero: string,
            ...forms: [string, string, string, string]
          ): string => (n === 0 ? zero : arabicCounted(n, ...forms));
          const rest = "وذهبت أدلة الربط والاقتراحات المفتوحة أيضًا.";
          return nothing
            ? `أُعيدت التسمية إلى ${fullName}. لم تكن له روابط ميزات ولا فك روابط يدوي ولا اقتراحات مرفوضة لينساها. ${rest}`
            : `أُعيدت التسمية إلى ${fullName}. نُسي: ${counted(wiped.members, "لا روابط ميزات", "رابط ميزة واحد", "رابطا ميزة", "روابط ميزات", "رابط ميزة")} (${arabicDigits(wiped.manualMembers)} يدوي)، و${counted(wiped.unlinks, "لا فك ربط يدوي", "فك ربط يدوي واحد", "فكّا ربط يدويان", "حالات فك ربط يدوي", "حالة فك ربط يدوي")}، و${counted(wiped.dismissedSuggestions, "لا اقتراحات مرفوضة", "اقتراح مرفوض واحد", "اقتراحان مرفوضان", "اقتراحات مرفوضة", "اقتراحًا مرفوضًا")}. ${rest}`;
        }
        const rest = "Its link evidence and open suggestions went too.";
        return nothing
          ? `Renamed to ${fullName}. It had no feature links, manual unlinks or dismissed suggestions to forget. ${rest}`
          : `Renamed to ${fullName}. Forgot ${enCount(wiped.members, "feature link", "feature links")} (${wiped.manualMembers} manual), ${enCount(wiped.unlinks, "manual unlink", "manual unlinks")} and ${enCount(wiped.dismissedSuggestions, "dismissed suggestion", "dismissed suggestions")}. ${rest}`;
      },
      switchedOffBecause: (why: "rename" | "profile" | null): string => {
        if (why === null) {
          return ar
            ? "أُوقف. اختبار الاتصال يعيد تفعيله."
            : "Switched off. Test connection switches it back on.";
        }
        if (ar) {
          const what = why === "rename" ? "المالك/الاسم الجديد" : "الملف الشخصي الجديد";
          return `أُوقف: ${what} يحتاج اختبار اتصال ناجحًا قبل أن يُزامَن المستودع مجددًا.`;
        }
        const what = why === "rename" ? "a new owner/name" : "a new profile";
        return `Switched off: ${what} needs a passing Test connection before the repository syncs again.`;
      },
      reclones: ar
        ? "المزامنة التالية تستنسخ النسخة المحلية من جديد من المصدر الجديد."
        : "The next sync clones the local mirror again from the new remote.",
      repositoryBusy: ar
        ? "تغيير آخر لمستودع ما زال يُحفظ. أعد المحاولة حين ينتهي."
        : "Another repository change is still being saved. Try again once it finishes.",
      repositoryGone: (label: string): string =>
        ar
          ? `${label} لم يعد موجودًا؛ لم يُحفظ شيء.`
          : `${label} no longer exists; nothing was saved.`,
      environmentBranchesDescription: ar
        ? "أي فرع يحمل كل بيئة. الحالة والمصفوفة والترقيات تقرأ هذا."
        : "Which branch holds each environment. Status, the matrix and promotions read this.",
      environmentBranchesSaved: (label: string): string =>
        ar ? `حُفظت فروع بيئات ${label}.` : `Environment branches of ${label} saved.`,
      branchRowsHint: ar
        ? "الفرع الذي يحمل كل بيئة في هذا المستودع، أو «ليس في هذا المستودع»."
        : 'The branch that holds each environment in this repository, or "not in this repo".',
      branchRowsEmpty: ar
        ? "لا بيئات بعد: أضفها في قسم «البيئات»."
        : "No environments yet: add them in the Environments section.",
      branchFor: (env: string): string => (ar ? `فرع ${env}` : `${env} branch`),
      notInRepo: ar ? "ليس في هذا المستودع" : "Not in this repo",
      notInRepoFor: (env: string): string =>
        ar ? `${env} ليس في هذا المستودع` : `${env} is not in this repo`,

      // Environments
      environmentsIntro: ar
        ? "البيئات التي يمكن لكل مستودع ربط فرع بها. ترتيبها هو ترتيب الترقية: أعمدة المصفوفة، والتحذير حين يصل تغيير إلى بيئة لاحقة دون سابقة. لا يمنع شيئًا أبدًا."
        : "The environments every repository can map a branch to. Their order is the promotion order: the matrix columns, and the warning when a change reached a later environment but not an earlier one. It never blocks anything.",
      environmentsWorkspace: (name: string): string =>
        ar
          ? `المتتبّع ${isolateName(name)}: لكل متتبّع بيئاته.`
          : `Tracker ${name}: each tracker has its own environments.`,
      addEnvironment: ar ? "أضف بيئة" : "Add an environment",
      addEnvironmentDescription: ar
        ? "تأتي أخيرًا في ترتيب الترقية؛ انقلها بعد ذلك إن كان مكانها قبل."
        : "It goes last in the promotion order; move it afterwards if it belongs earlier.",
      environmentName: ar ? "الاسم" : "Name",
      environmentNameHint: ar
        ? "حروف وأرقام و- و_، مثل staging. بعدها اربطها بفرع في كل مستودع ضمن «المستودعات»: لا يصل إليها شيء حتى يملكها مستودع."
        : "Letters, digits, - and _, e.g. staging. Next, map it to a branch in each repository under Repositories: until a repository has it, nothing can reach it.",
      environmentsEmptyTitle: ar ? "لا بيئات بعد" : "No environments yet",
      environmentsEmptyBody: ar
        ? "أضف البيئات التي تمر بها فروعك، مثل dev وuat وmaster."
        : "Add the environments your branches are promoted through, e.g. dev, uat and master.",
      promotionOrder: ar ? "ترتيب الترقية" : "Promotion order",
      promotionOrderHint: ar
        ? "من الأول إلى الأخير. انقلها، ثم احفظ الترتيب الجديد."
        : "First to last. Move them, then save the new order.",
      orderUnsaved: ar
        ? "الترتيب الجديد لم يُحفظ بعد. احفظه أو ألغه قبل الإضافة أو إعادة التسمية أو الإزالة."
        : "The new order isn't saved yet. Save or cancel it before adding, renaming or removing.",
      saveOrder: ar ? "احفظ الترتيب" : "Save order",
      moveUp: (env: string): string => (ar ? `انقل ${env} لأعلى` : `Move ${env} up`),
      moveDown: (env: string): string => (ar ? `انقل ${env} لأسفل` : `Move ${env} down`),
      moveUpTitle: ar ? "لأعلى" : "Move up",
      moveDownTitle: ar ? "لأسفل" : "Move down",
      movedTo: (name: string, position: number, count: number): string =>
        ar
          ? `نُقلت ${name} إلى الموضع ${arabicDigits(position)} من ${arabicDigits(count)}. لم يُحفظ بعد.`
          : `${name} moved to position ${position} of ${count}. Not saved yet.`,
      orderSaved: ar ? "حُفظ ترتيب الترقية." : "Promotion order saved.",
      orderChangedElsewhere: ar
        ? "تغيّرت البيئات منذ تحميل هذه القائمة، فلم يُحفظ شيء. القائمة تعرضها الآن كما هي؛ انقلها مجددًا."
        : "The environments changed since this list loaded, so nothing was saved. The list now shows them as they are; move them again.",
      orderReset: ar
        ? "تغيّرت البيئات منذ تحميل هذه القائمة؛ أُعيد ضبط الترتيب."
        : "The environments changed since this list loaded; the order was reset.",
      environmentAdded: (name: string): string =>
        ar ? `أُضيفت البيئة ${name}.` : `Environment ${name} added.`,
      environmentRenamed: (from: string, to: string): string =>
        ar ? `أُعيدت تسمية البيئة ${from} إلى ${to}.` : `Environment ${from} renamed to ${to}.`,
      environmentRemoved: (name: string): string =>
        ar ? `أُزيلت البيئة ${name}.` : `Environment ${name} removed.`,
      environmentGone: (name: string): string =>
        ar
          ? `${name} لم تعد موجودة؛ القائمة تعرض البيئات الحالية الآن.`
          : `${name} no longer exists; the list now shows the current environments.`,
      renameEnvironmentHint: (name: string): string =>
        ar
          ? `روابط فروع المستودعات والتعليقات وأهداف الميزات والنسخ المصنوعة لـ ${name} كلها تتبع الاسم الجديد. أسماء الفروع في المستودعات لا تتغير.`
          : `Repository branch mappings, holds, feature targets and copies made for ${name} all follow the new name. Branch names in the repositories don't change.`,
      removeEnvironmentTitle: (name: string): string => (ar ? `إزالة ${name}؟` : `Remove ${name}?`),
      removeEnvironmentBody: (
        name: string,
        mapped: Array<{ repository: string; branch: string }>,
      ): string[] => {
        const list = mapped.map((m) => `${m.repository} (${m.branch})`).join(ar ? "، " : ", ");
        if (ar) {
          return [
            `تخرج ${name} من ترتيب الترقية وأعمدة المصفوفة واختيارات المقارنة. وإزالتها تحذف أيضًا، في هذا التطبيق فقط:`,
            mapped.length === 0
              ? "ربطها بفرع في أي مستودع (لا مستودع يربطها الآن)؛"
              : `ربطها بفرع في ${list}. تلك الفروع لم تعد فروع بيئات، فتتتبّعها المزامنة التالية كأي فرع آخر ما لم تُستثنَ في إعدادات التطبيق؛`,
            `كل تعليق مضبوط لـ ${name}؛`,
            `${name} من الميزات التي تذكرها هدفًا. الميزة التي استهدفت ${name} وحدها لا تستهدف شيئًا بعدها؛ والميزات التي تستهدف كل البيئات لا تتغير.`,
            `الميزات التي كان ينقصها ${name} وحدها قد تُعلَّم منتهية في المزامنة التالية. النسخ المصنوعة لـ ${name} تبقى مرتبطة بميزاتها والاقتراحات المفتوحة لها تبقى مفتوحة، لكن لا يسجّل أي منها لأي بيئة كان. لا يتغير شيء على GitHub أو في git. لتغيير الاسم فقط، أعد التسمية بدلًا من ذلك: فهي تحفظ كل هذا.`,
          ];
        }
        return [
          `${name} leaves the promotion order, the matrix columns and the compare picks. Removing it also deletes, in this app only:`,
          mapped.length === 0
            ? "its branch mapping in any repository (none maps it now);"
            : `its branch mapping in ${list}. Those branches stop being environment branches, so the next sync tracks them like any other branch unless they're excluded under App settings;`,
          `every hold set for ${name};`,
          `${name} from the features that list it as a target. A feature that targeted only ${name} then targets none; features that target all environments are unchanged.`,
          `Features that only lacked ${name} may be marked done at the next sync. Copies made for ${name} stay linked to their features and open suggestions made for it stay open, but neither records which environment it was for any more. Nothing changes on GitHub or in git. To change only the name, rename it instead: that keeps all of this.`,
        ];
      },

      // Workspaces
      workspacesIntro: ar
        ? "كل متتبّع يحفظ مستودعاته وبيئاته وميزاته، فلا تختلط فروع تطبيق بفروع آخر. الملفات الشخصية مشتركة. منتقي المشروع يفتح متتبّعًا؛ وعدد ما يحتاج انتباهًا ومشكلات المزامنة تشملها كلها."
        : "Each tracker keeps its own repositories, environments and features, so one app's branches never mix with another's. Profiles are shared. The project picker opens a tracker; the attention count and sync problems cover them all.",
      newTracker: ar ? "متتبّع جديد" : "New tracker",
      projectsGroup: ar ? "المشاريع" : "Projects",
      otherGroup: ar ? "أخرى" : "Other",
      projectRemoved: (name: string): string =>
        ar ? `${isolateName(name)} (أُزيل المشروع)` : `${name} (project removed)`,
      linkToProject: ar ? "اربط بمشروع…" : "Link to project…",
      link: ar ? "اربط" : "Link",
      unlink: ar ? "فك الربط" : "Unlink",
      deleteTracker: ar ? "احذف المتتبّع" : "Delete tracker",
      cantDeleteReason: (
        block: { kind: "default" } | { kind: "repositories"; count: number },
      ): string => {
        if (block.kind === "default")
          return ar ? "لا يمكن حذف المتتبّع الافتراضي" : "The default tracker can't be deleted";
        return ar
          ? `أزل ${arabicCounted(block.count, "مستودعه الواحد", "مستودعيه", "مستودعات", "مستودعًا")} أولًا`
          : `Remove its ${enCount(block.count, "repo", "repos")} first`;
      },
      globalSettings: ar ? "الإعدادات العامة" : "Global settings",
      // The tabbed page (Task 10).
      setUpByHand: ar ? "إعداد يدوي" : "Set up by hand",
      fillWithAi: ar ? "✨ املأ بالذكاء الاصطناعي" : "✨ Fill with AI",
      recheckWithAi: ar ? "✨ أعد الفحص بالذكاء الاصطناعي" : "✨ Re-check with AI",
      trackerActions: ar ? "إجراءات المتتبّع" : "Tracker actions",
      tabsLabel: ar ? "أقسام المتتبّع" : "Tracker sections",
      tabOverview: ar ? "نظرة عامة" : "Overview",
      tabEnvironments: ar ? "البيئات" : "Environments",
      tabRepositories: ar ? "المستودعات" : "Repositories",
      tabAccounts: ar ? "الحسابات" : "Accounts",
      tabRules: ar ? "القواعد" : "Rules",
      count: (n: number): string => (ar ? arabicDigits(n) : String(n)),
      emptyAddAccount: ar ? "أضف حساب GitHub" : "Add a GitHub account",
      noReposTitle: ar ? "لا مستودعات في هذا المتتبّع بعد" : "No repositories in this tracker yet",
      noReposBody: ar
        ? "دع الذكاء الاصطناعي يقرأ مشاريعك ويملأ المستودعات والفروع، أو أضفها بنفسك."
        : "Let the AI read your projects and fill in the repositories and branches, or add them yourself.",
      promotionNote: (repos: number): string =>
        ar
          ? `تنتقل الميزة من الأول إلى الأخير. عدد المستودعات التي تتبع هذا الترتيب: ${arabicDigits(repos)}.`
          : `A feature moves from first to last. ${repos} ${repos === 1 ? "repo follows" : "repos follow"} this order.`,
      noEnvironmentsYet: ar ? "لا بيئات بعد." : "No environments yet.",
      syncCardTitle: ar ? "المزامنة" : "Sync",
      syncStatusLabel: ar ? "الحالة" : "Status",
      syncHealthy: ar ? "● سليمة" : "● Healthy",
      syncProblems: (n: number): string =>
        ar
          ? `⚠ عدد المستودعات التي بها مشكلات: ${arabicDigits(n)}`
          : `⚠ ${n} ${n === 1 ? "repo has a problem" : "repos have problems"}`,
      syncNoRepos: ar ? "لا مستودعات" : "No repos",
      accountCardTitle: ar ? "الحساب" : "Account",
      accountProfile: ar ? "الملف الشخصي" : "Profile",
      accountNone: ar ? "لا ملف شخصي بعد" : "No profile yet",
      accountAccess: ar ? "المستودعات" : "Repos",
      accountAccessOf: (withProfile: number, total: number): string =>
        ar
          ? `${arabicDigits(withProfile)} من ${arabicDigits(total)} لها ملف شخصي`
          : `${withProfile} of ${total} have a profile`,
      branchesByEnvironment: ar ? "الفرع لكل بيئة" : "Branch for each environment",
      ghAt: (path: string): string => (ar ? `gh في ${path}` : `gh at ${path}`),
      ghFound: ar ? "تم العثور على GitHub CLI" : "GitHub CLI found",
      ghMissing: ar
        ? "GitHub CLI (gh) غير مثبّت. ثبّته أو الصق رمز وصول في ملف شخصي."
        : "GitHub CLI (gh) isn't installed. Install it, or paste a token into a profile.",
      ghUnknown: ar ? "تعذّر التحقق من GitHub CLI." : "Couldn't check for the GitHub CLI.",
      rulesIntro: ar ? "القواعد مشتركة بين كل المتتبّعات." : "Rules are shared by every tracker.",
      ruleSync: ar ? "المزامنة" : "Sync",
      ruleLifecycle: ar ? "دورة الحياة" : "Lifecycle",
      ruleBranches: ar ? "الفروع" : "Branches",
      ruleAgentWrites: ar ? "كتابات الوكلاء" : "Agent writes",
      branchTableTitle: ar ? "الفروع حسب البيئة" : "Branches by environment",
      linked: (name: string): string =>
        ar ? `رُبط المتتبّع بالمشروع ${isolateName(name)}.` : `Tracker linked to ${name}.`,
      unlinked: (name: string): string =>
        ar ? `فُك ربط المتتبّع عن ${isolateName(name)}.` : `Tracker unlinked from ${name}.`,
      workspaceBusy: ar
        ? "تغيير آخر لمتتبّع أو بيئة ما زال جاريًا؛ أعد المحاولة."
        : "Another tracker change or an environment write is still running; try again.",
      workspaceCreated: (name: string): string =>
        ar ? `أُنشئ المتتبّع ${isolateName(name)}.` : `Tracker ${name} created.`,
      workspaceRenamed: (name: string): string =>
        ar ? `أُعيدت تسمية المتتبّع إلى ${isolateName(name)}.` : `Tracker renamed to ${name}.`,
      cantDelete: (
        name: string,
        block: { kind: "default" } | { kind: "repositories"; count: number },
      ): string => {
        if (block.kind === "default") {
          return ar
            ? `لا يمكن حذف ${isolateName(name)}. المتتبّع الافتراضي يحمل البيانات من قبل وجود المتتبّعات: أعد تسميته، لكنه يبقى.`
            : `${name} can't be deleted. The default tracker holds the data from before trackers existed: rename it, but it stays.`;
        }
        if (ar) {
          const count = arabicCounted(
            block.count,
            "مستودع واحد",
            "مستودعان",
            "مستودعات",
            "مستودعًا",
          );
          return `لا يمكن حذف ${isolateName(name)}. لا يزال فيه ${count}: ${block.count === 1 ? "أزله" : "أزلها"} في الإعدادات ← المستودعات أولًا.`;
        }
        return `${name} can't be deleted. It still has ${enCount(block.count, "repository", "repositories")}: remove ${block.count === 1 ? "it" : "them"} in Settings → Repositories first.`;
      },
      deleteWorkspaceTitle: (name: string): string =>
        ar ? `حذف ${isolateName(name)}؟` : `Delete ${name}?`,
      deleteWorkspaceBody: (name: string, features: number): string => {
        if (ar) {
          return features === 0
            ? `يحذف ${isolateName(name)} وبيئاته. لا يُمَسّ GitHub.`
            : `يحذف ${isolateName(name)} مع ${arabicCounted(features, "ميزة واحدة", "ميزتين", "ميزات", "ميزة")} وتجميعها وتعليقاتها وأهدافها في هذا المتتبّع. يبقى سجل الإجراءات. لا يُمَسّ GitHub.`;
        }
        return features === 0
          ? `Deletes ${name} and its environments. GitHub isn't touched.`
          : `Deletes ${name} with ${enCount(features, "feature", "features")} and their grouping, holds and targets in this tracker. The action history stays. GitHub isn't touched.`;
      },
      deleteWorkspace: ar ? "احذف المتتبّع" : "Delete tracker",
      workspaceDeleted: (name: string): string =>
        ar ? `حُذف المتتبّع ${isolateName(name)}.` : `Tracker ${name} deleted.`,
      workspaceDeletedOpened: (name: string, fallback: string): string =>
        ar
          ? `حُذف المتتبّع ${isolateName(name)}. ${isolateName(fallback)} مفتوح الآن.`
          : `Tracker ${name} deleted. ${fallback} is open now.`,
      workspaceDeletedOpenFailed: (name: string, error: string): string =>
        ar
          ? `حُذف المتتبّع ${isolateName(name)}. تعذّر فتح الافتراضي: ${error}`
          : `Tracker ${name} deleted. Opening the default failed: ${error}`,
    };
  },
  // Settings → Tracker → "Fill with AI" dialog (renderer/tracker-ai-fill.ts). Text from the
  // orchestrator, GitHub and the user (branch names, reasons, tracker names) is never in this table.
  trackerAiFillUi: (language: "ar" | "en") => {
    const ar = language === "ar";
    const n = (count: number): string => (ar ? arabicDigits(count) : String(count));
    return {
      title: ar ? "✨ املأ المتتبّع بالذكاء الاصطناعي" : "✨ Fill the tracker with AI",
      subtitle: ar
        ? "ينسّق الذكاء الاصطناعي قراءة مستودعات مشاريعك وفروعها ويكتب مسوّدة متتبّع. لا يُحفظ شيء قبل أن تطبّق."
        : "The orchestrator reads your projects' repos and branches and drafts a tracker. Nothing is saved until you apply.",
      stepName: (step: 1 | 2 | 3): string =>
        step === 1
          ? ar
            ? "١ · المشاريع"
            : "1 · Projects"
          : step === 2
            ? ar
              ? "٢ · القراءة"
              : "2 · Reading"
            : ar
              ? "٣ · المراجعة"
              : "3 · Review",
      stepsLabel: ar ? "خطوات الملء" : "Fill steps",
      whichProjects: ar ? "أي المشاريع؟" : "Which projects?",
      picked: (count: number): string => (ar ? `${n(count)} مختار` : `${count} picked`),
      putIn: ar ? "ضعها في" : "Put them in",
      modeTogether: ar ? "متتبّع واحد للكل" : "One tracker for all",
      modeEach: ar ? "متتبّع لكل مشروع" : "One tracker each",
      modeMix: ar ? "مزيج" : "Mix",
      trackerLetter: (letter: string): string => (ar ? `المتتبّع ${letter}` : `Tracker ${letter}`),
      ownTracker: ar ? "متتبّع خاص" : "Own tracker",
      noOrigin: ar ? "لا مصدر على GitHub: لا يمكن تتبّعه" : "No GitHub origin: can't be tracked",
      hasTracker: (name: string): string => (ar ? `له متتبّع ${name}` : `Has tracker ${name}`),
      trackedIn: (name: string): string => (ar ? `متتبَّع في ${name}` : `Tracked in ${name}`),
      noProjects: ar ? "لا مشاريع بعد." : "No projects yet.",
      loading: ar ? "جارٍ تحميل المشاريع…" : "Loading projects…",
      noteLabel: ar ? "هل من شيء يجب أن يعرفه الذكاء الاصطناعي؟" : "Anything the AI should know?",
      noteOptional: ar ? "(اختياري)" : "(optional)",
      notePlaceholder: ar
        ? "مثال: qa هو UAT في مستودع الواجهة · النشر للإنتاج من وسوم الإصدار"
        : "e.g. qa is our UAT in the API repo · prod deploys from release tags",
      hintTogether: ar
        ? "الميزات التي تمتد عبر هذه المستودعات تظهر صفًا واحدًا."
        : "Features that span these repos show as one row.",
      hintEach: ar
        ? "كل مشروع يحصل على متتبّعه. الميزة في مستودعين تظهر في متتبّعين."
        : "Each project gets its own tracker. A feature in two repos shows in two trackers.",
      hintMix: ar
        ? "اجمع المشاريع التي تُشحن معًا. كل مجموعة تصبح متتبّعًا واحدًا."
        : "Group projects that ship together. Each group becomes one tracker.",
      willDraft: (count: number): string =>
        ar
          ? count === 1
            ? "سيُكتب متتبّع واحد"
            : count === 2
              ? "سيُكتب متتبّعان"
              : count <= 10
                ? `ستُكتب ${n(count)} متتبّعات`
                : `سيُكتب ${n(count)} متتبّعًا`
          : `Will draft ${count} tracker${count === 1 ? "" : "s"}`,
      pickOne: ar ? "اختر مشروعًا واحدًا على الأقل" : "Pick at least one project",
      draftButton: ar ? "✨ اكتب المسوّدة" : "✨ Draft with AI",
      cancel: ar ? "إلغاء" : "Cancel",
      stop: ar ? "إيقاف" : "Stop",
      readOnly: ar
        ? "للقراءة فقط: يقرأ الذكاء الاصطناعي git وGitHub هنا فقط."
        : "Read-only: the AI only reads git and GitHub here.",
      writing: ar ? "تُكتب المسوّدة…" : "Writing the draft…",
      loadFailed: (message: string): string =>
        ar ? `تعذّر تحميل المشاريع: ${message}` : `Couldn't load the projects: ${message}`,
      draftFailed: (message: string): string =>
        ar ? `تعذّرت كتابة المسوّدة: ${message}` : `Couldn't draft: ${message}`,
      stopped: ar ? "أُوقفت المسوّدة." : "The draft was stopped.",
      back: ar ? "→ المشاريع" : "← Projects",
      trackerName: ar ? "اسم المتتبّع" : "Tracker name",
      linkedProject: ar ? "مرتبط بالمشروع" : "Linked to project",
      account: ar ? "حساب GitHub" : "GitHub account",
      noAccount: ar ? "بلا حساب" : "No account",
      environments: ar ? "البيئات بترتيب الترقية" : "Environments, in promotion order",
      envName: (index: number): string =>
        ar ? `اسم البيئة ${n(index)}` : `Environment ${index} name`,
      moveLeft: ar ? "تقديم" : "Move earlier",
      moveRight: ar ? "تأخير" : "Move later",
      remove: ar ? "إزالة" : "Remove",
      add: ar ? "+ إضافة" : "+ Add",
      addEnvPrompt: ar ? "اسم البيئة الجديدة" : "New environment name",
      envInvalid: ar
        ? "اسم غير صالح: حروف وأرقام و _ و - فقط، حتى ٥٠ حرفًا."
        : "Not a valid name: letters, digits, _ and - only, up to 50 characters.",
      envTaken: ar ? "هذه البيئة موجودة." : "That environment already exists.",
      existingEnv: ar
        ? "بيئة موجودة في المتتبّع: لا تُزال ولا يُعاد ترتيبها."
        : "An environment the tracker already has: it can't be removed or reordered.",
      repository: ar ? "المستودع" : "REPOSITORY",
      notMapped: ar ? "— غير مربوط —" : "— not mapped —",
      alreadySet: ar ? "مضبوط مسبقًا" : "Already set",
      mixed: ar ? "متعدّد" : "Mixed",
      setByYou: ar ? "حدّدته أنت" : "Set by you",
      notMappedReason: ar ? "غير مربوط" : "Not mapped",
      noAccessLabel: ar ? "لا وصول" : "No access",
      noAccessLeftOut: ar ? "لا وصول: يُترك خارج التطبيق" : "No access: left out of Apply",
      sure: ar ? "مؤكد" : "Sure",
      guess: ar ? "تخمين، يُرجى التحقق" : "A guess, please check",
      notFound: ar ? "غير موجود" : "Not found",
      confidence: (kind: "sure" | "guess" | "none"): string =>
        kind === "sure"
          ? ar
            ? "مؤكد"
            : "Sure"
          : kind === "guess"
            ? ar
              ? "تخمين"
              : "Guess"
            : ar
              ? "غير موجود"
              : "Not found",
      truncated: ar ? "قائمة الفروع مقتطعة عند ٥٠٠." : "The branch list was cut at 500.",
      heuristic: ar
        ? "كُتبت المسوّدة دون ذكاء اصطناعي، بقواعد بسيطة. راجع كل خلية."
        : "Drafted without AI, by simple rules. Check every cell.",
      suggestions: ar ? "اقتراحات (غير مفعّلة حتى تحدّدها)" : "Suggestions (off until you tick them)",
      // One row of the suggestion list is built from these: kind, the repo and environment it
      // changes, then `from` arrow `to`. The window isolates the data parts, so the sentence
      // follows the dialog's direction and the arrow points at the new value in both.
      suggestionKind: (kind: "branch" | "environment-name" | "profile"): string =>
        kind === "branch"
          ? ar
            ? "فرع"
            : "Branch"
          : kind === "environment-name"
            ? ar
              ? "إعادة تسمية البيئة"
              : "Rename environment"
            : ar
              ? "حساب"
              : "Account",
      arrow: ar ? "←" : "→",
      // A log line the main process described with a code (AiFillEvent); undefined = unknown code.
      eventLine: (
        code: string,
        params: Record<string, string | number> = {},
      ): string | undefined => {
        const text = (key: string): string => String(params[key] ?? "");
        const num = (key: string): number => Number(params[key] ?? 0);
        const iso = (value: string): string => (ar ? isolateName(value) : value);
        const branches = (count: number, more: string): string =>
          ar
            ? more === ""
              ? arabicCounted(count, "فرع واحد", "فرعان", "فروع", "فرعًا")
              : `${arabicDigits(count)}+ فرعًا`
            : `${count}${more} branch${count === 1 && more === "" ? "" : "es"}`;
        const where = `${iso(text("project"))}: ${iso(text("key"))}`;
        switch (code) {
          case "reading":
            return ar
              ? `قراءة ${arabicCounted(num("count"), "مشروع واحد", "مشروعين", "مشاريع", "مشروعًا")}`
              : `Reading ${num("count")} project${num("count") === 1 ? "" : "s"}`;
          case "repo-read":
            return ar
              ? `${where} · ${branches(num("count"), text("more"))} · الحساب ${iso(text("login"))}`
              : `${where} · ${branches(num("count"), text("more"))} · profile ${text("login")}`;
          case "repo-no-access":
            return `${where} · ${branches(num("count"), text("more"))} · ${ar ? "لا وصول" : "No access"}`;
          case "repo-unreadable":
            return ar
              ? `${where} · لا وصول (تعذّرت قراءة المستودع)`
              : `${where} · No access (could not read the repository)`;
          case "same-repo":
            return ar
              ? `${iso(text("project"))}: المستودع نفسه كما في ${iso(text("first"))}`
              : `${text("project")}: same repo as ${text("first")}`;
          case "asking":
            return ar
              ? "يُطلب من الذكاء الاصطناعي تحسين المسوّدات"
              : "Asking the AI to refine the drafts";
          case "no-ai":
            return ar ? "كُتبت المسوّدة دون ذكاء اصطناعي" : "Drafted without AI";
          case "asking-revise":
            return ar
              ? "يُطلب من الذكاء الاصطناعي مراجعة المسوّدات"
              : "Asking the AI to revise the drafts";
          case "revise-failed":
            return ar
              ? "تعذّرت المراجعة بالذكاء الاصطناعي؛ المسوّدات كما هي"
              : "Could not revise with AI; drafts unchanged";
          default:
            return undefined;
        }
      },
      // The reason of a cell or suggestion that the code (not the model) wrote; undefined = unknown.
      reason: (code: string, params: Record<string, string> = {}): string | undefined => {
        const env = params["env"] ?? "";
        const branch = params["branch"] ?? "";
        switch (code) {
          case "no-like-branch":
            return ar ? `لا فرع يشبه ${env}` : `No ${env}-like branch found`;
          case "branch-named":
            return ar ? `فرع باسم ${isolateName(branch)}` : `Branch named ${branch}`;
          case "default-branch":
            return ar ? "الفرع الافتراضي على GitHub" : "Default branch on GitHub";
          case "usual-branch":
            return ar
              ? `${isolateName(branch)} اسم معتاد لفرع ${env}`
              : `${branch} is a usual ${env} branch`;
          case "no-access":
            return ar ? "لا وصول إلى هذا المستودع" : "No access to this repo";
          case "not-found":
            return ar ? "غير موجود في المستودع" : "Not found in the repo";
          case "not-set":
            return ar ? "غير مضبوط" : "Not set";
          default:
            return undefined;
        }
      },
      // What a refused request threw (`fill:<code>[:<project>]`); anything else is shown as it is.
      fillError: (message: string): string => {
        const hit = /^fill:([a-z-]+)(?::([\s\S]*))?$/.exec(message);
        if (hit === null) return message;
        const name = hit[2] ?? "";
        switch (hit[1]) {
          case "unknown-project":
            return ar ? `مشروع غير معروف: ${isolateName(name)}` : `Unknown project: ${name}`;
          case "no-origin":
            return ar
              ? `${isolateName(name)} بلا مصدر على GitHub يمكن قراءته`
              : `${name} has no GitHub origin to read`;
          case "no-projects":
            return ar ? "لم يُختر أي مشروع" : "No projects picked";
          case "busy":
            return ar ? "هذه المسوّدة قيد العمل بالفعل" : "A fill with this id is already running";
          case "expired":
            return ar
              ? "انتهت جلسة المسوّدة؛ اكتبها من جديد"
              : "The draft session expired; draft again";
          default:
            return message;
        }
      },
      askPlaceholder: ar
        ? "اطلب من الذكاء الاصطناعي تغييرًا، مثل «uat في mobile هو release/2.4»"
        : "Ask the AI to change something, e.g. “mobile's uat is release/2.4”",
      ask: ar ? "✨ اسأل" : "✨ Ask",
      thinking: ar ? "يفكّر…" : "Thinking…",
      changed: (what: string): string => (ar ? `✅ تغيّر: ${what}` : `✅ Changed: ${what}`),
      nothingChanged: ar ? "🤔 لم يتغيّر شيء." : "🤔 Nothing changed.",
      askFailed: (message: string): string =>
        ar ? `تعذّر الطلب: ${message}` : `Couldn't ask: ${message}`,
      cellsToCheck: (count: number): string =>
        ar
          ? count === 1
            ? "خلية واحدة للمراجعة"
            : count === 2
              ? "خليتان للمراجعة"
              : count <= 10
                ? `${n(count)} خلايا للمراجعة`
                : `${n(count)} خلية للمراجعة`
          : `${count} cell${count === 1 ? "" : "s"} to check`,
      allMapped: ar ? "كل شيء مربوط" : "All mapped",
      reposNeedAccount: (count: number): string =>
        ar
          ? count === 1
            ? "مستودع واحد يحتاج إلى حساب"
            : count === 2
              ? "مستودعان يحتاجان إلى حساب"
              : count <= 10
                ? `${n(count)} مستودعات تحتاج إلى حساب`
                : `${n(count)} مستودعًا تحتاج إلى حساب`
          : `${count} repo${count === 1 ? " needs" : "s need"} an account`,
      addGithubAccount: ar ? "أضف حساب GitHub" : "Add a GitHub account",
      needAccountHint: ar
        ? "أضف حساب GitHub ليتمكّن الذكاء الاصطناعي من قراءة هذا المستودع."
        : "Add a GitHub account so the AI can read this repo.",
      applyNofM: (count: number, total: number): string =>
        ar ? `طبّق ${n(count)} من ${n(total)}` : `Apply ${count} of ${total} trackers`,
      discard: ar ? "تجاهل" : "Discard",
      applyN: (count: number): string =>
        ar
          ? count === 1
            ? "طبّق المتتبّع"
            : count === 2
              ? "طبّق المتتبّعين"
              : count <= 10
                ? `طبّق ${n(count)} متتبّعات`
                : `طبّق ${n(count)} متتبّعًا`
          : count === 1
            ? "Apply tracker"
            : `Apply ${count} trackers`,
      applying: ar ? "يُطبَّق…" : "Applying…",
      applyFailed: (message: string): string =>
        ar ? `تعذّر التطبيق: ${message}` : `Couldn't apply: ${message}`,
      draftError: (message: string): string =>
        ar ? `لم يُحفظ هذا المتتبّع: ${message}` : `This tracker wasn't saved: ${message}`,
      savedToast: (count: number, withRepos = true): string =>
        ar
          ? count === 1
            ? `✅ حُفظ متتبّع واحد${withRepos ? " · بدأت أول مزامنة" : ""}`
            : `✅ حُفظ ${n(count)} متتبّعات${withRepos ? " · بدأت أول مزامنة" : ""}`
          : `✅ ${count} tracker${count === 1 ? "" : "s"} saved${withRepos ? " · first sync started" : ""}`,
      partialToast: (saved: number, failed: number): string =>
        ar
          ? `حُفظ ${n(saved)}، و${n(failed)} تحتاج انتباهًا`
          : `${saved} saved, ${failed} need attention`,
      repoCount: (count: number): string =>
        ar
          ? count === 1
            ? "مستودع واحد"
            : count === 2
              ? "مستودعان"
              : count <= 10
                ? `${n(count)} مستودعات`
                : `${n(count)} مستودعًا`
          : `${count} repo${count === 1 ? "" : "s"}`,
    };
  },
  // The Tracker route (renderer/tracker-view.ts; PR Tracker port Task 11). English is PR Tracker's
  // own wording (PT catalog §4.1 top bar, §4.17 first-run guide, without the tray and MCP).
  trackerRouteUi: (language: "ar" | "en") => {
    const ar = language === "ar";
    type Section = "matrix" | "attention" | "unassigned" | "compare" | "cleanup" | "approvals";
    type Step = "profile" | "repository" | "connection" | "environments" | "sync";
    const sections: Record<Section, [string, string]> = {
      matrix: ["Matrix", "المصفوفة"],
      attention: ["Needs attention", "يحتاج إلى انتباه"],
      unassigned: ["Unassigned", "غير المُسندة"],
      compare: ["Compare", "مقارنة"],
      cleanup: ["Cleanup", "التنظيف"],
      approvals: ["Approvals", "الموافقات"],
    };
    const steps: Record<Step, { title: [string, string]; description: [string, string] }> = {
      profile: {
        title: ["Profile and token", "الملف الشخصي والرمز"],
        description: [
          "The GitHub account, token and SSH key the tracker works with. Tokens are never shown again once saved.",
          "حساب GitHub والرمز ومفتاح SSH التي يعمل بها المتتبّع. لا تُعرض الرموز مرة أخرى بعد حفظها.",
        ],
      },
      repository: {
        title: ["Repository", "المستودع"],
        description: [
          "A GitHub repository whose branches you want to track, through that profile.",
          "مستودع على GitHub تريد متابعة فروعه، عبر ذلك الملف الشخصي.",
        ],
      },
      connection: {
        title: ["Connection check", "فحص الاتصال"],
        description: [
          "Test connection checks the token, the SSH key and the remote, and switches the repository on when it passes.",
          "يفحص «اختبار الاتصال» الرمز ومفتاح SSH والمستودع البعيد، ويشغّل المستودع إذا نجح.",
        ],
      },
      environments: {
        title: ["Environment branches", "فروع البيئات"],
        description: [
          "Which branch holds each environment. Status and the matrix read this.",
          "أي فرع يحمل كل بيئة. تقرأ الحالة والمصفوفة هذا.",
        ],
      },
      sync: {
        title: ["First sync", "أول مزامنة"],
        description: [
          "Fetches the repository and its pull requests, so the matrix fills in.",
          "يجلب المستودع وطلبات الدمج فيه، فتمتلئ المصفوفة.",
        ],
      },
    };
    const pick = ([en, arabic]: [string, string]): string => (ar ? arabic : en);
    return {
      title: ar ? "المتتبّع" : "Tracker",
      workspace: ar ? "المشروع" : "Project",
      projectsGroup: ar ? "المشاريع" : "Projects",
      otherGroup: ar ? "أخرى" : "Other",
      projectRemoved: (name: string): string =>
        ar ? `${isolateName(name)} (أُزيل المشروع)` : `${name} (project removed)`,
      switchFailed: (message: string): string =>
        ar ? `تعذّر التبديل: ${message}` : `Couldn't switch: ${message}`,
      statusUnknown: ar ? "حالة المزامنة غير معروفة" : "Sync status unknown",
      lastSync: (time: string): string => (ar ? `آخر مزامنة ${time}` : `Last sync ${time}`),
      neverSynced: ar ? "لم تتم أي مزامنة" : "Never synced",
      repoNeverSynced: ar ? "لم يُزامَن قط" : "never synced",
      noRepositories: ar ? "لا مستودعات بعد" : "No repositories yet",
      refresh: ar ? "تحديث" : "Refresh",
      refreshing: ar ? "جارٍ التحديث…" : "Refreshing…",
      syncFailed: ar ? "فشلت المزامنة" : "Sync failed",
      statusFailed: ar ? "تعذّرت قراءة حالة المزامنة" : "Couldn't read the sync status",
      loadFailed: ar
        ? "تعذّرت قراءة مستودعات المتتبّع ومتتبّعاته"
        : "Couldn't read the tracker's repositories and trackers",
      problemsTitle: ar ? "تركت آخر مزامنة مشكلات" : "The last sync left problems",
      failedSummary: (failed: number, enabled: number): string =>
        ar
          ? `فشلت مزامنة ${arabicDigits(failed)} من ${arabicCounted(enabled, "مستودع واحد", "مستودعين", "مستودعات", "مستودعًا")}`
          : `${failed} of ${enabled} repos failed to sync`,
      rateLimited: (time: string): string =>
        ar ? `حدّ GitHub من الطلبات حتى ${time}` : `rate limited by GitHub until ${time}`,
      railLabel: ar ? "أقسام المتتبّع" : "Tracker sections",
      section: (section: Section): string => pick(sections[section]),
      comingLater: ar ? "قادم في تحديث لاحق" : "Coming in a later update",
      settingsLink: ar ? "إعدادات المتتبّع" : "Tracker settings",
      setupTitle: ar ? "إعداد المتتبّع" : "Set up the Tracker",
      setupLead: ar
        ? "خمس خطوات قصيرة، كلها في الإعدادات ← المتتبّع. لا شيء هنا يكتب إلى GitHub."
        : "Five short steps, all in Settings → Tracker. Nothing here writes to GitHub.",
      stepTitle: (step: Step): string => pick(steps[step].title),
      stepDescription: (step: Step): string => pick(steps[step].description),
      setupAfter: ar
        ? "بعد ذلك يزامن المتتبّع وحده كل بضع دقائق؛ وزر التحديث في الشريط العلوي يشغّل مزامنة في أي وقت."
        : "After this, the tracker syncs on its own every few minutes; the Refresh button in the top bar runs one any time.",
      openSettings: ar ? "افتح إعدادات المتتبّع" : "Open Tracker settings",
      // The top bar's attention badge (PT top-bar.vue); its count is attention-display's.
      acrossWorkspaces: ar ? "عبر كل المشاريع" : "Across every project",
      attentionFailed: ar ? "تعذّر تحميل ما يحتاج إلى انتباه" : "Couldn't load what needs attention",
      /** The feature page's placeholder heading until the feature screen (P3 T3) lands. */
      featureTitle: (ref: string): string => (ar ? `الميزة ${ref}` : `Feature ${ref}`),
    };
  },
  // Status words for the Tracker screens (renderer/tracker/lib/matrix/status-display.ts and the
  // status cell; PR Tracker port P3). English is PR Tracker's own (PT lib/matrix/status-display.ts,
  // components/matrix/cells/status-cell.vue).
  trackerStatusUi: (language: "ar" | "en") => {
    const ar = language === "ar";
    const statuses: Record<Tracker.EnvironmentStatus, [string, string, string, string]> = {
      in: [
        "In",
        "موجودة",
        "All of its changes are in the environment branch",
        "كل تغييراتها في فرع البيئة",
      ],
      partial: [
        "Partly in",
        "موجودة جزئيًا",
        "Some of its changes are in, some aren’t",
        "بعض تغييراتها موجودة وبعضها لا",
      ],
      "pr-open": [
        "PR open",
        "طلب دمج مفتوح",
        "Nothing is in yet; a PR into the environment is open",
        "لا شيء موجود بعد؛ يوجد طلب دمج مفتوح إلى البيئة",
      ],
      "blocked-by-stack": [
        "Blocked by stack",
        "محجوبة بالمكدّس",
        "Not in, and its stack isn’t merged together yet",
        "غير موجودة، ولم يُدمج مكدّسها معًا بعد",
      ],
      missing: [
        "Missing",
        "مفقودة",
        "Targeted, nothing in, no PR open",
        "مستهدفة، ولا شيء موجود، ولا طلب دمج مفتوح",
      ],
      held: [
        "Held",
        "موقوفة",
        "Not in, and on hold for this environment",
        "غير موجودة، وموقوفة لهذه البيئة",
      ],
      "not-targeted": [
        "Not targeted",
        "غير مستهدفة",
        "This environment isn’t one of its targets",
        "هذه البيئة ليست من أهدافها",
      ],
      unknown: [
        "Unknown",
        "غير معروفة",
        "Couldn’t be told, so never shown as in",
        "تعذّر تحديدها، لذا لا تُعرض أبدًا على أنها موجودة",
      ],
    };
    const flags: Record<Tracker.PrOpenFlag, [string, string, string, string]> = {
      conflict: ["conflict", "تعارض", "The PR has a merge conflict", "في طلب الدمج تعارض دمج"],
      "checks-failing": [
        "checks failing",
        "الفحوص فاشلة",
        "The PR’s checks fail",
        "فحوص طلب الدمج تفشل",
      ],
      "review-pending": [
        "review pending",
        "المراجعة معلّقة",
        "Nobody reviewed it yet, or changes were requested",
        "لم يراجعه أحد بعد، أو طُلبت تغييرات",
      ],
      draft: ["draft", "مسودة", "The PR is a draft", "طلب الدمج مسودة"],
    };
    const kinds: Record<Tracker.FeatureKind, [string, string]> = {
      feature: ["Feature", "ميزة"],
      bug: ["Bug", "خلل"],
      hotfix: ["Hotfix", "إصلاح عاجل"],
    };
    const states: Record<Tracker.FeatureState, [string, string]> = {
      active: ["Active", "نشطة"],
      done: ["Done", "منجزة"],
      archived: ["Archived", "مؤرشفة"],
    };
    const commits = (count: number): string =>
      ar
        ? count === 0
          ? "لا إيداعات"
          : arabicCounted(count, "إيداع واحد", "إيداعان", "إيداعات", "إيداعًا")
        : count === 1
          ? "1 commit"
          : `${count} commits`;
    return {
      statusLabel: (status: Tracker.EnvironmentStatus): string => statuses[status][ar ? 1 : 0],
      statusDescription: (status: Tracker.EnvironmentStatus): string =>
        statuses[status][ar ? 3 : 2],
      flagLabel: (flag: Tracker.PrOpenFlag): string => flags[flag][ar ? 1 : 0],
      flagDescription: (flag: Tracker.PrOpenFlag): string => flags[flag][ar ? 3 : 2],
      /** A PR's number as a list shows it: `#12`, in Arabic digits in Arabic. */
      pullRequestNumber: (number: number): string =>
        ar ? `#${arabicDigits(number)}` : `#${number}`,
      driftLabel: ar ? "انحراف" : "drift",
      driftDescription: ar
        ? "نسخة بيئة متأخرة عن الفرع الذي تنسخه"
        : "An environment copy is behind the branch it copies",
      kindLabel: (kind: Tracker.FeatureKind): string => kinds[kind][ar ? 1 : 0],
      stateLabel: (state: Tracker.FeatureState): string => states[state][ar ? 1 : 0],
      unreadable: (branch: string): string =>
        ar ? `تعذّرت قراءة ${branch}` : `Couldn't read ${branch}`,
      unreadableWithDetail: (branch: string, detail: string): string =>
        ar ? `تعذّرت قراءة ${branch} (${detail})` : `Couldn't read ${branch} (${detail})`,
      noCommits: (branch: string): string =>
        ar ? `ليس لـ ${branch} إيداعات خاصة به` : `${branch} has no commits of its own`,
      unknownCommits: (branch: string): string =>
        ar ? `تعذّر تحديد بعض إيداعات ${branch}` : `Some commits of ${branch} can't be told`,
      commits,
      // The status cell (PT status-cell.vue): its aria-label words and its tooltip lines.
      listSeparator: ar ? "، " : ", ",
      copyDrift: ar ? "انحراف نسخة" : "copy drift",
      held: ar ? "موقوفة" : "Held",
      heldNote: (note: string): string => (ar ? `موقوفة: ${note}` : `Held: ${note}`),
      // The verb first, so the Arabic count stays in the nominative it is written in.
      missing: (count: number): string =>
        ar ? `ينقص ${commits(count)}` : `${commits(count)} missing`,
      behind: (copy: string, count: number, source: string | undefined): string =>
        ar
          ? `${copy} متأخر عن ${source ?? "مصدره"}، والفرق ${commits(count)}`
          : `${copy} is ${commits(count)} behind ${source ?? "its source"}`,
      leftOpen: ar ? "(تُرك مفتوحًا)" : "(left open)",
      blockedReason: ar
        ? "لم يُدمج مكدّسها معًا بعد؛ راجع الميزة."
        : "Its stack isn't merged together yet; see the feature.",
      noRepository: ar
        ? "لا مستودع في هذه الميزة له هذه البيئة"
        : "No repo of this feature has this environment",
    };
  },
  // Needs attention words (renderer/tracker/lib/attention/attention-display.ts; PR Tracker port
  // P3). English is PR Tracker's own (PT lib/attention/attention-display.ts).
  trackerAttentionUi: (language: "ar" | "en") => {
    const ar = language === "ar";
    const ranks: Record<number, [string, string]> = {
      1: ["Partly in an environment", "موجودة جزئيًا في بيئة"],
      2: ["PR problems", "مشكلات طلبات الدمج"],
      3: ["Blocked by an incomplete stack", "محجوبة بمكدّس غير مكتمل"],
      4: ["Copies behind their source", "نسخ متأخرة عن مصدرها"],
      5: ["Repos out of the configured order", "مستودعات خارج الترتيب المضبوط"],
      6: ["Couldn't be told", "تعذّر تحديدها"],
      7: [
        "In a later environment, missing from an earlier one",
        "موجودة في بيئة لاحقة ومفقودة من بيئة سابقة",
      ],
      8: [
        "Suggestions, unassigned branches, reused members and empty features",
        "اقتراحات وفروع غير مُسندة وأعضاء أُعيد استخدامهم وميزات فارغة",
      ],
      9: ["Missing for too long", "مفقودة منذ مدة طويلة"],
      10: ["Repos out of step", "مستودعات غير متّسقة"],
      11: ["Ready for cleanup", "جاهزة للتنظيف"],
    };
    return {
      count: (count: number | null): string => {
        if (ar) {
          if (count === null) return "– عناصر تحتاج إلى انتباه";
          if (count === 0) return "لا عناصر تحتاج إلى انتباه";
          if (count === 1) return "عنصر واحد يحتاج إلى انتباه";
          if (count === 2) return "عنصران يحتاجان إلى انتباه";
          return `${arabicCounted(count, "", "", "عناصر", "عنصرًا")} تحتاج إلى انتباه`;
        }
        if (count === null) return "– items need attention";
        return count === 1 ? "1 item needs attention" : `${count} items need attention`;
      },
      rankHeading: (rank: number): string => {
        const known = ranks[rank];
        if (known !== undefined) return known[ar ? 1 : 0];
        return ar ? `الرتبة ${arabicDigits(rank)}` : `Rank ${rank}`;
      },
      mergeOrder: (branches: readonly string[]): string =>
        ar
          ? `ترتيب الدمج: ${branches.map(isolateName).join(" ← ")}`
          : `Merge order: ${branches.join(" → ")}`,
      noSuggestions: ar ? "لا اقتراحات" : "No suggestions",
      intoFeature: (featureId: string): string =>
        ar ? `إلى ${isolateName(featureId)}` : `into ${featureId}`,
      withBranch: (branch: string): string => (ar ? `مع ${isolateName(branch)}` : `with ${branch}`),
      /** `role` comes lower-cased in English, as PT writes it mid-sentence. */
      asRole: (target: string, role: string): string =>
        // The target starts with an Arabic word but carries a name: isolated whole, it stays one
        // run before the role.
        ar ? `${isolateName(target)} بدور ${role}` : `${target} as ${role}`,
      suggestionAction: (action: "accept" | "dismiss", branch: string, where: string): string =>
        ar
          ? `${action === "accept" ? "اقبل" : "ارفض"}: ${isolateName(branch)} ${where}`
          : `${action === "accept" ? "Accept" : "Dismiss"}: ${branch} ${where}`,
      suggestionGone: (reloaded: boolean): string =>
        ar
          ? reloaded
            ? "اختفى هذا الاقتراح؛ أُعيد تحميل القائمة."
            : "اختفى هذا الاقتراح."
          : reloaded
            ? "This suggestion is gone; the list was reloaded."
            : "This suggestion is gone.",
      suggestionClosed: (action: "accept" | "dismiss"): string =>
        ar
          ? `${action === "accept" ? "تعذّر القبول" : "تعذّر الرفض"}: المتتبّع مغلق.`
          : `${action === "accept" ? "Couldn't accept" : "Couldn't dismiss"}: the tracker is closed.`,
      suggestionFailed: (
        action: "accept" | "dismiss",
        message: string,
        reloaded: boolean,
      ): string =>
        ar
          ? `${action === "accept" ? "تعذّر القبول" : "تعذّر الرفض"}: ${message}${reloaded ? " أُعيد تحميل القائمة." : ""}`
          : `${action === "accept" ? "Couldn't accept" : "Couldn't dismiss"}: ${message}${reloaded ? " The list was reloaded." : ""}`,
    };
  },
  // Feature words shared by several Tracker screens (renderer/tracker/lib/feature/*; PR Tracker
  // port P3). English is PR Tracker's own (PT lib/feature/evidence-display.ts, member-display.ts).
  trackerFeatureUi: (language: "ar" | "en") => {
    const ar = language === "ar";
    const evidence: Record<Tracker.EvidenceKind, [string, string]> = {
      "cherry-pick-trailer": ["Cherry-pick trailer", "تذييل cherry-pick"],
      "tracker-copy": ["Copy made by the tracker", "نسخة صنعها المتتبّع"],
      "pr-base": ["PR based on a member", "طلب دمج مبني على عضو"],
      "patch-id-overlap": ["Same changes (patch-id overlap)", "التغييرات نفسها (تطابق patch-id)"],
      "env-suffix-name": ["Environment suffix in the name", "لاحقة بيئة في الاسم"],
      "same-pr-title": ["Same PR title", "عنوان طلب الدمج نفسه"],
      "pr-mention": ["PR mentions a member", "طلب دمج يذكر عضوًا"],
      "forked-from-feature-branch": ["Forked from a member", "متفرّع من عضو"],
      "same-author-files": ["Same author and files", "المؤلف والملفات أنفسهم"],
      "cross-repo-pr-link": ["PR linked from another repo", "طلب دمج مرتبط من مستودع آخر"],
      "cross-repo-branch-name": [
        "Same branch name in another repo",
        "اسم الفرع نفسه في مستودع آخر",
      ],
      "cross-repo-pr-title": [
        "Same PR title in another repo",
        "عنوان طلب الدمج نفسه في مستودع آخر",
      ],
      "cross-repo-author-time": [
        "Same author and time in another repo",
        "المؤلف والوقت أنفسهم في مستودع آخر",
      ],
      manual: ["Linked by hand", "رُبط يدويًا"],
    };
    const confidences: Record<Tracker.EvidenceConfidence, [string, string]> = {
      strong: ["Strong", "قوي"],
      medium: ["Medium", "متوسط"],
      weak: ["Weak", "ضعيف"],
    };
    type MemberPrFlag =
      | "draft"
      | "conflict"
      | "checks-failing"
      | "checks-pending"
      | "changes-requested"
      | "review-pending";
    type CorrectionAction = "edit" | "hold" | "release" | "unlink" | "link" | "archive";
    const sources: Record<Tracker.EvidenceSource, [string, string]> = {
      auto: ["Auto", "تلقائي"],
      manual: ["Manual", "يدوي"],
    };
    const prStates: Record<Tracker.PullRequestState, [string, string]> = {
      open: ["Open", "مفتوح"],
      closed: ["Closed", "مغلق"],
      merged: ["Merged", "مدموج"],
    };
    const memberFlags: Record<MemberPrFlag, [string, string]> = {
      draft: ["draft", "مسودة"],
      conflict: ["conflict", "تعارض"],
      "checks-failing": ["checks failing", "الفحوص فاشلة"],
      "checks-pending": ["checks pending", "الفحوص قيد التشغيل"],
      "changes-requested": ["changes requested", "طُلبت تغييرات"],
      "review-pending": ["review pending", "المراجعة معلّقة"],
    };
    const failed: Record<CorrectionAction, [string, string]> = {
      edit: ["Couldn't save the changes", "تعذّر حفظ التغييرات"],
      hold: ["Couldn't set the hold", "تعذّر وضع الإيقاف"],
      release: ["Couldn't release the hold", "تعذّر رفع الإيقاف"],
      unlink: ["Couldn't unlink", "تعذّر فك الربط"],
      link: ["Couldn't link", "تعذّر الربط"],
      archive: ["Couldn't archive", "تعذّرت الأرشفة"],
    };
    const editFields: Record<"title" | "kind" | "targets" | "notes", [string, string]> = {
      title: ["title", "العنوان"],
      kind: ["kind", "النوع"],
      targets: ["target environments", "البيئات المستهدفة"],
      notes: ["notes", "الملاحظات"],
    };
    const linkRoles: Record<Tracker.MemberRole, [string, string]> = {
      main: ["Main", "رئيسي"],
      "env-copy": ["Env copy", "نسخة بيئة"],
      stack: ["Stack", "مكدّس"],
    };
    const onMain: Record<Tracker.StackPresence, [string, string]> = {
      present: ["On main", "على الرئيسي"],
      "not-present": ["Not on main", "ليس على الرئيسي"],
      unknown: ["Unknown whether on main", "غير معروف إن كان على الرئيسي"],
    };
    const collapses: Record<Tracker.StackCollapse, [string, string]> = {
      complete: ["Complete: every node is on main", "مكتمل: كل عقدة على الرئيسي"],
      incomplete: [
        "Incomplete: some nodes aren’t on main yet",
        "غير مكتمل: بعض العقد ليست على الرئيسي بعد",
      ],
      unknown: ["Unknown: some nodes can’t be told", "غير معروف: تعذّر تحديد بعض العقد"],
    };
    const unknownReasons: Record<Tracker.CommitPresenceUnknownReason, [string, string]> = {
      "unmatched-merge-resolution": ["merge resolution with no match", "حلّ دمج بلا تطابق"],
      "empty-commit": ["empty commit", "إيداع فارغ"],
    };
    const readReasons: Record<NonNullable<Tracker.TrackerError["reason"]>, [string, string]> = {
      "no-boundary": [
        "No change set yet: no fork point was found, so its own commits can't be told from the rest of its history.",
        "لا مجموعة تغييرات بعد: لم يُعثر على نقطة تفرّع، فلا يمكن تمييز إيداعاته عن بقية تاريخه.",
      ],
      "head-missing": [
        "No change set yet: the mirror doesn't have its head commit; refresh and try again.",
        "لا مجموعة تغييرات بعد: لا تحوي المرآة إيداع رأسه؛ حدّث وحاول مجددًا.",
      ],
      "boundary-off-line": [
        "No change set yet: its recorded fork point is no longer in its history or in the mirror; refresh and try again.",
        "لا مجموعة تغييرات بعد: لم تعد نقطة تفرّعه المسجّلة في تاريخه أو في المرآة؛ حدّث وحاول مجددًا.",
      ],
      "resolution-failed": [
        "No change set yet: a merge's conflict resolution couldn't be read from the mirror.",
        "لا مجموعة تغييرات بعد: تعذّرت قراءة حلّ تعارض دمج من المرآة.",
      ],
      "not-in-mirror": [
        "An environment branch isn't in the mirror; check the repo's environment mapping.",
        "فرع بيئة غير موجود في المرآة؛ راجع ربط بيئات المستودع.",
      ],
      "not-a-commit": [
        "An environment branch doesn't point to a readable commit; refresh and try again.",
        "فرع بيئة لا يشير إلى إيداع مقروء؛ حدّث وحاول مجددًا.",
      ],
    };
    return {
      evidenceKind: (kind: Tracker.EvidenceKind): string => evidence[kind][ar ? 1 : 0],
      confidence: (confidence: Tracker.EvidenceConfidence): string =>
        confidences[confidence][ar ? 1 : 0],
      roleMain: ar ? "رئيسي" : "Main",
      roleCopy: (environment: string | null, source: string | null): string =>
        ar
          ? `نسخة لـ ${environment === null ? "بيئة غير معروفة" : isolateName(environment)} من ${source === null ? "فرع غير معروف" : isolateName(source)}`
          : `Copy for ${environment ?? "an unknown environment"} of ${source ?? "an unknown branch"}`,
      roleStack: (parent: string | null): string =>
        ar
          ? `مكدّس على ${parent === null ? "أصل غير معروف" : isolateName(parent)}`
          : `Stack on ${parent ?? "an unknown parent"}`,
      // The feature screen's pure helpers (P3 T3): PT lib/feature/{member-display,
      // evidence-display,feature-display,correction-display,feature-edit,member-link,
      // stack-display,status-detail-display}.ts.
      sourceLabel: (source: Tracker.EvidenceSource): string => sources[source][ar ? 1 : 0],
      pullRequestState: (state: Tracker.PullRequestState): string => prStates[state][ar ? 1 : 0],
      memberPrFlag: (flag: MemberPrFlag): string => memberFlags[flag][ar ? 1 : 0],
      suggestionIntoThis: ar ? "إلى هذه الميزة" : "into this feature",
      suggestionInto: (featureId: string): string =>
        ar ? `إلى ${isolateName(featureId)}` : `into ${featureId}`,
      suggestionWithBranch: (branch: string): string =>
        ar
          ? `مع ${isolateName(branch)}، وهو ليس في أي ميزة بعد`
          : `with ${branch}, which is in no feature yet`,
      targetsAll: ar ? "كل البيئات" : "All environments",
      targetsNone: ar ? "لا شيء" : "None",
      targetList: (names: readonly string[]): string =>
        ar ? names.map(isolateName).join("، ") : names.join(", "),
      referenceMerged: (reference: string, featureId: string): string =>
        ar
          ? `دُمجت ${isolateName(reference)} في ${isolateName(featureId)}.`
          : `${reference} was merged into ${featureId}.`,
      referenceOpened: (reference: string): string =>
        ar ? `فُتحت من ${isolateName(reference)}.` : `Opened from ${reference}.`,
      correctionFailed: (action: CorrectionAction, message: string, reloaded: boolean): string =>
        ar
          ? `${failed[action][1]}: ${message}${reloaded ? " أُعيد تحميل الصفحة." : ""}`
          : `${failed[action][0]}: ${message}${reloaded ? " The page was reloaded." : ""}`,
      correctionGone: (action: CorrectionAction, reloaded: boolean): string =>
        ar
          ? `${failed[action][1]}: لم تعد هذه الميزة موجودة.${reloaded ? " أُعيد تحميل الصفحة." : ""}`
          : `${failed[action][0]}: this feature is gone.${reloaded ? " The page was reloaded." : ""}`,
      correctionClosed: (action: CorrectionAction): string =>
        ar ? `${failed[action][1]}: المتتبّع مغلق.` : `${failed[action][0]}: the tracker is closed.`,
      unlinked: (branch: string, featureId: string): string =>
        ar
          ? `فُكّ ربط ${isolateName(branch)} من ${isolateName(featureId)}. لن يربطه التجميع هنا مجددًا.`
          : `Unlinked ${branch} from ${featureId}. Grouping won't link it here again.`,
      unlinkedGone: (branch: string, featureId: string): string =>
        ar
          ? `لم يعد ${isolateName(branch)} في ${isolateName(featureId)}؛ وما زال فك الربط محفوظًا، فلن يربطه التجميع هنا مجددًا.`
          : `${branch} wasn't in ${featureId} any more; the unlink is still remembered, so grouping won't link it here again.`,
      released: (environment: string): string =>
        ar ? `رُفع الإيقاف عن ${isolateName(environment)}.` : `Released the hold on ${environment}.`,
      noHoldLeft: (environment: string): string =>
        ar
          ? `لم يعد هناك إيقاف على ${isolateName(environment)}.`
          : `There was no hold on ${environment} any more.`,
      enterTitle: ar ? "أدخل عنوانًا." : "Enter a title.",
      editField: (field: "title" | "kind" | "targets" | "notes"): string =>
        editFields[field][ar ? 1 : 0],
      linkRole: (role: Tracker.MemberRole): string => linkRoles[role][ar ? 1 : 0],
      pickBranchFirst: ar ? "اختر فرعًا أولًا." : "Pick a branch first.",
      noOtherLiveBranch: ar
        ? "ليس لهذه الميزة فرع حيّ آخر في ذلك المستودع يُبنى عليه."
        : "This feature has no other live branch in that repo to build on.",
      pickBranch: ar ? "اختر فرعًا." : "Pick a branch.",
      pickParent: ar ? "اختر الفرع الذي يُبنى عليه." : "Pick the branch it builds on.",
      onMain: (presence: Tracker.StackPresence): string => onMain[presence][ar ? 1 : 0],
      collapse: (collapse: Tracker.StackCollapse): string => collapses[collapse][ar ? 1 : 0],
      depth: (depth: number | null): string =>
        depth === null
          ? ar
            ? "منفصلة"
            : "Detached"
          : ar
            ? `العمق ${arabicDigits(depth)}`
            : `Depth ${depth}`,
      notMerged: ar ? "لم يُدمج" : "Not merged",
      mergedByPr: (number: number): string =>
        ar ? `دُمج بطلب الدمج #${arabicDigits(number)}` : `Merged by PR #${number}`,
      mergedByPresence: ar ? "مدموج: إيداعاته على أصله" : "Merged: its commits are on its parent",
      rebaseSquashed: (number: number): string =>
        ar
          ? `يحتاج إلى إعادة تأسيس: دُمج طلب الدمج #${arabicDigits(number)} للأصل بالضغط أو بإعادة التأسيس`
          : `Needs a rebase: the parent's PR #${number} was squashed or rebased`,
      rebaseMoved: (commits: string): string =>
        ar
          ? `يحتاج إلى إعادة تأسيس: أُعيدت كتابة الأصل (${commits} بـ SHA آخر)`
          : `Needs a rebase: the parent was rewritten (${commits} under another SHA)`,
      problemCycle: (branches: readonly string[]): string => {
        const loop = [...branches, ...branches.slice(0, 1)];
        return ar
          ? `حلقة أصول: ${loop.map(isolateName).join(" ← ")}`
          : `Parent cycle: ${loop.join(" → ")}`;
      },
      problemNoParent: (branch: string): string =>
        ar ? `لا أصل مسجّل لـ ${isolateName(branch)}` : `${branch} has no parent recorded`,
      problemNotMember: (branch: string, parent: string): string =>
        ar
          ? `${isolateName(branch)} مبني على ${isolateName(parent)}، وهو ليس عضوًا`
          : `${branch} builds on ${parent}, which is not a member`,
      /** `environment` only when its branch is called something else, avoiding "dev (dev)". */
      stackWarning: (
        headRef: string,
        number: number,
        state: "open" | "merged",
        environmentBranch: string,
        environment: string | null,
      ): string => {
        if (ar) {
          const target =
            environment === null
              ? isolateName(environmentBranch)
              : `${isolateName(environmentBranch)} (${isolateName(environment)})`;
          return `لـ ${isolateName(headRef)} طلب الدمج #${arabicDigits(number)} ${state === "open" ? "مفتوحًا" : "مدموجًا"} إلى ${target} والمكدّس غير مكتمل`;
        }
        const target =
          environment === null ? environmentBranch : `${environmentBranch} (${environment})`;
        return `${headRef} has PR #${number} ${state} into ${target} while the stack isn't complete`;
      },
      matchSha: ar ? "الـ SHA نفسه" : "same SHA",
      matchPatchId: ar ? "تطابق patch-id" : "patch-id",
      matchMergedPr: ar ? "طلب دمج مدموج" : "a merged PR",
      matchPr: (number: number): string =>
        ar ? `طلب الدمج #${arabicDigits(number)}` : `PR #${number}`,
      matchCombined: ar ? "فرق مُجمّع" : "combined diff",
      matchAs: (sha: string): string => (ar ? `، بصفة ${isolateName(sha)}` : `, as ${sha}`),
      matchPaired: (sha: string): string =>
        ar ? `، مقترنًا عبر ${isolateName(sha)}` : `, paired through ${sha}`,
      changesRequested: ar ? "طُلبت تغييرات" : "changes requested",
      unknownCommitReason: (reason: Tracker.CommitPresenceUnknownReason): string =>
        unknownReasons[reason][ar ? 1 : 0],
      driftNoSource: (branch: string): string =>
        ar
          ? `ليس لـ ${isolateName(branch)} فرع مصدر، وليس لمستودعه عضو رئيسي`
          : `${branch} has no source branch and its repo has no main member`,
      driftSeveralSources: (branch: string): string =>
        ar
          ? `ليس لـ ${isolateName(branch)} فرع مصدر، ولمستودعه عدة أعضاء رئيسيين`
          : `${branch} has no source branch and its repo has several main members`,
      /**
       * A status read that failed on a branch read (TrackerError.reason), as PT's CLI says it,
       * then core's message, which names the branch.
       */
      statusReadReason: (
        reason: NonNullable<Tracker.TrackerError["reason"]>,
        detail: string,
      ): string =>
        ar
          ? `${readReasons[reason][1]} (${isolateName(detail)})`
          : `${readReasons[reason][0]} (${detail})`,
      // The plans the feature page starts (PT lib/feature/send-display.ts, stack-display.ts; P4
      // T6): core's own message, which names what it refused, goes in as it is.
      sendClosed: (environment: string): string =>
        ar
          ? `تعذّر تخطيط الإرسال إلى ${isolateName(environment)}: المتتبّع مغلق.`
          : `Couldn't plan the send to ${environment}: the tracker is closed.`,
      sendGone: (environment: string): string =>
        ar
          ? `تعذّر تخطيط الإرسال إلى ${isolateName(environment)}: لم تعد هذه الميزة موجودة.`
          : `Couldn't plan the send to ${environment}: this feature is gone.`,
      sendFailed: (message: string): string =>
        ar ? `تعذّر تخطيط الإرسال: ${message}` : `Couldn't plan the send: ${message}`,
      /** `message` undefined: the tracker is closed. */
      syncFailed: (message: string | undefined): string =>
        message === undefined
          ? ar
            ? "تعذّر تخطيط المزامنة: المتتبّع مغلق."
            : "Couldn't plan the sync: the tracker is closed."
          : ar
            ? `تعذّر تخطيط المزامنة: ${message}`
            : `Couldn't plan the sync: ${message}`,
      /** `message` undefined: the tracker is closed. */
      stackPlanFailed: (action: "merge" | "rebase", message: string | undefined): string => {
        const what =
          action === "merge" ? (ar ? "الدمج" : "the merge") : ar ? "إعادة التأسيس" : "the rebase";
        const why = message ?? (ar ? "المتتبّع مغلق." : "the tracker is closed.");
        return ar ? `تعذّر تخطيط ${what}: ${why}` : `Couldn't plan ${what}: ${why}`;
      },
    };
  },
  // The feature page (renderer/tracker/feature*.ts; PR Tracker port P3 T3). English is PR
  // Tracker's own (PT views/feature/feature-view.vue, components/feature/**,
  // composables/feature/*); names in Arabic sentences are isolated (FSI … PDI).
  trackerFeatureScreenUi: (language: "ar" | "en") => {
    const ar = language === "ar";
    // core's NotFoundEntity tokens (tracker/errors.ts), in words.
    const notFoundEntities: Partial<Record<string, [string, string]>> = {
      "account profile": ["account profile", "ملف حساب"],
      workspace: ["workspace", "مساحة عمل"],
      repository: ["repository", "مستودع"],
      environment: ["environment", "بيئة"],
      mirror: ["mirror", "نسخة مرآة"],
      "tracked branch": ["tracked branch", "فرع متتبَّع"],
      feature: ["feature", "ميزة"],
      suggestion: ["suggestion", "اقتراح"],
      "action plan": ["action plan", "خطة إجراءات"],
      action: ["action", "إجراء"],
      "action kind": ["action kind", "نوع إجراء"],
    };
    return {
      breadcrumb: ar ? "مسار التنقل" : "Breadcrumb",
      back: ar ? "العودة إلى المصفوفة" : "Back to the matrix",
      loading: (reference: string): string =>
        ar ? `جارٍ تحميل ${isolateName(reference)}` : `Loading ${reference}`,
      noFeatureMatches: (reference: string): string =>
        ar ? `لا ميزة تطابق ${isolateName(reference)}` : `No feature matches ${reference}`,
      /** `entity` is core's NotFoundError token; one core adds later shows as it is. */
      noEntityMatches: (entity: string): string => {
        const word = notFoundEntities[entity]?.[ar ? 1 : 0];
        if (ar) return `لا يطابق هذا المرجع أيُّ ${word ?? isolateName(entity)}`;
        return `No ${word ?? entity} matches this ref`;
      },
      workspace: ar ? "المتتبّع" : "Tracker",
      notOpenWorkspace: ar
        ? "(ليس المفتوح؛ يفتحه المبدّل في الشريط العلوي)"
        : "(not the one open; the switcher in the top bar opens it)",
      environments: ar ? "البيئات" : "Environments",
      otherCopies: ar ? "نسخ أخرى" : "Other copies",
      stacks: ar ? "المكدّسات" : "Stacks",
      noStacks: ar ? "لا مكدّسات: لا عضو مبني على آخر." : "No stacks: no member builds on another.",
      statusArchived: ar
        ? "لا تُحسب الحالة للميزات المؤرشفة."
        : "Status isn't computed for archived features.",
      statusFailed: (message: string): string =>
        ar ? `تعذّرت قراءة الحالة: ${message}` : `Status couldn't be read: ${message}`,
      sectionCount: (count: number): string => (ar ? `(${arabicDigits(count)})` : `(${count})`),
      cancel: ar ? "إلغاء" : "Cancel",
      // Header (PT feature-header.vue).
      edit: ar ? "تعديل" : "Edit",
      archive: ar ? "أرشفة" : "Archive",
      archiving: ar ? "جارٍ الأرشفة…" : "Archiving…",
      kind: ar ? "النوع" : "Kind",
      guessed: ar ? "(مُخمَّن من الفرع الأساسي)" : "(guessed from the base branch)",
      state: ar ? "الحالة" : "State",
      doneSince: ar ? "منجزة منذ" : "Done since",
      targets: ar ? "الأهداف" : "Targets",
      forkedFrom: ar ? "متفرّعة من" : "Forked from",
      unknownOrigin: ar ? "غير معروف" : "Unknown",
      holds: ar ? "الإيقافات" : "Holds",
      notes: ar ? "الملاحظات" : "Notes",
      noNotes: ar ? "لا ملاحظات" : "No notes",
      archiveTitle: (featureId: string): string =>
        ar ? `أرشفة ${isolateName(featureId)}؟` : `Archive ${featureId}?`,
      archiveBody: (featureId: string): string =>
        ar
          ? `تغادر ${isolateName(featureId)} المصفوفة وقائمة ما يحتاج إلى انتباه ومقارنة البيئات، ولا تعود حالتها تُحسب. لا إلغاء للأرشفة بعد.`
          : `${featureId} leaves the matrix, the needs-attention list and the environment compare, and its status isn't computed any more. There's no unarchive yet.`,
      archiveLocal: ar
        ? "هذا محلي في المتتبّع: لا شيء يتغيّر على GitHub."
        : "This is local to the tracker: nothing changes on GitHub.",
      saved: ar ? "حُفظت التغييرات." : "Saved the changes.",
      archived: (featureId: string): string =>
        ar
          ? `أُرشفت ${isolateName(featureId)}. لم تعد حالتها تُحسب.`
          : `Archived ${featureId}. Its status isn't computed any more.`,
      // Edit form (PT edit-feature-form.vue).
      editForm: ar ? "تعديل الميزة" : "Edit the feature",
      title: ar ? "العنوان" : "Title",
      kindGuessedHint: ar
        ? "مُخمَّن من الفرع الأساسي. اختر نوعًا، ولو هذا نفسه، لتثبيته."
        : "Guessed from the base branch. Pick a kind, even this one, to keep it.",
      targetEnvironments: ar ? "البيئات المستهدفة" : "Target environments",
      onlyThese: ar ? "هذه فقط" : "Only these",
      noTargets: ar
        ? "لا تستهدف أي بيئة: تُظهر الحالة «غير مستهدفة» في كل البيئات."
        : "Targets no environment: status shows not targeted in every environment.",
      editNote: ar
        ? "العنوان أو النوع المحفوظ هنا لك: لا يغيّره التجميع أبدًا بعد ذلك."
        : "A title or kind saved here is yours: grouping never changes it again.",
      changedMeanwhile: (fields: readonly string[]): string =>
        ar
          ? `تغيّر منذ فتحت هذا: ${fields.join("، ")}. الحفظ يستبدله.`
          : `Changed since you opened this: ${fields.join(", ")}. Saving replaces it.`,
      save: ar ? "حفظ" : "Save",
      saving: ar ? "جارٍ الحفظ…" : "Saving…",
      nothingChanged: ar ? "لم يتغيّر شيء." : "Nothing changed.",
      // Holds (PT hold-controls.vue).
      notHeld: ar ? "غير موقوفة" : "Not held",
      since: ar ? "منذ" : "since",
      release: ar ? "رفع" : "Release",
      releasing: ar ? "جارٍ الرفع…" : "Releasing…",
      releaseLabel: (environment: string): string =>
        ar ? `ارفع الإيقاف عن ${isolateName(environment)}` : `Release the hold on ${environment}`,
      hold: ar ? "إيقاف" : "Hold",
      holding: ar ? "جارٍ الإيقاف…" : "Holding…",
      holdLabel: (environment: string): string =>
        ar ? `أوقف ${isolateName(environment)}` : `Hold ${environment}`,
      holdNote: ar ? "لماذا ليس بعد؟ (اختياري)" : "Why not yet? (optional)",
      holdsFooter: ar
        ? "الإيقاف يجعل الفجوة مقصودة، فتُقرأ «موقوفة» بدل «مفقودة». محلي فقط."
        : "A hold marks a gap as intended, so it reads held instead of missing. Local only.",
      heldEnvironment: (environment: string): string =>
        ar ? `أُوقفت ${isolateName(environment)}.` : `Held ${environment}.`,
      // Members (PT feature-members.vue, member-pull-request.vue, member-evidence.vue).
      members: ar ? "الأعضاء" : "Members",
      linkBranch: ar ? "اربط فرعًا" : "Link a branch",
      membersEmpty: ar
        ? "لا أعضاء: اربط فرعًا، أو أرشف هذه الميزة."
        : "No members: link a branch, or archive this feature.",
      membersEmptyArchived: ar ? "لا أعضاء." : "No members.",
      noBranchHere: ar ? "لا فرع هنا بعد" : "No branch here yet",
      deleted: ar ? "محذوف" : "Deleted",
      unlink: ar ? "فك الربط" : "Unlink",
      unlinking: ar ? "جارٍ فك الربط…" : "Unlinking…",
      unlinkLabel: (branch: string): string =>
        ar ? `فك ربط ${isolateName(branch)}` : `Unlink ${branch}`,
      pullRequests: ar ? "طلبات الدمج" : "Pull requests",
      noPullRequests: ar ? "لا طلبات دمج" : "No PRs",
      into: ar ? "إلى" : "into",
      head: ar ? "الرأس" : "head",
      whyHere: ar ? "لماذا هو هنا؟" : "Why is this here?",
      unlinkTitle: (branch: string): string =>
        ar ? `فك ربط ${isolateName(branch)}؟` : `Unlink ${branch}?`,
      unlinkBody: (branch: string, repository: string, featureId: string): string =>
        ar
          ? `يغادر ${isolateName(branch)} في ${isolateName(repository)} الميزة ${isolateName(featureId)}. يتذكّر المتتبّع ذلك ولن يربط هذا الفرع بهذه الميزة تلقائيًا مجددًا؛ وربطه هنا يدويًا يلغي ذلك.`
          : `${branch} in ${repository} leaves ${featureId}. The tracker remembers this and won't link this branch to this feature automatically again; linking it here by hand undoes that.`,
      unlinkUnassigned: ar
        ? "ثم يبقى في «غير المُسندة» حتى تضعه، ما لم يكن لميزة أخرى دليل قوي عليه."
        : "It then stays on Unassigned until you place it, unless another feature has strong evidence for it.",
      unlinkGitHub: ar
        ? "لا شيء يتغيّر على GitHub: يبقى الفرع وطلبات دمجه كما هي."
        : "Nothing changes on GitHub: the branch and its PRs stay as they are.",
      linked: (branch: string, featureId: string): string =>
        ar
          ? `رُبط ${isolateName(branch)} بـ ${isolateName(featureId)}.`
          : `Linked ${branch} to ${featureId}.`,
      repositoryNotLoaded: (branch: string): string =>
        ar
          ? `لـ ${isolateName(branch)}، مستودعه غير محمّل؛ حدّث وحاول مجددًا.`
          : `For ${branch}, its repository isn't loaded; refresh and try again.`,
      // Link a branch (PT link-branch-form.vue).
      linkForm: ar ? "اربط فرعًا بهذه الميزة" : "Link a branch to this feature",
      findBranch: ar
        ? "ابحث عن فرع غير مُسند بالاسم أو المستودع"
        : "Find an unassigned branch by name or repo",
      unassignedFailed: ar
        ? "تعذّر تحميل الفروع غير المُسندة"
        : "Could not load the unassigned branches",
      loadingUnassigned: ar ? "جارٍ تحميل الفروع غير المُسندة" : "Loading the unassigned branches",
      everyBranchPlaced: ar ? "كل فرع متتبَّع في ميزة." : "Every tracked branch is in a feature.",
      noBranchMatches: ar ? "لا فرع يطابق." : "No branch matches.",
      unassignedBranches: ar ? "الفروع غير المُسندة" : "Unassigned branches",
      onlyUnassigned: ar
        ? "لا تُسرد إلا الفروع التي ليست في أي ميزة؛ ونقل فرع من ميزة أخرى لا يتم هنا."
        : "Only branches in no feature are listed; moving a branch from another feature isn't done here.",
      role: ar ? "الدور" : "Role",
      unavailable: (reason: string): string =>
        ar ? `(غير متاح: ${reason})` : `(unavailable: ${reason})`,
      stackHint: ar
        ? "المكدّس يُبنى على فرع حيّ لهذه الميزة في المستودع نفسه، ولا يوجد واحد بعد."
        : "A stack builds on a live branch of this feature in the same repo, and there's none yet.",
      buildsOn: ar ? "يُبنى على" : "Builds on",
      pickABranch: ar ? "اختر فرعًا" : "Pick a branch",
      buildsOnHelp: ar
        ? "تُسرد فروع هذه الميزة الحيّة في المستودع نفسه؛ اربط الأصل أولًا إن لم يكن هنا."
        : "Lists this feature's live branches in the same repo; link the parent first if it isn't here.",
      madeFor: ar ? "صُنعت لـ (اختياري)" : "Made for (optional)",
      copies: ar ? "تنسخ (اختياري)" : "Copies (optional)",
      notSet: ar ? "غير محدّد" : "Not set",
      link: ar ? "ربط" : "Link",
      linking: ar ? "جارٍ الربط…" : "Linking…",
      // Open suggestions (PT feature-suggestions.vue, use-suggestion-actions.ts).
      suggestions: ar ? "الاقتراحات المفتوحة" : "Open suggestions",
      suggestionsHelp: ar
        ? "روابط لم يكن التجميع واثقًا بما يكفي لإنشائها. القبول يربط الفرع يدويًا؛ والرفض يُتذكّر، فلا يعود الاقتراح نفسه."
        : "Links grouping wasn't sure enough to make. Accepting links the branch by hand; dismissing is remembered, so the same suggestion doesn't come back.",
      none: ar ? "لا شيء" : "None",
      asRole: (role: string): string => (ar ? `بدور ${role}` : `as ${role}`),
      accept: ar ? "قبول" : "Accept",
      dismiss: ar ? "رفض" : "Dismiss",
      accepted: ar ? "قُبل الاقتراح." : "Suggestion accepted.",
      dismissed: ar ? "رُفض الاقتراح." : "Suggestion dismissed.",
      // Environment panels (PT environment-panel.vue, repository-part.vue, copy-drift-detail.vue).
      checked: ar ? "فُحص:" : "Checked:",
      openPullRequests: ar ? "طلبات الدمج المفتوحة" : "Open pull requests",
      from: ar ? "من" : "from",
      present: ar ? "موجودة" : "Present",
      missing: ar ? "مفقودة" : "Missing",
      cantBeTold: ar ? "تعذّر تحديدها" : "Can't be told",
      carried: ar
        ? "محمولة: دمج مباشر سيجلبها أيضًا"
        : "Carried: a direct merge would also bring these",
      copy: ar ? "النسخة" : "Copy",
      of: ar ? "من" : "of",
      unknownSource: ar ? "مصدر غير معروف" : "an unknown source",
      behindSource: ar ? "— متأخرة عن مصدرها" : "— behind its source",
      behind: ar
        ? "متأخرة: إيداعات المصدر غير الموجودة في النسخة"
        : "Behind: source commits not on the copy",
      onlyOnCopy: ar
        ? "في النسخة فقط (قد تحتاج إلى العودة)"
        : "Only on the copy (may need to go back)",
      cantCompare: ar ? "تتعذّر مقارنتها" : "Can't be compared",
      // Stack panel (PT stack-panel.vue).
      rootedAt: ar ? "جذرها" : "Rooted at",
      on: ar ? "على" : "on",
      noParent: ar ? "بلا أصل" : "no parent",
      conflict: ar ? "تعارض" : "Conflict",
      abandoned: ar ? "متروكة" : "Abandoned",
      mergeable: ar ? "قابلة للدمج" : "Mergeable",
      githubSays: (state: string): string =>
        ar ? `يقول GitHub: ${isolateName(state)}` : `GitHub says ${state}`,
      noOpenPullRequest: ar ? "لا طلب دمج مفتوح" : "No open PR",
      stackTree: ar ? "شجرة المكدّس" : "Stack tree",
      ownCommits: ar ? "إيداعاتها الخاصة" : "Own commits",
      parentAhead: ar ? "إيداعات الأصل التي تنقصها" : "Parent commits it lacks",
      mergeOrder: ar ? "ترتيب الدمج" : "Merge order",
      mergeOrderNote: ar
        ? "يُدمج من الأوراق أولًا: يُدمج أعمق فرع في أصله أولًا، ويذهب الفرع الرئيسي للمكدّس إلى البيئات أخيرًا."
        : "Merged leaf-first: the deepest branch merges into its parent first, and the stack's main goes to the environments last.",
      nothingToMerge: ar ? "لا شيء متبقٍّ للدمج" : "Nothing left to merge",
      nextMergeable: ar ? "التالية القابلة للدمج:" : "Next mergeable:",
      noneRightNow: ar ? "لا شيء الآن" : "none right now",
      warnings: ar ? "تحذيرات" : "Warnings",
      problems: ar ? "مشكلات" : "Problems",
      // The plans the page starts (PT environment-panel.vue, repository-part.vue,
      // stack-panel.vue; P4 T6). Planning runs nothing: the plan dialog's Confirm does.
      sendTo: (environment: string): string =>
        ar ? `أرسل إلى ${isolateName(environment)}` : `Send to ${environment}`,
      planning: ar ? "جارٍ التخطيط…" : "Planning…",
      syncCopy: ar ? "زامن النسخة" : "Sync copy",
      syncLabel: (repo: string): string =>
        ar ? `زامن نسخة ${isolateName(repo)}` : `Sync copy of ${repo}`,
      syncPlanningLabel: (repo: string): string =>
        ar ? `جارٍ التخطيط… لمزامنة ${isolateName(repo)}` : `Planning… the sync of ${repo}`,
      syncBlocked: ar
        ? "تعارض على هذه النسخة محفوظ: تابعه أو ألغِه قبل المزامنة."
        : "A conflict on this copy is kept: continue or abort it before syncing.",
      mergeNext: ar ? "ادمج التالي" : "Merge next",
      mergeNextLabel: (repo: string): string =>
        ar ? `ادمج التالي في ${isolateName(repo)}` : `Merge next in ${repo}`,
      mergePlanningLabel: (repo: string): string =>
        ar
          ? `جارٍ التخطيط… للدمج التالي في ${isolateName(repo)}`
          : `Planning… the next merge in ${repo}`,
      rebase: ar ? "أعد التأسيس" : "Rebase",
      rebaseLabel: (branch: string): string =>
        ar ? `أعد تأسيس ${isolateName(branch)}` : `Rebase ${branch}`,
      rebasePlanningLabel: (branch: string): string =>
        ar
          ? `جارٍ التخطيط… لإعادة تأسيس ${isolateName(branch)}`
          : `Planning… the rebase of ${branch}`,
    };
  },
  // Shared blocks of the Tracker screens (renderer/tracker/feedback.ts, table.ts; PT §4.3).
  trackerScreenUi: (language: "ar" | "en") => {
    const ar = language === "ar";
    const titles: Record<Tracker.TrackerErrorKind, [string, string]> = {
      "not-found": ["Not found", "غير موجود"],
      conflict: ["Conflict", "تعارض"],
      validation: ["Invalid request", "طلب غير صالح"],
      "service-closed": ["The tracker is closed", "المتتبّع مغلق"],
      other: ["Something went wrong", "حدث خطأ ما"],
    };
    return {
      errorTitle: (kind: Tracker.TrackerErrorKind): string => titles[kind][ar ? 1 : 0],
      tryAgain: ar ? "حاول مجددًا" : "Try again",
    };
  },
  // The Matrix screen (renderer/tracker/matrix.ts; PR Tracker port P3 T2). English is PR
  // Tracker's own (PT views/matrix/matrix-view.vue, components/matrix/**), Settings paths are
  // Jarvis's.
  trackerMatrixUi: (language: "ar" | "en") => {
    const ar = language === "ar";
    return {
      title: ar ? "مصفوفة الميزات × البيئات" : "Feature × environment matrix",
      settingsFailed: ar ? "تعذّر تحميل الإعدادات" : "Couldn't load the settings",
      filterLabel: ar ? "تصفية المصفوفة" : "Filter the matrix",
      search: ar ? "بحث" : "Search",
      searchPlaceholder: ar ? "المعرّف أو العنوان أو الفرع" : "Id, title or branch",
      repos: ar ? "المستودعات" : "Repos",
      noRepositories: ar ? "لا شيء" : "None",
      kind: ar ? "النوع" : "Kind",
      anyKind: ar ? "أي نوع" : "Any kind",
      state: ar ? "الحالة" : "State",
      anyState: ar ? "النشطة والمنجزة" : "Active and done",
      environmentStatus: ar ? "حالة البيئة" : "Environment status",
      anyStatus: ar ? "أي حالة" : "Any status",
      attentionOnly: ar ? "ما يحتاج إلى انتباه فقط" : "Needs attention only",
      attentionUnavailable: ar ? "قائمة الانتباه غير محمّلة" : "The attention list isn't loaded",
      clearFilters: ar ? "مسح عوامل التصفية" : "Clear filters",
      updating: ar ? "جارٍ التحديث…" : "Updating…",
      refreshingAsOf: (asOf: string): string =>
        ar
          ? `جارٍ التحديث… تُعرض المصفوفة كما كانت في ${asOf}`
          : `Refreshing… showing the matrix as of ${asOf}`,
      showingAsOf: (asOf: string): string =>
        ar ? `تُعرض المصفوفة كما كانت في ${asOf}` : `Showing the matrix as of ${asOf}`,
      reloadFailed: ar
        ? "تعذّرت إعادة تحميل المصفوفة؛ تُعرض آخر الصفوف المحمّلة"
        : "Could not reload the matrix; showing the last rows loaded",
      loadFailed: ar ? "تعذّر تحميل المصفوفة" : "Could not load the matrix",
      loading: ar ? "جارٍ تحميل المصفوفة" : "Loading the matrix",
      noMatchTitle: ar ? "لا ميزات تطابق عوامل التصفية هذه" : "No features match these filters",
      noMatchText: ar
        ? "غيّر عوامل التصفية أو امسحها لترى المزيد."
        : "Change or clear the filters to see more.",
      noReposTitle: ar ? "لا مستودعات بعد" : "No repositories yet",
      noReposText: ar
        ? "أضف مستودعًا في الإعدادات ← المتتبّع وشغّل اختبار الاتصال؛ بعد المزامنة تظهر ميزاته هنا."
        : "Add a repository under Settings → Tracker and run Test connection; after a sync its features show up here.",
      noFeaturesTitle: ar ? "لا ميزات بعد" : "No features yet",
      noFeaturesText: ar
        ? "لم يُزامَن شيء في الميزات بعد. استخدم «تحديث» لتشغيل مزامنة."
        : "Nothing has synced into features yet. Use Refresh to run a sync.",
      columnExpand: ar ? "توسيع" : "Expand",
      columnId: ar ? "المعرّف" : "ID",
      columnKind: ar ? "النوع" : "Kind",
      columnTitle: ar ? "العنوان" : "Title",
      columnRepos: ar ? "المستودعات" : "Repos",
      columnLastActivity: ar ? "آخر نشاط" : "Last activity",
      expandRepos: (featureId: string, open: boolean): string =>
        ar
          ? `${open ? "أخفِ" : "اعرض"} مستودعات ${isolateName(featureId)}`
          : `${open ? "Hide" : "Show"} the repos of ${featureId}`,
      guessed: ar ? "(تخمين)" : "(guessed)",
      guessedTitle: ar ? "خُمّن من الفرع الأساسي" : "Guessed from the base branch",
      notComputed: ar ? "لم تُحسب" : "Not computed",
      noPart: (environment: string): string =>
        ar
          ? `لا توجد ${isolateName(environment)} في هذا المستودع`
          : `No ${environment} in this repo`,
      unknownActivity: ar ? "غير معروف" : "Unknown",
      legend: ar ? "دليل الرموز" : "Legend",
    };
  },
  // The Needs attention screen (renderer/tracker/attention.ts; PR Tracker port P3 T4). English is
  // PR Tracker's own (PT views/attention/attention-view.vue, components/attention/**). The rank
  // headings, facts and suggestion sentences are trackerAttentionUi's (lib/attention).
  trackerAttentionScreenUi: (language: "ar" | "en") => {
    const ar = language === "ar";
    return {
      title: ar ? "يحتاج إلى انتباه" : "Needs attention",
      loading: ar ? "جارٍ تحميل ما يحتاج إلى انتباه" : "Loading what needs attention",
      loadFailed: ar ? "تعذّر تحميل ما يحتاج إلى انتباه" : "Could not load what needs attention",
      reloadFailed: ar
        ? "تعذّرت إعادة تحميل ما يحتاج إلى انتباه؛ تُعرض آخر قائمة حُمّلت"
        : "Could not reload what needs attention; showing the last list loaded",
      emptyTitle: ar ? "لا شيء يحتاج إلى انتباه" : "Nothing needs attention",
      emptyText: ar
        ? "لا مشكلات ولا اقتراحات ولا فجوات الآن."
        : "No problems, suggestions or gaps right now.",
      /** A group's item count beside its heading. */
      groupCount: (count: number): string => (ar ? arabicDigits(count) : String(count)),
      unassignedLink: ar ? "غير المُسندة" : "Unassigned",
      showInUnassigned: (branch: string): string =>
        ar ? `اعرض ${isolateName(branch)} في غير المُسندة` : `Show ${branch} in Unassigned`,
      cleanupLink: ar ? "التنظيف" : "Cleanup",
      showCleanup: ar ? "اعرض الفروع الراكدة في التنظيف" : "Show the stale branches in Cleanup",
      /** A suggestion card: "Link into F-0001 as main" (the rest is describeSuggestion's). */
      linkSuggestion: (where: string): string => (ar ? `اربط ${where}` : `Link ${where}`),
      accept: ar ? "اقبل" : "Accept",
      dismiss: ar ? "ارفض" : "Dismiss",
      accepted: ar ? "قُبل الاقتراح." : "Suggestion accepted.",
      dismissed: ar ? "رُفض الاقتراح." : "Suggestion dismissed.",
    };
  },
  // The Unassigned screen (renderer/tracker/unassigned.ts and lib/unassigned; PR Tracker port P3
  // T4). English is PR Tracker's own (PT views/unassigned/unassigned-view.vue,
  // components/unassigned/**, lib/unassigned/unassigned-display.ts,
  // composables/unassigned/use-unassigned-selection.ts).
  trackerUnassignedUi: (language: "ar" | "en") => {
    const ar = language === "ar";
    /** "1 branch", "3 branches" as a sentence's subject or object. */
    const branches = (count: number): string =>
      ar
        ? arabicCounted(count, "فرع واحد", "فرعان", "فروع", "فرعًا")
        : count === 1
          ? "1 branch"
          : `${count} branches`;
    const repositoryMissing = ar
      ? "مستودعه غير محمّل؛ حدّث وحاول مجددًا."
      : "its repository isn't loaded; refresh and try again.";
    const reloadedNote = ar ? " أُعيد تحميل القائمة." : " The list was reloaded.";
    return {
      title: ar ? "غير المُسندة" : "Unassigned",
      subtitle: ar
        ? "فروع متتبَّعة ليست في أي ميزة. حدّد بعضها لتنشئ منها ميزة أو لتربطها بميزة."
        : "Tracked branches in no feature. Select some to create a feature from them or link them to one.",
      loading: ar ? "جارٍ تحميل الفروع غير المُسندة" : "Loading the unassigned branches",
      loadFailed: ar ? "تعذّر تحميل الفروع غير المُسندة" : "Could not load the unassigned branches",
      reloadFailed: ar
        ? "تعذّرت إعادة تحميل الفروع غير المُسندة؛ تُعرض آخر قائمة حُمّلت"
        : "Could not reload the unassigned branches; showing the last list loaded",
      emptyTitle: ar ? "كل فرع في ميزة" : "Every branch is in a feature",
      emptyText: ar
        ? "تظهر الفروع الجديدة هنا بعد المزامنة إلى أن تُجمَّع."
        : "New branches show up here after a sync until they're grouped.",
      selectAll: ar ? "حدّد الكل" : "Select all",
      total: (count: number): string => (ar ? `(${arabicDigits(count)})` : `(${count})`),
      selectBranch: (repository: string, branch: string): string =>
        ar
          ? `حدّد ${isolateName(repository)} ${isolateName(branch)}`
          : `Select ${repository} ${branch}`,
      fromAttention: ar ? "(من «يحتاج إلى انتباه»)" : "(from Needs attention)",
      head: ar ? "الرأس" : "Head",
      firstSeen: (when: string): string => (ar ? `أول ظهور ${when}` : `First seen ${when}`),
      lastSeen: (when: string): string => (ar ? `آخر ظهور ${when}` : `Last seen ${when}`),
      selectionLabel: ar ? "الفروع المحدّدة" : "Selected branches",
      selected: (count: number): string =>
        ar ? `المحدّد: ${arabicDigits(count)}` : `${count} selected`,
      createFeature: ar ? "أنشئ ميزة" : "Create feature",
      linkToFeature: ar ? "اربط بميزة" : "Link to a feature",
      createLabel: ar
        ? "أنشئ ميزة من الفروع المحدّدة"
        : "Create a feature from the selected branches",
      titleLabel: ar ? "العنوان" : "Title",
      enterTitle: ar ? "أدخل عنوانًا." : "Enter a title.",
      kindLabel: ar ? "النوع" : "Kind",
      joinHint: (count: number): string =>
        ar
          ? `${
              count === 1
                ? "ينضم الفرع فرعًا رئيسيًا"
                : count === 2
                  ? "ينضم الفرعان فرعين رئيسيين"
                  : `ينضم ${branches(count)} فروعًا رئيسية`
            }؛ تُضبط الأدوار الأخرى في صفحة الميزة.`
          : `The ${count === 1 ? "branch joins" : `${count} branches join`} as main branches; other roles are set on the feature's page.`,
      cancel: ar ? "إلغاء" : "Cancel",
      waitForSuggestion: (branch: string): string =>
        ar
          ? `انتظر حتى ينتهي الاقتراح على ${isolateName(branch)}.`
          : `Wait for the suggestion on ${branch} to finish.`,
      createRepositoryMissing: (branch: string): string =>
        ar
          ? `تعذّر إنشاء الميزة: لـ ${isolateName(branch)}، ${repositoryMissing}`
          : `Couldn't create the feature: for ${branch}, ${repositoryMissing}`,
      createClosed: ar
        ? "تعذّر إنشاء الميزة: المتتبّع مغلق."
        : "Couldn't create the feature: the tracker is closed.",
      createFailed: (message: string, reloaded: boolean): string =>
        ar
          ? `تعذّر إنشاء الميزة: ${message}${reloaded ? reloadedNote : ""}`
          : `Couldn't create the feature: ${message}${reloaded ? reloadedNote : ""}`,
      created: (featureId: string): string =>
        ar ? `أُنشئت ${isolateName(featureId)}.` : `Created ${featureId}.`,
      linkRepositoryMissing: ar
        ? `تعذّر الربط: ${repositoryMissing}`
        : `Couldn't link: ${repositoryMissing}`,
      linkClosed: ar ? "تعذّر الربط: المتتبّع مغلق." : "Couldn't link: the tracker is closed.",
      linkFailed: (message: string): string =>
        ar ? `تعذّر الربط: ${message}` : `Couldn't link: ${message}`,
      linkedAll: (count: number, featureId: string): string =>
        ar
          ? // A plural that isn't of people takes the feminine verb: رُبطت ٣ فروع.
            `${count >= 3 ? "رُبطت" : "رُبط"} ${branches(count)} بـ ${isolateName(featureId)}.`
          : `Linked ${branches(count)} to ${featureId}.`,
      linkedNone: (failed: number, featureId: string): string =>
        ar
          ? `لم يُربط شيء بـ ${isolateName(featureId)}: فشل ${branches(failed)}.`
          : `Nothing was linked to ${featureId}: ${branches(failed)} failed.`,
      linkedSome: (linked: number, total: number, failed: number, featureId: string): string =>
        ar
          ? `رُبط ${arabicDigits(linked)} من ${branches(total)} بـ ${isolateName(featureId)}؛ فشل ${arabicDigits(failed)}.`
          : `Linked ${linked} of ${branches(total)} to ${featureId}; ${failed} failed.`,
      outcome: (repository: string, branch: string, error: string | null): string =>
        ar
          ? `${isolateName(repository)} ${isolateName(branch)}: ${error ?? "رُبط"}`
          : `${repository} ${branch}: ${error ?? "linked"}`,
      pickerLabel: ar ? "اربط الفروع المحدّدة بميزة" : "Link the selected branches to a feature",
      search: ar ? "ابحث عن ميزة بمعرّفها أو عنوانها" : "Find a feature by id or title",
      featuresFailed: ar ? "تعذّر تحميل الميزات" : "Could not load the features",
      featuresLoading: ar ? "جارٍ تحميل الميزات" : "Loading the features",
      noActiveFeatures: ar ? "لا توجد ميزات نشطة." : "There are no active features.",
      noFeatureMatches: ar ? "لا ميزة تطابق." : "No feature matches.",
      activeFeatures: ar ? "الميزات النشطة" : "Active features",
      linkHint: ar
        ? "يُربط كل فرع فرعًا رئيسيًا؛ تُضبط الأدوار الأخرى في صفحة الميزة."
        : "Each branch is linked as a main branch; other roles are set on the feature's page.",
      linkSubmit: (count: number): string =>
        ar ? `اربط ${branches(count)}` : `Link ${branches(count)}`,
    };
  },
  // The Compare screen (renderer/tracker/compare.ts; PR Tracker port P3 T5). English is PR
  // Tracker's own (PT views/compare/compare-view.vue, components/compare/**,
  // lib/compare/compare-display.ts); the Settings path is Jarvis's.
  trackerCompareUi: (language: "ar" | "en") => {
    const ar = language === "ar";
    type Section = "inANotB" | "inBNotA" | "heldOrNotTargeted" | "unknown";
    const name = (text: string): string => (ar ? isolateName(text) : text);
    return {
      title: ar ? "مقارنة البيئات" : "Environment compare",
      settingsFailed: ar ? "تعذّر تحميل الإعدادات" : "Couldn't load the settings",
      tooFewTitle: ar ? "تحتاج المقارنة إلى بيئتين" : "Compare needs two environments",
      tooFewText: ar
        ? "أضف بيئة أخرى في الإعدادات ← المتتبّع ← البيئات لتقارن بينهما."
        : "Add another environment under Settings → Tracker → Environments to compare them.",
      openEnvironments: ar
        ? "افتح الإعدادات ← المتتبّع ← البيئات"
        : "Open Settings → Tracker → Environments",
      environmentA: ar ? "البيئة أ" : "Environment A",
      environmentB: ar ? "البيئة ب" : "Environment B",
      gone: (environment: string): string =>
        ar ? `${name(environment)} (لم تعد موجودة)` : `${environment} (gone)`,
      swap: ar ? "بدّل البيئتين" : "Swap the environments",
      kind: ar ? "النوع" : "Kind",
      anyKind: ar ? "أي نوع" : "Any kind",
      repo: ar ? "المستودع" : "Repo",
      anyRepo: ar ? "أي مستودع" : "Any repo",
      search: ar ? "بحث" : "Search",
      searchPlaceholder: ar ? "المعرّف أو العنوان أو الفرع" : "ID, title or branch",
      hint: (a: string, b: string): string =>
        ar
          ? `ما يصل إلى ${name(b)} إذا رُقّيت ${name(a)}، وما في ${name(b)} وليس في ${name(a)}.`
          : `What reaches ${b} if ${a} is promoted, and what ${b} has that ${a} doesn’t.`,
      updating: ar ? "جارٍ التحديث…" : "Updating…",
      samePicks: ar ? "اختر بيئتين مختلفتين." : "Pick two different environments.",
      compareFailed: ar ? "تعذّرت مقارنة البيئتين" : "Could not compare the environments",
      environmentGone: (id: string | undefined): string =>
        ar
          ? `لم تعد البيئة${id === undefined ? "" : ` «${name(id)}»`} موجودة`
          : `The environment${id === undefined ? "" : ` “${id}”`} no longer exists`,
      repoGone: (id: string | undefined): string =>
        ar
          ? `لم يعد المستودع${id === undefined ? "" : ` «${name(id)}»`} متتبَّعًا`
          : `The repo${id === undefined ? "" : ` “${id}”`} is no longer tracked`,
      useDefaults: ar ? "قارن آخر بيئتين" : "Compare the last two environments",
      allRepos: ar ? "قارن كل المستودعات" : "Compare all repos",
      reloadFailed: ar
        ? "تعذّرت إعادة تحميل المقارنة؛ تُعرض آخر مقارنة محمّلة"
        : "Could not reload the comparison; showing the last one loaded",
      loading: ar ? "جارٍ تحميل المقارنة" : "Loading the comparison",
      sectionTitle: (section: Section, a: string, b: string): string => {
        switch (section) {
          case "inANotB":
            return ar ? `في ${name(a)}، وليس في ${name(b)}` : `In ${a}, not in ${b}`;
          case "inBNotA":
            return ar ? `في ${name(b)}، وليس في ${name(a)}` : `In ${b}, not in ${a}`;
          case "heldOrNotTargeted":
            return ar ? "محجوزة أو غير مستهدفة" : "Held or not targeted";
          case "unknown":
            return ar ? "تعذّر الحكم" : "Couldn’t tell";
        }
      },
      sectionEmpty: (section: Section, a: string, b: string): string => {
        switch (section) {
          case "inANotB":
            return ar
              ? `لا شيء في ${name(a)} غائب عن ${name(b)}.`
              : `Nothing in ${a} is missing from ${b}.`;
          case "inBNotA":
            return ar
              ? `لا شيء في ${name(b)} غائب عن ${name(a)}.`
              : `Nothing in ${b} is missing from ${a}.`;
          case "heldOrNotTargeted":
            return ar
              ? "لا ميزة محجوزة أو مستبعدة عمدًا."
              : "No feature is held or left out on purpose.";
          case "unknown":
            return ar ? "أمكن الحكم على كل ميزة." : "Every feature could be told.";
        }
      },
      sectionCount: (count: number): string => `(${ar ? arabicDigits(count) : count})`,
      bothSides: (a: string, b: string): string =>
        ar ? `${name(a)} و${name(b)}` : `${a} and ${b}`,
      columnId: ar ? "المعرّف" : "ID",
      columnKind: ar ? "النوع" : "Kind",
      columnTitle: ar ? "العنوان" : "Title",
      sideHeld: ar ? "مُستبعدة في" : "Set aside on",
      sideUnknown: ar ? "مجهولة في" : "Unknown on",
    };
  },
  // The Cleanup screen (renderer/tracker/cleanup.ts, cleanup-dialogs.ts, deleted-branches.ts;
  // PR Tracker port P3 T5, deleting and restoring P4 T6). English is PR Tracker's own (PT
  // views/cleanup/cleanup-view.vue, components/cleanup/**, lib/cleanup/*). Names from git and
  // GitHub in Arabic sentences are isolated (FSI … PDI); core's own reasons go in as they are.
  trackerCleanupUi: (language: "ar" | "en") => {
    const ar = language === "ar";
    const digits = (n: number): string => (ar ? arabicDigits(n) : String(n));
    const iso = (name: string): string => (ar ? isolateName(name) : name);
    const branchesAr = (n: number): string =>
      n === 0 ? "٠ فرع" : arabicCounted(n, "فرع واحد", "فرعان", "فروع", "فرعًا");
    return {
      title: ar ? "التنظيف" : "Cleanup",
      hint: ar
        ? "الفروع المتتبَّعة التي تبدو قديمة: مدموجة في كل مكان، أو خاملة بلا طلب سحب مفتوح. تبدأ الفروع المدموجة في كل مكان محدّدة؛ وحذفها على GitHub يسأل أولًا دائمًا، ويمكن استعادة كلٍّ منها من سجل النشاط."
        : "Tracked branches that look stale: merged everywhere, or idle with no open PR. Branches merged everywhere start ticked; deleting them on GitHub always asks first, and each can be restored from the activity log.",
      settingsFailed: ar ? "تعذّر تحميل الإعدادات" : "Couldn't load the settings",
      repo: ar ? "المستودع" : "Repo",
      allRepos: ar ? "كل المستودعات" : "All repos",
      updating: ar ? "جارٍ التحديث…" : "Updating…",
      reloadFailed: ar
        ? "تعذّرت إعادة تحميل الفروع القديمة؛ تُعرض آخر قائمة محمّلة"
        : "Could not reload the stale branches; showing the last list loaded",
      loadFailed: ar ? "تعذّر تحميل الفروع القديمة" : "Could not load the stale branches",
      loading: ar ? "جارٍ تحميل الفروع القديمة" : "Loading the stale branches",
      noMatchTitle: (repo: string): string =>
        ar ? `لا فروع قديمة في ${isolateName(repo)}` : `No stale branches in ${repo}`,
      noMatchText: ar ? "اختر مستودعًا آخر، أو كل المستودعات." : "Pick another repo, or all repos.",
      emptyTitle: ar ? "لا فروع قديمة" : "No stale branches",
      emptyText: ar
        ? "تظهر الفروع هنا متى دُمجت في كل مكان أو خملت أكثر من حد القِدم."
        : "Branches show up here once they're merged everywhere or idle past the stale threshold.",
      columnRepo: ar ? "المستودع" : "Repo",
      columnBranch: ar ? "الفرع" : "Branch",
      columnReasons: ar ? "الأسباب" : "Reasons",
      columnIdle: ar ? "الخمول" : "Idle",
      columnLastCommit: ar ? "آخر إيداع" : "Last commit",
      columnLastAuthor: ar ? "آخر مؤلف" : "Last author",
      columnUnmerged: ar ? "غير المدموج" : "Unmerged",
      columnOpenPrs: ar ? "طلبات السحب المفتوحة" : "Open PRs",
      columnFeature: ar ? "الميزة" : "Feature",
      columnDetail: ar ? "التفاصيل" : "Detail",
      reasonLabel: (reason: Tracker.CleanupReason): string =>
        reason === "merged-everywhere"
          ? ar
            ? "مدموج في كل مكان"
            : "Merged everywhere"
          : ar
            ? "خامل"
            : "Inactive",
      reasonDescription: (reason: Tracker.CleanupReason): string =>
        reason === "merged-everywhere"
          ? ar
            ? "كل تغييراته موجودة في كل فرع بيئة في مستودعه"
            : "All of its changes are in every environment branch of its repo"
          : ar
            ? "لا نشاط إيداع أو طلب سحب منذ حد القِدم، ولا طلب سحب مفتوح منه أو إليه، وليس جزءًا من ميزة نشطة لم تبلغ بعد إحدى بيئاتها المستهدفة"
            : "No commit or PR activity past the stale threshold, no open PR from or into it, and not part of an active feature that has yet to reach one of its target environments",
      unknown: ar ? "غير معروف" : "unknown",
      idleDays: (days: number): string => {
        if (!ar) return days === 1 ? "1 day" : `${days} days`;
        return days === 0 ? "٠ يوم" : arabicCounted(days, "يوم واحد", "يومان", "أيام", "يومًا");
      },
      count: (n: number): string => digits(n),
      pullRequestNumbers: (numbers: readonly number[]): string =>
        numbers.length === 0
          ? ar
            ? "لا شيء"
            : "none"
          : numbers.map((number) => `#${digits(number)}`).join(ar ? "، " : ", "),
      fromIt: (list: string): string => (ar ? `منه: ${list}` : `From it: ${list}`),
      intoIt: (list: string): string => (ar ? `إليه: ${list}` : `Into it: ${list}`),
      noFeature: ar ? "لا شيء" : "none",
      // Selecting (PT cleanup-table.vue, delete-selection-bar.vue, lib/cleanup/branch-deletion.ts).
      columnSelect: ar ? "تحديد" : "Select",
      selectLabel: (repo: string, branch: string): string =>
        ar ? `حدّد ${iso(repo)} ${iso(branch)} للحذف` : `Select ${repo} ${branch} to delete`,
      cantDelete: (refusal: string): string =>
        ar ? `لا يمكن الحذف: ${refusal}` : `Can't delete: ${refusal}`,
      warningSeparator: ar ? "؛ " : "; ",
      unmergedUnknown: ar
        ? "إيداعات خارج كل البيئات: غير معروف"
        : "commits not in any environment: unknown",
      unmergedWarning: (n: number): string =>
        ar
          ? `${arabicCounted(n, "إيداع واحد", "إيداعان", "إيداعات", "إيداعًا")} خارج كل البيئات`
          : `${n} ${n === 1 ? "commit" : "commits"} not in any environment`,
      checkFailed: (repo: string): string =>
        ar
          ? `تعذّر التحقق من فروع ${iso(repo)} التي يمكن حذفها`
          : `Could not check which branches of ${repo} can be deleted`,
      deleteNone: ar
        ? "حدّد فروعًا لحذفها على GitHub؛ يُحذف كل مستودع في خطته الخاصة."
        : "Tick branches to delete them on GitHub; each repo is deleted in its own plan.",
      deleteSelected: (repo: string, n: number): string =>
        ar ? `احذف المحدّد في ${iso(repo)} (${digits(n)})…` : `Delete selected in ${repo} (${n})…`,
      planning: ar ? "جارٍ التخطيط…" : "Planning…",
      overLimit: (count: number, max: number): string =>
        ar
          ? `${branchesAr(count)} محدّدة: تسع خطة الحذف الواحدة ${digits(max)} على الأكثر. ألغِ تحديد ${digits(count - max)} واحذف الباقي بعد ذلك.`
          : `${count} ${count === 1 ? "branch" : "branches"} selected: at most ${max} go in one delete plan. Untick ${count - max} and delete the rest afterwards.`,
      planDeleteFailed: ar ? "تعذّر تخطيط الحذف" : "Could not plan the delete",
      // The delete dialog (PT dialogs/delete-branches-dialog.vue).
      deleteTitleLoading: ar ? "حذف الفروع" : "Delete branches",
      deleteTitle: (n: number, repo: string): string =>
        ar
          ? `حذف ${branchesAr(n)} في ${iso(repo)} على GitHub`
          : `Delete ${n} ${n === 1 ? "branch" : "branches"} in ${repo} on GitHub`,
      deleteWarning: ar
        ? "يحذف هذا الفروع أدناه على GitHub. يُحذف كلٌّ منها فقط ما دام عند الإيداع المعروض، ويُتخطّى إن تحرّك أو صار له طلب سحب مفتوح منذئذ. يمكن استعادة الفرع المحذوف من سجل النشاط (الموافقات ← النشاط) أو من «الفروع المحذوفة» في هذه الشاشة."
        : "This deletes the branches below on GitHub. Each is deleted only while it is still at the commit shown, and skipped if it moved or got an open PR since. A deleted branch can be restored from the activity log (Approvals → Activity) or from Deleted branches on this screen.",
      lastCommit: ar ? "آخر إيداع" : "Last commit",
      by: ar ? "بواسطة" : "by",
      notDeleted: ar ? "لم تُحذف" : "Not deleted",
      typeCount: ar ? "اكتب عدد الفروع المراد حذفها" : "Type the number of branches to delete",
      countHint: (n: number, expires: string): string =>
        ar
          ? `سيُحذف ${branchesAr(n)}؛ اكتب ${digits(n)} للتأكيد. تنتهي صلاحيتها ${expires}.`
          : `${n} ${n === 1 ? "branch" : "branches"} will be deleted; type ${n} to confirm. Expires ${expires}.`,
      deleteExpired: ar
        ? "تدوم الخطط ٣٠ دقيقة؛ أغلق واحذف مجددًا."
        : "Plans last 30 minutes; close and delete again.",
      deleteAlready: (state: string): string =>
        ar
          ? `هذه الخطة ${state} بالفعل؛ أنشئ خطة جديدة لتحذف مجددًا.`
          : `This plan is already ${state}; make a new one to delete again.`,
      deleteConfirm: (n: number): string =>
        ar ? `احذف ${branchesAr(n)}` : `Delete ${n} ${n === 1 ? "branch" : "branches"}`,
      deleting: ar ? "جارٍ الحذف…" : "Deleting…",
      deleteFailed: ar ? "تعذّر حذف الفروع" : "Could not delete the branches",
      branchOutcome: (kind: Tracker.ActionBranchResultKind): string => {
        const labels: Record<Tracker.ActionBranchResultKind, readonly [string, string]> = {
          deleted: ["Deleted", "حُذف"],
          skipped: ["Skipped", "تُخطّي"],
          "already-gone": ["Already gone", "محذوف أصلًا"],
          failed: ["Failed", "فشل"],
          unknown: ["Outcome unknown", "النتيجة غير معروفة"],
        };
        return labels[kind][ar ? 1 : 0];
      },
      runStoppedFirst: (why: string): string =>
        (ar
          ? `لم يُحذف شيء: توقف التنفيذ قبل أي فرع. ${why}`
          : `Nothing was deleted: the run stopped before any branch. ${why}`
        ).trim(),
      stoppedFirstReason: ar ? "لم يُحذف: توقف التنفيذ أولًا" : "not deleted: the run stopped first",
      noResults: (error: string | null): string => {
        const why = error === null ? "" : ` ${error}`;
        return ar
          ? `لم تُسجَّل نتيجة لكل فرع.${why} تحقق من المستودع البعيد قبل المحاولة مجددًا.`
          : `No result per branch was recorded.${why} Check the remote before trying again.`;
      },
      noResultForIt: ar ? "لم تُسجَّل له نتيجة" : "no result was recorded for it",
      // Deleted branches (PT deleted/deleted-branches-section.vue, deleted-branch-item.vue).
      deletedHeading: ar ? "الفروع المحذوفة" : "Deleted branches",
      deletedLoadFailed: ar ? "تعذّر تحميل الفروع المحذوفة" : "Could not load the deleted branches",
      deletedNone: ar
        ? "لا شيء. تظهر الفروع المحذوفة من هنا مع زر استعادة."
        : "None. Branches deleted from here show up with a Restore.",
      at: ar ? "عند" : "at",
      deletedOutside: ar ? "حُذف خارج المتتبّع" : "deleted outside the tracker",
      deletedOn: (time: string, by: string | null): string =>
        ar
          ? `حُذف ${time}${by === null ? "" : ` بواسطة ${by}`}`
          : `deleted ${time}${by === null ? "" : ` by ${by}`}`,
      restore: ar ? "استعادة…" : "Restore…",
      restoreLabel: (repo: string, branch: string): string =>
        ar ? `استعد ${iso(repo)} ${iso(branch)}` : `Restore ${repo} ${branch}`,
      outsideOnly: ar
        ? "لا يستعيد المتتبّع إلا ما حذفه بنفسه."
        : "The tracker restores only what it deleted itself.",
      mirrorLost: ar
        ? "لم تعد النسخة المرآة تحتفظ بهذا الإيداع، فلا يستطيع التطبيق استعادته."
        : "The mirror no longer keeps this commit, so the app can’t restore it.",
      manualHint: (repo: string): string =>
        ar
          ? `لاستعادته يدويًا، شغّل هذا في نسخة من ${iso(repo)}. يحتاج إلى أن يبقى الإيداع على GitHub؛ وإن كانت نسختك تملكه، فالدفع بعد الجلب يكفي.`
          : `To restore it by hand, run this in a clone of ${repo}. It needs the commit still on GitHub; if your clone already has it, the push after the fetch is enough.`,
      // The restore dialog (PT dialogs/restore-branch-dialog.vue).
      restoreTitle: ar ? "استعادة" : "Restore",
      restoreDescription: (repo: string): string =>
        ar
          ? `يعيد إنشاء الفرع في ${iso(repo)} على GitHub عند الإيداع الذي حُذف عنده، فقط إن كان الاسم متاحًا: إن وُجد فرع بهذا الاسم الآن، فلا يتغيّر شيء.`
          : `Re-creates the branch in ${repo} on GitHub at the commit it was deleted at, only if the name is free: if a branch of that name exists now, nothing is changed.`,
      branch: ar ? "الفرع" : "Branch",
      commit: ar ? "الإيداع" : "Commit",
      restorePlanning: ar ? "جارٍ تخطيط الاستعادة…" : "Planning the restore…",
      restorePlanFailed: ar ? "تعذّر تخطيط الاستعادة" : "Could not plan the restore",
      restoreExpired: ar
        ? "انتهت صلاحية هذه الخطة؛ أغلق واستعد مجددًا."
        : "This plan expired; close and restore again.",
      restoreConfirm: ar ? "استعد" : "Restore",
      restoring: ar ? "جارٍ الاستعادة…" : "Restoring…",
      restoreFailed: ar ? "تعذّرت استعادة الفرع" : "Could not restore the branch",
    };
  },
  // Approvals, the plan dialog and the conflict panels (renderer/tracker/approvals.ts,
  // plan-dialog.ts, plan-details.ts, conflict-panel.ts and lib/approvals/*; PR Tracker port P4
  // T5). English is PR Tracker's own (PT views/approvals/**, components/approvals/**,
  // lib/approvals/*). Names from git and GitHub in Arabic sentences are isolated (FSI … PDI).
  trackerApprovalsUi: (language: "ar" | "en") => {
    const ar = language === "ar";
    const digits = (n: number): string => (ar ? arabicDigits(n) : String(n));
    const iso = (name: string): string => (ar ? isolateName(name) : name);
    const states: Record<Tracker.ActionState, [string, string]> = {
      "awaiting-approval": ["waiting for approval", "بانتظار الموافقة"],
      approved: ["approved", "تمت الموافقة عليه"],
      running: ["running", "قيد التنفيذ"],
      conflict: ["stopped on a conflict", "توقّف عند تعارض"],
      succeeded: ["succeeded", "نجح"],
      failed: ["failed", "فشل"],
      aborted: ["aborted", "أُلغي"],
      continued: ["continued in another action", "استُكمل في إجراء آخر"],
      rejected: ["rejected", "رُفض"],
      expired: ["expired", "انتهت صلاحيته"],
    };
    const planStates: Record<Tracker.ActionPlanState, [string, string]> = {
      planned: ["planned", "مخطَّطة"],
      confirmed: ["confirmed", "مؤكَّدة"],
      expired: ["expired", "منتهية الصلاحية"],
    };
    const steps: Record<Tracker.ActionStepKind, [string, string]> = {
      "create-branch": ["Create branch", "إنشاء فرع"],
      "cherry-pick": ["Cherry-pick", "انتقاء إيداعات"],
      rebase: ["Rebase", "إعادة تأسيس"],
      push: ["Push", "دفع"],
      "open-pr": ["Open PR", "فتح طلب سحب"],
      "retarget-pr": ["Retarget PR", "تغيير هدف طلب السحب"],
      "merge-pr": ["Merge PR", "دمج طلب السحب"],
      "delete-branch": ["Delete branch", "حذف فرع"],
      note: ["Note", "ملاحظة"],
    };
    const refusals: Record<Tracker.ForcePushRefusal, [string, string]> = {
      "environment-branch": ["it is an environment branch", "إنه فرع بيئة"],
      "protected-branch": ["it is protected on GitHub", "إنه محمي على GitHub"],
      "default-branch-unknown": [
        "the default branch is not known until a GitHub sync",
        "الفرع الافتراضي غير معروف حتى مزامنة مع GitHub",
      ],
    };
    type Decision = "approve" | "override" | "reject";
    const decisions: Record<Decision, [string, string]> = {
      approve: ["Could not approve the request", "تعذّرت الموافقة على الطلب"],
      override: ["Could not override the guard", "تعذّر تجاوز الحماية"],
      reject: ["Could not reject the request", "تعذّر رفض الطلب"],
    };
    const pick = ([en, arabic]: [string, string]): string => (ar ? arabic : en);
    const list = (items: readonly string[]): string =>
      items.map((item) => iso(item)).join(ar ? "، " : ", ");
    return {
      // lib/approvals/approval-display.ts
      actionStateLabel: (state: Tracker.ActionState): string => pick(states[state]),
      planStateLabel: (state: Tracker.ActionPlanState): string => pick(planStates[state]),
      stepLabel: (kind: Tracker.ActionStepKind): string => pick(steps[kind]),
      refusalLabel: (refusal: Tracker.ForcePushRefusal): string => pick(refusals[refusal]),
      refusalSeparator: ar ? "؛ " : "; ",
      requesterYou: ar ? "أنت" : "you",
      requesterAgent: ar ? "وكيل" : "an agent",
      requesterNamed: (name: string): string => (ar ? `الوكيل ${iso(name)}` : `agent ${name}`),
      waitingCount: (n: number): string => (ar ? `${digits(n)} بالانتظار` : `${n} waiting`),
      waitingLabel: (n: number): string =>
        ar
          ? `${arabicCounted(n, "طلب موافقة واحد", "طلبا موافقة", "طلبات موافقة", "طلب موافقة")} بالانتظار`
          : `${n} approval ${n === 1 ? "request" : "requests"} waiting`,
      transitionCreated: (state: string): string => (ar ? `أُنشئ، ${state}` : `created, ${state}`),
      transitionStill: (state: string): string => (ar ? `لا يزال ${state}` : `still ${state}`),
      transitionChange: (from: string, to: string): string =>
        ar ? `${from} ← ${to}` : `${from} → ${to}`,
      askedBy: (requester: string): string => (ar ? `طلبه ${requester}` : `asked by ${requester}`),
      approvedBy: (asked: string, self: boolean): string =>
        ar
          ? `${asked}، ووافق عليه ${self ? "الوكيل نفسه" : "أنت"}`
          : `${asked}, approved by ${self ? "the agent itself" : "you"}`,
      noSha: ar ? "لا شيء" : "none",
      allRepos: ar ? "كل المستودعات" : "all repos",
      teammateBranch: (repo: string, branch: string, authors: readonly string[]): string => {
        const where = ar ? `${iso(repo)} ${iso(branch)}` : `${repo} ${branch}`;
        if (authors.length === 0) return where;
        return ar ? `${where} (بقلم ${list(authors)})` : `${where} (by ${authors.join(", ")})`;
      },
      resultWaitingApproval: ar ? "بانتظار موافقتك" : "Waiting for your approval",
      resultWaitingOverride: ar ? "بانتظار تجاوزك" : "Waiting for your override",
      resultWaitsInApprovals: ar ? "ينتظر في الموافقات." : "It waits in Approvals.",
      resultOverrideInApprovals: ar
        ? "يعيد كتابة فرع زميل: تجاوز الحماية في الموافقات لتشغيله."
        : "It rewrites a teammate's branch: override the guard in Approvals to run it.",
      resultRunning: ar ? "قيد التنفيذ" : "Running",
      resultDone: ar ? "تم" : "Done",
      resultFailed: ar ? "فشل" : "Failed",
      resultConflict: ar ? "توقّف عند تعارض" : "Stopped on a conflict",
      resultAborted: ar ? "أُلغي" : "Aborted",
      resultContinued: ar ? "استُكمل" : "Continued",
      resultRejected: ar ? "رُفض" : "Rejected",
      resultExpired: ar ? "انتهت صلاحيته" : "Expired",
      decisionFailed: (decision: Decision): string => pick(decisions[decision]),
      targetEnvironment: (featureId: string, environment: string): string =>
        ar ? `${iso(featureId)} ← ${iso(environment)}` : `${featureId} → ${environment}`,
      targetBranch: (featureId: string, branch: string): string =>
        ar ? `${iso(featureId)}: ${iso(branch)}` : `${featureId}: ${branch}`,
      targetContinues: (actionId: string): string =>
        ar ? `يستكمل ${iso(actionId)}` : `continues ${actionId}`,
      sendRoute: (route: "direct-pr" | "copy"): string =>
        route === "direct-pr"
          ? ar
            ? "طلب سحب مباشر"
            : "Direct PR"
          : ar
            ? "فرع نسخة"
            : "Copy branch",
      stackAction: (action: "merge" | "retarget" | "rebase"): string =>
        action === "merge"
          ? ar
            ? "دمج"
            : "Merge"
          : action === "retarget"
            ? ar
              ? "تغيير الهدف فقط"
              : "Retarget only"
            : ar
              ? "إعادة تأسيس"
              : "Rebase",
      // lib/approvals/conflict-display.ts
      remainingPicks: (n: number): string =>
        ar
          ? `${arabicCounted(n, "إيداع واحد", "إيداعان", "إيداعات", "إيداعًا")} متبقٍّ للانتقاء بعده`
          : `${n} ${n === 1 ? "commit" : "commits"} left to pick after it`,
      conflictedPick: (sha: string, branch: string): string =>
        ar
          ? `يتعارض انتقاء ${iso(sha)} على ${iso(branch)}.`
          : `Cherry-picking ${sha} onto ${branch} conflicts.`,
      continueFailed: (message: string | undefined): string =>
        message === undefined
          ? ar
            ? "تعذّر تخطيط المتابعة: المتتبّع مغلق."
            : "Couldn't plan the continue: the tracker is closed."
          : ar
            ? `تعذّر تخطيط المتابعة: ${message}`
            : `Couldn't plan the continue: ${message}`,
      abortFailed: (message: string | undefined): string =>
        message === undefined
          ? ar
            ? "تعذّر الإلغاء: المتتبّع مغلق."
            : "Couldn't abort: the tracker is closed."
          : ar
            ? `تعذّر الإلغاء: ${message}`
            : `Couldn't abort: ${message}`,

      // The Approvals screen (PT views/approvals/approvals-view.vue)
      queueHeading: ar ? "بانتظارك" : "Waiting for you",
      conflictsHeading: ar ? "التعارضات" : "Conflicts",
      conflictsHint: ar
        ? "نسخ توقفت عند تعارض في الانتقاء. تُحفظ شجرة عمل كل منها حتى تتابعها أو تلغيها."
        : "Copies stopped on a cherry-pick conflict. Each worktree is kept until you continue or abort it.",
      activityHeading: ar ? "النشاط" : "Activity",
      queueLoading: ar ? "جارٍ تحميل قائمة الموافقات" : "Loading the approval queue",
      queueLoadFailed: ar ? "تعذّر تحميل قائمة الموافقات" : "Could not load the approval queue",
      queueReloadFailed: ar
        ? "تعذّرت إعادة تحميل قائمة الموافقات؛ تُعرض آخر قائمة محمّلة"
        : "Could not reload the approval queue; showing the last one loaded",
      emptyTitle: ar ? "لا شيء بالانتظار" : "Nothing waiting",
      emptyText: ar
        ? "تظهر هنا كتابة الوكيل على GitHub التي تحتاج موافقتك."
        : "An agent's GitHub write that needs your approval shows here.",
      gone: ar
        ? "لم يعد هذا الطلب بالانتظار: بُتّ فيه أو انتهت صلاحيته. انظر النشاط أدناه."
        : "That request is no longer waiting: it was decided or expired. See the activity below.",
      announcement: (state: string): string => (ar ? `الطلب: ${state}.` : `Request ${state}.`),
      conflictsLoadFailed: ar
        ? "تعذّر تحميل التعارضات المحفوظة"
        : "Could not load the kept conflicts",
      activityLoadFailed: ar ? "تعذّر تحميل سجل النشاط" : "Could not load the activity log",
      // A delete's entry lists its branches with Restore (PT activity-log.vue, P4 T6).
      deletedLoadFailed: ar
        ? "تعذّر تحميل الفروع المحذوفة؛ الاستعادة غير متاحة"
        : "Could not load the deleted branches; Restore is unavailable",
      noActions: ar ? "لا إجراءات بعد." : "No actions yet.",
      // The request card (PT components/approvals/queue/approval-request.vue)
      teammateBadge: ar ? "فرع زميل" : "Teammate branch",
      askedByLabel: ar ? "الطالب" : "Asked by",
      askedAt: ar ? "وقت الطلب" : "Asked at",
      expires: ar ? "تنتهي صلاحيته" : "Expires",
      cardPlanFailed: ar
        ? "تعذّر تحميل الخطة؛ لا تمكن الموافقة عليها حتى تظهر"
        : "Could not load the plan; it can't be approved until it shows",
      approve: ar ? "وافق" : "Approve",
      override: ar ? "تجاوز الحماية…" : "Override the guard…",
      reject: ar ? "ارفض…" : "Reject…",
      rejectTitle: ar ? "رفض هذا الطلب؟" : "Reject this request?",
      rejectBody: (kind: string, requester: string): string =>
        ar
          ? `لن يُنفَّذ «${kind}» من ${requester}. يراه الوكيل مرفوضًا.`
          : `${kind} from ${requester} won't run. The agent sees it as rejected.`,
      rejectConfirm: ar ? "ارفض" : "Reject",
      overrideTitle: ar ? "تجاوز حماية الدفع القسري؟" : "Override the force-push guard?",
      overrideLead: ar
        ? "يعيد هذا كتابة فرع زميل على GitHub، فيحل محل عمله هناك:"
        : "This rewrites a teammate's branch on GitHub, replacing their work there:",
      overrideAfter: ar
        ? "يُحفظ الرأس القديم في سجل النشاط لتمكن استعادته. لا يستطيع وكيل فعل هذا."
        : "The old head is kept in the activity log so it can be restored. An agent can't do this.",
      overrideUnderstood: ar
        ? "تحققت معهم وأريد إعادة كتابة فرعهم."
        : "I've checked with them and want to rewrite their branch.",
      overrideConfirm: ar ? "تجاوز ونفّذ" : "Override and run",
      cancel: ar ? "إلغاء" : "Cancel",
      close: ar ? "إغلاق" : "Close",
      // The plan details (PT components/approvals/plan/plan-details.vue)
      perRepo: ar ? "لكل مستودع" : "Per repo",
      retargetOnlyTitle: ar ? "تغيير الهدف فقط: لا يُدمج شيء" : "Retarget only: nothing is merged",
      retargetOnlyText: ar
        ? "بعد تنفيذه وحكم GitHub على طلب السحب مقابل قاعدته الجديدة، خطّط «دمج التالي» مجددًا."
        : 'Once it has run and GitHub has judged the PR against its new base, plan "Merge next" again.',
      guardAllowed: (repo: string, branch: string): string =>
        ar
          ? `حماية الدفع القسري: ليس في ${iso(repo)} ${iso(branch)} إيداعات أو طلبات سحب لأحد غيرك، فتجوز إعادة كتابته.`
          : `Force-push guard: ${repo} ${branch} has no one else's commits or PRs, so it may be rewritten.`,
      warningsTitle: ar ? "تحقق قبل التأكيد" : "Check before confirming",
      notSent: ar ? "لم يُرسل" : "Not sent",
      leftOut: ar ? "مستبعد" : "Left out",
      steps: ar ? "الخطوات" : "Steps",
      fastForward: ar ? "تقديم سريع فقط" : "Fast-forward only",
      leaseOnly: ar ? "فقط إن كان لا يزال عند" : "only if it is still at",
      runsAs: ar ? "يُنفَّذ باسم" : "Runs as",
      account: (repo: string, login: string, name: string, email: string): string =>
        ar
          ? `${iso(repo)}: ${iso(login)}، ويودِع باسم ${iso(name)} <${iso(email)}>`
          : `${repo}: ${login}, commits as ${name} <${email}>`,
      refusedTitle: ar ? "رفضته حماية الدفع القسري" : "Refused by the force-push guard",
      refusedLine: (repo: string, branch: string, reasons: string): string =>
        ar ? `${iso(repo)} ${iso(branch)}: ${reasons}` : `${repo} ${branch}: ${reasons}`,
      teammateTitle: ar ? "يعيد كتابة فرع زميل" : "Rewrites a teammate's branch",
      byAuthors: (authors: readonly string[]): string =>
        ar ? `بقلم ${list(authors)}` : `by ${authors.join(", ")}`,
      teammatePullRequest: (number: number, login: string | null): string =>
        ar
          ? `طلب السحب #${digits(number)} من ${login === null ? "حساب محذوف" : iso(login)}`
          : `PR #${number} by ${login ?? "a deleted account"}`,
      teammateNote: ar
        ? "لا يشغّله إلا تجاوزك الصريح؛ لا يستطيع وكيل الموافقة على هذا."
        : "Only your explicit override runs it; an agent can't approve this.",
      expectedConflictsTitle: ar ? "تعارضات متوقعة" : "Expected conflicts",
      protectionUnknown: (repos: readonly string[]): string =>
        ar
          ? `حماية الفروع غير معروفة بعد لـ ${list(repos)}، فيُعدّ الفرع الافتراضي محميًا.`
          : `Branch protection isn't known yet for ${repos.join(", ")}, so the default branch counts as protected.`,
      // The activity log (PT components/approvals/activity/activity-log.vue)
      prePushWasAt: ar ? "كان عند" : "was at",
      prePushBefore: ar ? "قبل الدفع" : "before the push",
      prePushNone: ar ? "لم يكن موجودًا قبل الدفع" : "didn't exist before the push",
      // The plan dialog (PT components/approvals/plan/plan-dialog.vue)
      planTitleLoading: ar ? "الخطة" : "The plan",
      planTitle: (kind: string): string => (ar ? `الخطة: ${kind}` : `Plan: ${kind}`),
      planDescription: ar
        ? "لا يُنفَّذ شيء حتى تؤكد. تحقق من كل خطوة ومن تُنفَّذ باسمه."
        : "Nothing runs until you confirm. Check every step and who it runs as.",
      planLoadFailed: ar ? "تعذّر تحميل الخطة" : "Could not load the plan",
      planLoading: ar ? "جارٍ تحميل الخطة" : "Loading the plan",
      planExpiredTitle: ar ? "انتهت صلاحية الخطة، أنشئ خطة جديدة" : "Plan expired, make a new one",
      planExpiredText: ar
        ? "تدوم الخطط ٣٠ دقيقة وتنتهي صلاحيتها متى تحرّك فرع صُنعت منه."
        : "Plans last 30 minutes and expire when a branch they were made from moves.",
      planAlready: (state: string): string =>
        ar
          ? `هذه الخطة ${state} بالفعل؛ أنشئ خطة جديدة لتنفيذها مجددًا.`
          : `This plan is already ${state}; make a new one to run it again.`,
      planExpires: (time: string): string => (ar ? `تنتهي صلاحيتها ${time}` : `Expires ${time}`),
      confirmFailed: ar ? "تعذّر تأكيد الخطة" : "Could not confirm the plan",
      confirm: ar ? "أكّد" : "Confirm",
      confirming: ar ? "جارٍ التأكيد…" : "Confirming…",
      openInApprovals: ar ? "افتحه في الموافقات" : "Open it in Approvals",
      // The conflict panel (PT components/approvals/conflict/conflict-panel.vue)
      conflictIn: (repo: string): string => (ar ? `تعارض في ${iso(repo)}` : `Conflict in ${repo}`),
      conflictContext: (featureId: string, environment: string): string =>
        ar
          ? `${iso(featureId)} ← ${iso(environment)} · الإجراء`
          : `${featureId} → ${environment} · action`,
      nothingPushed: ar ? "لم يُدفع شيء من هذا الجزء." : "Nothing of this part was pushed.",
      conflictingFiles: ar ? "الملفات المتعارضة" : "Conflicting files",
      worktreeKept: ar
        ? "شجرة العمل محفوظة: حُلّ الملفات هناك وجهّزها، ثم تابع."
        : "The worktree is kept: resolve the files there and stage them, then continue.",
      copyPath: ar ? "انسخ المسار" : "Copy path",
      copied: ar ? "نُسخ" : "Copied",
      copyFailed: ar
        ? "تعذّر نسخ المسار؛ حدّده وانسخه يدويًا."
        : "Couldn't copy the path; select it and copy it by hand.",
      continueConflict: ar ? "تابع…" : "Continue…",
      planning: ar ? "جارٍ التخطيط…" : "Planning…",
      abortConflict: ar ? "ألغِ…" : "Abort…",
      aborting: ar ? "جارٍ الإلغاء…" : "Aborting…",
      copyLabel: (repo: string): string =>
        ar ? `انسخ مسار شجرة عمل ${iso(repo)}` : `Copy path of the ${repo} worktree`,
      copiedLabel: (repo: string): string =>
        ar ? `نُسخ مسار شجرة عمل ${iso(repo)}` : `Copied the worktree path of ${repo}`,
      continueLabel: (repo: string): string =>
        ar ? `تابع… التعارض في ${iso(repo)}` : `Continue… the conflict in ${repo}`,
      planningLabel: (repo: string): string =>
        ar ? `جارٍ التخطيط… للمتابعة في ${iso(repo)}` : `Planning… the continue in ${repo}`,
      abortLabel: (repo: string): string =>
        ar ? `ألغِ… التعارض في ${iso(repo)}` : `Abort… the conflict in ${repo}`,
      abortingLabel: (repo: string): string =>
        ar ? `جارٍ الإلغاء… للتعارض في ${iso(repo)}` : `Aborting… the conflict in ${repo}`,
      abortTitle: (repo: string): string =>
        ar ? `إلغاء التعارض في ${iso(repo)}؟` : `Abort the conflict in ${repo}?`,
      abortBodyBefore: ar ? "يحذف هذا شجرة العمل المحفوظة لـ" : "This deletes the kept worktree of",
      abortBodyAfter: ar
        ? "وأي حل فيها. لم يُدفع شيء من هذا الجزء، ولن يُدفع."
        : "and any resolution in it. Nothing of this part was pushed, and nothing will be.",
      abortConfirm: ar ? "ألغِ التعارض" : "Abort the conflict",
      aborted: (repo: string): string =>
        ar ? `أُلغي التعارض في ${iso(repo)}` : `Conflict in ${repo} aborted`,
    };
  },
  collabSettingsUi: (language: "ar" | "en") => {
    const ar = language === "ar";
    return {
      // Beta 2: the chat's GIF picker (GIPHY, with the user's own key).
      chatCard: ar ? "الدردشة" : "Chat",
      chatCardSub: ar
        ? "الإشعارات وصور GIF في محادثات الأشخاص"
        : "Notifications and GIFs in people chat",
      imagesTitle: ar
        ? "قبول الصور من جهات الاتصال تلقائيًا"
        : "Accept images from contacts automatically",
      imagesDesc: ar
        ? "الصور الجديدة من جهات الاتصال: PNG أو JPEG أو GIF أو WebP حتى 8 ميغابايت. الملفات الأخرى تطلب موافقتك."
        : "New images from contacts: PNG, JPEG, GIF or WebP up to 8 MiB. Other files still ask.",
      soundsTitle: ar ? "أصوات الإشعارات" : "Notification sounds",
      soundsDesc: ar
        ? "صوت قصير لكل رسالة جديدة. المكالمات ترن دائمًا، إلا في وضع عدم الإزعاج."
        : "A short sound for each new message. Calls always ring, except in Do not disturb.",
      volumeTitle: ar ? "مستوى صوت الإشعارات" : "Notification volume",
      volumeDesc: ar
        ? "مستوى صوت رسالة جديدة. المكالمات لها رنينها الخاص."
        : "How loud the new-message sound is. Calls ring on their own.",
      timeFormatTitle: ar ? "تنسيق الوقت" : "Time format",
      timeFormatDesc: ar
        ? "كيف تظهر الأوقات في الدردشة والمكالمات وصندوق الوارد."
        : "How times show in chat, calls and the Inbox.",
      timeAuto: ar ? "تلقائي (النظام)" : "Automatic (system)",
      time12: ar ? "12 ساعة" : "12-hour",
      time24: ar ? "24 ساعة" : "24-hour",
      testTitle: ar ? "إشعارات سطح المكتب" : "Desktop notifications",
      testNote: ar
        ? "إن لم يظهر شيء، فإشعارات Jarvis متوقفة في إعدادات النظام ← الإشعارات."
        : "If nothing appears, notifications for Jarvis are turned off in System Settings → Notifications.",
      testButton: ar ? "أرسل إشعارًا تجريبيًا" : "Send a test notification",
      testSent: ar
        ? "تم الإرسال. إن لم يظهر، فعّل إشعارات Jarvis في إعدادات النظام ← الإشعارات."
        : "Sent. If it didn't appear, allow notifications for Jarvis in System Settings → Notifications.",
      testBlocked: ar
        ? "رفض النظام الإشعار. افتح إعدادات النظام ← الإشعارات ← Jarvis وفعّل السماح بالإشعارات."
        : "The system refused the notification. Open System Settings → Notifications → Jarvis and turn on Allow notifications.",
      testWaiting: ar ? "بانتظار النظام…" : "Waiting for the system…",
      testUnconfirmed: ar
        ? "لا رد من النظام. إن لم يظهر شيء، فعّل إشعارات Jarvis في إعدادات النظام ← الإشعارات."
        : "No answer from the system. If nothing appeared, allow Jarvis in the system notification settings (macOS: System Settings → Notifications).",
      testUnsupported: ar
        ? "هذا النظام لا يدعم إشعارات سطح المكتب."
        : "This system has no desktop notifications.",
      previewsTitle: ar
        ? "عرض معاينة الرسائل في الإشعارات"
        : "Show message previews in notifications",
      previewsDesc: ar
        ? "اسم المرسل وبداية رسالته. على الهاتف فقط إذا سمحت إعدادات الإشعارات بالتفاصيل."
        : "The sender's name and the start of their message. On your phone only when its notification settings allow details.",
      giphyLabel: ar ? "مفتاح GIPHY API" : "GIPHY API key",
      giphyPlaceholder: ar ? "ألصق مفتاحك من GIPHY" : "Paste your GIPHY key",
      giphyNote: ar
        ? "يبحث Jarvis عن صور GIF ويجلبها من GIPHY بمفتاحك. ترى GIPHY عنوان IP وما تبحث عنه، ويجلب جهاز من تراسله صورة GIF التي ترسلها من GIPHY أيضًا. الرسائل نفسها لا تمر بـ GIPHY."
        : "Jarvis searches and fetches GIFs from GIPHY with your key. GIPHY sees your IP address and what you search, and the person you send a GIF to fetches it from GIPHY too. Messages themselves never go through GIPHY.",
      giphyGetKey: ar ? "احصل على مفتاح" : "Get a key",
      giphySave: ar ? "حفظ" : "Save",
      giphyRemove: ar ? "إزالة المفتاح" : "Remove key",
      giphySet: ar ? "المفتاح محفوظ" : "Key saved",
      giphyNone: ar ? "بلا مفتاح" : "No key",
      giphyInvalid: ar
        ? "هذا لا يبدو مفتاح GIPHY (حروف وأرقام فقط)."
        : "That doesn't look like a GIPHY key (letters and numbers only).",
      giphyFailed: ar ? "تعذّر حفظ المفتاح." : "Couldn't save the key.",
      title: ar ? "التعاون" : "Collaboration",
      intro: ar
        ? {
            before:
              "تواصل مع الناس عبر هويتهم في GitHub: بلا حساب Jarvis وبلا خادم Jarvis. المحادثات والمكالمات والغرف موجودة في ",
            people: "الأشخاص",
            and: " و",
            workspace: "مساحة العمل",
            after: "؛ وهذه الصفحة للإعداد.",
          }
        : {
            before:
              "Connect with people by their GitHub identity: no Jarvis account and no Jarvis server. Chat, calls and rooms live in ",
            people: "People",
            and: " and ",
            workspace: "Workspace",
            after: "; this page is setup.",
          },
      loading: ar ? "جارٍ التحميل…" : "Loading…",
      copy: ar ? "نسخ" : "Copy",
      copied: ar ? "تم النسخ" : "Copied",
      copyFailed: ar ? "تعذّر النسخ إلى الحافظة." : "Couldn't copy to the clipboard.",
      statusFailed: ar ? "تعذّرت قراءة حالة التعاون." : "Couldn't read collaboration status.",
      // Restart banner
      restartOwn: ar
        ? ["", "أعد تشغيل Jarvis", " لاستخدام تطبيق GitHub الخاص بك."]
        : ["", "Restart Jarvis", " to use your own GitHub app."],
      restartBuiltIn: ar
        ? ["", "أعد تشغيل Jarvis", " لاستخدام تطبيق GitHub المدمج."]
        : ["", "Restart Jarvis", " to use Jarvis's built-in GitHub app."],
      restartNow: ar ? "أعد التشغيل الآن" : "Restart now",
      restartFailed: ar ? "تعذّرت إعادة التشغيل." : "Couldn't restart.",
      // Your identity
      identity: ar ? "هويتك" : "Your identity",
      identitySub: ar
        ? "يتحقق الناس من أنك أنت فعلًا عبر حسابك العام في GitHub."
        : "People check that it's really you against your public GitHub account.",
      verified: ar ? "موثّق" : "Verified",
      keyNotPublished: ar ? "المفتاح غير منشور" : "Key not published",
      signedOut: ar ? "غير مسجّل الدخول" : "Signed out",
      waitingGithub: ar ? "بانتظار GitHub" : "Waiting for GitHub",
      notSetUp: ar ? "غير مُعدّ" : "Not set up",
      signOut: ar ? "تسجيل الخروج" : "Sign out",
      signOutFailed: ar ? "تعذّر تسجيل الخروج." : "Couldn't sign out.",
      deviceKey: ar ? "مفتاح الجهاز" : "Device key",
      onGithub: ar ? "على GitHub" : "On GitHub",
      published: ar ? "منشور كمفتاح توقيع على حسابك" : "Published as a signing key on your account",
      notPublished: ar
        ? "غير منشور؛ قد يكون مرتبطًا بحساب GitHub آخر"
        : "Not published: it may be attached to another GitHub account",
      open: ar ? "فتح ↗" : "Open ↗",
      signedOutBody: ar
        ? "سجّل الدخول مرة واحدة. ينشئ Jarvis مفتاحًا لهذا الماك وينشره على حسابك في GitHub، ليمكن التحقق من دعواتك."
        : "Sign in once. Jarvis creates a key for this Mac and publishes it on your GitHub account, so invites from you can be checked.",
      unconfiguredBody: ar
        ? "لا يوجد بعد تطبيق GitHub لتسجيل الدخول به. أضف معرّف العميل لتطبيق OAuth الخاص بك في «تطبيق GitHub» أدناه."
        : "Jarvis has no GitHub app to sign in with yet. Add your own OAuth app's Client ID under GitHub app below.",
      signIn: ar ? "تسجيل الدخول عبر GitHub" : "Sign in with GitHub",
      signInFailed: ar ? "تعذّر بدء تسجيل الدخول." : "Couldn't start sign-in.",
      enterCode: ar ? "أدخل هذا الرمز في GitHub" : "Enter this code on GitHub",
      copyCode: ar ? "نسخ الرمز" : "Copy code",
      openDevice: (where: string) => (ar ? `فتح ${where} ↗` : `Open ${where} ↗`),
      waitingApprove: ar ? "بانتظار موافقتك في GitHub." : "Waiting for you to approve on GitHub.",
      cancel: ar ? "إلغاء" : "Cancel",
      cancelFailed: ar ? "تعذّر الإلغاء." : "Couldn't cancel.",
      githubApp: ar ? "تطبيق GitHub" : "GitHub app",
      appBuiltIn: ar
        ? "يستخدم تطبيق GitHub المدمج في Jarvis"
        : "Using Jarvis's built-in GitHub app",
      appOwn: ar ? "يستخدم تطبيق GitHub الخاص بك" : "Using your own GitHub app",
      appNone: ar ? "لا يوجد تطبيق GitHub بعد" : "No GitHub app yet",
      appBuiltInNote: ar
        ? "معظم الناس لا يغيّرون هذا أبدًا. استخدم تطبيقك فقط إن طلبت شركتك ذلك."
        : "Most people never change this. Use your own only if your company requires it.",
      appNoneNote: ar
        ? "أنشئ تطبيق OAuth في GitHub مع تفعيل «Device flow»، ثم الصق معرّف العميل هنا."
        : "Create a GitHub OAuth app with device flow turned on, then paste its Client ID here.",
      appPlaceholder: ar
        ? "معرّف العميل لتطبيق OAuth، مثل Ov23li…"
        : "Your OAuth app Client ID, e.g. Ov23li…",
      appAria: ar
        ? "معرّف العميل لتطبيق GitHub OAuth الخاص بك"
        : "Your own GitHub OAuth app Client ID",
      useApp: ar ? "استخدم هذا التطبيق" : "Use this app",
      useBuiltIn: ar ? "استخدم التطبيق المدمج" : "Use the built-in app",
      badClientId: ar ? "هذا ليس معرّف عميل." : "That isn't a Client ID.",
      saveFailed: ar
        ? "تعذّر حفظ الإعداد في jarvis.yaml."
        : "Couldn't save the setting to jarvis.yaml.",
      // How people reach you
      network: ar ? "كيف يصل إليك الناس" : "How people reach you",
      networkSub: ar
        ? "يجد Jarvis لدى جهات اتصالك جهازك بهذه الطريقة. ثم تمر المحادثات والمكالمات والملفات بينكم مباشرة ومشفّرة."
        : "Your contacts' Jarvis finds yours this way. Chat, calls and files then go directly between you, encrypted.",
      methodAria: ar ? "طريقة الاتصال" : "Connection method",
      chip: {
        connected: ar ? "متصل" : "Connected",
        connecting: ar ? "جارٍ الاتصال…" : "Connecting…",
        offline: ar ? "غير متصل" : "Offline",
        replaced: ar ? "Jarvis آخر يستخدم هويتك" : "Another Jarvis took over",
        settingUp: ar ? "جارٍ الإعداد…" : "Setting up…",
        removing: ar ? "جارٍ الحذف…" : "Removing…",
        checking: ar ? "جارٍ التحقق…" : "Checking…",
        notSetUp: ar ? "غير مُعدّ" : "Not set up",
        notConnected: ar ? "غير متصل (سجّل الدخول أولًا)" : "Not connected (sign in first)",
        invalid: ar ? "إعداد غير صالح" : "Setting not valid",
      },
      recommended: ar ? "موصى به" : "Recommended",
      cfTitle: ar ? "مُرحِّل Cloudflare" : "Cloudflare relay",
      cfDesc: ar
        ? "مُرحِّلك المجاني الخاص. يعمل من أي مكان؛ لا شيء لتثبيته."
        : "Your own free relay. Works from anywhere; nothing to install.",
      tsTitle: "Tailscale",
      tsDesc: ar
        ? "مباشرة عبر شبكتك في Tailscale. للأشخاص الذين تشاركهم هذا الماك."
        : "Direct over your tailnet. For people you share this Mac with.",
      customTitle: ar ? "مُرحِّل مخصّص" : "Custom relay",
      customDesc: ar ? "عنوان مُرحِّل فريقك أو شركتك." : "Your team's or company's relay address.",
      // Cloudflare: not set up
      cfStep1: ar ? "افتح Cloudflare وسجّل الدخول" : "Open Cloudflare and sign in",
      cfStep1Note: ar
        ? "أنشئ حسابًا مجانيًا إن لم يكن لديك واحد. لا حاجة لبطاقة."
        : "Create a free account if you don't have one. No card needed.",
      openCloudflare: ar ? "فتح Cloudflare ↗" : "Open Cloudflare ↗",
      cfStep2: ar ? "أنشئ مفتاح وصول لـ Jarvis" : "Create an access key for Jarvis",
      cfStep2Note: (manual: string) =>
        ar
          ? [
              "تُفتح الصفحة والاسم والصلاحيات معبّأة مسبقًا. أضف أيضًا صلاحية ",
              manual,
              " بنفسك (لا يمكن تعبئتها لك)؛ بدونها يبقى بديل المكالمات متوقفًا. ثم اضغط ",
              "Create",
              " وانسخ المفتاح.",
            ]
          : [
              "The page opens with the name and permissions already filled in. Also add the ",
              manual,
              " permission by hand (it can't be filled in for you); without it the call fallback stays off. Then click ",
              "Create",
              " and copy the key.",
            ],
      createKey: ar ? "إنشاء المفتاح ↗" : "Create the key ↗",
      cfStep3: ar ? "الصق المفتاح" : "Paste the key",
      keyPlaceholder: ar ? "الصق مفتاح الوصول من Cloudflare" : "Paste the Cloudflare access key",
      keyAria: ar ? "مفتاح الوصول من Cloudflare" : "Cloudflare access key",
      setUp: ar ? "أعدّ مُرحِّلي" : "Set up my relay",
      keyNote: ar
        ? "يستخدم Jarvis المفتاح مرة واحدة لإعداد مُرحِّلك ثم ينساه. لا يُحفظ أي شيء ذو صلاحيات على هذا الماك."
        : "Jarvis uses the key once to set up your relay, then forgets it. Nothing powerful is stored on this Mac.",
      signInFirst: ar
        ? "سجّل الدخول عبر GitHub أولًا: عنوان مُرحِّلك يُصنع من اسمك في GitHub."
        : "Sign in with GitHub first: your relay's address is made from your GitHub name.",
      // Cloudflare: setting up / removing
      ck: {
        keyWorking: ar ? "جارٍ التحقق من المفتاح…" : "Checking the key…",
        keyTodo: ar ? "التحقق من المفتاح" : "Checking the key",
        keyDone: (account?: string) =>
          account === undefined
            ? ar
              ? "تم التحقق من المفتاح"
              : "Key checked"
            : ar
              ? `تم التحقق من المفتاح: الحساب «${account}»`
              : `Key checked: account "${account}"`,
        deployWorking: ar ? "جارٍ نشر المُرحِّل…" : "Deploying the relay…",
        deployTodo: ar ? "نشر المُرحِّل" : "Deploying the relay",
        deployDone: ar ? "نُشر المُرحِّل باسم " : "Relay deployed as ",
        turnWorking: ar ? "جارٍ تشغيل بديل المكالمات…" : "Turning on the call fallback…",
        turnTodo: ar ? "تشغيل بديل المكالمات" : "Turning on the call fallback",
        turnDone: ar ? "بديل المكالمات يعمل" : "Call fallback on",
        turnOff: ar ? "بديل المكالمات متوقف" : "Call fallback off",
        testWorking: ar ? "جارٍ اختبار الاتصال…" : "Testing the connection…",
        testTodo: ar ? "اختبار الاتصال" : "Testing the connection",
        testDone: (ms: string) => (ar ? `تم اختبار الاتصال · ${ms}` : `Connection tested · ${ms}`),
        forgetTodo: ar ? "نسيان المفتاح" : "Forgetting the key",
        forgetDone: ar ? "نُسي المفتاح" : "Key forgotten",
        removeWorking: ar ? "جارٍ حذف المُرحِّل…" : "Removing the relay…",
        removeTodo: ar ? "حذف المُرحِّل" : "Removing the relay",
        removeDone: ar ? "حُذف المُرحِّل" : "Relay removed",
      },
      chooseAccount: ar
        ? "يمكن لهذا المفتاح استخدام عدة حسابات في Cloudflare. اختر الحساب لمُرحِّلك."
        : "This key can use several Cloudflare accounts. Choose the one for your relay.",
      tryAgain: ar ? "حاول مجددًا" : "Try again",
      testAgain: ar ? "اختبر الاتصال مجددًا" : "Test the connection again",
      pendingRelay: ar
        ? "نُشر مُرحِّلك في Cloudflare لكن اختبار الاتصال لم ينجح بعد. اختبره مجددًا؛ لا حاجة إلى مفتاح."
        : "Your relay is deployed on Cloudflare, but the connection test hasn't passed yet. Test it again; no key needed.",
      partial: ar
        ? "رُفع المُرحِّل إلى حسابك؛ إعداد جديد أو «احذف مُرحِّلي» ينظّفه."
        : "The relay was uploaded to your account; a new setup or “Remove my relay” cleans it up.",
      cloudflareSays: (detail: string) => (ar ? `Cloudflare: ${detail}` : `Cloudflare: ${detail}`),
      // Cloudflare: connected
      relayOnCloudflare: ar ? "مُرحِّلك على Cloudflare" : "Your relay on Cloudflare",
      setUpAt: (when: string) => (ar ? `أُعدّ ${when}` : `set up ${when}`),
      today: (time: string) => (ar ? `اليوم في ${time}` : `today at ${time}`),
      onDay: (day: string) => (ar ? `في ${day}` : `on ${day}`),
      test: ar ? "اختبار" : "Test",
      testing: ar ? "جارٍ الاختبار…" : "Testing…",
      latency: ar ? "زمن الاستجابة" : "Latency",
      ms: (n: number) => (ar ? `${n} مللي ثانية` : `${n} ms`),
      unknown: "—",
      callFallback: ar ? "بديل المكالمات" : "Call fallback",
      on: ar ? "يعمل" : "On",
      off: ar ? "متوقف" : "Off",
      turnWhy: {
        "no-permission": ar
          ? "المفتاح بلا صلاحية Realtime: Edit"
          : "The key had no Realtime: Edit permission",
        "not-available": ar
          ? "غير متاح في خطة Cloudflare هذه"
          : "Not available on this Cloudflare plan",
        failed: ar ? "لم يشغّله Cloudflare" : "Cloudflare didn't turn it on",
      },
      accessKey: ar ? "مفتاح الوصول" : "Access key",
      forgotten: ar ? "منسي" : "Forgotten",
      learnNew: ar
        ? "تعرف جهات اتصالك العنوان الجديد تلقائيًا عند اتصالكم التالي."
        : "Contacts learn a new address automatically the next time you connect.",
      removeRelay: ar ? "احذف مُرحِّلي" : "Remove my relay",
      removeNeedsKey: ar
        ? "لحذف مُرحِّلك يحتاج Jarvis مفتاح وصول مرة أخرى. أنشئ واحدًا من «إنشاء المفتاح»، واستخدمه مرة، ثم احذفه من Cloudflare."
        : "To remove your relay, Jarvis needs an access key again. Create one with “Create the key”, use it once, then delete it in Cloudflare.",
      turnLeft: ar
        ? "حُذف المُرحِّل، لكن تعذّر حذف مفتاح TURN «jarvis-relay»؛ احذفه من لوحة Cloudflare."
        : "The relay is gone, but its TURN key “jarvis-relay” couldn't be deleted; delete it in the Cloudflare dashboard.",
      testFailed: {
        timeout: ar ? "لا رد من المُرحِّل." : "No answer from the relay.",
        refused: ar ? "تعذّر الاتصال بالمُرحِّل." : "Couldn't connect to the relay.",
        "not-a-relay": ar
          ? "أجاب هذا العنوان، لكنه ليس مُرحِّل Jarvis."
          : "That address answered, but it isn't a Jarvis relay.",
        "no-relay": ar ? "لا يوجد مُرحِّل مُعدّ." : "No relay is set up.",
        "invalid-url": ar
          ? "هذا ليس عنوان مُرحِّل. يبدو مثل wss://relay.example.com"
          : "That isn't a relay address. It looks like wss://relay.example.com",
      },
      reachable: (ms: string) => (ar ? `يمكن الوصول · ${ms}` : `Reachable · ${ms}`),
      saved: ar ? "حُفظ؛ هذا هو مُرحِّلك الآن" : "Saved; this is your relay now",
      // Tailscale
      // With a name: [before, name, after] (the name is drawn as code); without: one part.
      tsRunningMeta: (host?: string) =>
        ar
          ? host === undefined
            ? ["Tailscale يعمل · يستمع Jarvis على Tailscale فقط، وليس على Wi-Fi أو الإنترنت"]
            : [
                "Tailscale يعمل · هذا الماك هو ",
                host,
                " · يستمع Jarvis على Tailscale فقط، وليس على Wi-Fi أو الإنترنت",
              ]
          : host === undefined
            ? [
                "Tailscale is running · Jarvis listens only on Tailscale, never on Wi-Fi or the internet",
              ]
            : [
                "Tailscale is running · this Mac is ",
                host,
                " · Jarvis listens only on Tailscale, never on Wi-Fi or the internet",
              ],
      tsStep1: ar ? "شارك هذا الماك مع كل شخص" : "Share this Mac with each person",
      tsStep1Note: ar
        ? [
            "في Tailscale، افتح هذا الماك واختر ",
            "Share…",
            ". شارك هذا الماك فقط؛ لا تدعُهم إلى شبكتك كلها.",
          ]
        : [
            "In Tailscale, open this Mac and choose ",
            "Share…",
            ". Share only this Mac; don't invite them to your whole network.",
          ],
      openTailscale: ar ? "فتح Tailscale ↗" : "Open Tailscale ↗",
      tsStep2: ar ? "قيّد ما يمكنهم الوصول إليه" : "Limit what they can reach",
      tsStep2Note: ar
        ? 'في Tailscale ← Access controls، ضع هذين السطرين داخل "grants": [ ... ] مكان القاعدة الافتراضية التي تسمح بكل شيء {"src":["*"],"dst":["*"],"ip":["*"]}، وإلا بقي من تشاركهم يصلون إلى كل منفذ. هكذا يصلون إلى Jarvis فقط.'
        : 'In Tailscale → Access controls, put these inside "grants": [ ... ], replacing the default allow-all grant {"src":["*"],"dst":["*"],"ip":["*"]}; otherwise people you share with still reach every port. Then they reach only Jarvis.',
      showRule: ar ? "عرض القاعدة" : "Show the rule",
      ruleComment: (mac?: string) =>
        mac === undefined
          ? '// inside "grants": you keep full access; shared people reach only Jarvis'
          : `// inside "grants": you keep full access; shared people reach only Jarvis on ${mac}`,
      tsUse: ar ? "استخدم Tailscale" : "Use Tailscale",
      tsUseNote: ar
        ? "يتحقق Jarvis من أن Tailscale يعمل، ثم ينتقل إليه."
        : "Jarvis checks that Tailscale is running, then switches to it.",
      copyRule: ar ? "نسخ القاعدة" : "Copy rule",
      ruleWarning: ar
        ? "بدون القاعدة، يمكن لمن تشاركهم هذا الماك الوصول إلى كل تطبيق عليه يستمع على الشبكة، لا Jarvis وحده."
        : "Without the rule, people you share this Mac with can reach every app on it that listens on the network, not just Jarvis.",
      tsNotRunning: ar ? "Tailscale لا يعمل" : "Tailscale isn't running",
      tsNotRunningNote: ar
        ? "ثبّت Tailscale وسجّل الدخول، ثم تحقق مجددًا."
        : "Install Tailscale and sign in, then check again.",
      tsPortBusy: (port: number) => (ar ? `المنفذ ${port} مشغول` : `Port ${port} is in use`),
      tsPortBusyNote: ar
        ? "يستخدم تطبيق آخر على هذا الماك هذا المنفذ. أغلقه، ثم تحقق مجددًا."
        : "Another app on this Mac is using it. Close that app, then check again.",
      getTailscale: ar ? "تنزيل Tailscale ↗" : "Get Tailscale ↗",
      checkAgain: ar ? "تحقق مجددًا" : "Check again",
      // Custom
      relayAddress: ar ? "عنوان المُرحِّل" : "Relay address",
      relayAddressNote: ar
        ? "اطلبه ممن يدير مُرحِّل فريقك."
        : "Ask whoever runs your team's relay for it.",
      save: ar ? "حفظ" : "Save",
      // Errors, by code (collab-network-settings.ts and cloudflare-relay.ts)
      errors: {
        network: ar
          ? "تعذّر الوصول إلى Cloudflare. تحقق من اتصالك وحاول مجددًا."
          : "Couldn't reach Cloudflare. Check your connection and try again.",
        "bad-key": ar
          ? "لم يقبل Cloudflare هذا المفتاح. أنشئ مفتاحًا جديدًا من الخطوة 2 والصقه مجددًا."
          : "Cloudflare didn't accept that key. Create a new one in step 2 and paste it again.",
        "no-account": ar
          ? "لا يرى هذا المفتاح أي حساب في Cloudflare. تأكد أنه أُنشئ لحسابك."
          : "That key can't see a Cloudflare account. Make sure it was created for your account.",
        "wrong-account": ar
          ? "لا يرى هذا المفتاح حساب Cloudflare الذي يحمل مُرحِّلك. استخدم مفتاحًا لذلك الحساب."
          : "That key can't see the Cloudflare account that holds your relay. Use a key for that account.",
        "relay-refused": ar
          ? "نُشر المُرحِّل لكنه رفض تسجيل دخول Jarvis. أزله ثم أعِد إعداده."
          : "The relay is deployed, but it refused Jarvis's sign-in. Remove it, then set it up again.",
        "several-accounts": ar
          ? "اختر حساب Cloudflare لمُرحِّلك."
          : "Choose the Cloudflare account for your relay.",
        "no-permission": ar
          ? "ينقص المفتاحَ صلاحيةٌ. أنشئه مجددًا من الخطوة 2 لتُعبّأ الصلاحيات."
          : "The key is missing a permission. Create it again from step 2 so the permissions are filled in.",
        "no-subdomain": ar
          ? "تعذّر على Cloudflare منح حسابك عنوان workers.dev. افتح Workers في لوحة Cloudflare مرة، ثم حاول مجددًا."
          : "Cloudflare couldn't give your account a workers.dev address. Open Workers in the Cloudflare dashboard once, then try again.",
        "upload-failed": ar
          ? "رفض Cloudflare المُرحِّل. حاول مجددًا بعد دقيقة."
          : "Cloudflare refused the relay. Try again in a minute.",
        "enable-failed": ar
          ? "نُشر المُرحِّل لكن تعذّر تشغيله على workers.dev. حاول مجددًا."
          : "The relay is deployed but couldn't be turned on at workers.dev. Try again.",
        unreachable: ar
          ? "نُشر المُرحِّل، لكن تعذّر على Jarvis الوصول إليه بعد. قد يستغرق عنوان جديد بضع دقائق؛ حاول مجددًا بعد قليل."
          : "The relay is deployed, but Jarvis couldn't reach it yet. A new address can take a few minutes; try again shortly.",
        "dns-not-ready": ar
          ? "لا يستطيع جهاز الماك البحث عن العنوان الجديد بعد (ذاكرة DNS المؤقتة). حاول مجددًا بعد بضع دقائق، أو امسح ذاكرة DNS."
          : "Your Mac can't look up the new address yet (DNS cache). Try again in a few minutes, or flush DNS.",
        "dns-not-published": ar
          ? "نُشر المُرحِّل، لكن Cloudflare لم ينشر عنوانه الجديد بعد. حاول مجددًا بعد بضع دقائق."
          : "The relay is deployed, but Cloudflare hasn't published its new address yet. Try again in a few minutes.",
        "remove-failed": ar
          ? "تعذّر على Cloudflare حذف المُرحِّل. حاول مجددًا."
          : "Cloudflare couldn't remove the relay. Try again.",
        busy: ar ? "تغيير آخر ما زال قيد التنفيذ." : "Another change is still running.",
        "signed-out": ar ? "سجّل الدخول عبر GitHub أولًا." : "Sign in with GitHub first.",
        "no-worker": ar
          ? "لا يحتوي هذا الإصدار من Jarvis على مُرحِّل للرفع. أعد تثبيت Jarvis."
          : "This copy of Jarvis has no relay to upload. Reinstall Jarvis.",
        "write-failed": ar
          ? "تعذّر حفظ الإعداد في jarvis.yaml."
          : "Couldn't save the setting to jarvis.yaml.",
        "invalid-url": ar
          ? "هذا ليس عنوان مُرحِّل. يبدو مثل wss://relay.example.com"
          : "That isn't a relay address. It looks like wss://relay.example.com",
        "not-set-up": ar ? "لم يُعدّ مُرحِّل Cloudflare بعد." : "The Cloudflare relay isn't set up yet.",
        "tailscale-not-running": ar ? "Tailscale لا يعمل." : "Tailscale isn't running.",
        "port-busy": ar ? "المنفذ مشغول." : "The port is in use.",
        "invalid-client-id": ar ? "هذا ليس معرّف عميل." : "That isn't a Client ID.",
        unknown: ar ? "تعذّر إكمال ذلك." : "That didn't work.",
      } as Record<string, string>,
      switchFailed: ar ? "تعذّر تغيير طريقة الاتصال." : "Couldn't change the connection method.",
      // Availability
      availability: ar ? "التوفّر" : "Availability",
      dnd: ar ? "عدم الإزعاج" : "Do Not Disturb",
      dndNote: ar
        ? "لا ترنّ المكالمات؛ ويرى المتصلون أنك غير متاح. وتصل الرسائل بهدوء."
        : "Calls don't ring; callers see that you're unavailable. Messages still arrive quietly.",
      dndFailed: ar ? "تعذّر تغيير عدم الإزعاج." : "Couldn't change Do Not Disturb.",
      // Blocked people
      blocked: ar ? "المحظورون" : "Blocked people",
      blockedSub: ar
        ? "لا يمكنهم مراسلتك أو الاتصال بك أو دخول غرفك، ولا يُخبَرون بذلك."
        : "They can't message, call or join your rooms, and they aren't told.",
      historyKept: ar ? "سجلّ المحادثة محفوظ" : "Chat history kept",
      noBlocked: ar ? "لا أحد محظور." : "Nobody is blocked.",
      unblock: ar ? "إلغاء الحظر" : "Unblock",
      unblockFailed: ar ? "تعذّر إلغاء الحظر." : "Couldn't unblock.",
      // Advanced
      advanced: ar ? "متقدم" : "Advanced",
      guard: ar
        ? "يمكن لوكلاء الغرف استخدام مجلد Claude الافتراضي"
        : "Room agents may use your default Claude folder",
      guardNote: ar
        ? "عند الإيقاف: يمنح Jarvis وكلاء الغرف مجلد إعدادات Claude خاصًا بهم. شغّله فقط إن احتاج وكلاؤك إعدادات Claude العامة."
        : "Off: Jarvis gives room agents their own Claude settings folder. Turn on only if your agents need your global Claude settings.",
    };
  },

  // People: read-only sharing of a session or terminal (people-share.ts).
  peopleShareUi: (language: "ar" | "en") => {
    const ar = language === "ar";
    return {
      shareView: ar ? "مشاركة العرض" : "Share view",
      shareTitle: ar ? "شارك عرضًا للقراءة فقط" : "Share a view (read only)",
      shareEmpty: ar ? "لا توجد جلسات أو طرفيات للمشاركة." : "No sessions or terminals to share.",
      agentSession: ar ? "جلسة وكيل" : "Agent session",
      terminal: ar ? "طرفية" : "Terminal",
      sharing: (title: string, who: string) =>
        ar ? `مشاركة ${title} مع ${who}` : `Sharing ${title} with ${who}`,
      stop: ar ? "إيقاف" : "Stop",
      isSharing: (who: string, title: string) =>
        ar ? `${who} يشارك ${title} (للقراءة فقط)` : `${who} is sharing ${title} (read only)`,
      open: ar ? "فتح" : "Open",
      close: ar ? "إغلاق" : "Close",
      stopViewing: ar ? "إيقاف المشاهدة" : "Stop viewing",
      stopped: ar ? "توقفت المشاركة" : "Sharing stopped",
      loading: ar ? "جارٍ التحميل…" : "Loading…",
      sectionTitle: ar ? "المشاركة للقراءة فقط" : "Read-only sharing",
      none: ar ? "لا توجد مشاركات." : "Nothing shared.",
      failed: ar ? "تعذّر إكمال ذلك." : "That didn't work.",
    };
  },

  // People: what I sent a contact's agent and what came back (people-outgoing.ts).
  peopleOutgoingUi: (language: "ar" | "en") => {
    const ar = language === "ar";
    return {
      toAgent: (who: string, text: string): string =>
        ar ? `إلى وكيل ${who}: ${text}` : `To ${who}'s agent: ${text}`,
      editFor: (who: string, title: string): string =>
        ar ? `تعديل لـ ${who}: ${title}` : `Edit for ${who}: ${title}`,
      /** Their Jarvis dropped it before the owner saw it; `reason` is the code it sent. */
      refused: (who: string, reason: string): string => {
        const why: Record<string, [string, string]> = {
          "no-access": ["you don't have access to this project", "ليس لديك وصول إلى هذا المشروع"],
          "no-project": ["that project isn't set up on their side", "هذا المشروع غير مُعدّ لديه"],
          empty: ["the request was empty", "كان الطلب فارغًا"],
          expired: ["it expired (your role changed)", "انتهت صلاحيته (تغيّر دورك)"],
        };
        const w = why[reason] ?? ["it was refused", "رُفض"];
        return ar ? `رفضه Jarvis لدى ${who}: ${w[1]}` : `${who}'s Jarvis declined: ${w[0]}`;
      },
      noAnswer: (who: string): string =>
        ar
          ? `لا رد من Jarvis لدى ${who} — قد يحتاج إلى التحديث`
          : `No answer from ${who}'s Jarvis — they may need to update`,
      requestTo: (who: string, text: string): string =>
        ar ? `طلب إلى ${who}: ${text}` : `Request to ${who}: ${text}`,
      reply: ar ? "ردّ الوكيل" : "Agent reply",
      states: {
        "in-chat": ar ? "يرد في المحادثة" : "answering in chat",
        refused: ar ? "مرفوض" : "refused",
        "no-answer": ar ? "لا رد" : "no answer",
        sent: ar ? "أُرسل" : "sent",
        replied: ar ? "ردّ" : "replied",
        declined: ar ? "رُفض" : "declined",
        applied: ar ? "طُبّق" : "applied",
        rejected: ar ? "مرفوض" : "rejected",
        failed: ar ? "فشل" : "failed",
      } as Record<string, string>,
    };
  },

  // The Workspace Room tab (room-view.ts). Logins, titles and paths are wrapped in <bdi> there.
  roomUi: (language: "ar" | "en") => {
    const ar = language === "ar";
    return {
      room: ar ? "الغرفة" : "Room",
      openRoomTip: ar ? "افتح غرفة المشروع" : "Open the project's room",
      loading: ar ? "جارٍ التحميل…" : "Loading…",
      noRemote: ar
        ? "الغرف تحتاج إلى مستودع git بعنوان remote. أضف origin لهذا المشروع ثم أعد فتح هذه التبويبة."
        : "Rooms need a git remote. Add an origin to this project's repository, then reopen this tab.",
      noRoomTitle: ar ? "لا توجد غرفة لهذا المشروع بعد" : "No room for this project yet",
      noRoomHint: ar
        ? "أنشئ غرفة لتتحدث مع فريقك ووكلائهم هنا."
        : "Create one to talk with your team and their agents here.",
      titlePlaceholder: ar ? "عنوان الغرفة" : "Room title",
      createRoom: ar ? "إنشاء غرفة" : "Create room",
      giveTitle: ar ? "أعطِ الغرفة عنوانًا." : "Give the room a title.",
      joinRooms: (who: string): string => (ar ? `انضم إلى غرف ${who}` : `Join ${who}'s rooms`),
      hostedByYou: ar ? "تستضيفها أنت" : "Hosted by you",
      hostedBy: (who: string): string => (ar ? `يستضيفها ${who}` : `hosted by ${who}`),
      online: ar ? "متصل" : "online",
      offline: ar ? "غير متصل" : "offline",
      hostOffline: ar ? "المضيف غير متصل — سجل للقراءة فقط" : "host offline — read-only history",
      postingOff: (who: string): string =>
        ar ? `النشر متوقف حتى يعود ${who}` : `Posting is off until ${who} is back online`,
      notAllowed: (who: string): string =>
        ar
          ? `لم يعد لديك وصول إلى غرف ${who} لهذا المشروع`
          : `You no longer have access to ${who}'s rooms for this project`,
      notAllowedPosting: ar ? "النشر غير متاح" : "Posting is not available",
      restartAgents: ar
        ? "أعد تشغيل الوكيل ليلتقط تغييرات الغرفة"
        : "restart agent to pick up room changes",
      roomPicker: ar ? "الغرفة" : "Room",
      closed: ar ? "مغلقة" : "closed",
      moreContacts: (n: number): string => (ar ? `${n} أخرى…` : `${n} more…`),
      untitled: ar ? "غرفة بلا عنوان" : "Untitled room",
      noMessages: ar ? "لا رسائل بعد." : "No messages yet.",
      agentTag: ar ? "وكيل" : "AGENT",
      me: ar ? "أنا" : "me",
      you: ar ? "(أنت)" : "(you)",
      myAgent: ar ? "وكيلي" : "my agent",
      agentOf: (who: string): string => (ar ? `وكيل ${who}` : `${who}'s agent`),
      postAsMe: ar ? "انشر باسمي" : "Post as me",
      post: ar ? "نشر" : "Post",
      postTo: (title: string): string => (ar ? `انشر في ${title}` : `Post to ${title}`),
      tooLong: (n: number): string =>
        ar ? `الرسائل لا تتجاوز ${n} حرف.` : `Messages are at most ${n} characters.`,
      couldNotSend: ar ? "تعذر الإرسال." : "Couldn't send.",
      couldNotRead: ar ? "تعذرت قراءة الغرفة." : "Couldn't read the room.",
      couldNotCreate: ar ? "تعذر إنشاء الغرفة." : "Couldn't create the room.",
      leaveRooms: (who: string): string => (ar ? `غادر غرف ${who}` : `Leave ${who}'s rooms`),
      confirmLeave: (who: string): string =>
        ar ? `مغادرة غرف ${who} لهذا المشروع؟` : `Leave ${who}'s rooms for this project?`,
      couldNotLeave: ar ? "تعذرت المغادرة." : "Couldn't leave.",
      couldNotJoin: (why: string): string =>
        ar ? `تعذر الانضمام: ${why}.` : `Couldn't join: ${why}.`,
      tasks: ar ? "المهام" : "Tasks",
      doing: ar ? "قيد التنفيذ" : "Doing",
      todo: ar ? "للتنفيذ" : "To do",
      done: ar ? "منجزة" : "Done",
      unclaimed: ar ? "غير مُسندة" : "unclaimed",
      blocked: ar ? "محجوبة" : "blocked",
      noTasks: ar ? "لا مهام." : "No tasks.",
      members: ar ? "الأعضاء" : "Members",
      host: ar ? "المضيف" : "host",
      agent: ar ? "وكيل" : "agent",
    };
  },

  // The People view (list | conversation | profile). Logins and names are never part of these
  // strings' fixed text where avoidable; the view wraps them in <bdi>.
  peopleUi: (language: "ar" | "en") => {
    const ar = language === "ar";
    return {
      // ---- beta 2: Slack-style chat ----
      fmtBold: ar ? "عريض (⌘B)" : "Bold (⌘B)",
      fmtItalic: ar ? "مائل (⌘I)" : "Italic (⌘I)",
      fmtUnderline: ar ? "تسطير (⌘U)" : "Underline (⌘U)",
      fmtStrike: ar ? "يتوسطه خط" : "Strikethrough",
      fmtLink: ar ? "رابط" : "Link",
      fmtOl: ar ? "قائمة مرقّمة" : "Numbered list",
      fmtUl: ar ? "قائمة نقطية" : "Bulleted list",
      fmtQuote: ar ? "اقتباس" : "Quote",
      fmtCode: ar ? "شيفرة" : "Code",
      fmtCodeBlock: ar ? "كتلة شيفرة" : "Code block",
      formatting: ar ? "التنسيق" : "Formatting",
      showFormatting: ar ? "إظهار التنسيق" : "Show formatting",
      hideFormatting: ar ? "إخفاء التنسيق" : "Hide formatting",
      emoji: ar ? "رموز تعبيرية" : "Emoji",
      gif: "GIF",
      mention: ar ? "إشارة" : "Mention",
      recordVideo: ar ? "تسجيل مقطع فيديو" : "Record video clip",
      recordVoice: ar ? "تسجيل رسالة صوتية" : "Record voice message",
      commands: ar ? "الأوامر" : "Commands",
      sendLater: ar ? "إرسال لاحقًا" : "Send later",
      searchEmoji: ar ? "ابحث عن رمز" : "Search emoji",
      frequent: ar ? "الأكثر استخدامًا" : "Frequent",
      frequentlyUsed: ar ? "الأكثر استخدامًا" : "Frequently used",
      emojiCat: (c: string): string => {
        const m: Record<string, [string, string]> = {
          smileys: ["Smileys", "الوجوه"],
          people: ["People", "الأشخاص"],
          nature: ["Nature", "الطبيعة"],
          food: ["Food", "الطعام"],
          objects: ["Objects", "الأشياء"],
          symbols: ["Symbols", "الرموز"],
        };
        const l = m[c];
        return l === undefined ? c : ar ? l[1] : l[0];
      },
      noEmoji: ar ? "لا رموز مطابقة" : "No matching emoji",
      searchGifs: ar ? "ابحث عن GIF" : "Search GIFs",
      gifTrending: ar ? "الرائج" : "Trending",
      gifReactions: ar ? "ردود الفعل" : "Reactions",
      gifThanks: ar ? "شكرًا" : "Thanks",
      gifNote: ar ? "عمليات البحث تذهب إلى خدمة GIF" : "Searches go to the GIF service",
      gifNoKey: ar
        ? "تحتاج صور GIF إلى مفتاح GIPHY API خاص بك. أضفه من الإعدادات ← التعاون ← الدردشة."
        : "GIFs need your own GIPHY API key. Add it in Settings → Collaboration → Chat.",
      gifOpenSettings: ar ? "افتح الإعدادات" : "Open Settings",
      gifBadKey: ar
        ? "رفضت GIPHY المفتاح. راجعه في الإعدادات ← التعاون."
        : "GIPHY refused the key. Check it in Settings → Collaboration.",
      gifFailed: ar ? "تعذّر الوصول إلى خدمة GIF." : "Couldn't reach the GIF service.",
      gifNone: ar ? "لا صور GIF" : "No GIFs found",
      gifLoading: ar ? "جارٍ التحميل…" : "Loading…",
      laterIn30: ar ? "بعد 30 دقيقة" : "In 30 minutes",
      laterTomorrow: ar ? "غدًا الساعة 9:00" : "Tomorrow at 9:00",
      laterOnline: (who: string): string => (ar ? `عندما يتصل ${who}` : `When ${who} is online`),
      laterCustom: ar ? "وقت مخصص…" : "Custom time…",
      laterPick: ar ? "اختر الوقت" : "Pick a time",
      schedule: ar ? "جدولة" : "Schedule",
      scheduledFor: (time: string): string => (ar ? `مجدولة لـ ${time}` : `Scheduled for ${time}`),
      scheduledOnline: (who: string): string =>
        ar ? `تُرسل عندما يتصل ${who}` : `Sends when ${who} is online`,
      scheduledTitle: ar ? "رسائل مجدولة" : "Scheduled messages",
      laterPast: ar ? "اختر وقتًا في المستقبل." : "Pick a time in the future.",
      slashCall: ar ? "ابدأ مكالمة صوتية" : "Start a voice call",
      slashShare: ar ? "شارك عرضًا لجلسة أو طرفية" : "Share a view of a session or terminal",
      slashPropose: ar ? "اقترح تعديلًا على هذا المشروع" : "Propose an edit to this project",
      slashAsk: (who: string): string =>
        ar ? `اسأل وكيل ${who} شيئًا` : `Ask ${who}'s agent something`,
      slashRequest: (who: string): string =>
        ar
          ? `اطلب شيئًا من ${who} (وكيله، أو تغييرًا يطبّقه)`
          : `Ask ${who} for something (their agent, or a change to apply)`,
      slashSnippet: ar ? "أرسل مقتطف شيفرة" : "Send a code snippet",
      slashDirectOnly: ar ? "في المحادثات الفردية فقط" : "Only in a 1:1 conversation",
      recording: ar ? "جارٍ التسجيل" : "Recording",
      stopRecording: ar ? "إيقاف وإرسال" : "Stop and send",
      cancelRecording: ar ? "إلغاء التسجيل" : "Cancel recording",
      micDenied: ar
        ? "لا يستطيع Jarvis استخدام الميكروفون أو الكاميرا. اسمح له من إعدادات النظام ← الخصوصية."
        : "Jarvis can't use the microphone or camera. Allow it in System Settings → Privacy.",
      clipNeedsOnline: ar
        ? "تُرسل المقاطع كملفات: يجب أن تكونا متصلين، ويقبلها الطرف الآخر ليشغّلها."
        : "Clips go as files: you both need to be online, and they accept it to play it.",
      clipTooBig: ar ? "المقطع كبير جدًا للإرسال." : "That clip is too large to send.",
      attachmentsDropped: (n: number): string =>
        ar
          ? `${n} من المرفقات كانت لمحادثة أخرى ولم تُرسل.`
          : `${n} ${n === 1 ? "file was" : "files were"} for another chat and ${n === 1 ? "wasn't" : "weren't"} sent.`,
      fileEmpty: ar ? "الملف فارغ، ولا يمكن إرساله." : "That file is empty and can't be sent.",
      openConversationFirst: ar ? "افتح محادثة أولًا." : "Open a conversation first.",
      removeAttachment: ar ? "إزالة المرفق" : "Remove attachment",
      fileTooBig: ar
        ? "الملف أكبر من 25 ميغابايت، الحد الأقصى للإرسال."
        : "That file is over 25 MiB, the limit for sending.",
      typing: (who: string): string => (ar ? `${who} يكتب…` : `${who} is typing…`),
      typingMany: ar ? "عدة أشخاص يكتبون…" : "Several people are typing…",
      react: ar ? "تفاعل" : "React",
      addReaction: ar ? "أضف تفاعلًا" : "Add reaction",
      reactedWith: (who: string, emoji: string): string =>
        ar ? `${who} تفاعل بـ ${emoji}` : `${who} reacted with ${emoji}`,
      replyThread: ar ? "الرد في سلسلة" : "Reply in thread",
      edit: ar ? "تعديل" : "Edit",
      pin: ar ? "تثبيت" : "Pin",
      unpin: ar ? "إلغاء التثبيت" : "Unpin",
      more: ar ? "المزيد" : "More",
      messageActions: ar ? "إجراءات الرسالة" : "Message actions",
      deleteMessage: ar ? "حذف الرسالة" : "Delete message",
      deleteConfirm: ar ? "حذف هذه الرسالة لدى الجميع؟" : "Delete this message for everyone?",
      copyLink: ar ? "نسخ الرابط" : "Copy link",
      copyText: ar ? "نسخ النص" : "Copy text",
      markUnread: ar ? "تعليم كغير مقروءة" : "Mark unread",
      edited: ar ? "(معدّلة)" : "(edited)",
      deleted: ar ? "تم حذف الرسالة" : "message deleted",
      replies: (n: number): string => (ar ? `${n} ردود` : `${n} ${n === 1 ? "reply" : "replies"}`),
      lastReply: (time: string): string => (ar ? `آخر رد ${time}` : `Last reply ${time}`),
      thread: ar ? "سلسلة" : "Thread",
      closeThread: ar ? "إغلاق السلسلة" : "Close thread",
      resizeThread: ar ? "تغيير عرض السلسلة" : "Resize thread panel",
      replyPlaceholder: ar ? "رد…" : "Reply…",
      threadUnreadAria: (n: number): string =>
        ar ? `${n} ردود غير مقروءة` : `${n} unread ${n === 1 ? "reply" : "replies"}`,
      threadNew: (n: number): string => (ar ? `${n} جديدة` : `${n} new`),
      newMessages: (n: number): string =>
        ar ? `↓ ${n} رسائل جديدة` : `↓ ${n} new ${n === 1 ? "message" : "messages"}`,
      jumpLatest: ar ? "↓ الانتقال إلى الأحدث" : "↓ Jump to latest",
      jumpLatestAria: ar ? "الانتقال إلى أحدث رسالة" : "Jump to the latest message",
      chatZoom: ar ? "حجم المحادثة" : "Chat zoom",
      chatZoomShort: "Aa",
      chatZoomPercent: (n: number): string => `${n}%`,
      chatZoomWide: ar ? "استخدام العرض الكامل" : "Use the full width",
      chatZoomHint: (mod: string): string =>
        ar
          ? `${mod}+ / ${mod}− / ${mod}0 أثناء تركيز المحادثة. يتغير حجم المحادثة فقط.`
          : `${mod}+ / ${mod}− / ${mod}0 while the chat has focus. Only the chat changes size.`,
      activityTitle: ar ? "النشاط" : "Activity",
      activityOpen: ar ? "النشاط" : "Activity",
      activityOpenAria: (n: number): string =>
        ar ? `النشاط، ${n} غير مقروء` : `Activity, ${n} unread`,
      activityMore: ar ? "عرض المزيد" : "Show more",
      activityMarkAll: ar ? "تعليم الكل كمقروء" : "Mark all read",
      activityAll: ar ? "الكل" : "All",
      activityUnread: ar ? "غير مقروءة" : "Unread",
      activityMentions: ar ? "الإشارات" : "Mentions",
      activityThreads: ar ? "السلاسل" : "Threads",
      activityPrs: ar ? "PR" : "PRs",
      activityCalls: ar ? "المكالمات" : "Calls",
      activityEmpty: ar
        ? "لا نشاط بعد. كل ما يُرسل لك إشعارًا يظهر هنا لمدة 30 يومًا."
        : "Nothing yet. Everything that notifies you shows up here for 30 days.",
      activityNoUnread: ar ? "لا نشاط غير مقروء." : "Nothing unread.",
      activityNoMatch: ar ? "لا شيء في هذا التصنيف." : "Nothing in this filter.",
      threadsTitle: ar ? "السلاسل" : "Threads",
      threadsHint: ar ? "كل السلاسل التي تشارك فيها" : "Every thread you are in",
      threadsAll: ar ? "الكل" : "All",
      threadsUnread: ar ? "غير مقروءة" : "Unread",
      threadsPr: ar ? "مراجعات PR" : "PR reviews",
      threadsMarkAll: ar ? "تعليم الكل كمقروء" : "Mark all read",
      threadsWaitMe: ar ? "بانتظاري" : "Waiting on me",
      threadsWaitThem: ar ? "بانتظارهم" : "Waiting on them",
      threadsDone: ar ? "منتهية" : "Done",
      threadsNoPr: ar
        ? "لا مراجعات PR متتبَّعة. افتح رابط PR في محادثة واختر «تتبع كمراجعة PR»."
        : "No PR reviews tracked. Open a PR link in a chat and choose Track as PR review.",
      prStatus: (status: string): string =>
        (
          ({
            "waiting-review": ar ? "بانتظار المراجعة" : "Waiting for review",
            "changes-requested": ar ? "مطلوب تعديلات" : "Changes requested",
            "re-review": ar ? "مطلوب إعادة مراجعة" : "Re-review requested",
            approved: ar ? "تمت الموافقة" : "Approved",
            merged: ar ? "تم الدمج" : "Merged",
            closed: ar ? "مغلق" : "Closed",
            draft: ar ? "مسودة" : "Draft",
          }) as Record<string, string>
        )[status] ?? status,
      prTurn: (turn: string, status: string): string => {
        if (turn === "me") {
          const why: Record<string, string> = {
            "waiting-review": ar ? "مراجعة" : "review",
            "re-review": ar ? "إعادة مراجعة" : "re-review",
            "changes-requested": ar ? "تعديل" : "fix",
            approved: ar ? "دمج" : "merge",
            draft: ar ? "إنهاء" : "finish",
          };
          const w = why[status];
          return ar
            ? `دورك${w === undefined ? "" : ` · ${w}`}`
            : `Your turn${w === undefined ? "" : ` · ${w}`}`;
        }
        if (turn === "them") return ar ? "بانتظارهم" : "Waiting on them";
        return ar ? "منتهية" : "Done";
      },
      prRound: (n: number): string => (ar ? `الجولة ${n}` : `Round ${n}`),
      prTrack: ar ? "تتبع كمراجعة PR" : "Track as PR review",
      prOffer: (who: string): string =>
        ar ? `${who} يتتبع هذه المراجعة` : `${who} tracks this PR review`,
      prOfferTrack: ar ? "تتبع" : "Track",
      prOfferNotNow: ar ? "ليس الآن" : "Not now",
      prApprove: ar ? "موافقة" : "Approve",
      prRequestChanges: ar ? "طلب تعديلات" : "Request changes",
      prFixed: ar ? "تم التعديل · إعادة مراجعة" : "Fixed · re-review",
      prOpenGh: ar ? "فتح على GitHub" : "Open on GitHub",
      prMore: ar ? "المزيد" : "More",
      prMarkMerged: ar ? "تعليم كمدموج" : "Mark merged",
      prMarkClosed: ar ? "تعليم كمغلق" : "Mark closed",
      prReopen: ar ? "إعادة فتح" : "Reopen",
      prStop: ar ? "إيقاف التتبع" : "Stop tracking",
      prAlsoGh: ar ? "وعلى GitHub أيضًا" : "Also on GitHub",
      prGhUnavailable: ar
        ? "حالة GitHub غير متاحة (العلامات فقط)"
        : "GitHub status unavailable (markers only)",
      prChecks: (checks: "passing" | "failing" | "running"): string =>
        ({
          passing: ar ? "✓ الفحوصات ناجحة" : "✓ Checks pass",
          failing: ar ? "✗ الفحوصات فاشلة" : "✗ Checks fail",
          running: ar ? "… الفحوصات قيد التشغيل" : "… Checks running",
        })[checks],
      prChecked: (time: string): string => (ar ? `آخر فحص ${time}` : `checked ${time}`),
      prGhFailed: (why: string): string =>
        ar
          ? `تعذّر إرسال المراجعة إلى GitHub: ${why}`
          : `Could not post the review on GitHub: ${why}`,
      prMarker: (kind: string): string =>
        (
          ({
            track: ar ? "تتبع مراجعة PR" : "Tracking PR review",
            "changes-requested": ar ? "طلب تعديلات" : "Requested changes",
            approved: ar ? "وافق" : "Approved",
            fixed: ar ? "تم التعديل · جاهز لإعادة المراجعة" : "Fixed · ready for re-review",
            merged: ar ? "تم الدمج" : "Merged",
            closed: ar ? "أُغلق" : "Closed",
            reopened: ar ? "أُعيد فتحه" : "Reopened",
          }) as Record<string, string>
        )[kind] ?? kind,
      prEvent: (kind: string, by: string, comments?: number): string => {
        const n = comments === undefined ? "" : ` · ${comments}`;
        const text: Record<string, string> = {
          asked: ar ? `${by} طلب مراجعة` : `${by} asked for review`,
          "changes-requested": ar ? `${by} طلب تعديلات${n}` : `${by} requested changes${n}`,
          approved: ar ? `${by} وافق` : `${by} approved`,
          fixed: ar ? `${by} عدّل · إعادة مراجعة` : `${by} fixed · re-review`,
          pushed: ar ? `${by} دفع تعديلات · إعادة مراجعة` : `${by} pushed fixes · re-review`,
          merged: ar ? "تم الدمج" : "Merged",
          closed: ar ? "أُغلق" : "Closed",
          reopened: ar ? `${by} أعاد فتحه` : `${by} reopened it`,
        };
        return text[kind] ?? kind;
      },
      threadsEmpty: ar
        ? "لا سلاسل بعد. السلاسل التي تبدأها أو ترد فيها أو يُشار إليك فيها تظهر هنا."
        : "No threads yet. Threads you start, reply in or are mentioned in show up here.",
      threadsNoUnread: ar ? "لا سلاسل غير مقروءة." : "No unread threads.",
      threadsIn: (name: string): string => (ar ? `في ${name}` : `in ${name}`),
      threadsOpen: ar ? "فتح السلسلة" : "Open thread",
      threadsYou: ar ? "أنت" : "You",
      newMarker: ar ? "جديد" : "New",
      pinnedCount: (n: number): string => (ar ? `${n} مثبّتة` : `${n} pinned`),
      pinnedTitle: ar ? "الرسائل المثبّتة" : "Pinned messages",
      noPinned: ar ? "لا شيء مثبّت بعد" : "Nothing pinned yet",
      searchConv: ar ? "ابحث في هذه المحادثة" : "Search this conversation",
      searchResults: (n: number): string =>
        ar ? `${n} نتيجة` : `${n} result${n === 1 ? "" : "s"}`,
      save: ar ? "حفظ" : "Save",
      editHint: ar ? "Esc للإلغاء · ⏎ للحفظ" : "Esc to cancel · ⏎ to save",
      voiceMessage: ar ? "رسالة صوتية" : "Voice message",
      videoClip: ar ? "مقطع فيديو" : "Video clip",
      play: ar ? "تشغيل" : "Play",
      pause: ar ? "إيقاف مؤقت" : "Pause",
      clipWaiting: ar ? "اقبله لتشغيله" : "Accept it to play it",
      clipUnavailable: ar ? "لا يمكن تشغيله هنا" : "Can't be played here",
      gifAlt: (title: string): string => (title === "" ? "GIF" : `GIF: ${title}`),
      copyCode: ar ? "نسخ الشيفرة" : "Copy code",
      inThread: ar ? "رد في سلسلة" : "replied in a thread",
      agentSuffix: ar ? " (وكيل)" : "'s agent",
      // Grants: what a contact lets you target (their projects and your role there).
      grantsNone: (who: string): string =>
        ar
          ? `لم يمنحك ${who} الوصول إلى أي مشروع بعد — اطلب منه ضبط دورك في لوحة ملفك لديه (الدور لكل مشروع).`
          : `${who} hasn't given you access to any project yet — ask them to set your role in their profile panel (Role per project).`,
      grantsNoneFor: (who: string): string =>
        ar
          ? `لا يسمح لك ${who} بهذا في أي مشروع بعد — اطلب منه رفع دورك (الدور لكل مشروع).`
          : `${who} doesn't let you do this on any project yet — ask them to raise your role (Role per project).`,
      grantsOlder: (who: string): string =>
        ar
          ? `إصدار Jarvis لدى ${who} أقدم — اطلب منه التحديث إلى الإصدار التجريبي 6 لإرسال الطلبات.`
          : `${who}'s Jarvis is older — ask them to update to beta 6 to send requests.`,
      grantApproves: ar ? "يوافق على كل رسالة" : "approves each message",
      // @x-agent in a chat message (beta 6).
      agentPickProject: (who: string): string =>
        ar ? `أي مشروع لدى ${who}؟` : `Which of ${who}'s projects?`,
      agentAskEmpty: ar
        ? "اكتب ما تحتاجه بعد الإشارة إلى الوكيل."
        : "Write what you need after the agent mention.",
      agentOneAtATime: ar ? "اذكر وكيلًا واحدًا في كل رسالة." : "Mention one agent per message.",
      agentOf: (who: string): string => (ar ? `وكيل ${who}` : `${who}'s agent`),
      /** The chip under my message that asked an agent. */
      agentChip: (who: string, state: string, acked: boolean, detail: string): string => {
        const to = ar ? `← وكيل ${who}` : `→ ${who}'s agent`;
        const reasons: Record<string, [string, string]> = {
          "no-access": ["you don't have access to this project", "ليس لديك وصول إلى هذا المشروع"],
          "no-project": ["that project isn't set up on their side", "هذا المشروع غير مُعدّ لديه"],
          empty: ["the request was empty", "كان الطلب فارغًا"],
          expired: ["it expired (your role changed)", "انتهت صلاحيته (تغيّر دورك)"],
        };
        const words: Record<string, [string, string]> = {
          answered: ["answered", "أجاب"],
          replied: ["answered", "أجاب"],
          "in-chat": ["answering in chat", "يرد في المحادثة"],
          declined: ["declined", "رُفض"],
          rejected: ["declined", "رُفض"],
          failed: ["failed", "فشل"],
          "no-answer": ["no answer — they may need to update", "لا رد — قد يحتاج إلى التحديث"],
          sent: acked ? ["waiting for approval", "بانتظار الموافقة"] : ["sent", "أُرسل"],
        };
        const why = reasons[detail];
        const w: [string, string] =
          state === "refused"
            ? [`declined: ${why?.[0] ?? "refused"}`, `رُفض: ${why?.[1] ?? "مرفوض"}`]
            : (words[state] ?? [state, state]);
        return `${to} · ${ar ? w[1] : w[0]}`;
      },
      grantApprovesEdit: ar ? "يوافق على كل تعديل" : "approves each edit",
      grantStraightIn: ar ? "يصل مباشرة" : "goes straight in",
      grantsOffline: (who: string): string =>
        ar
          ? `${who} غير متصل: الإرسال يعود عند اتصاله.`
          : `${who} is offline: you can send once they're back.`,
      grantsLetYou: (who: string): string => (ar ? `يسمح لك ${who} بـ` : `${who} lets you`),
      grantsLetYouNone: ar ? "لا شيء بعد." : "Nothing yet.",
      grantPlain: (role: string): string => {
        const m: Record<string, [string, string]> = {
          viewer: ["see what they share", "رؤية ما يشاركه"],
          chat: ["chat", "الدردشة"],
          "agent-chat": [
            "ask their agent (they approve each message)",
            "سؤال وكيله (يوافق على كل رسالة)",
          ],
          "propose-edits": [
            "ask their agent and propose edits (they approve each)",
            "سؤال وكيله واقتراح تعديلات (يوافق على كل منها)",
          ],
          "live-edit": [
            "ask their agent (goes straight in) and propose edits",
            "سؤال وكيله (يصل مباشرة) واقتراح تعديلات",
          ],
        };
        const l = m[role];
        return l === undefined ? role : ar ? l[1] : l[0];
      },
      // The Calls page (design/collab/beta2/calls-page.html).
      tabChats: ar ? "المحادثات" : "Chats",
      tabCalls: ar ? "المكالمات" : "Calls",
      tabGroups: ar ? "المجموعات" : "Groups",
      peopleTabs: ar ? "أقسام الأشخاص" : "People sections",
      typeName: ar ? "اكتب اسمًا" : "Type a name",
      callPerson: (who: string): string => (ar ? `اتصل بـ ${who}` : `Call ${who}`),
      pickSomeone: ar ? "اختر شخصًا للاتصال به" : "Pick someone to call",
      offlineSeen: ar ? "غير متصل" : "offline",
      devices: ar ? "أجهزة المكالمات" : "Call devices",
      mic: ar ? "الميكروفون" : "Mic",
      speaker: ar ? "السماعة" : "Speaker",
      camera: ar ? "الكاميرا" : "Camera",
      systemDefault: ar ? "افتراضي النظام" : "System default",
      deviceN: (kind: string, n: number): string => (ar ? `${kind} ${n}` : `${kind} ${n}`),
      testSound: ar ? "اختبار الصوت" : "Test sound",
      micLevel: ar ? "مستوى الميكروفون" : "Microphone level",
      devicesNoAccess: ar
        ? "أسماء الأجهزة تظهر بعد السماح لـ Jarvis بالميكروفون (اختبار الصوت)."
        : "Device names appear once Jarvis may use the microphone (Test sound).",
      history: ar ? "السجل" : "History",
      filterAll: ar ? "الكل" : "All",
      filterMissed: ar ? "الفائتة" : "Missed",
      filterIncoming: ar ? "الواردة" : "Incoming",
      filterOutgoing: ar ? "الصادرة" : "Outgoing",
      filterVideo: ar ? "الفيديو" : "Video",
      historyFilters: ar ? "تصفية السجل" : "Filter the history",
      withPerson: (who: string): string => (ar ? `مع ${who}` : `With ${who}`),
      clearPerson: ar ? "عرض الجميع" : "Show everyone",
      noHistory: ar ? "لا مكالمات هنا بعد" : "No calls here yet",
      dirOutgoing: ar ? "صادرة" : "Outgoing",
      dirIncoming: ar ? "واردة" : "Incoming",
      dirMissedVoice: ar ? "مكالمة صوتية فائتة" : "Missed voice call",
      dirMissedVideo: ar ? "مكالمة فيديو فائتة" : "Missed video call",
      groupCallFrom: (who: string): string =>
        ar ? `مكالمة جماعية واردة من ${who}` : `Incoming group call from ${who}`,
      groupCallOut: ar ? "مكالمة جماعية صادرة" : "Outgoing group call",
      video: ar ? "فيديو" : "Video",
      declinedWord: ar ? "مرفوضة" : "declined",
      noAnswerWord: ar ? "بلا رد" : "no answer",
      screenShared: ar ? "تمت مشاركة الشاشة" : "screen shared",
      callBack: ar ? "معاودة الاتصال" : "Call back",
      message: ar ? "رسالة" : "Message",
      speedDial: ar ? "الاتصال السريع" : "Speed dial",
      addSpeedDial: ar ? "إضافة إلى الاتصال السريع" : "Add to speed dial",
      removeSpeedDial: (who: string): string =>
        ar ? `إزالة ${who} من الاتصال السريع` : `Remove ${who} from speed dial`,
      add: ar ? "إضافة" : "Add",
      speedDialEmpty: ar ? "ثبّت أشخاصًا للاتصال بنقرة واحدة." : "Pin people for one-click calls.",
      nobodyToAdd: ar ? "لا جهات اتصال أخرى" : "No other contacts",
      seeAllCalls: ar ? "كل المكالمات" : "See all calls",
      // Beta 5: calling someone offline.
      offlineCallNotice: (who: string): string =>
        ar
          ? `${who} غير متصل. سيرى مكالمة فائتة منك عندما يعود.`
          : `${who} is offline. They'll see a missed call from you when they're back.`,
      notifyWhenOnline: (who: string): string =>
        ar ? `نبّهني عندما يتصل ${who}` : `Notify me when ${who} is online`,
      notifyOnlineSet: (who: string): string =>
        ar ? `سننبّهك عندما يتصل ${who}.` : `We'll tell you when ${who} is online.`,
      offlineCallTitle: (who: string): string =>
        ar
          ? `${who} غير متصل: اضغط ليرى مكالمة فائتة`
          : `${who} is offline: press to leave a missed call`,
      search: ar ? "ابحث عن شخص أو غرفة" : "Find person or room",
      addPerson: ar ? "إضافة شخص" : "Add person",
      direct: ar ? "مباشر" : "Direct",
      groups: ar ? "المجموعات" : "Groups",
      rooms: ar ? "الغرف" : "Rooms",
      newGroup: ar ? "مجموعة جديدة" : "New group",
      newGroupHint: ar ? "(حتى 4)" : "(up to 4)",
      groupTitle: ar ? "اسم المجموعة (اختياري)" : "Group name (optional)",
      groupPick: ar ? "اختر حتى 3 أشخاص" : "Pick up to 3 people",
      createGroup: ar ? "إنشاء المجموعة" : "Create group",
      cancel: ar ? "إلغاء" : "Cancel",
      offlineNever: ar ? "غير متصل" : "offline",
      online: ar ? "متصل" : "online",
      blocked: ar ? "محظور" : "blocked",
      on: ar ? "على" : "on",
      hostedByYou: ar ? "تستضيفها أنت" : "hosted by you",
      requestsWaiting: (n: number): string =>
        ar ? `${n} طلب اتصال بالانتظار` : `${n} connect request${n === 1 ? "" : "s"} waiting`,
      openInbox: ar ? "افتح الوارد" : "Open inbox",
      nothingFound: ar ? "لا نتائج" : "No matches",
      pickConversation: ar ? "اختر محادثة من القائمة" : "Pick a conversation from the list",
      askAgent: ar ? "اسأل الوكيل" : "Ask agent",
      proposeEdit: ar ? "اقترح تعديلًا" : "Propose edit",
      voiceCall: ar ? "مكالمة صوتية" : "Voice call",
      videoCall: ar ? "مكالمة فيديو" : "Video call",
      groupVoiceCall: ar ? "مكالمة صوتية جماعية" : "Group voice call",
      groupVideoCall: ar ? "مكالمة فيديو جماعية" : "Group video call",
      callOff: (who: string): string => (ar ? `${who} غير متصل` : `${who} is offline`),
      showProfile: ar ? "إظهار اللوحة الجانبية" : "Show profile panel",
      hideProfile: ar ? "إخفاء اللوحة الجانبية" : "Hide profile panel",
      people: (n: number, online: number): string =>
        ar ? `${n} أشخاص · ${online} متصل` : `${n} people · ${online} online`,
      // Receipts: the English words are what mobile and tests share; Arabic reads naturally.
      receiptSent: ar ? "تم الإرسال" : "Sent",
      receiptDelivered: ar ? "تم التسليم" : "Delivered",
      receiptRead: ar ? "تمت القراءة" : "Read",
      limit16k: ar ? "الرسائل محدودة بـ 16 كيلوبايت." : "Messages are limited to 16 KB.",
      unreadAria: (n: number): string => (ar ? `${n} غير مقروءة` : `${n} unread`),
      notYourContact: ar
        ? " ليس من جهات اتصالك: لا يمكنك الوصول إليه."
        : " isn't your contact: you can't reach them.",
      blockedNote: ar
        ? " محظور — ارفع الحظر عنه لمراسلته أو الاتصال به."
        : " is blocked — unblock them to message or call.",
      savedTo: ar ? "تم الحفظ في" : "Saved to",
      downloads: ar ? "التنزيلات" : "Downloads",
      codeLabel: ar ? "شيفرة" : "code",
      moreLines: (n: number): string => (ar ? `… ${n} أسطر أخرى` : `… ${n} more lines`),
      insertSnippet: ar ? "إدراج مقتطف شيفرة" : "Insert code snippet",
      groupOffline: ar ? "لا أحد متصل" : "Nobody is online",
      noProjectsSend: ar ? "أضف مشروعًا له أصل git أولًا" : "Add a project with a git origin first",
      roleLabel: (r: string): string => {
        const labels: Record<string, [string, string]> = {
          viewer: ["Viewer", "مشاهد"],
          chat: ["Chat", "دردشة"],
          "agent-chat": ["Agent chat", "دردشة الوكيل"],
          "propose-edits": ["Propose edits", "اقتراح تعديلات"],
          "live-edit": ["Live edit", "تحرير مباشر"],
        };
        const l = labels[r];
        return l === undefined ? r : ar ? l[1] : l[0];
      },
      /** One call-history line; outcomes are core's: completed | cancelled | declined | missed |
       *  no-answer | busy | failed. `missed` is true for the ones the user should notice. */
      callLine: (
        direction: "in" | "out",
        outcome: string,
        video: boolean,
        minutes: number,
      ): { text: string; missed: boolean } => {
        const kind = video ? (ar ? "فيديو" : "video") : ar ? "صوتية" : "voice";
        const missed =
          direction === "in" &&
          (outcome === "missed" || outcome === "cancelled" || outcome === "no-answer");
        if (missed) return { text: ar ? `${kind} فائتة` : `Missed ${kind}`, missed };
        const dir = direction === "out" ? (ar ? "صادرة" : "Outgoing") : ar ? "واردة" : "Incoming";
        const base = ar ? `${kind} ${dir}` : `${dir} ${kind}`;
        const tail: Record<string, [string, string]> = {
          completed: [` · ${minutes} min`, ` · ${minutes} د`],
          cancelled: [" · cancelled", " · أُلغيت"],
          declined: [" · declined", " · رُفضت"],
          missed: [" · no answer", " · بلا رد"],
          "no-answer": [" · no answer", " · بلا رد"],
          busy: [" · busy", " · مشغول"],
          failed: [" · failed", " · فشلت"],
        };
        const t = tail[outcome];
        return { text: base + (t === undefined ? "" : ar ? t[1] : t[0]), missed };
      },
      blockedTitle: ar ? "محظور" : "is blocked",
      request: ar ? "طلب" : "Request",
      requestTitlePre: ar ? "طلب إلى" : "Request to",
      requestTitlePost: "",
      requestPlaceholder: ar ? "ماذا تحتاج؟" : "What do you need?",
      attachChange: ar ? "إرفاق تغيير (diff)" : "Attach a change (diff)",
      requestHow: ar
        ? "يختار هو كيف يتعامل معه: وكيله، أو تطبيق التغيير، أو الرد في المحادثة."
        : "They choose how to handle it: their agent, applying the change, or a reply in chat.",
      agentTitlePre: ar ? "اسأل وكيل" : "Ask",
      agentTitlePost: ar ? "" : "'s agent",
      hostedByPre: ar ? "يستضيفها" : "hosted by",
      offlineQueueTail: ar
        ? " غير متصل. الرسائل تنتظر وتصل عند عودته. المكالمات متوقفة حتى ذلك الحين."
        : " is offline. Messages queue and deliver when they're back. Calls are off until then.",
      today: ar ? "اليوم" : "Today",
      yesterday: ar ? "أمس" : "Yesterday",
      you: ar ? "أنت" : "You",
      attach: ar ? "إرفاق ملف" : "Attach file",
      send: ar ? "إرسال" : "Send",
      composerHint: ar ? "⏎ إرسال · ⇧⏎ سطر جديد" : "⏎ send · ⇧⏎ new line",
      messageTo: (who: string): string => (ar ? `رسالة إلى ${who}` : `Message ${who}`),
      accept: ar ? "قبول" : "Accept",
      decline: ar ? "رفض" : "Decline",
      fileWaiting: ar ? "بانتظار القبول" : "Waiting to be accepted",
      fileDeclined: ar ? "تم الرفض" : "Declined",
      fileFailed: ar ? "فشل" : "Failed",
      fileMoving: (got: string, of: string): string => (ar ? `${got} من ${of}` : `${got} of ${of}`),
      copied: ar ? "تم النسخ" : "Copied",
      copySnippet: ar ? "نسخ المقتطف" : "Copy snippet",
      joinedSession: ar ? "انضم إلى جلستك المباشرة" : "joined your live session",
      agentPlaceholder: ar ? "اسأل وكيله…" : "Ask their agent…",
      editTitle: ar ? "عنوان الاقتراح" : "Title",
      editDiff: ar ? "ألصق diff موحّدًا (git diff)" : "Paste a unified diff (git diff)",
      sendProposal: ar ? "أرسل الاقتراح" : "Send proposal",
      project: ar ? "المشروع" : "Project",
      noProjects: ar ? "لا مشاريع بأصل git" : "No projects with a git origin",
      failed: ar ? "تعذّر الإرسال" : "Couldn't send that.",
      verified: ar ? "موثّق على GitHub" : "Verified on GitHub",
      key: ar ? "المفتاح" : "Key",
      copyFingerprint: ar ? "نسخ البصمة الكاملة" : "Copy full fingerprint",
      rolePerProject: ar ? "الدور لكل مشروع" : "Role per project",
      roleNone: ar ? "بلا" : "none",
      roleHint: ar ? "خفض الدور يسري فورًا." : "Lowering a role applies at once.",
      together: ar ? "معًا" : "Together",
      liveSession: ar ? "جلسة مباشرة" : "Live session",
      calls: ar ? "المكالمات" : "Calls",
      noCalls: ar ? "لا مكالمات بعد" : "No calls yet",
      remove: ar ? "إزالة" : "Remove",
      block: ar ? "حظر" : "Block",
      unblock: ar ? "إلغاء الحظر" : "Unblock",
      removeContact: ar ? "إزالة جهة الاتصال" : "Remove contact",
      confirmRemove: (who: string): string =>
        ar ? `إزالة ${who} من جهات اتصالك؟` : `Remove ${who} from your contacts?`,
      confirmBlock: (who: string): string =>
        ar
          ? `حظر ${who}؟ لن يتمكن من مراسلتك أو الاتصال بك أو دخول غرفك.`
          : `Block ${who}? They won't be able to message, call or join your rooms.`,
      blockedBody: ar
        ? "لا يستطيع مراسلتك أو الاتصال بك أو دخول غرفك. لا يُبلَّغ بالحظر. يبقى سجل المحادثة."
        : "They can't message you, call you or join your rooms. They aren't told. Your chat history stays.",
      signedOutTitle: ar ? "سجّل الدخول بـ GitHub للتعاون" : "Sign in with GitHub to collaborate",
      signedOutBody: ar
        ? "ينشر جارفيس مفتاح هذا الجهاز على حسابك في GitHub ليتحقق الآخرون أنك أنت. لا حساب جارفيس ولا خادم."
        : "Jarvis publishes this device's key on your GitHub account so people can check it's really you. No Jarvis account, no server.",
      signIn: ar ? "تسجيل الدخول بـ GitHub" : "Sign in with GitHub",
      noContactsTitle: ar ? "لا أحد هنا بعد" : "No one here yet",
      noContactsBody: ar
        ? "ادعُ زميلًا برابط، أو الصق رابطًا أرسله لك."
        : "Invite a teammate with a link, or paste one they sent you.",
      createInvite: ar ? "إنشاء رابط دعوة" : "Create invite link",
      pasteInvite: ar ? "الصق دعوة" : "Paste invite",
      reasons: ar
        ? ({
            "no-role": "لم يعد لديه دور يسمح بذلك.",
            "start-failed": "تعذّر تشغيل وكيل لهذا المشروع.",
            "does-not-apply": "التعديل لا ينطبق على شجرة العمل.",
            "not-a-repo": "مجلد المشروع ليس جذر مستودع git.",
            symlink: "التعديل يكتب عبر رابط رمزي.",
            path: "التعديل يحتوي مسارًا خارج المشروع.",
            "git-dir": "التعديل يمس .git.",
            binary: "التعديلات الثنائية غير مقبولة.",
            mode: "التعديل يغيّر صلاحيات ملف غير مسموح بها.",
            malformed: "ليس diff موحّدًا صالحًا.",
            invisible: "التعديل يضيف محارف خفية أو تغيّر الاتجاه.",
            "not-claude": "الرسائل تذهب إلى وكيل Claude Code فقط.",
            "too-large": "التعديل كبير جدًا.",
            offline: "لا يمكن الوصول إليه الآن.",
            "not-a-contact": "ليس من جهات اتصالك.",
            "no-project": "ليس في مشروع له أصل git.",
          } as Record<string, string>)
        : ({} as Record<string, string>),
      noMessages: ar ? "لا رسائل بعد" : "No messages yet",
    };
  },

  // The Add person dialog (design/collab/Add-Person.dc.html). Logins stay out of the fixed text.
  addPersonUi: (language: "ar" | "en") => {
    const ar = language === "ar";
    return {
      title: ar ? "إضافة شخص" : "Add person",
      escHint: ar ? "Esc للإغلاق" : "Esc to close",
      close: ar ? "إغلاق" : "Close",
      inviteHeading: ar ? "ادعُ شخصًا" : "Invite someone",
      inviteBody: ar
        ? "أرسل هذا الرابط بأي طريقة. يفتحه في جارفيس ثم توافق عليه."
        : "Send this link any way you like. They open it in Jarvis, then you approve them.",
      expiryLabel: ar ? "ينتهي الرابط بعد" : "Link expires in",
      expiryAria: ar ? "مدة الصلاحية" : "Expiry",
      expiry: ar ? ["ساعة", "٢٤ ساعة", "٧ أيام"] : ["1 hour", "24 hours", "7 days"],
      linkAria: ar ? "رابط الدعوة" : "Your invite link",
      copyLink: ar ? "نسخ رابط الدعوة" : "Copy invite link",
      copied: ar ? "تم النسخ" : "Copied",
      creating: ar ? "جارٍ إنشاء الرابط…" : "Creating the link…",
      createLink: ar ? "إنشاء رابط دعوة" : "Create invite link",
      createNewLink: ar ? "إنشاء رابط جديد" : "Create a new link",
      thatPerson: ar ? "ذلك الشخص" : "that person",
      signedNote: (when: string): string =>
        ar ? `موقّع بمفتاح جهازك · ينتهي ${when}` : `Signed with your device key · expires ${when}`,
      haveHeading: ar ? "لديك دعوة؟" : "Have an invite?",
      haveBody: ar
        ? "الصقها. يتحقق جارفيس من مفتاح المرسل على GitHub قبل أن تتصل."
        : "Paste it. Jarvis checks the sender's key on GitHub before you connect.",
      pasteLabel: ar ? "رابط الدعوة" : "Invite link",
      pastePlaceholder: ar ? "الصق رابط الدعوة…" : "paste invite link…",
      checking: ar ? "جارٍ التحقق…" : "Checking…",
      verified: ar ? "تم التحقق على GitHub" : "verified on GitHub",
      key: ar ? "المفتاح" : "Key",
      copy: ar ? "نسخ" : "Copy",
      expires: ar ? "ينتهي" : "Expires",
      expiresIn: (ms: number): string => {
        const h = Math.max(1, Math.round(ms / 3_600_000));
        const d = Math.round(ms / 86_400_000);
        if (h < 24) return ar ? `بعد ${h} ساعة` : `in ${h} hour${h === 1 ? "" : "s"}`;
        return ar ? `بعد ${d} يوم` : `in ${d} day${d === 1 ? "" : "s"}`;
      },
      askToConnect: ar ? "اطلب الاتصال" : "Ask to connect",
      askNote: ar ? "يوافق من جهته." : "They approve on their side.",
      sentTitle: ar ? "أُرسل الطلب" : "Request sent",
      sentBody: ar ? "يوافقون من جهتهم." : "they approve on their side",
      connectedTitle: ar ? "أصبحتما على اتصال" : "You're connected",
      done: ar ? "تم" : "Done",
      signedOut: ar ? "سجّل الدخول بـ GitHub أولًا." : "Sign in with GitHub first.",
      createFailed: ar ? "تعذّر إنشاء دعوة." : "Couldn't create an invite.",
      copyFailed: ar ? "تعذّر النسخ." : "Couldn't copy.",
      checkFailed: ar ? "تعذّر فحص هذه الدعوة." : "Couldn't check that invite.",
      acceptFailed: ar ? "تعذّر إضافة هذا الشخص." : "Couldn't add that contact.",
      cantUse: ar ? "لا يمكن استخدام هذه الدعوة." : "That invite can't be used.",
      failure: (reason: string, who: string): string | undefined => {
        const en: Record<string, string> = {
          malformed: "That isn't a complete Jarvis invite link.",
          expired: "This invite has expired; ask for a new one.",
          "too-long": "This invite's expiry is too far away; ask for a new one.",
          self: "That's your own invite.",
          "already-contact": "Already in your contacts.",
          blocked: "You blocked this person.",
          "unknown-key": `This invite's key isn't on ${who}'s GitHub account any more.`,
          "bad-signature": `This invite was not signed by ${who} — don't trust it.`,
          "github-unreachable": "Couldn't reach GitHub to check this invite; try again.",
        };
        const arabic: Record<string, string> = {
          malformed: "هذا ليس رابط دعوة كاملًا من جارفيس.",
          expired: "انتهت هذه الدعوة؛ اطلب دعوة جديدة.",
          "too-long": "مدة هذه الدعوة بعيدة جدًا؛ اطلب دعوة جديدة.",
          self: "هذه دعوتك أنت.",
          "already-contact": "هو بالفعل في جهات اتصالك.",
          blocked: "لقد حظرت هذا الشخص.",
          "unknown-key": `مفتاح هذه الدعوة لم يعد على حساب ${who} في GitHub.`,
          "bad-signature": `لم يوقّع ${who} هذه الدعوة — لا تثق بها.`,
          "github-unreachable": "تعذّر الوصول إلى GitHub لفحص الدعوة؛ حاول مجددًا.",
        };
        return (ar ? arabic : en)[reason];
      },
    };
  },

  // "Connect from GitHub" (design/collab/beta2/github-friends.html): Add person → From GitHub,
  // and Settings → Collaboration → "Let people find me on GitHub".
  githubFriendsUi: (language: "ar" | "en") => {
    const ar = language === "ar";
    return {
      tabsAria: ar ? "طريقة الإضافة" : "How to add",
      tabGithub: ar ? "من GitHub" : "From GitHub",
      tabInvite: ar ? "رابط دعوة" : "Invite link",
      searchPlaceholder: ar ? "ابحث في متابعيك ومن تتابعهم" : "Search your followers and following",
      searchAria: ar ? "بحث" : "Search",
      listAria: ar ? "القائمة" : "List",
      followers: ar ? "المتابِعون" : "Followers",
      following: ar ? "تتابعهم" : "Following",
      onJarvis: ar ? "على جارفيس" : "On Jarvis",
      notOnJarvis: ar ? "ليسوا على جارفيس بعد" : "Not on Jarvis yet",
      notChecked: ar ? "لم يُفحصوا بعد" : "Not checked yet",
      connected: ar ? "متصل" : "Connected",
      relation: (follower: boolean, following: boolean): string => {
        if (follower && following) return ar ? "يتابعك · تتابعه" : "Follows you · you follow";
        if (follower) return ar ? "يتابعك" : "Follows you";
        return ar ? "تتابعه" : "You follow";
      },
      asksYou: ar ? "طلب الاتصال بك" : "Asked to connect",
      blocked: ar ? "محظور" : "Blocked",
      connect: ar ? "اتصال" : "Connect",
      connectAria: (who: string): string => (ar ? `الاتصال بـ ${who}` : `Connect with ${who}`),
      requestSent: ar ? "أُرسل الطلب" : "Request sent",
      message: ar ? "رسالة" : "Message",
      copyInvite: ar ? "نسخ رابط الدعوة" : "Copy invite link",
      copyInviteAria: (who: string): string =>
        ar ? `نسخ رابط دعوة لإرساله إلى ${who}` : `Copy an invite link to send ${who}`,
      copied: ar ? "تم النسخ" : "Copied",
      checking: ar ? "جارٍ التحقق من الموجودين على جارفيس…" : "Checking who's on Jarvis…",
      loading: ar ? "جارٍ جلب متابعيك ومن تتابعهم…" : "Loading your followers and following…",
      footBold: ar ? "على جارفيس" : "On Jarvis",
      footRest: ar
        ? " تعني أنهم فعّلوا «اسمح للناس بإيجادي على GitHub». زر الاتصال يرسل طلبًا يوافقون عليه في صندوق الوارد. لا يُشارَك شيء قبل موافقتهم."
        : ' means they turned on "Let people find me on GitHub". Connect sends a request; they approve it in their Inbox. Nothing is shared until they do.',
      signedOut: ar
        ? "سجّل الدخول بـ GitHub لترى متابعيك ومن تتابعهم."
        : "Sign in with GitHub to see your followers and the people you follow.",
      emptyTitle: ar ? "لا أحد هنا بعد" : "No one here yet",
      emptyFollowers: ar ? "لا يتابعك أحد على GitHub بعد." : "Nobody follows you on GitHub yet.",
      emptyFollowing: ar
        ? "لا تتابع أحدًا على GitHub بعد."
        : "You don't follow anyone on GitHub yet.",
      noMatch: ar ? "لا أحد يطابق البحث." : "Nobody matches that search.",
      githubFailed: ar ? "تعذّر الوصول إلى GitHub." : "Couldn't reach GitHub.",
      retry: ar ? "حاول مجددًا" : "Try again",
      rateLimited: (at: string | undefined): string =>
        at === undefined
          ? ar
            ? "بلغ GitHub حدّ الطلبات؛ لم يُفحص الباقون بعد."
            : "GitHub's rate limit was reached; the rest aren't checked yet."
          : ar
            ? `بلغ GitHub حدّ الطلبات؛ يُفحص الباقون بعد ${at}.`
            : `GitHub's rate limit was reached; the rest can be checked after ${at}.`,
      connectFailed: (reason: string): string => {
        const en: Record<string, string> = {
          "not-on-jarvis": "They're no longer on Jarvis.",
          "github-unreachable": "Couldn't reach GitHub to check their card; try again.",
          "rate-limited": "GitHub's rate limit was reached; try again later.",
          blocked: "You blocked this person.",
          "already-contact": "Already in your contacts.",
          "signed-out": "Sign in with GitHub first.",
          self: "That's you.",
        };
        const arabic: Record<string, string> = {
          "not-on-jarvis": "لم يعد على جارفيس.",
          "github-unreachable": "تعذّر الوصول إلى GitHub لفحص بطاقته؛ حاول مجددًا.",
          "rate-limited": "بلغ GitHub حدّ الطلبات؛ حاول لاحقًا.",
          blocked: "لقد حظرت هذا الشخص.",
          "already-contact": "هو بالفعل في جهات اتصالك.",
          "signed-out": "سجّل الدخول بـ GitHub أولًا.",
          self: "هذا أنت.",
        };
        return (ar ? arabic : en)[reason] ?? (ar ? "تعذّر الاتصال." : "Couldn't connect.");
      },
      // Settings → Collaboration → Your identity
      findTitle: ar ? "اسمح للناس بإيجادي على GitHub" : "Let people find me on GitHub",
      findBody: ar
        ? "يرى متابعوك ومن تتابعهم أنك على جارفيس، ويمكنهم إرسال طلب اتصال دون رابط دعوة. ينشر جارفيس بطاقة صغيرة موقّعة في gist عام على حسابك: عنوان المرحّل وبصمة المفتاح. لا مشاريع ولا جهات اتصال ولا رسائل. حين يرسل أحد متابعيك طلبًا يمكنه معرفة عناوين IP لجهازك، كما مع رابط الدعوة، لكن لأي شخص يتابعك."
        : "Your followers and the people you follow see that you're on Jarvis and can send you a connect request without an invite link. Jarvis publishes a small signed card in a public gist on your account: your relay address and key fingerprint. No projects, contacts or messages. Anyone who follows you can learn this computer's IP addresses when they send a request, as with an invite link, but open to every follower.",
      published: ar ? "منشورة" : "Published",
      publishing: ar ? "جارٍ النشر…" : "Publishing…",
      view: ar ? "عرض" : "View",
      updateNow: ar ? "حدّث الآن" : "Update now",
      permission: ar
        ? "يحتاج جارفيس إذنًا لإنشاء gists على حسابك في GitHub. ستؤكد برمز قصير على GitHub، كما عند تسجيل الدخول."
        : "Jarvis needs permission to create gists on your GitHub account. You'll confirm with a short code on GitHub, as when you signed in.",
      permissionRemove: ar
        ? "يحتاج جارفيس إذنًا لحذف بطاقتك من gist على حسابك في GitHub. ما زالت منشورة حتى توافق."
        : "Jarvis needs permission to remove your card from your GitHub gists. It stays published until you allow it.",
      allow: ar ? "اسمح على GitHub" : "Allow on GitHub",
      enterCode: ar ? "أدخل هذا الرمز على GitHub" : "Enter this code on GitHub",
      copyCode: ar ? "نسخ الرمز" : "Copy code",
      openDevice: (where: string): string => (ar ? `افتح ${where}` : `Open ${where}`),
      waiting: ar ? "بانتظار موافقتك على GitHub…" : "Waiting for you to approve on GitHub…",
      cancel: ar ? "إلغاء" : "Cancel",
      signedOutNote: ar ? "سجّل الدخول بـ GitHub لاستخدام هذا." : "Sign in with GitHub to use this.",
      failed: ar ? "تعذّر تغيير الإعداد." : "Couldn't change that setting.",
      errors: (code: string, login: string): string => {
        const en: Record<string, string> = {
          "no-relay": "Set up how people reach you first: the card carries your relay address.",
          github: "Couldn't reach GitHub; try Update now.",
          "rate-limited": "GitHub's rate limit was reached; try again later.",
          "wrong-account": `That GitHub approval was for another account. Approve it signed in as @${login}.`,
          denied: "GitHub permission was not given.",
          expired: "The code expired; press Allow on GitHub again.",
          "write-failed": "Couldn't save the setting.",
          "insecure-relay":
            "Your relay address isn't wss:// (a Tailscale or local relay), so people outside your network couldn't reach it. Use a Cloudflare or wss:// relay to publish your card.",
          "other-account": `Your card is still published on @${login}'s GitHub account. Sign in as @${login} to remove it, or delete the "Jarvis card" gist there.`,
        };
        const arabic: Record<string, string> = {
          "no-relay": "اضبط أولًا كيف يصل الناس إليك: تحمل البطاقة عنوان المرحّل.",
          github: "تعذّر الوصول إلى GitHub؛ جرّب «حدّث الآن».",
          "rate-limited": "بلغ GitHub حدّ الطلبات؛ حاول لاحقًا.",
          "wrong-account": `كانت موافقة GitHub لحساب آخر. وافق وأنت مسجّل باسم @${login}.`,
          denied: "لم يُمنح الإذن على GitHub.",
          expired: "انتهى الرمز؛ اضغط «اسمح على GitHub» مجددًا.",
          "write-failed": "تعذّر حفظ الإعداد.",
          "insecure-relay":
            "عنوان المرحّل ليس wss:// (مرحّل Tailscale أو محلي)، فلن يصل إليه من هم خارج شبكتك. استخدم مرحّل Cloudflare أو wss:// لنشر بطاقتك.",
          "other-account": `ما زالت بطاقتك منشورة على حساب @${login} في GitHub. سجّل الدخول باسم @${login} لحذفها، أو احذف gist «Jarvis card» هناك.`,
        };
        return (ar ? arabic : en)[code] ?? (ar ? arabic : en)["github"] ?? "";
      },
    };
  },

  // The Editor tab's live-session strip (design/collab/Editor-*.dc.html).
  coeditUi: (language: "ar" | "en") => {
    const ar = language === "ar";
    return {
      label: ar ? "جلسة مباشرة" : "Live session",
      aria: ar ? "جلسة التحرير المباشر" : "Live editing session",
      editing: ar ? "يحرّر" : "editing",
      invited: ar ? "مدعو" : "invited",
      invitedUnanswered: ar ? "مدعو، لم يردّ بعد" : "invited, no answer yet",
      kick: ar ? "طرد" : "Kick",
      kickAria: (who: string): string =>
        ar ? `طرد ${who} من الجلسة` : `Kick ${who} from the live session`,
      confirmKick: (who: string): string =>
        ar ? `طرد ${who} من الجلسة المباشرة؟` : `Remove ${who} from the live session?`,
      shared: ar ? "المشترَك" : "Shared",
      sharedFiles: ar ? "الملفات المشتركة" : "Shared files",
      moreFiles: (n: number): string => (ar ? `و${n} أخرى` : `and ${n} more`),
      openFileTip: (file: string): string =>
        ar ? `افتح ${file} في محرر Jarvis` : `Open ${file} in Jarvis's editor`,
      invite: ar ? "دعوة" : "Invite",
      sendInvite: ar ? "أرسل الدعوة" : "Send invite",
      pickContact: ar ? "اختر جهة اتصال" : "Pick a contact",
      noInvitable: ar
        ? "لا أحد لديه دور التحرير المباشر لهذا المشروع."
        : "Nobody has the live-edit role for this project yet.",
      stop: ar ? "إيقاف المشاركة" : "Stop sharing",
      confirmStop: ar ? "إيقاف الجلسة المباشرة للجميع؟" : "End the live session for everyone?",
      share: ar ? "شارك للتحرير المباشر" : "Share for live editing",
      shareOpen: ar ? "شارك الملفات المفتوحة" : "Share open files",
      sharePaths: ar ? "اختر مسارات" : "Choose paths",
      shareChosen: ar ? "شارك هذه المسارات" : "Share these paths",
      pathsPlaceholder: ar ? "مسار في كل سطر" : "one path per line",
      tooMany: (n: number): string => (ar ? `${n} ملفًا كحد أقصى.` : `At most ${n} files.`),
      editingWith: ar ? "تحرّر مع " : "Editing with ",
      alsoHere: ar ? "موجودون أيضًا" : "Also here",
      syncing: ar ? "جارٍ المزامنة…" : "syncing…",
      untouched: ar ? "نسختك على القرص لم تتغير" : "Your own copy on disk is untouched",
      leave: ar ? "مغادرة" : "Leave",
      invitesYou: ar ? " يدعوك للتحرير" : " invites you to edit",
      files: (n: number): string => (ar ? `${n} ملفات` : n === 1 ? "1 file" : `${n} files`),
      join: ar ? "انضمام" : "Join",
      changedOnDisk: ar ? "تغيّرت على القرص: " : "Changed on disk: ",
      notShared: ar ? "تعديلات لم تُشارَك: " : "Some edits weren't shared: ",
      openHint: ar
        ? "تعذّر الفتح. افتح محرر Jarvis؛ تُفتح الملفات المشتركة تلقائيًا."
        : "Couldn't open it. Open Jarvis's editor; shared files open automatically.",
      startFailed: ar ? "تعذّر بدء الجلسة." : "Couldn't start the session.",
      inviteFailed: ar ? "تعذّرت الدعوة." : "Couldn't invite them.",
      joinFailed: ar ? "تعذّر الانضمام." : "Couldn't join.",
      kickFailed: ar ? "تعذّر الطرد." : "Couldn't remove them.",
      endFailed: ar ? "تعذّر إنهاء الجلسة." : "Couldn't end the session.",
      leaveFailed: ar ? "تعذّرت المغادرة." : "Couldn't leave.",
      startReason: ar
        ? {
            "signed-out": "سجّل الدخول عبر GitHub أولًا.",
            "no-project": "هذا المشروع غير متاح.",
            "no-project-key": "هذا المشروع بلا remote في git فلا يمكن مشاركته.",
            "already-sharing": "هذا المشروع مشارَك بالفعل.",
            "no-files": "لا ملفات للمشاركة: افتح بعضها في المحرر أو اكتب مساراتها.",
            "too-large": "هذه الملفات كبيرة جدًا لتُشارَك معًا.",
            "file-refused": "تعذّرت مشاركة ملف",
          }
        : {
            "signed-out": "Sign in with GitHub first.",
            "no-project": "That project isn't available.",
            "no-project-key": "That project has no git remote, so it can't be shared.",
            "already-sharing": "That project is already being shared.",
            "no-files": "No files to share: open some in the editor, or list their paths.",
            "too-large": "Those files are too large to share together.",
            "file-refused": "A file can't be shared",
          },
      inviteReason: ar
        ? {
            "no-session": "انتهت تلك الجلسة.",
            "no-contact": "ليس من جهات اتصالك.",
            "no-role": "امنحه دور التحرير المباشر لهذا المشروع أولًا.",
            offline: "غير متصل.",
            ended: "انتهت تلك الجلسة.",
            full: "الجلسة ممتلئة.",
            self: "هذا أنت.",
            already: "مدعو بالفعل.",
          }
        : {
            "no-session": "That session has ended.",
            "no-contact": "Not one of your contacts.",
            "no-role": "Give them the live-edit role for this project first.",
            offline: "They're offline.",
            ended: "That session has ended.",
            full: "The session is full.",
            self: "That's you.",
            already: "Already invited.",
          },
      joinReason: ar
        ? {
            "no-invitation": "انتهت صلاحية الدعوة.",
            "signed-out": "سجّل الدخول عبر GitHub أولًا.",
            "no-local-project": "تحتاج نسخة محلية من هذا المشروع مضافة إلى Jarvis.",
            already: "أنت في هذه الجلسة بالفعل.",
            offline: "المالك غير متصل.",
            timeout: "لم يردّ المالك.",
            ended: "انتهت تلك الجلسة.",
            "not-invited": "لم تعد مدعوًا.",
            "no-role": "لم يعد لديك دور التحرير المباشر.",
            full: "الجلسة ممتلئة.",
            mismatch: "ملفات المالك لم تطابق الدعوة فغادرت.",
            unknown: "رفض المالك.",
          }
        : {
            "no-invitation": "That invitation has expired.",
            "signed-out": "Sign in with GitHub first.",
            "no-local-project": "You need a local checkout of this project, added to Jarvis.",
            already: "Already in that session.",
            offline: "The owner is offline.",
            timeout: "The owner didn't answer.",
            ended: "That session has ended.",
            "not-invited": "You're no longer invited.",
            "no-role": "You no longer have the live-edit role for this project.",
            full: "The session is full.",
            mismatch: "The owner's files didn't match the invitation, so you left.",
            unknown: "The owner refused.",
          },
    };
  },
  // The Inbox sheet (design/collab/Inbox.dc.html): everything waiting on this person.
  // The call toast, in-call window and top-bar pill (renderer/call-window.ts).
  callUi: (language: "ar" | "en") => {
    const ar = language === "ar";
    return {
      incomingVoice: ar ? "مكالمة صوتية واردة" : "Incoming voice call",
      incomingVideo: ar ? "مكالمة فيديو واردة" : "Incoming video call",
      ringing: (clock: string): string => (ar ? `يرن · ${clock}` : `ringing · ${clock}`),
      accept: ar ? "قبول" : "Accept",
      decline: ar ? "رفض" : "Decline",
      keyHint: (mod: string): string =>
        ar ? `${mod}⏎ للقبول · Esc للرفض` : `${mod}⏎ accept · Esc decline`,
      toastLabel: (name: string): string =>
        ar ? `مكالمة واردة من ${name}` : `Incoming call from ${name}`,
      windowLabel: ar ? "مكالمة" : "Call",
      you: ar ? "أنت" : "You",
      youSharing: ar ? "تشارك شاشتك" : "You are sharing your screen",
      sharing: (name: string): string =>
        ar ? `${name} يشارك شاشته` : `${name} is sharing their screen`,
      screenOf: (name: string): string => (ar ? `شاشة ${name}` : `${name}'s screen`),
      cameraOff: ar ? "الكاميرا متوقفة" : "camera off",
      muted: ar ? "مكتوم" : "muted",
      connectionFailed: ar ? "فشل الاتصال" : "connection failed",
      ringingMember: ar ? "يرن…" : "ringing…",
      connecting: ar ? "جارٍ الاتصال…" : "connecting…",
      mute: ar ? "كتم" : "Mute",
      unmute: ar ? "إلغاء الكتم" : "Unmute",
      cameraOn: ar ? "تشغيل الكاميرا" : "Camera on",
      cameraOffAction: ar ? "إيقاف الكاميرا" : "Camera off",
      shareScreen: ar ? "مشاركة الشاشة" : "Share screen",
      stopSharing: ar ? "إيقاف المشاركة" : "Stop sharing",
      shareBlocked: (name: string): string =>
        ar
          ? `مشاركة الشاشة: ${name} يشارك، ولا يشارك أكثر من شخص في كل مرة`
          : `Share screen: ${name} is sharing, one sharer at a time`,
      hangUp: ar ? "إنهاء المكالمة" : "Hang up",
      minimize: ar ? "تصغير إلى الشريط العلوي" : "Minimize to top bar",
      pillLabel: (names: string, clock: string): string =>
        ar ? `العودة إلى المكالمة مع ${names}، ${clock}` : `Return to call with ${names}, ${clock}`,
      micOn: ar ? "الميكروفون يعمل" : "Microphone on",
      micOff: ar ? "الميكروفون مكتوم" : "Microphone muted",
      camOnState: ar ? "الكاميرا تعمل" : "Camera on",
      camOffState: ar ? "الكاميرا متوقفة" : "Camera off",
      micLevel: ar ? "مستوى صوت الميكروفون" : "Microphone level",
      speaking: ar ? "يتحدث" : "speaking",
      elsewhere: ar ? "في مكالمة على جهاز آخر" : "In a call on another device",
      pillConfirm: ar
        ? "إنهاء المكالمة على جهازك الآخر؟"
        : "Hang up the call on your other device?",
      pillCancel: ar ? "إلغاء" : "Cancel",
      pillElsewhere: ar ? "على جهاز آخر · إنهاء المكالمة" : "On another device · Hang up",
      choose: ar ? "اختر ما تشاركه" : "Choose what to share",
      cancel: ar ? "إلغاء" : "Cancel",
      listFailed: ar ? "تعذّر عرض شاشاتك ونوافذك." : "Couldn't list your screens and windows.",
      shareFailed: ar
        ? "تعذّرت مشاركة تلك الشاشة. تحقق من إذن تسجيل الشاشة."
        : "Couldn't share that screen. Check screen-recording permission.",
      screenPermission: ar
        ? "لا يستطيع Jarvis تسجيل شاشتك. اسمح لـ Jarvis في إعدادات النظام ← الخصوصية والأمان ← تسجيل الشاشة، ثم أعد تشغيل Jarvis."
        : "Jarvis can't record your screen. Allow Jarvis in System Settings → Privacy & Security → Screen Recording, then restart Jarvis.",
      noScreens: ar
        ? "لا توجد شاشات للمشاركة. على Linux اختر شاشة في نافذة المشاركة الخاصة بالنظام؛ يحتاج Wayland إلى xdg-desktop-portal وPipeWire."
        : "No screens to share. On Linux, choose a screen in the system's sharing dialog; Wayland needs xdg-desktop-portal and PipeWire.",
      shareFailedLinux: ar
        ? "تعذّرت مشاركة تلك الشاشة. اسمح بها في نافذة المشاركة الخاصة بالنظام؛ يحتاج Wayland إلى xdg-desktop-portal وPipeWire."
        : "Couldn't share that screen. Allow it in the system's sharing dialog; Wayland needs xdg-desktop-portal and PipeWire.",
      permissionAudioMac: ar
        ? "لا يستطيع Jarvis استخدام الميكروفون. اسمح لـ Jarvis في إعدادات النظام ← الخصوصية والأمان ← الميكروفون، ثم حاول مجددًا."
        : "Jarvis can't use the microphone. Allow Jarvis in System Settings → Privacy & Security → Microphone, then try again.",
      permissionVideoMac: ar
        ? "لا يستطيع Jarvis استخدام الكاميرا أو الميكروفون. اسمح لـ Jarvis في إعدادات النظام ← الخصوصية والأمان ← الكاميرا والميكروفون، ثم حاول مجددًا."
        : "Jarvis can't use the camera or microphone. Allow Jarvis in System Settings → Privacy & Security → Camera and Microphone, then try again.",
      noDevice: ar
        ? "لم يُعثر على ميكروفون أو كاميرا. وصّل واحدًا ثم حاول مجددًا."
        : "No microphone or camera found. Connect one and try again.",
      deviceBusy: ar
        ? "الميكروفون أو الكاميرا قيد الاستخدام في تطبيق آخر."
        : "The microphone or camera is in use by another app.",
      lost: ar
        ? "انتهت المكالمة — فُقد الاتصال بـ Jarvis"
        : "Call ended — lost the connection to Jarvis",
      permissionVideo: ar
        ? "لا يستطيع Jarvis استخدام الكاميرا أو الميكروفون. اسمح بذلك في إعدادات الخصوصية في نظامك ثم حاول مجددًا."
        : "Jarvis can't use the camera or microphone. Allow it in your system's privacy settings and try again.",
      permissionAudio: ar
        ? "لا يستطيع Jarvis استخدام الميكروفون. اسمح بذلك في إعدادات الخصوصية في نظامك ثم حاول مجددًا."
        : "Jarvis can't use the microphone. Allow it in your system's privacy settings and try again.",
      ended: {
        completed: ar ? "انتهت المكالمة" : "Call ended",
        cancelled: ar ? "أُلغيت المكالمة" : "Call cancelled",
        declined: ar ? "رُفضت المكالمة" : "Call declined",
        missed: ar ? "مكالمة فائتة" : "Missed call",
        "no-answer": ar ? "لا يوجد رد" : "No answer",
        busy: ar ? "مشغول — هم في مكالمة أخرى" : "Busy — they're on another call",
        failed: ar ? "فشلت المكالمة — تعذّر التحقق" : "Call failed — couldn't be verified",
      },
      errors: {
        "not-signed-in": ar
          ? "سجّل الدخول إلى GitHub في إعدادات التعاون لإجراء مكالمات."
          : "Sign in to GitHub in Collaboration settings to make calls.",
        "not-a-contact": ar
          ? "هذا الشخص ليس جهة اتصال نشطة."
          : "That person is not an active contact.",
        busy: ar ? "أنت في مكالمة بالفعل." : "You're already in a call.",
        "unknown-call": ar ? "انتهت تلك المكالمة." : "That call has ended.",
        "not-owner": ar
          ? "يُرد على هذه المكالمة من جهاز آخر."
          : "This call is answered on another device.",
        "bad-state": ar
          ? "لم يعد بالإمكان الرد على تلك المكالمة."
          : "That call can't be answered any more.",
        "unknown-session": ar
          ? "أُعيد ضبط الاتصال؛ حاول مجددًا."
          : "The connection was reset; try again.",
        "bad-sdp": ar ? "تعذّر إعداد الاتصال." : "The connection couldn't be set up.",
        "ice-limit": ar ? "تعذّر إعداد الاتصال." : "The connection couldn't be set up.",
        "screen-busy": ar ? "شخص آخر يشارك شاشته." : "Someone else is sharing their screen.",
        "share-unreachable": ar
          ? "تعذّر الوصول إلى مضيف المكالمة لبدء المشاركة."
          : "Couldn't reach the call host to start sharing.",
        "rate-limited": ar
          ? "تغييرات كثيرة دفعة واحدة؛ حاول بعد لحظة."
          : "Too many changes at once; try again in a moment.",
      },
    };
  },
  /** Beta 2 call extras: reactions, raise hand, pop-out and picture-in-picture (renderer/call-extras.ts, call-popout.ts). */
  callExtrasUi: (language: "ar" | "en") => {
    const ar = language === "ar";
    return {
      reactions: {
        button: ar ? "التفاعلات" : "Reactions",
        group: ar ? "اختر تفاعلًا" : "Pick a reaction",
        send: (emoji: string): string => (ar ? `أرسل ${emoji}` : `React with ${emoji}`),
        from: (name: string, emoji: string): string =>
          ar ? `${name} أرسل ${emoji}` : `${name} reacted ${emoji}`,
      },
      hand: {
        raise: ar ? "رفع اليد" : "Raise hand",
        lower: ar ? "خفض اليد" : "Lower hand",
        raised: (name: string): string => (ar ? `${name} رفع يده` : `${name} raised their hand`),
        you: ar ? "رفعت يدك" : "You raised your hand",
        badge: ar ? "رفع يده" : "Hand raised",
      },
      popout: {
        open: ar ? "فتح المكالمة في نافذة منفصلة" : "Pop the call out into its own window",
        dock: ar ? "إعادة المكالمة إلى النافذة الرئيسية" : "Bring the call back to the main window",
        windowTitle: (names: string): string => (ar ? `مكالمة مع ${names}` : `Call with ${names}`),
        pillName: (names: string): string => (ar ? `في مكالمة · ${names}` : `In call · ${names}`),
        pillLabel: (names: string, clock: string): string =>
          ar
            ? `في مكالمة مع ${names}، ${clock}. تفتح نافذة المكالمة.`
            : `In a call with ${names}, ${clock}. Focuses the call window.`,
        failed: ar ? "تعذّر فتح نافذة المكالمة." : "The call window couldn't be opened.",
      },
      handoff: {
        toPhone: ar ? "نقل المكالمة إلى الهاتف" : "Move to phone",
        toLaptop: ar ? "نقل المكالمة إلى الحاسوب" : "Move to laptop",
        here: ar ? "انضم هنا" : "Join here",
        elsewhere: (names: string, device: "desktop" | "phone"): string =>
          ar
            ? `في مكالمة مع ${names} على ${device === "phone" ? "هاتفك" : "حاسوبك"}`
            : `In a call with ${names} on your ${device === "phone" ? "phone" : "laptop"}`,
        pillLabel: (names: string, device: "desktop" | "phone"): string =>
          ar
            ? `في مكالمة مع ${names} على ${device === "phone" ? "هاتفك" : "حاسوبك"}. انقر لنقل المكالمة إلى هنا.`
            : `In a call with ${names} on your ${device === "phone" ? "phone" : "laptop"}. Click to move the call here.`,
        moving: ar ? "جارٍ نقل المكالمة…" : "Moving the call…",
        failed: ar
          ? "تعذّر نقل المكالمة؛ بقيت على الجهاز الآخر."
          : "Couldn't move the call; it stays on the other device.",
        movedTo: (device: "desktop" | "phone"): string =>
          ar
            ? `نُقلت المكالمة إلى ${device === "phone" ? "هاتفك" : "حاسوبك"}`
            : `The call moved to your ${device === "phone" ? "phone" : "laptop"}`,
        asked: ar ? "طُلب من هاتفك الانضمام." : "Asked your phone to join.",
      },
      pip: {
        open: ar ? "صورة داخل صورة" : "Picture-in-picture",
        close: ar ? "العودة إلى المكالمة الكاملة" : "Back to the full call",
        setting: ar
          ? "عوّم المكالمة تلقائيًا عند مغادرة Jarvis"
          : "Float the call when I leave Jarvis",
        windowTitle: ar ? "مكالمة — صورة داخل صورة" : "Call — picture-in-picture",
        hint: ar
          ? "انقر مرتين للعودة إلى المكالمة الكاملة"
          : "Double-click to go back to the full call",
        nobody: ar ? "لا أحد يتحدث" : "Nobody is talking",
      },
      captions: {
        button: ar ? "الترجمة النصية" : "Captions",
        panel: ar ? "إعدادات الترجمة النصية" : "Caption settings",
        show: ar ? "إظهار الترجمة النصية" : "Show captions",
        translateTo: ar ? "ترجمة إلى" : "Translate to",
        iSpeak: ar ? "أتحدث" : "I speak",
        off: ar ? "بدون ترجمة (الأصل فقط)" : "Off (original only)",
        auto: ar ? "كشف تلقائي" : "Auto-detect",
        you: ar ? "أنت" : "You",
        live: ar ? "ترجمة نصية مباشرة" : "Live captions",
        note: ar
          ? "يُحوَّل كلامك إلى نص على جهازك ويُرسل النص فقط إلى الآخرين. لا يغادر أي صوت جهازك، ولا يُحفظ شيء بعد المكالمة."
          : "Your speech is turned into text on this computer and only the text is sent to the others. No audio leaves it, and nothing is kept after the call.",
        language: (code: string): string => {
          const names: Record<string, [string, string]> = {
            en: ["English", "الإنجليزية"],
            ar: ["Arabic", "العربية"],
            "ar-EG": ["Arabic (Egypt)", "العربية (مصر)"],
            fr: ["French", "الفرنسية"],
            es: ["Spanish", "الإسبانية"],
            de: ["German", "الألمانية"],
            tr: ["Turkish", "التركية"],
            ur: ["Urdu", "الأردية"],
            hi: ["Hindi", "الهندية"],
            pt: ["Portuguese", "البرتغالية"],
            ru: ["Russian", "الروسية"],
          };
          const n = names[code];
          return n === undefined ? code : n[ar ? 1 : 0];
        },
        model: {
          title: (mb: number): string =>
            ar ? `نموذج الكلام · ${mb} ميغابايت` : `Speech model · ${mb} MB`,
          missing: ar
            ? "نزّل النموذج لتحويل صوتك إلى نص. يمكنك قراءة ترجمة الآخرين دونه."
            : "Download it to caption your own voice. You can still read everyone else's captions without it.",
          ready: ar ? "جاهز · مخزّن على هذا الجهاز" : "Ready · stored on this computer",
          download: ar ? "تنزيل" : "Download",
          cancel: ar ? "إلغاء" : "Cancel",
          remove: ar ? "حذف" : "Delete",
          progress: (pct: number): string => (ar ? `جارٍ التنزيل… ${pct}٪` : `Downloading… ${pct}%`),
          failed: ar ? "تعذّر التنزيل. حاول مجددًا." : "The download failed. Try again.",
          loading: ar ? "جارٍ تحميل نموذج الكلام…" : "Loading the speech model…",
          engineFailed: ar
            ? "تعذّر تحويل ميكروفونك إلى نص الآن."
            : "Your microphone can't be captioned right now.",
        },
      },
      bg: {
        button: ar ? "الخلفية" : "Background",
        menu: ar ? "خلفية الكاميرا" : "Camera background",
        none: ar ? "بدون" : "None",
        blur: ar ? "تمويه" : "Blur",
        scenes: {
          office: ar ? "مكتب" : "Office",
          plants: ar ? "نباتات" : "Plants",
          night: ar ? "ليل" : "Night",
          wood: ar ? "خشب" : "Wood",
          dusk: ar ? "غروب" : "Dusk",
        },
        addImage: ar ? "＋ صورة" : "＋ Image",
        yourImage: ar ? "صورتك" : "Your image",
        tag: (name: string): string => (ar ? `خلفية ${name}` : `${name} background`),
        note: ar
          ? "تعمل على جهازك؛ الطرف الآخر يستلم الفيديو النهائي فقط. معاينة قبل التطبيق."
          : "Runs on your computer; the other side only gets the finished video. A preview before you join.",
        preview: ar ? "معاينة الكاميرا مع الخلفية" : "Camera preview with the background",
        apply: ar ? "تطبيق" : "Apply",
        cancel: ar ? "إلغاء" : "Cancel",
        failed: ar
          ? "تعذّر تشغيل مؤثرات الخلفية على هذا الجهاز؛ تظهر الكاميرا كما هي."
          : "Background effects can't run on this computer; your camera is shown as it is.",
        imageFailed: ar ? "تعذّر استخدام تلك الصورة." : "That image couldn't be used.",
        needCamera: ar ? "شغّل الكاميرا لاختيار خلفية" : "Turn the camera on to choose a background",
      },
    };
  },
  // PR fix rooms in the renderer (fix-room-dialogs.ts, people-pr.ts, room-view.ts, inbox-view.ts).
  // Every code a service can return maps to a line here: raw error text and reasons never show.
  fixRoomUi: (language: "ar" | "en") => {
    const ar = language === "ar";
    const pick =
      (table: Record<string, [string, string]>) =>
      (code: string): string => {
        const row = table[code];
        return row === undefined ? "" : row[ar ? 1 : 0];
      };
    const connectErrors = pick({
      "unknown-transcript": [
        "Jarvis cannot find that session's history, so it cannot resume it",
        "لا يستطيع Jarvis إيجاد سجل هذه الجلسة ولذلك لا يمكنه استئنافها",
      ],
      "not-claude": ["Only Claude sessions can join a room", "جلسات Claude فقط يمكنها دخول الغرفة"],
      "session-live": [
        "That session is still running: quit it and try again",
        "الجلسة ما زالت تعمل: أنهِها ثم حاول مجددًا",
      ],
      "rooms-off": ["Rooms are turned off", "الغرف متوقفة"],
      "no-checkout": ["No local checkout of this repository", "لا توجد نسخة محلية من هذا المستودع"],
      "start-failed": ["The session could not start", "تعذّر بدء الجلسة"],
      cancelled: ["Cancelled", "أُلغي"],
      "kill-timeout": ["The session did not quit in time", "لم تُنهِ الجلسة نفسها في الوقت المحدد"],
      "fork-pr": ["Fork PRs aren't supported yet", "طلبات الدمج من fork غير مدعومة بعد"],
      "pr-head-unknown": [
        "Jarvis could not find this PR's branch",
        "تعذّر على Jarvis إيجاد فرع هذا الـ PR",
      ],
      "pr-head-mismatch": ["The PR moved — refresh and try again", "تغيّر الـ PR — حدّث وحاول مجددًا"],
      "branch-diverged": [
        "Your local branch has diverged from the PR's",
        "فرعك المحلي انحرف عن فرع الـ PR",
      ],
      "worktree-dirty": [
        "That worktree has uncommitted changes",
        "شجرة العمل هذه فيها تغييرات غير محفوظة",
      ],
      "fetch-failed": ["Could not fetch the PR's branch", "تعذّر جلب فرع الـ PR"],
      "invalid-branch": ["That branch name is not allowed", "اسم الفرع غير مسموح"],
      "open-failed": ["The room could not be opened", "تعذّر فتح الغرفة"],
      "not-signed-in": [
        "Sign in to Jarvis collaboration first",
        "سجّل الدخول إلى التعاون في Jarvis أولًا",
      ],
      "not-tracked": ["Track this PR review first", "تتبّع مراجعة هذا الـ PR أولًا"],
      "not-host": [
        "Only the PR's author or whoever tracked it first can open a fix room",
        "يستطيع فتح غرفة إصلاح كاتب الـ PR أو من تتبّعه أولًا فقط",
      ],
      "no-project": ["No project here has this repository", "لا يوجد مشروع هنا لهذا المستودع"],
      exists: ["This PR already has a fix room", "لهذا الـ PR غرفة إصلاح بالفعل"],
      "too-many-members": ["Too many members for one room", "أعضاء كثيرون لغرفة واحدة"],
      "members-changed": [
        "Someone's role changed — reopen the dialog and check the list",
        "تغيّر دور أحدهم — أعد فتح النافذة وراجع القائمة",
      ],
      "invalid-room": ["This PR's room name is not allowed", "اسم غرفة هذا الـ PR غير مسموح"],
      "no-room": ["The room could not be created", "تعذّر إنشاء الغرفة"],
    });
    const pushErrors = pick({
      unknown: ["That request is gone", "هذا الطلب لم يعد موجودًا"],
      expired: [
        "That request expired — the agent will ask again",
        "انتهى الطلب — سيطلب الوكيل مجددًا",
      ],
      moved: [
        "New commits since the request — Jarvis will ask again",
        "توجد commits جديدة منذ الطلب — سيسأل Jarvis مجددًا",
      ],
      rejected: [
        "GitHub refused the push (someone pushed first?)",
        "رفض GitHub الدفع (هل دفع أحد قبلك؟)",
      ],
      failed: ["The push failed", "فشل الدفع"],
      closed: ["This fix room is closed", "غرفة الإصلاح هذه مغلقة"],
    });
    const joinErrors = pick({
      "no-answer": ["The host did not answer", "لم يرد المضيف"],
      "not-member": ["You are not a member of this room", "لست عضوًا في هذه الغرفة"],
      "no-role": [
        "You need the agent-chat role on this project",
        "تحتاج إلى دور agent-chat على هذا المشروع",
      ],
      closed: ["This fix room is closed", "غرفة الإصلاح هذه مغلقة"],
      "host-offline": ["The host is offline", "المضيف غير متصل"],
    });
    const generic = ar ? "حدث خطأ" : "Something went wrong";
    /** "1 member" / "3 members"; Arabic: singular, dual, 3-10 plural, 11+ singular accusative. */
    const memberCount = (n: number, arabic: boolean): string => {
      if (!arabic) return `${n} member${n === 1 ? "" : "s"}`;
      if (n === 1) return "عضو واحد";
      if (n === 2) return "عضوان";
      return n >= 3 && n <= 10 ? `${n} أعضاء` : `${n} عضوًا`;
    };
    return {
      openRoom: ar ? "فتح غرفة إصلاح" : "Open fix room",
      notHost: ar
        ? "يستطيع فتح غرفة إصلاح كاتب الـ PR أو من تتبّعه أولًا فقط"
        : "Only the PR's author or whoever tracked it first can open a fix room",
      confirmedOf: (n: number, m: number): string =>
        ar ? `${n}/${m} مؤكدة` : `${n}/${m} confirmed`,
      roomProgress: (n: number, m: number): string =>
        ar ? `الغرفة · ${n}/${m} مؤكدة` : `Room · ${n}/${m} confirmed`,
      roomButton: ar ? "الغرفة" : "Room",
      openTitle: (ref: string): string =>
        ar ? `فتح غرفة إصلاح لـ ${ref}` : `Open fix room for ${ref}`,
      openSub: (name: string): string =>
        ar
          ? `غرفة خاصة باسم "${name}". فقط الأشخاص أدناه وجلسة الوكيل التي يختارها كل منهم يمكنهم القراءة والكتابة. لا أحد غيرهم على المشروع يراها.`
          : `A private room named "${name}". Only the people below and the agent session each of them chooses can read or post. Nobody else on the project sees it.`,
      roomName: (ref: string): string => `Fix · ${ref}`,
      you: ar ? "أنت" : "You",
      reason: (r: string): string =>
        (
          ({
            author: ar ? "صاحب الـ PR" : "PR author",
            "first-tracker": ar ? "أول من تتبّع" : "first tracker",
            reviewer: ar ? "مراجع مطلوب" : "requested reviewer",
            "in-thread": ar ? "في هذه السلسلة" : "in this thread",
            added: ar ? "مضاف" : "added",
          }) as Record<string, string>
        )[r] ?? r,
      agentChat: "agent-chat",
      needsRole: ar ? "يحتاج دور agent-chat" : "needs agent-chat role",
      raiseRole: ar ? "رفع الدور…" : "Raise role…",
      confirmRaise: (who: string): string =>
        ar
          ? `منح ${who} دور agent-chat على هذا المشروع؟`
          : `Give ${who} the agent-chat role on this project?`,
      roleRaiseFailed: ar ? "تعذّر رفع الدور" : "Could not raise the role",
      notInChat: ar ? "ليس في هذه المحادثة" : "not in this chat",
      onlineHint: ar
        ? "تعمل فقط ما دام Jarvis لديك متصلًا."
        : "Works only while your Jarvis is online.",
      cancel: ar ? "إلغاء" : "Cancel",
      create: ar ? "إنشاء الغرفة" : "Create room",
      loading: ar ? "جارٍ التحميل…" : "Loading…",
      noMembers: ar ? "اختر عضوًا واحدًا على الأقل" : "Pick at least one member",
      connectError: (code: string): string => connectErrors(code) || generic,
      pushError: (code: string): string => pushErrors(code) || generic,
      joinError: (code: string): string =>
        joinErrors(code) || (ar ? "تعذّر الانضمام" : "Could not join"),
      offerTitle: ar ? "الانضمام إلى غرفة الإصلاح" : "Join fix room",
      offerLine: (host: string, n: number): string =>
        ar
          ? `يستضيفها ${host} · ${memberCount(n, true)} · تعمل فقط ما دام Jarvis لديه متصلًا`
          : `Hosted by ${host} · ${memberCount(n, false)} · works only while their Jarvis is online`,
      join: ar ? "الانضمام إلى غرفة الإصلاح" : "Join fix room",
      decline: ar ? "رفض" : "Decline",
      connectAgent: ar ? "ربط وكيل…" : "Connect an agent…",
      pickerTitle: (name: string): string =>
        ar ? `ربط وكيل بـ "${name}"` : `Connect an agent to "${name}"`,
      pickerSub: ar
        ? "الجلسة التي تختارها فقط تحصل على الوصول إلى الغرفة. جلساتك الأخرى لا."
        : "Only the session you choose gets access to the room. Your other sessions don't.",
      existing: ar ? "جلسة موجودة" : "Existing session",
      resumes: ar ? "(تُستأنف)" : "(resumes it)",
      newSession: ar ? "جلسة جديدة" : "New session",
      noSessions: ar ? "لا توجد جلسات لهذا المشروع" : "No sessions for this project",
      terminal: ar ? "طرفية" : "terminal",
      ago: (ms: number): string => {
        const m = Math.max(1, Math.round(ms / 60_000));
        if (m < 60) return ar ? `قبل ${m} د` : `${m}m ago`;
        const h = Math.round(m / 60);
        if (h < 48) return ar ? `قبل ${h} س` : `${h}h ago`;
        const d = Math.round(h / 24);
        return ar ? `قبل ${d} يوم` : `${d}d ago`;
      },
      busy: ar ? "مشغولة، تُعاد عند الخمول" : "busy, restarts when idle",
      account: ar ? "الحساب" : "Account",
      accountDefault: ar ? "(افتراضي)" : "(default)",
      worktree: ar ? "شجرة العمل" : "Worktree",
      worktreePlaceholder: ar ? "مثال: fix-api-7" : "e.g. fix-api-7",
      brief: ar ? "التوجيه" : "Brief",
      restartTitle: ar
        ? "إعادة التشغيل داخل الغرفة (مع الإبقاء على السياق)"
        : "Restart into room (keeps context)",
      restartAsk: ar
        ? "إعادة التشغيل داخل الغرفة (مع الإبقاء على السياق)؟"
        : "Restart into room (keeps context)?",
      restartBody: ar
        ? "يسأل Jarvis أولًا ثم ينهي هذه الجلسة ويستأنفها مع الغرفة. المعرّف نفسه ولا يبقى شيء قديم يعمل."
        : "Jarvis asks first, then ends this session and resumes it with the room added. Same session id, nothing old is left running.",
      restartBusy: ar
        ? "هذه الجلسة مشغولة. يسأل Jarvis أولًا ثم يعيد تشغيلها داخل الغرفة عند خمولها."
        : "This session is busy. Jarvis asks first, then restarts it into the room when it next goes idle.",
      quitTitle: ar
        ? "أنهِها ثم يستأنفها Jarvis في الغرفة"
        : "Quit it, then Jarvis resumes it in the room",
      quitBody: ar
        ? "أنهِ الجلسة في الطرفية. ينتظر Jarvis خروج العملية ثم يستأنفها كجلسة Jarvis في الغرفة."
        : "Quit the session in your terminal. Jarvis waits until the process has exited, then resumes it as a Jarvis session in the room.",
      guardrail: ar
        ? "حارس Jarvis: الاختبارات والبناء والتعديل والـ commit تعمل بحرية. كل دفع ينتظر موافقتك."
        : "Jarvis guardrail: tests, builds, edits and commits run freely. Every push waits for you.",
      connect: ar ? "ربط" : "Connect",
      noTarget: ar ? "اختر جلسة موجودة أو جديدة أولًا" : "Choose an existing or a new session first",
      needAccount: ar ? "اختر حسابًا" : "Choose an account",
      needWorktree: ar ? "أدخل اسم شجرة العمل" : "Enter a worktree name",
      needBrief: ar ? "اكتب التوجيه" : "Write a brief",
      phaseWaitingIdle: ar ? "ينتظر خمول الجلسة…" : "Waiting for the session to go idle…",
      phaseWaitingExit: ar ? "ينتظر إنهاء الجلسة…" : "Waiting for you to quit the session…",
      phaseStarted: ar ? "تم ربط الوكيل" : "Agent connected",
      waiting: ar ? "بانتظار…" : "waiting…",
      connectedNote: (agent: string): string => (ar ? `${agent} متصل` : `${agent} connected`),
      // The room header and panel.
      members: ar ? "الأعضاء" : "Members",
      agents: ar ? "الوكلاء المتصلون" : "Connected agents",
      hostChip: ar ? "مضيف" : "host",
      removeMember: (who: string): string => (ar ? `إزالة ${who}` : `Remove ${who}`),
      confirmRemove: (who: string): string =>
        ar
          ? `إزالة ${who} من الغرفة؟ يُسحب وصوله فورًا.`
          : `Remove ${who} from the room? Their access is revoked at once.`,
      confirmRemoveYes: ar ? "إزالة" : "Remove",
      addMember: ar ? "إضافة عضو…" : "Add member…",
      addMemberDo: ar ? "إضافة" : "Add",
      disconnect: ar ? "فصل" : "Disconnect",
      confirmDisconnect: (agent: string): string =>
        ar
          ? `فصل ${agent}؟ يُسحب وصول الجلسة إلى الغرفة وتستمر الجلسة بدونها.`
          : `Disconnect ${agent}? It loses its access to the room; the session keeps running without it.`,
      noAgents: ar ? "لا وكيل متصل" : "No agent connected",
      thread: ar ? "السلسلة" : "Thread",
      addContact: ar ? "+ إضافة جهة اتصال" : "+ Add a contact",
      changeFailed: ar ? "تعذّر تغيير الغرفة" : "Could not change the room",
      findings: ar ? "الملاحظات" : "Findings",
      privateLine: (n: number, hosted: boolean): string =>
        ar
          ? `خاصة · ${memberCount(n, true)}${hosted ? " · يستضيفها أنت" : ""}`
          : `private · ${memberCount(n, false)}${hosted ? " · hosted by you" : ""}`,
      closedLine: ar
        ? "أُغلقت غرفة الإصلاح: للقراءة فقط والسجل محفوظ"
        : "Fix room closed: read-only, history kept",
      needsUpdate: ar ? "يحتاج المضيف إلى نسخة أحدث من Jarvis" : "The host needs a newer Jarvis",
      noCheckout: ar
        ? "لا توجد نسخة محلية من هذا المستودع"
        : "No local checkout of this repository",
      postAsYou: ar ? "اكتب كأنت. يراها الوكلاء" : "Post as you. The agents see it",
      post: ar ? "نشر" : "Post",
      close: ar ? "إغلاق" : "Close",
      noMessages: ar ? "لا رسائل بعد" : "No messages yet",
      noHistoryKept: ar ? "لم يُحفظ أي سجل" : "No history was kept",
      historyAsOf: (at: number): string => {
        const when = new Date(at).toLocaleString(ar ? "ar" : "en");
        return ar ? `السجل حتى ${when}` : `History as of ${when}`;
      },
      readFailed: ar ? "تعذّرت قراءة الغرفة" : "Could not read the room",
      postFailed: ar ? "تعذّر إرسال الرسالة" : "The message was not sent",
      taskStatus: (s: string, blocked: boolean, human = false): string =>
        human && (s === "confirmed" || s === "done")
          ? ar
            ? "تم القرار"
            : "Decided"
          : human
            ? ar
              ? "يحتاج إنسانًا"
              : "Needs human"
            : blocked
              ? ar
                ? "محجوبة"
                : "Blocked"
              : ((
                  {
                    open: ar ? "مفتوحة" : "Open",
                    claimed: ar ? "مستلمة" : "Claimed",
                    done: ar ? "منجزة" : "Done",
                    confirmed: ar ? "مؤكدة" : "Confirmed",
                  } as Record<string, string>
                )[s] ?? s),
      // The push card.
      pushWants: (agent: string, n: number, branch: string, tasks: number[]): string => {
        const list = tasks.map((t) => `#${t}`).join(", ");
        const fixes = tasks.length === 0 ? "" : ` (${ar ? "يصلح" : "fixes"} ${list})`;
        return ar
          ? `${agent} يريد دفع ${n} commits إلى ${branch}${fixes}`
          : `${agent} wants to push ${n} commits to ${branch}${fixes}`;
      },
      pushKind: ar ? "طلب دفع من غرفة إصلاح" : "Fix room push request",
      onlyYou: ar ? "فقط أنت تستطيع الموافقة" : "only you can approve",
      push: ar ? "دفع" : "Push",
      notYet: ar ? "ليس الآن" : "Not yet",
      pushedLine: (sha: string): string => {
        const at = sha === "" ? "" : ` ${sha}`;
        return ar ? `تم الدفع${at} · طُلبت إعادة الفحص` : `Pushed${at} · re-check asked`;
      },
      heldLine: ar ? "ليس الآن: لن يُدفع شيء" : "Not yet: nothing was pushed",
    };
  },
  inboxUi: (language: "ar" | "en") => {
    const ar = language === "ar";
    return {
      title: ar ? "الوارد" : "Inbox",
      close: ar ? "إغلاق" : "Close",
      waiting: (n: number): string => (ar ? `${n} بانتظارك` : `${n} waiting for you`),
      /** The header when only missed calls are listed (they are never counted as waiting). */
      missedCalls: (n: number): string => {
        if (!ar) return `${n} missed call${n === 1 ? "" : "s"}`;
        if (n === 1) return "مكالمة فائتة واحدة";
        if (n === 2) return "مكالمتان فائتتان";
        if (n >= 3 && n <= 10) return `${n} مكالمات فائتة`;
        return `${n} مكالمة فائتة`;
      },
      voiceCall: ar ? "مكالمة صوتية" : "Voice call",
      videoCall: ar ? "مكالمة فيديو" : "Video call",
      callBack: ar ? "معاودة الاتصال" : "Call back",
      callBackVideo: ar ? "فيديو" : "Video",
      message: ar ? "رسالة" : "Message",
      dismiss: ar ? "تجاهل" : "Dismiss",
      ago: (ms: number): string => {
        const min = Math.max(0, Math.floor(ms / 60_000));
        if (min < 1) return ar ? "الآن" : "just now";
        if (min < 60) return ar ? `منذ ${min} د` : `${min} min ago`;
        const h = Math.floor(min / 60);
        if (h < 24) return ar ? `منذ ${h} س` : `${h} h ago`;
        const d = Math.floor(h / 24);
        return ar ? `منذ ${d} يوم` : `${d} d ago`;
      },
      nothing: ar ? "لا شيء بانتظارك." : "Nothing is waiting for you.",
      filters: ar
        ? {
            all: "الكل",
            edits: "التعديلات",
            connect: "الاتصال",
            agent: "الوكيل",
            calls: "المكالمات",
          }
        : { all: "All", edits: "Edits", connect: "Connect", agent: "Agent", calls: "Calls" },
      filterAria: ar ? "تصفية الوارد" : "Filter the inbox",
      proposedEdit: ar ? "تعديل مقترح" : "Proposed edit",
      sensitiveTag: ar ? "حسّاس" : "sensitive",
      connectRequest: ar ? "طلب اتصال" : "Connect request",
      wantsToConnect: ar ? " يريد الاتصال بك" : " wants to connect",
      viaGithub: ar
        ? "عبر GitHub (يتابعك أو تتابعه)، دون رابط دعوة"
        : "via GitHub (follows you, or you follow them), no invite link",
      agentMessage: ar ? "رسالة إلى وكيلك" : "Message to your agent",
      agentReply: ar ? "رد وكيلك" : "Your agent's reply",
      loadingReply: ar ? "جارٍ تحميل الرد…" : "Loading the reply…",
      sendReply: ar ? "إرسال الرد" : "Send reply",
      refreshReply: ar ? "تحديث الرد" : "Refresh reply",
      replyMore: ar ? "أضاف الوكيل المزيد منذ هذا الرد." : "The agent added more since this reply.",
      waitingIdle: ar ? "بانتظار أن يصبح الوكيل متاحًا…" : "Waiting for the agent to be idle…",
      waitingReply: ar ? "بانتظار رد وكيلك…" : "Waiting for your agent's reply…",
      refused: ar ? "رُفض تلقائيًا" : "Refused automatically",
      refusedTitle: (title: string): string =>
        ar ? `رُفض تعديل: ${title}` : `Edit refused: ${title}`,
      refusedGit: ar
        ? "التعديلات داخل .git لا تُطبَّق أبدًا. لم يتغير شيء."
        : "Diffs into .git are never applied. Nothing changed.",
      coedit: ar ? "دعوة تحرير مشترك" : "Co-edit invitation",
      invitedYou: ar ? " دعاك للتحرير المشترك" : " invited you to edit together",
      missedCall: (video: boolean): string =>
        video
          ? ar
            ? "مكالمة فيديو فائتة"
            : "Missed video call"
          : ar
            ? "مكالمة فائتة"
            : "Missed call",
      declinedCall: ar ? "مكالمة مرفوضة" : "Declined call",
      verified: ar ? "تم التحقق على GitHub" : "verified on GitHub",
      approve: ar ? "موافقة" : "Approve",
      decline: ar ? "رفض" : "Decline",
      letAgentAnswer: ar ? "دع الوكيل يجيب" : "Let agent answer",
      requestKind: ar ? "طلب" : "Request",
      attachedChange: ar ? "التغيير المرفق" : "The attached change",
      requestInChat: ar
        ? "طُلب في محادثة: الرد الذي ترسله يظهر فيها أيضًا."
        : "Asked in a chat: the reply you send also appears there.",
      handleAs: ar ? "التعامل معه كـ" : "Handle it as",
      handleAgent: ar ? "اسأل وكيلي" : "Ask my agent",
      handleApply: ar ? "طبّق التغيير" : "Apply the change",
      handleChat: ar ? "رد في المحادثة فقط" : "Just reply in chat",
      handleApplyOff: ar
        ? "لا يوجد تغيير مرفق، أو دوره لا يسمح بالتطبيق."
        : "No change attached, or their role doesn't allow applying it.",
      agentSession: ar ? "جلسة الوكيل:" : "Agent session:",
      newSession: ar ? "جلسة جديدة" : "a new session",
      inChat: ar ? "تُجيب في المحادثة" : "Answering in chat",
      join: ar ? "انضمام" : "Join",
      guardBlocked: ar ? "هذه الجلسة محظورة بحارس غرفة" : "This session is blocked by a room guard",
      files: (n: number): string => (ar ? `${n} ملفات` : `${n} file${n === 1 ? "" : "s"}`),
      keys: ar ? "J/K التالي والسابق · A تطبيق · R رفض" : "J/K next · A apply · R reject",
      proposedBy: ar ? "اقترحه" : "Proposed by",
      sensitiveBannerTitle: ar ? "يمس ملفًا حسّاسًا:" : "Touches a sensitive file:",
      sensitiveBannerBody: ar
        ? "قد تشغّل هذه الملفات شيفرة أو تغيّر سلوك المستودع. اقرأ التغيير قبل تطبيقه."
        : "These files can run code or change how the repository behaves. Read this change before applying.",
      readChange: ar ? "قرأتُ التغيير في" : "I read the change to",
      reject: ar ? "رفض" : "Reject",
      editDiff: ar ? "تعديل الـ diff" : "Edit diff",
      discardEdits: ar ? "تجاهل التعديلات" : "Discard edits",
      apply: (n: number): string =>
        ar ? `تطبيق ${n} ملفات` : `Apply ${n} file${n === 1 ? "" : "s"}`,
      applying: ar ? "جارٍ التطبيق…" : "Applying…",
      refusedBanner: ar
        ? "مرفوض: هذا التعديل يمس .git ولا يُطبَّق أبدًا."
        : "Refused: this change touches .git and is never applied.",
      loadingDiff: ar ? "جارٍ تحميل التعديل…" : "Loading the change…",
      diffFailed: ar ? "تعذّر تحميل التعديل." : "Couldn't load the change.",
      retry: ar ? "أعد المحاولة" : "Retry",
      openEditHint: ar
        ? "افتح «تعديل الـ diff» لمراجعة التغيير كاملًا."
        : "Open Edit diff to review the whole change.",
      pickItem: ar ? "اختر عنصرًا من القائمة" : "Pick an item from the list",
      noDetail: ar ? "لا تفاصيل أخرى لهذا العنصر." : "Nothing more to review here.",
      failed: ar ? "لم تنجح العملية." : "That didn't work.",
      joinFailed: ar ? "تعذّر الانضمام." : "Couldn't join.",
      joinReasons: ar
        ? ({
            "no-invitation": "انتهت هذه الدعوة.",
            "signed-out": "سجّل الدخول بـ GitHub أولًا.",
            "no-local-project": "تحتاج نسخة محلية من المشروع مضافة إلى جارفيس.",
            already: "أنت في هذه الجلسة بالفعل.",
            offline: "المالك غير متصل.",
            timeout: "لم يرد المالك.",
            ended: "انتهت الجلسة.",
          } as Record<string, string>)
        : ({
            "no-invitation": "That invitation has expired.",
            "signed-out": "Sign in with GitHub first.",
            "no-local-project": "You need a local checkout of this project, added to Jarvis.",
            already: "Already in that session.",
            offline: "The owner is offline.",
            timeout: "The owner didn't answer.",
            ended: "That session has ended.",
          } as Record<string, string>),
    };
  },

  // Settings → Remote access. Every line of this panel is bilingual, its
  // title included, unlike the older section titles (ruling S22): it is new,
  // and its warning is the one sentence in Settings that must never exist in
  // only one language.
  remoteTitle: (language: "ar" | "en"): string =>
    language === "ar" ? "الوصول عن بُعد" : "Remote access",
  remoteEnabledLabel: (language: "ar" | "en"): string =>
    language === "ar" ? "السماح بالوصول عن بُعد" : "allow remote access",
  remoteState: (enabled: boolean, language: "ar" | "en"): string =>
    language === "ar" ? (enabled ? "مفعّل" : "متوقف") : enabled ? "On" : "Off",
  remoteReachableOn: (language: "ar" | "en"): string =>
    language === "ar" ? "متاح عبر" : "reachable on",
  // Loopback names no interface: "this machine only" is the whole fact, and
  // `lo0` versus `Loopback Pseudo-Interface 1` is noise. The others name the
  // interface because two LAN addresses (Wi-Fi and a Docker bridge) are
  // otherwise indistinguishable. "Tailscale" for the mesh kind: 100.64/10 is
  // also carrier-grade NAT space, but on a laptop an address there is
  // overwhelmingly a tailnet, and the real address is printed beside it.
  remoteBindChoiceLabel: (kind: BindKind, iface: string, language: "ar" | "en"): string => {
    const names = {
      ar: { lan: "الشبكة المحلية", mesh: "شبكة Tailscale", other: "شبكة أخرى" },
      en: { lan: "Local network", mesh: "Tailscale", other: "Other network" },
    };
    if (kind === "loopback") return language === "ar" ? "هذا الحاسوب فقط" : "This machine only";
    const name = names[language][kind];
    return iface === "" ? name : `${name} — ${iface}`;
  },
  // The two primary "reachable on" radios (round 3): a plain "Tailscale" /
  // "Local Wi-Fi" name with no interface suffix — the mono address beside it
  // is the detail, and Advanced… (below) is where every other choice,
  // interface name included, still lives.
  remoteTailscaleLabel: (language: "ar" | "en"): string =>
    language === "ar" ? "شبكة Tailscale" : "Tailscale",
  remoteWifiLabel: (language: "ar" | "en"): string =>
    language === "ar" ? "واي فاي محلي" : "Local Wi-Fi",
  remoteTailscaleMissing: (language: "ar" | "en"): string =>
    language === "ar"
      ? "ثبّت Tailscale على هذا الحاسوب وعلى الهاتف."
      : "Install Tailscale on this Mac and the phone.",
  /** The headings that split the Remote access section. */
  remoteGroup: (group: "reach" | "notify" | "elsewhere" | "more", language: "ar" | "en"): string =>
    ({
      reach: { en: "Where this computer can be reached", ar: "أين يمكن الوصول إلى هذا الكمبيوتر" },
      notify: { en: "Notifications", ar: "الإشعارات" },
      elsewhere: { en: "Browser and Tailscale access", ar: "الوصول من المتصفح وTailscale" },
      more: { en: "More options", ar: "خيارات أخرى" },
    })[group][language],
  /** What a phone needs before it can use the pairing code. */
  remotePairReach: (kind: "tailscale" | "local" | "this-machine", language: "ar" | "en"): string =>
    ({
      tailscale: {
        en: "Before you scan: open the Tailscale app on the phone or tablet, sign in with the same account as this computer, and turn it on.",
        ar: "قبل المسح: افتح تطبيق Tailscale على الهاتف أو الجهاز اللوحي، وسجّل الدخول بنفس حساب هذا الكمبيوتر، ثم شغّله.",
      },
      local: {
        en: "Before you scan: connect the phone or tablet to the same Wi-Fi as this computer.",
        ar: "قبل المسح: صِل الهاتف أو الجهاز اللوحي بنفس شبكة Wi-Fi الخاصة بهذا الكمبيوتر.",
      },
      "this-machine": {
        en: "Phones and tablets can't reach this computer yet. Choose Tailscale or Local Wi-Fi below, then make a new code.",
        ar: "لا يمكن للهواتف والأجهزة اللوحية الوصول إلى هذا الكمبيوتر بعد. اختر Tailscale أو شبكة Wi-Fi المحلية أدناه، ثم أنشئ رمزًا جديدًا.",
      },
    })[kind][language],
  remoteVirtualNetwork: (language: "ar" | "en"): string =>
    language === "ar" ? "شبكة افتراضية على هذا الكمبيوتر" : "Virtual network on this computer",
  remoteAdvancedLabel: (language: "ar" | "en"): string =>
    language === "ar" ? "خيارات متقدمة…" : "Advanced…",
  remoteOtherAddress: (language: "ar" | "en"): string =>
    language === "ar" ? "عنوان آخر…" : "Other…",
  remoteOtherPlaceholder: (language: "ar" | "en"): string =>
    language === "ar" ? "عنوان IP، مثل 192.168.1.20" : "an IP address, e.g. 192.168.1.20",
  // Shown for every spelling of the unspecified address. Not refused — on a
  // trusted network that may be exactly what the user wants — but never
  // chosen without saying so.
  remoteAllInterfaces: (language: "ar" | "en"): string =>
    language === "ar"
      ? "هذا العنوان يستمع على كل شبكة يتصل بها هذا الحاسوب، بما فيها الشبكات التي ينضم إليها لاحقًا."
      : "This address listens on every network this machine is on, including ones it joins later.",
  remotePortLabel: (language: "ar" | "en"): string => (language === "ar" ? "المنفذ" : "port"),
  remotePortNote: (language: "ar" | "en"): string =>
    language === "ar"
      ? "القيمة 0 تختار منفذًا متاحًا، ويحمله رمز الإقران إلى الهاتف."
      : "0 picks a free port; the pairing code carries it to the phone.",
  remoteProxyLabel: (language: "ar" | "en"): string =>
    language === "ar" ? "وكيل الأدوات الجانبية" : "sidecar proxy",
  remoteProxyNote: (language: "ar" | "en"): string =>
    language === "ar"
      ? "يتيح تبويبات المحرر وقواعد البيانات والعناقيد على الهاتف. يحتاج إلى شهادة حقيقية، مثل التي يصدرها tailscale cert."
      : "Opens the Editor, Database and Cluster tabs on the phone. Needs a real certificate, such as one from tailscale cert.",
  remotePushLabel: (language: "ar" | "en"): string =>
    language === "ar" ? "الإشعارات الفورية" : "push notifications",
  remotePushNote: (language: "ar" | "en"): string =>
    language === "ar"
      ? "الجزء الوحيد الذي يمر عبر طرف ثالث: يصل الإشعار عن طريق Apple أو Google، لذلك لا يحمل أبدًا مخرجات الوكلاء ولا الملفات ولا الأوامر."
      : "The one part that involves a third party: a notification travels through Apple or Google, so it never carries agent output, files or commands.",
  // M12 Task 4: the bridge's own idle timer (M12 Task 1). 0 = never, same
  // convention as remotePortNote's "0 picks a free port" — a number field
  // whose zero has a named meaning, not a missing value.
  remoteIdleLabel: (language: "ar" | "en"): string =>
    language === "ar" ? "الإيقاف التلقائي بعد (بالدقائق)" : "auto-disable after (minutes)",
  remoteIdleNote: (language: "ar" | "en"): string =>
    language === "ar"
      ? "0 = أبدًا. يُحتسب الوقت فقط أثناء عدم اتصال أي جهاز وعدم فتح رمز إقران."
      : "0 = never. Counts only while no device is connected and no pairing code is open.",
  // The state line under the idle field, rendered from RemoteStatus.idle
  // (bridge.ts's RemoteIdleStatus), never from the draft — the same
  // status-not-draft discipline remoteCertificateReal/SelfSigned follow.
  remoteIdleArmed: (disableAt: number, language: "ar" | "en"): string => {
    const formatted = new Date(disableAt).toLocaleString(language === "ar" ? "ar" : "en");
    return language === "ar"
      ? `سيتوقف الوصول عن بُعد تلقائيًا في ${formatted}`
      : `Will turn off automatically at ${formatted}`;
  },
  remoteIdleDisabled: (at: number, minutes: number, language: "ar" | "en"): string => {
    const formatted = new Date(at).toLocaleString(language === "ar" ? "ar" : "en");
    const arabicMinutes =
      minutes === 1
        ? "دقيقة واحدة"
        : minutes === 2
          ? "دقيقتين"
          : minutes <= 10
            ? `${minutes} دقائق`
            : `${minutes} دقيقة`;
    return language === "ar"
      ? `توقف الوصول عن بُعد تلقائيًا في ${formatted} بعد ${arabicMinutes} من الخمول`
      : `Turned off automatically at ${formatted} after ${minutes} min idle`;
  },
  // Ruling b: separate consent from remotePushLabel's switch, same reason
  // remoteProxyLabel is separate from remoteEnabledLabel — it widens what a
  // notification is allowed to say, not whether one is sent at all, so it
  // stays enabled even while push itself is off (the note explains why).
  remotePushProjectsLabel: (language: "ar" | "en"): string =>
    language === "ar" ? "تضمين أسماء المشاريع" : "include project names",
  remotePushProjectsNote: (language: "ar" | "en"): string =>
    language === "ar"
      ? "عند الإيقاف: لا يذكر الإشعار اسم المشروع أبدًا."
      : "Off: a notification never names the project.",
  remotePairTitle: (language: "ar" | "en"): string =>
    language === "ar" ? "إقران جهاز" : "Pair a device",
  remoteNewCode: (language: "ar" | "en"): string => (language === "ar" ? "رمز جديد" : "New code"),
  // The bridge is real now (M4). "New code" is disabled while the switch
  // above is off — turn it on and Save first.
  remotePairSaveFirst: (language: "ar" | "en"): string =>
    language === "ar"
      ? "فعّل الوصول عن بُعد أولًا لإقران جهاز."
      : "Turn on remote access first to pair a device.",
  remotePairInstructions: (language: "ar" | "en"): string =>
    language === "ar"
      ? "افتح تطبيق Jarvis على هاتفك وامسح أو الصق هذا الرابط قبل انتهاء صلاحيته."
      : "Open the Jarvis app on your phone and scan or paste this link before it expires.",
  // `tail` is always the last 4 hex characters of the pinned certificate's
  // fingerprint — same wording as the phone's own confirm step
  // (apps/mobile/src/lib/i18n.ts "pair.confirm"), so the two screens read
  // as the same comparison rather than two different phrasings of it.
  remotePairFingerprintTail: (tail: string, language: "ar" | "en"): string =>
    language === "ar" ? `الشهادة تنتهي بـ …${tail}.` : `Certificate ends in …${tail}.`,
  // "Expires in 1:47" — minutes:seconds, no leading zero on the minutes.
  remotePairExpires: (seconds: number, language: "ar" | "en"): string => {
    const clamped = Math.max(0, seconds);
    const minutes = Math.floor(clamped / 60);
    const rest = String(clamped % 60).padStart(2, "0");
    const clock = `${minutes}:${rest}`;
    return language === "ar" ? `تنتهي خلال ${clock}` : `Expires in ${clock}`;
  },
  remotePairCancel: (language: "ar" | "en"): string => (language === "ar" ? "إلغاء" : "Cancel"),
  // Templates carry a literal "{name}" placeholder rather than the caller
  // splicing the name into the returned string and having remote-status.ts
  // (or settings.ts) find it again with `indexOf(name)` — a name that
  // happens to equal one of the template's own words (an Arabic device
  // named "الجهاز", say) would otherwise match the *template's* word
  // instead of the real interpolation point. remote*Parts below hands back
  // the split already done, against the template itself, so the split is
  // correct regardless of what the name contains.
  remotePairWaiting: (name: string, language: "ar" | "en"): string => {
    const { before, after } = splitOnNamePlaceholder(REMOTE_PAIR_WAITING_TEMPLATE[language]);
    return `${before}${name}${after}`;
  },
  remotePairWaitingParts: (language: "ar" | "en"): { before: string; after: string } =>
    splitOnNamePlaceholder(REMOTE_PAIR_WAITING_TEMPLATE[language]),
  remoteDevicesTitle: (language: "ar" | "en"): string =>
    language === "ar" ? "الأجهزة المقترنة" : "Paired devices",
  remoteNoDevices: (language: "ar" | "en"): string =>
    language === "ar" ? "لا توجد أجهزة مقترنة." : "No devices are paired.",
  remoteDeviceConnected: (language: "ar" | "en"): string =>
    language === "ar" ? "متصل الآن" : "connected",
  // `at` is a plain timestamp (ms since epoch) with no per-device language
  // signal beyond the language it is rendered in — Intl's own locale tag
  // covers calendar/script/digit conventions for that language well enough
  // without a full per-device locale.
  remoteDeviceLastSeen: (at: number, language: "ar" | "en"): string => {
    const formatted = new Date(at).toLocaleString(language === "ar" ? "ar" : "en");
    return language === "ar" ? `آخر ظهور: ${formatted}` : `last seen ${formatted}`;
  },
  remoteDeviceNeverSeen: (language: "ar" | "en"): string =>
    language === "ar" ? "لم يتصل بعد" : "never connected",
  // Ruling h: platform only, mirroring RemoteDeviceStatus.push — never the
  // token, and never whether push itself is enabled on the laptop (that is
  // the switch above, remotePushLabel).
  remoteDevicePush: (platform: "ios" | "android", language: "ar" | "en"): string => {
    if (language === "ar") {
      return platform === "ios" ? "الإشعارات مفعّلة (آيفون)" : "الإشعارات مفعّلة (أندرويد)";
    }
    return platform === "ios" ? "Notifications on (iPhone)" : "Notifications on (Android)";
  },
  remoteRevoke: (language: "ar" | "en"): string => (language === "ar" ? "إلغاء الإقران" : "Revoke"),
  // Settings → Phone access, Sync, and removing a paired phone. The removal
  // words state the limits: a phone out of reach cannot be wiped.
  /** What runs on this computer and what runs on the phone. */
  whereUi: (language: "ar" | "en", mac: boolean) => {
    const ar = language === "ar";
    return {
      here: mac ? (ar ? "هذا الماك" : "This Mac") : ar ? "هذا الحاسوب" : "This computer",
      phone: ar ? "الهاتف" : "The phone",
      counts: (here: number, there: number): string => {
        const machine = mac
          ? ar
            ? "على هذا الماك"
            : "on this Mac"
          : ar
            ? "على هذا الحاسوب"
            : "on this computer";
        return ar
          ? `${here} ${machine} · ${there} على الهاتف`
          : `${here} ${machine} · ${there} on the phone`;
      },
      running: (count: number): string => (ar ? `${count} قيد التشغيل` : `${count} running`),
      both: ar ? "متصل. ينقل العمل في الاتجاهين." : "Connected. Moves work both ways.",
      away: ar ? "غير متصل. افتح Jarvis على الهاتف." : "Not connected. Open Jarvis on the phone.",
      status: (name: string, connected: boolean): string =>
        connected
          ? ar
            ? `${name} · متصل`
            : `${name} · connected`
          : ar
            ? `${name} · غير متصل`
            : `${name} · not connected`,
      allMachines: ar ? "كل الأجهزة" : "All machines",
      machine: ar ? "الجهاز" : "Machine",
      moveHere: ar ? "انقل إلى هنا" : "Move here",
      seen: (ago: string): string => (ar ? `آخر اتصال ${ago}` : `seen ${ago}`),
      runsHere: (project: string): string =>
        ar ? `يعمل ${project} هنا.` : `${project} runs here.`,
      runsThere: (title: string): string =>
        ar ? `«${title}» يعمل هناك.` : `${title} is running there.`,
      ranThere: (title: string): string =>
        ar
          ? `كان «${title}» يعمل هناك عند آخر اتصال.`
          : `${title} was running there when it last connected.`,
      manyThere: (count: number): string =>
        ar ? `الوكلاء العاملون هناك: ${count}.` : `${count} agents are running there.`,
      movedThere: (project: string, name: string): string =>
        ar ? `العمل على ${project} جارٍ على ${name}.` : `You are working on ${project} on ${name}.`,
    };
  },
  moveWorkUi: (language: "ar" | "en") => {
    const ar = language === "ar";
    return {
      title: ar ? "نقل العمل" : "Move work",
      button: ar ? "نقل العمل" : "Move work",
      intro: ar
        ? "ينقل الفرع والملفات غير المكتملة ومحادثات Claude بين هذا الحاسوب وهاتفك. الهاتف هو من يحملها: افتح Jarvis عليه."
        : "Moves the branch, unfinished files and Claude chats between this computer and your phone. The phone carries them: open Jarvis on it.",
      none: ar ? "لا توجد مشاريع." : "There are no projects.",
      here: ar ? "تعمل عليه على هذا الحاسوب." : "You are working on it on this computer.",
      there: (device: string): string =>
        ar ? `تعمل عليه على ${device}.` : `You are working on it on ${device}.`,
      since: (when: string): string => (ar ? `منذ ${when}` : `Since ${when}`),
      live: ar
        ? "هذا المشروع «مباشر فقط»، لذا لا ينتقل. غيّره في «وصول الهاتف»."
        : "This project is Live only, so it does not move. Change that under Phone access.",
      toPhone: (name?: string): string =>
        name === undefined
          ? ar
            ? "انقل إلى الهاتف"
            : "Move to the phone"
          : ar
            ? `انقل إلى ${name}`
            : `Move to ${name}`,
      toLaptop: ar ? "انقل إلى هنا" : "Move here",
      allToPhone: ar ? "انقل كل شيء إلى الهاتف" : "Move everything to the phone",
      allToLaptop: ar ? "انقل كل شيء إلى هنا" : "Move everything here",
      allSure: (count: number): string =>
        ar ? `اضغط مرة أخرى لنقل ${count} مشاريع` : `Press again to move ${count} projects`,
      waiting: ar
        ? "في انتظار هاتفك. افتح Jarvis عليه، ويبدأ خلال دقيقة تقريبًا."
        : "Waiting for your phone. Open Jarvis on it; it starts within about a minute.",
      moving: ar ? "هاتفك ينقله الآن." : "Your phone is moving it now.",
      cancel: ar ? "إلغاء" : "Cancel",
      close: ar ? "إغلاق" : "Close",
      move: ar ? "انقل" : "Move",
      notNow: ar ? "ليس الآن" : "Not now",
      reading: ar ? "جارٍ النظر فيما سينتقل" : "Looking at what will move",
      branch: (name: string): string => (ar ? `الفرع ${name}` : `Branch ${name}`),
      files: (count: number): string =>
        ar ? `ملفات غير مكتملة: ${count}` : `Unfinished files: ${count}`,
      noFiles: ar ? "لا توجد ملفات غير مكتملة" : "No unfinished files",
      more: (count: number): string => (ar ? `و${count} أخرى` : `and ${count} more`),
      chats: ar ? "محادثات Claude" : "Claude chats",
      stays: ar ? "يبقى هنا" : "Stays here",
      staysNote: ar
        ? "ملفات الإعدادات مثل ‎.env وقواعد البيانات والخوادم العاملة لا تنتقل."
        : "Settings files like .env, databases and running servers do not move.",
      elsewhere: (count: number): string =>
        ar
          ? `ملفات غير مكتملة في نسخ عمل أخرى، وتبقى: ${count}`
          : `Unfinished files in other worktrees, which stay: ${count}`,
      agent: (state: "busy" | "question"): string =>
        state === "busy"
          ? ar
            ? "ما زال Claude يعمل. ينتظر النقل حتى ينهي خطوته."
            : "Claude is still working. The move waits until it finishes its step."
          : ar
            ? "ينتظر Claude إجابتك. أجب عنه ليكمل النقل."
            : "Claude is waiting for your answer. Answer it and the move goes on.",
      both: (why: string, to: "laptop" | "phone"): string => {
        if (why === "newer") {
          return ar
            ? "لدى الجهتين إيداعات جديدة على هذا الفرع. لم يتغيّر شيء."
            : "Both sides have new commits on this branch. Nothing was changed.";
        }
        if (why === "in-use") {
          return ar
            ? "هذا الفرع مفتوح في نسخة عمل أخرى. لم يتغيّر شيء."
            : "This branch is open in another worktree. Nothing was changed.";
        }
        if (to === "laptop") {
          return ar
            ? "لديك تغييرات غير مكتملة هنا أيضًا. لم يتغيّر شيء."
            : "You have unfinished changes here too. Nothing was changed.";
        }
        return ar
          ? "على الهاتف تغييرات غير مكتملة أيضًا. لم يتغيّر شيء."
          : "The phone has unfinished changes too. Nothing was changed.";
      },
      keepBoth: (why: string): string =>
        why === "newer" || why === "in-use"
          ? ar
            ? "انقل إلى فرع جديد"
            : "Move to a new branch"
          : ar
            ? "احفظ تغييرات تلك الجهة جانبًا وانقل"
            : "Set that side's changes aside and move",
      keptTitle: ar ? "محفوظ جانبًا هنا" : "Set aside here",
      kept: (kind: "saved" | "moved", branch: string, files: number): string =>
        kind === "saved"
          ? ar
            ? `تغييراتك على ${branch}، الملفات: ${files}`
            : `Your changes on ${branch}, files: ${files}`
          : ar
            ? `انتقلت من ${branch}، الملفات: ${files}. تُحفظ أسبوعين.`
            : `Moved away from ${branch}, files: ${files}. Kept for two weeks.`,
      putBack: ar ? "أعدها" : "Put back",
      drop: ar ? "احذف" : "Delete",
      dropSure: ar ? "اضغط مرة أخرى لحذفها" : "Press again to delete them",
      failed: ar ? "لم يتم ذلك. حاول مجددًا." : "That did not happen. Try again.",
    };
  },
  phoneWorkUi: (language: "ar" | "en") => {
    const ar = language === "ar";
    return {
      title: ar ? "العمل من هاتفك" : "Work from your phone",
      intro: ar
        ? "ما أرسله هاتفك يبقى جانبًا حتى تأخذه. لا يُدمج شيء تلقائيًا."
        : "What your phone sent is kept aside until you take it. Nothing is merged by itself.",
      none: ar ? "لا يوجد عمل من الهاتف في الانتظار." : "No phone work is waiting.",
      ahead: (count: number): string => (ar ? `إيداعات جديدة: ${count}` : `New commits: ${count}`),
      merged: ar ? "موجود بالفعل في أحد فروعك." : "Already in one of your branches.",
      conflicts: ar
        ? "تغيّرت هذه الملفات على هذا الحاسوب أيضًا. لم يُدمج شيء والنسختان سليمتان."
        : "These files also changed on this computer. Nothing was merged and both versions are safe.",
      dirty: ar
        ? "لديك تغييرات غير مُثبَّتة: ثبّتها قبل الدمج."
        : "You have uncommitted changes: commit them before merging.",
      merge: (branch: string): string => (ar ? `دمج في ${branch}` : `Merge into ${branch}`),
      newBranch: ar ? "احفظه في فرع جديد" : "Keep on a new branch",
      branchName: ar ? "اسم الفرع الجديد" : "Name of the new branch",
      discard: ar ? "تجاهل" : "Discard",
      discardSure: ar ? "اضغط مرة أخرى لحذفه" : "Press again to delete it",
      noDiff: ar ? "لا يوجد فرق يمكن عرضه." : "There is no difference to show.",
      loadFailed: ar ? "تعذّرت قراءة عمل الهاتف." : "Could not read the phone's work.",
      actionFailed: ar ? "لم يتم ذلك. حاول مجددًا." : "That did not happen. Try again.",
    };
  },
  phonePeopleUi: (language: "ar" | "en") => {
    const ar = language === "ar";
    return {
      title: ar ? "المحادثات على الهاتف" : "People on phone",
      intro: ar
        ? "المحادثات والمهام المشتركة والمكالمات من Jarvis الخاص بالهاتف وهذا الحاسوب مغلق. جهاز واحد يعمل في كل مرة، والأولوية لهذا الحاسوب."
        : "Chat, shared todos and calls from the phone's own Jarvis while this computer is off. One device is active at a time, and this computer always comes first.",
      switch: ar ? "المحادثات على الهاتف" : "People on phone",
      choose: ar ? "اختر الهاتف" : "Choose the phone",
      noApp: ar
        ? "لا يوجد هاتف مقترن. اقرن تطبيق الهاتف أولًا (المتصفح لا يصلح)."
        : "No phone is paired. Pair the phone app first (a browser does not count).",
      confirmTitle: (name: string) => (ar ? `يُنسخ إلى «${name}»:` : `This is copied to "${name}":`),
      copied: ar
        ? "مفتاح هويتك، وجهات الاتصال، والمحادثات، والرسائل المنتظرة، والمهام المشتركة. لا يُنسخ رمز GitHub ولا أي مفتاح Cloudflare."
        : "Your identity key, contacts, chats, waiting messages and shared todos. No GitHub token and no Cloudflare key.",
      lost: ar
        ? "من يملك هاتفًا ضائعًا ومفتوحًا يستطيع مراسلة جهات اتصالك باسمك. عندها استخدم «استبدال هويتي»، وستحتاج كل جهة اتصال إلى قبولك من جديد."
        : "Whoever holds a lost, unlocked phone can message your contacts as you. Then use Replace my identity, and every contact has to accept you again.",
      confirm: ar ? "تشغيل ونسخ" : "Turn on and copy",
      cancel: ar ? "إلغاء" : "Cancel",
      offNote: ar
        ? "عند الإيقاف أو إلغاء اقتران الهاتف، يمسح الهاتف كل ذلك عند أول اتصال تالٍ."
        : "Turn it off, or revoke the phone, and the phone erases all of it at its next contact.",
      phone: (name: string) => (ar ? `الهاتف: ${name}` : `Phone: ${name}`),
      local: ar
        ? "مُرحِّلك يعمل على Tailscale أو الشبكة المحلية، ولن يصل إليه الهاتف وهذا الحاسوب مغلق. يلزم مُرحِّل Cloudflare أو عام."
        : "Your relay is on Tailscale or your local network, so the phone cannot use it while this computer is off. This needs a Cloudflare or public relay.",
      noRelay: ar ? "لا يوجد مُرحِّل مُعَدّ." : "No relay is set up.",
      signedOut: ar
        ? "سجّل الدخول إلى GitHub في التعاون أولًا."
        : "Sign in to GitHub under Collaboration first.",
      replaced: ar
        ? "المحادثات تعمل الآن على هاتفك. هذا الحاسوب غير متصل بالمُرحِّل."
        : "People is running on your phone now. This computer is off the relay.",
      reclaim: ar ? "استخدام على هذا الحاسوب" : "Use on this laptop",
      replace: ar ? "استبدال هويتي" : "Replace my identity",
      replaceWarn: ar
        ? "يُنشئ مفتاحًا جديدًا لهذا الحاسوب. على كل جهة اتصال أن تحذفك ثم تقبل دعوة جديدة منك، وتُحذف الرسائل المنتظرة. وألغِ اقتران الهاتف الضائع."
        : "Makes a new key for this computer. Every contact has to remove you and accept a new invite from you, and waiting messages are dropped. Also revoke the lost phone.",
      oldKey: ar
        ? "بعدها احذف المفتاح القديم يدويًا: ١. افتح صفحة المفاتيح على GitHub. ٢. تحت «Signing keys» ابحث عن مفتاح Jarvis الأقدم. ٣. اضغط Delete."
        : "Then delete the old key by hand: 1. Open your keys page on GitHub. 2. Under Signing keys, find the older Jarvis key. 3. Press Delete.",
      oldKeyLink: ar ? "فتح صفحة المفاتيح على GitHub" : "Open your keys page on GitHub",
      replaceConfirm: ar ? "استبدال المفتاح" : "Replace the key",
      failed: ar ? "لم يتم ذلك. حاول مجددًا." : "That did not work. Try again.",
    };
  },
  secretsUi: (language: "ar" | "en") => {
    const ar = language === "ar";
    return {
      title: ar ? "الأسرار على الهاتف" : "Secrets on phone",
      intro: ar
        ? "تُرسل مباشرةً إلى هاتفك عبر اتصال Jarvis المشفَّر. لا تُعرض القيم ولا تُسجَّل. تستطيع برامج الهاتف، ومنها Claude، قراءة ما ترسله، فاستخدم قيم الاختبار و UAT."
        : "Sent straight to your phone over Jarvis's own encrypted connection. Values are never shown or logged. Programs on the phone, Claude included, can read what you send, so use test and UAT values.",
      loadFailed: ar ? "تعذّرت قراءة هذه الإعدادات." : "Could not read these settings.",
      saveFailed: ar ? "لم يُحفظ ذلك. حاول مجددًا." : "That was not saved. Try again.",
      projectSwitch: ar ? "أرسل أسرار هذا المشروع" : "Send this project's secrets",
      liveOnly: ar
        ? "مستوى هذا المشروع «مباشر فقط»، فلا يُرسل شيء. اختر «قراءة فقط» أو أعلى."
        : "This project is Live only, so nothing is sent. Choose Read only or higher.",
      noFiles: ar ? "لا توجد ملفات يتجاهلها git ويمكن اقتراحها." : "No ignored files to suggest.",
      addFile: ar ? "إضافة ملف" : "Add file",
      filePlaceholder: ar ? "المسار داخل المشروع" : "Path inside the project",
      addName: ar ? "إضافة متغير" : "Add variable",
      namePlaceholder: ar ? "اسم المتغير" : "Variable name",
      remove: ar ? "إزالة" : "Remove",
      production: ar ? "يبدو للإنتاج" : "Looks like production",
      confirmProduction: (name: string): string =>
        ar ? `أرسل ${name} رغم ذلك` : `Send ${name} anyway`,
      problem: {
        missing: ar ? "غير موجود" : "Not found",
        tracked: ar ? "git يتتبّعه، فلا يُرسل" : "Tracked by git, so not sent",
        "not-ignored": ar ? "git لا يتجاهله، فلا يُرسل" : "Not ignored by git, so not sent",
        outside: ar ? "يقود إلى خارج المشروع، فلا يُرسل" : "Leads outside the project, so not sent",
        "too-large": ar ? "أكبر من 1 ميغابايت" : "Larger than 1 MB",
      },
      signins: ar ? "تسجيلات الدخول على الهاتف" : "Sign-ins on phone",
      github: ar ? "حسابات GitHub" : "GitHub accounts",
      noAccounts: ar
        ? "لا يوجد حساب في gh على هذا الحاسوب."
        : "gh has no account on this computer.",
      signInOnPhone: ar
        ? "لا يُنسخ: سجّل الدخول على الهاتف مرة واحدة."
        : "Not copied: sign in on the phone once.",
      npm: ar ? "تسجيل دخول npm (سطور المصادقة فقط)" : "npm sign-in (the sign-in lines only)",
      composer: ar ? "تسجيل دخول Composer ‏(auth.json)" : "Composer sign-in (auth.json)",
      env: ar ? "متغيرات البيئة" : "Environment variables",
      notes: ar
        ? "SSH: ينشئ الهاتف مفتاحه الخاص، وأنت تضيف نصفه العام إلى GitHub. ‏Claude: يسجّل الهاتف دخوله بنفسه. لا تُعرض تسجيلات دخول AWS و Google و Azure و Kubernetes."
        : "SSH: the phone makes its own key and you add its public half to GitHub. Claude: the phone signs in by itself. AWS, Google, Azure and Kubernetes sign-ins are not offered.",
      waiting: (name: string): string =>
        ar ? `في انتظار الحذف من ${name}` : `Waiting to delete on ${name}`,
      waitingNote: ar ? "يُحذف عند اتصال الهاتف التالي." : "Deleted at the phone's next connection.",
      removedNote: ar
        ? "أُزيل هذا الهاتف. يحذفها حين يعرف بذلك، ولا يستطيع تأكيد الحذف. إن كان مفقودًا فغيّر هذه القيم."
        : "This phone was removed. It deletes them when it learns of that, and cannot confirm it. If the phone is lost, change these values.",
      dismiss: ar ? "إخفاء" : "Dismiss",
      kept: ar ? "اخترت الاحتفاظ به على الهاتف:" : "Kept on the phone by your choice:",
    };
  },
  /** Settings, Phone access: "Build your phone". */
  /** Settings → Phones and tablets (devices-setup.ts). */
  devicesUi: (language: "ar" | "en") => {
    const ar = language === "ar";
    const days = (n: number): string => {
      if (!ar) return n === 1 ? "1 day" : `${n} days`;
      return n === 1 ? "يوم واحد" : n === 2 ? "يومان" : `${n} أيام`;
    };
    const say = (arabic: string, english: string): string => (ar ? arabic : english);
    return {
      title: say("الهواتف والأجهزة اللوحية", "Phones and tablets"),
      intro: say(
        "ضع Jarvis على هاتفك أو جهازك اللوحي. يتحقق Jarvis مما يلزم، ويحضره، ويثبّت التطبيق عبر الكابل.",
        "Put Jarvis on your phone or tablet. Jarvis checks what is needed, gets it, and installs the app over the cable.",
      ),
      loadFailed: say("تعذّرت قراءة أجهزتك.", "Your devices could not be read."),
      failed: say("لم ينجح ذلك. حاول مرة أخرى.", "That did not work. Try again."),
      on: say("متصل", "Connected"),
      off: say("غير متصل", "Not connected"),
      what: say("ماذا تريد أن تجهّز؟", "What do you want to set up?"),
      another: say("جهّز جهازًا آخر", "Set up another"),
      ios: say("آيفون أو آيباد", "iPhone or iPad"),
      iosNote: say(
        "يستخدم حساب Apple المجاني الخاص بك. يحتاج إلى جهاز Mac، ونحو ساعة في المرة الأولى معظمها تنزيل. صِله مرة في الأسبوع للتجديد.",
        "Uses your own free Apple Account. Needs a Mac, about 1 hour the first time, most of it downloading. Plug in once a week to renew.",
      ),
      android: say("هاتف أو جهاز لوحي بنظام أندرويد", "Android phone or tablet"),
      androidNote: say(
        "امسح رمزًا لتحصل على التطبيق. لا تنتهي صلاحيته، ويمكنه أيضًا العمل وحده وهذا الحاسوب مغلق.",
        "Scan a code to get the app. It does not expire. It can also run work by itself while this computer is off.",
      ),
      about: (version: string): string =>
        say(`Jarvis ${version}، موقّع بحسابك.`, `Jarvis ${version}, signed with your account.`),
      aboutGone: (version: string): string =>
        say(
          `Jarvis ${version}. لن يُفتح على الجهاز حتى تجدده.`,
          `Jarvis ${version}. It does not open on the device until you renew it.`,
        ),
      aboutAndroid: say("أندرويد. لا تنتهي صلاحيته.", "Android. It does not expire."),
      left: (n: number): string => {
        if (n <= 0) return say("توقف", "Stopped");
        return say(`باقٍ ${days(n)}`, `${days(n)} left`);
      },
      soon: say(
        "صِل الجهاز قبل انتهاء الوقت ليستمر Jarvis في العمل.",
        "Plug the device in before the time runs out to keep Jarvis working.",
      ),
      gone: say(
        "اتصالك وإعداداتك على الجهاز محفوظة. لا تحذف التطبيق: صِل الجهاز وجدّد.",
        "Your connection and settings on the device are safe. Do not delete the app: plug the device in and renew.",
      ),
      plugToRenew: say(
        "صِل الجهاز بهذا الـMac بالكابل وافتح قفله، ثم اضغط «جدّد الآن».",
        "Plug the device in to this Mac with the cable and unlock it, then press Renew now.",
      ),
      renew: say("جدّد الآن", "Renew now"),
      preparing: say(
        "ينسخ Xcode ملفات النظام من هذا الجهاز، وهي لازمة لتشغيل لينكس عليه: نحو 7 غيغابايت و5 دقائق، مرة واحدة لكل إصدار من iOS. أبقِ الجهاز غير مقفل وموصولًا بالكابل.",
        "Xcode is copying system files from this device, which it needs to switch Linux on: about 7 GB and 5 minutes, once for each iOS version. Keep the device unlocked and on the cable.",
      ),
      renewing: say(
        "جارٍ التجديد. أبقِ الجهاز موصولًا، نحو دقيقة.",
        "Renewing. Keep the device connected, about 1 minute.",
      ),
      renewed: (n: number): string =>
        say(
          `جُدّد. ${days(n)} أخرى، ولم يُفقد شيء على الجهاز.`,
          `Renewed. ${days(n)} more, and nothing on the device was lost.`,
        ),
      auto: say(
        "جدّد تلقائيًا عندما يكون الجهاز متصلًا",
        "Renew by itself when a device is connected",
      ),
      forget: say("أزل من هذه القائمة", "Remove from this list"),
      linux: say("العمل بدون هذا الحاسوب", "Work without this computer"),
      close: say("إغلاق", "Close"),
      back: say("رجوع", "Back"),
      next: say("متابعة", "Continue"),
      done: say("تم", "Done"),
      again: say("حاول مرة أخرى", "Try again"),
      stop: say("إيقاف", "Stop"),
      iosTitle: say("تجهيز آيفون أو آيباد", "Set up an iPhone or iPad"),
      iosSteps: ar
        ? ["هذا الـMac", "حساب Apple", "جهازك", "التثبيت", "الاتصال", "العمل بدون هذا الحاسوب"]
        : [
            "This Mac",
            "Apple Account",
            "Your device",
            "Install",
            "Connect",
            "Work without this computer",
          ],
      notMac: say(
        "أدوات Apple تعمل على Mac فقط. بدونه، يشرح الدليل طريقة أخرى مجانية بتطبيق SideStore:",
        "Apple's tools run only on a Mac. Without one, the guide shows another free way, with the SideStore app:",
      ),
      macIntro: say(
        "يجب أن توقّع أدوات Apple التطبيق على هذا الـMac. هذا مرة واحدة فقط.",
        "The app has to be signed by Apple's own tools on this Mac. You set this up only once.",
      ),
      space: say("المساحة الفارغة", "Free space"),
      spaceNote: (gb: number, enough: boolean): string =>
        enough
          ? say(`${gb} جيجابايت فارغة. هذا يكفي.`, `${gb} GB free. That is enough.`)
          : say(
              `${gb} جيجابايت فارغة. يحتاج Xcode إلى نحو 15. أفرغ مساحة أولًا.`,
              `${gb} GB free. Xcode needs about 15. Free some space first.`,
            ),
      xcode: {
        missing: say(
          "أداة Apple المجانية التي توقّع التطبيق. احصل عليها من App Store. تنزيل كبير، غالبًا 30 دقيقة أو أكثر.",
          "Apple's free tool that signs the app. Get it from the App Store. A large download, often 30 minutes or more.",
        ),
        downloading: say(
          "جارٍ التنزيل في App Store. يمكنك إغلاق الإعدادات ومتابعة عملك.",
          "Downloading in the App Store. You can close Settings and keep working.",
        ),
        terms: say(
          "Xcode هنا. افتحه مرة واحدة ووافق على شروط Apple. إذا عرض تنزيل iOS فلا تحتاج إليه.",
          "Xcode is here. Open it once and agree to Apple's terms. If it offers to download iOS, you do not need that.",
        ),
        ready: say("جاهز.", "Ready."),
      },
      openStore: say("افتح App Store", "Open the App Store"),
      openXcode: say("افتح Xcode", "Open Xcode"),
      accountIntro: say(
        "لا يرى Jarvis كلمة مرور Apple أبدًا. تكتبها في Xcode فقط.",
        "Jarvis never sees your Apple password. You type it only in Xcode.",
      ),
      signIn: say("سجّل الدخول في Xcode", "Sign in to Xcode"),
      signInNote: say(
        "1. افتح Xcode، ثم من القائمة أعلى الشاشة: Xcode، ثم Settings، ثم Accounts.\n2. اضغط + واختر Apple Account.\n3. سجّل الدخول بحسابك المعتاد. الحساب المجاني يكفي. تتابع هذه الصفحة وحدها.",
        "1. Open Xcode, then in the menu at the top of the screen: Xcode, Settings, Accounts.\n2. Press + and choose Apple Account.\n3. Sign in with your normal Apple Account. A free one works. This page notices by itself.",
      ),
      signedIn: (name: string): string => say(`مسجّل الدخول باسم ${name}`, `Signed in as ${name}`),
      freeAccount: say("حساب مجاني.", "Free account."),
      paidAccount: say("حساب مطوّر مدفوع.", "Paid developer account."),
      limits: say(
        "ما تسمح به Apple للحساب المجاني: يعمل التطبيق 7 أيام ثم يجدده هذا الـMac. حتى 3 تطبيقات كهذه على الجهاز الواحد. لا تنبيهات وJarvis مغلق.",
        "What Apple allows with a free account: the app opens for 7 days, then this Mac renews it. Up to 3 apps like this on one device. No alerts while Jarvis is closed.",
      ),
      deviceIntro: say(
        "استخدم كابلًا ينقل البيانات، لا الشحن فقط.",
        "Use a cable that carries data, not only charging.",
      ),
      plug: say("صِل الجهاز بهذا الـMac", "Plug the device in to this Mac"),
      plugNote: say(
        "بانتظار آيفون أو آيباد. افتح قفله.",
        "Waiting for an iPhone or iPad. Unlock it.",
      ),
      choose: say("أي جهاز؟", "Which one?"),
      trust: say("الوثوق بهذا الحاسوب", "Trust this computer"),
      trustNote: say(
        "على الجهاز: اضغط «وثوق»، ثم اكتب رمز الدخول.",
        "On the device: tap Trust, then type its passcode.",
      ),
      yes: say("تم.", "Done."),
      developer: say("وضع المطوّر", "Developer Mode"),
      developerNote: say(
        "على الجهاز: الإعدادات، ثم الخصوصية والأمن، ثم وضع المطوّر، وشغّله. يُعاد تشغيل الجهاز؛ افتح قفله واضغط «تشغيل».",
        "On the device: Settings, Privacy & Security, Developer Mode, turn it on. The device restarts; unlock it and tap Turn On.",
      ),
      installIntro: (version: string, device: string): string =>
        say(
          `سيوضع Jarvis ${version} على ${device}. أبقِ الجهاز موصولًا وغير مقفل.`,
          `Jarvis ${version} goes onto ${device}. Keep the device connected and unlocked.`,
        ),
      install: say("ثبّت Jarvis", "Install Jarvis"),
      getApp: say("إحضار التطبيق", "Get the app"),
      getAppNote: say("من إصدار Jarvis، ويُفحص.", "From the Jarvis release, then checked."),
      sign: say("توقيعه", "Sign it"),
      signNote: say("بحساب Apple الخاص بك.", "With your Apple Account."),
      copy: say("نسخه إلى الجهاز", "Copy it to the device"),
      allow: say("السماح للتطبيق", "Allow the app"),
      unlockNote: say(
        "Jarvis على الجهاز. افتح قفله لتتابع.",
        "Jarvis is on the device. Unlock it to go on.",
      ),
      allowNote: say(
        "على الجهاز: الإعدادات، ثم عام، ثم VPN وإدارة الجهاز، واضغط حسابك في Apple ثم «وثوق». مرة واحدة فقط.",
        "On the device: Settings, General, VPN & Device Management, tap your Apple Account, tap Trust. Once only.",
      ),
      problems: {
        account: say(
          "لم يعد Xcode مسجّل الدخول. سجّل الدخول فيه مرة أخرى، ثم حاول.",
          "Xcode is no longer signed in. Sign in there again, then try again.",
        ),
        terms: say(
          "لدى Apple شروط جديدة. افتح Xcode ووافق عليها، ثم حاول مرة أخرى.",
          "Apple has new terms. Open Xcode and agree to them, then try again.",
        ),
        locked: say(
          "الجهاز مقفل. افتح قفله وحاول مرة أخرى. لم يُفقد شيء.",
          "The device is locked. Unlock it and try again. Nothing is lost.",
        ),
        gone: say(
          "انقطع الاتصال بالجهاز. صِله بالكابل وحاول مرة أخرى. لم يُفقد شيء.",
          "The device is not connected any more. Plug it in and try again. Nothing is lost.",
        ),
        "developer-mode": say(
          "وضع المطوّر متوقف على الجهاز. شغّله من الإعدادات، ثم الخصوصية والأمن.",
          "Developer Mode is off on the device. Turn it on in Settings, Privacy & Security.",
        ),
        "three-apps": say(
          "على الجهاز 3 تطبيقات من حساب مجاني بالفعل. احذف واحدًا غير Jarvis، ثم حاول مرة أخرى.",
          "The device already has 3 apps from a free account. Delete one that is not Jarvis, then try again.",
        ),
        "app-ids": say(
          "وصل حسابك المجاني إلى حد Apple من أسماء التطبيقات هذا الأسبوع. حاول بعد بضعة أيام.",
          "Your free account reached Apple's limit of app names for this week. Try again in a few days.",
        ),
        offline: say(
          "لا يوجد اتصال بالإنترنت. حاول مرة أخرى عندما يعود.",
          "There is no internet connection. Try again when it is back.",
        ),
        "no-app": say(
          "لا يحتوي هذا الإصدار من Jarvis على تطبيق آيفون وآيباد. حدّث Jarvis على هذا الـMac.",
          "This Jarvis version has no iPhone and iPad app. Update Jarvis on this Mac.",
        ),
        failed: say("توقف ذلك. حاول مرة أخرى.", "That stopped. Try again."),
      },
      pairIntro: say(
        "افتح Jarvis على الجهاز، واضغط «مسح»، ووجّهه إلى هذا الرمز. سيعرض الجهاز العمل على هذا الحاسوب ويتحكم فيه.",
        "Open Jarvis on the device, tap Scan, and point it at this code. The device then shows and controls the work on this computer.",
      ),
      pairLabel: say("رمز الاقتران", "Pairing code"),
      pairNew: say("رمز جديد", "New code"),
      pairSettings: say("افتح الوصول عن بُعد", "Open Remote access"),
      paired: (name: string): string => say(`${name} متصل`, `${name} is connected`),
      pairedIos: say(
        "يجدد هذا الـMac التطبيق كل أسبوع. يصلك تذكير قبل اليوم الأخير.",
        "This Mac renews the app every week. You get a reminder before the last day.",
      ),
      pairedAndroid: say(
        "يعرض العمل على هذا الحاسوب ويتحكم فيه.",
        "It shows and controls the work on this computer.",
      ),
      pairLater: say("لاحقًا", "Later"),
      androidTitle: say(
        "تجهيز هاتف أو جهاز لوحي بنظام أندرويد",
        "Set up an Android phone or tablet",
      ),
      androidSteps: ar
        ? ["احصل على التطبيق", "الاتصال", "العمل بدون هذا الحاسوب"]
        : ["Get the app", "Connect", "Work without this computer"],
      androidGet: say(
        "امسح هذا بكاميرا الهاتف ونزّل ملف APK وافتحه. يسأل أندرويد مرة إن كان يُسمح لمتصفحك بتثبيت التطبيقات: اسمح بذلك.",
        "Scan this with the phone's camera, download the APK and open it. Android asks once if your browser may install apps: allow it.",
      ),
      androidHas: say("التطبيق على الهاتف", "The app is on the phone"),
      linuxIntro: say(
        "اختياري. يمكن للهاتف أيضًا تشغيل Claude والطرفيات ومشاريعك وحده وهذا الحاسوب مغلق.",
        "Optional. The phone can also run Claude, terminals and your projects by itself while this computer is off.",
      ),
      linuxIosIntro: say(
        "اختياري. يمكن للجهاز أيضًا تشغيل Claude والطرفيات ومشاريعك وحده. لا يسمح iOS بذلك إلا بعد موافقة هذا الـMac في كل مرة يُفتح فيها Jarvis من جديد: يحدث ذلك تلقائيًا عبر الكابل أو شبكة Wi-Fi نفسها. وعند استخدامك تطبيقًا آخر يُحفظ العمل ويتوقف مؤقتًا.",
        "Optional. The device can also run Claude, terminals and your projects by itself. iOS allows that only after this Mac says yes, each time Jarvis is started anew: it happens by itself over the cable or the same Wi-Fi. While you use another app the work is saved and pauses.",
      ),
      notNow: say("ليس الآن", "Not now"),
      reminder: (device: string, n: number): { title: string; body: string } => ({
        title: n <= 0 ? say("توقف Jarvis", "Jarvis stopped") : say("جدّد Jarvis", "Renew Jarvis"),
        body:
          n <= 0
            ? say(
                `لم يعد Jarvis يُفتح على ${device}. صِله بهذا الـMac للتجديد.`,
                `Jarvis no longer opens on ${device}. Plug it in to this Mac to renew.`,
              )
            : say(
                `سيتوقف Jarvis عن العمل على ${device} خلال يوم. صِله بهذا الـMac للتجديد.`,
                `Jarvis stops opening on ${device} within a day. Plug it in to this Mac to renew.`,
              ),
      }),
    };
  },
  assistantUi: (language: "ar" | "en") => {
    const ar = language === "ar";
    return {
      title: ar ? "جهّز هاتفًا" : "Set up a phone",
      steps: ar
        ? ["تحدّث", "البناء", "التوصيل", "التثبيت", "جاهز"]
        : ["Talk", "Build", "Plug in", "Install", "Ready"],
      intro: ar
        ? "ينظر Jarvis في عملك، ويسألك المساعد بضعة أسئلة، ثم يُبنى لينكس الهاتف هنا وينتقل عبر كابل الشحن."
        : "Jarvis looks at your work, the assistant asks a few questions, then your phone's Linux is built here and goes over the charging cable.",
      begin: ar ? "انظر في عملي" : "Look at my work",
      through: ar ? "المساعد يعمل عبر" : "The assistant uses",
      throughNote: ar
        ? "يستهلك القليل من حصة هذا الحساب، ولا يعرف شيئًا عن حساباتك الأخرى أو أسماء مشاريعك."
        : "It spends a little of this account's quota, and is told nothing about your other accounts or your projects' names.",
      without: ar ? "بدون مساعد" : "No assistant",
      read: (accounts: number, projects: number): string =>
        ar
          ? `قرأت الحسابات: ${accounts}، والمشاريع: ${projects}. هذه صورة أولى لك.`
          : `I read ${accounts} ${accounts === 1 ? "account" : "accounts"} and ${projects} ${projects === 1 ? "project" : "projects"}. Here is a first image for you.`,
      cannot: (names: string): string =>
        ar ? `يبقى على اللابتوب: ${names}.` : `This stays on the laptop: ${names}.`,
      byHand: ar
        ? "غيّر القائمة كما تريد، ثم ابنِ الصورة."
        : "Change the list as you like, then build it.",
      thinking: ar ? "يفكر…" : "Thinking…",
      noAnswer: ar
        ? "لم أستطع الإجابة الآن. يمكنك تغيير القائمة بنفسك أو المحاولة مرة أخرى."
        : "I could not answer just now. You can change the list yourself, or try again.",
      secretSaid: ar
        ? "يبدو أن هذا يحتوي على كلمة سر، فلم أرسله. قلها بدونها."
        : "That looks like it holds a password, so I did not pass it on. Say it without.",
      again: ar ? "حاول مرة أخرى" : "Try again",
      placeholder: ar
        ? "قل ما تحتاجه، مثل: أضف محررًا"
        : "Tell me what you need, such as: add an editor",
      sayLabel: ar ? "تحدّث مع المساعد" : "Tell the assistant",
      say: ar ? "أرسل" : "Send",
      image: ar ? "صورتك" : "Your image",
      base: ar ? "Linux وClaude Code وgit وNode وPython" : "Linux, Claude Code, git, Node, Python",
      baseWhy: ar ? "يحتاجها كل هاتف" : "Every phone needs it",
      asked: ar ? "طلبته أنت" : "You asked for it",
      remove: ar ? "إزالة" : "Remove",
      removeName: (name: string): string => (ar ? `إزالة ${name}` : `Remove ${name}`),
      add: ar ? "إضافة" : "Add",
      addName: (name: string): string => (ar ? `إضافة ${name}` : `Add ${name}`),
      more: ar ? "أجزاء أخرى" : "Other parts",
      mb: (n: number): string => (ar ? `${n} ميجابايت` : `${n} MB`),
      total: (mb: number, download: number): string =>
        ar
          ? `${mb} ميجابايت إلى الهاتف، ينزّل اللابتوب منها ${download} ميجابايت الآن`
          : `${mb} MB for the phone. The laptop downloads ${download} MB for it now`,
      later: ar ? "يثبّته الهاتف بعد اقترانه" : "The phone installs it once it is paired",
      build: ar ? "ابنِ صورتي" : "Build my image",
      buildingTitle: ar ? "جارٍ بناء صورتك" : "Building your image",
      buildingNote: ar
        ? "كل جزء يأتي من موقع صانعه ويُفحص قبل استخدامه. لا حاجة إلى Docker، ويمكنك متابعة عملك."
        : "Each part comes from its maker's own site and is checked before use. Docker is not needed. You can keep working.",
      waiting: ar ? "ينتظر" : "Waiting",
      downloading: (percent: number): string =>
        ar ? `جارٍ التنزيل ${percent}%` : `Downloading ${percent}%`,
      putting: (percent: number): string =>
        ar ? `جارٍ التجميع ${percent}%` : `Building ${percent}%`,
      checked: ar ? "تم الفحص" : "Checked",
      failedPart: ar ? "توقف" : "Stopped",
      offline: ar
        ? "لا يوجد اتصال بالإنترنت. ما نُزّل محفوظ."
        : "There is no internet connection. What was downloaded is kept.",
      gone: (file: string): string =>
        ar
          ? `لم يستجب أي عنوان رسمي للملف ${file}. ما نُزّل محفوظ.`
          : `No official address answered for ${file}. What was downloaded is kept.`,
      partFailed: ar ? "لم يكتمل أحد الأجزاء." : "One part could not be finished.",
      leave: ar ? "تابع بدونه" : "Leave it out",
      noSpace: (gb: string): string =>
        ar
          ? `يحتاج اللابتوب إلى نحو ${gb} جيجابايت فارغة للبناء.`
          : `The laptop needs about ${gb} GB free to build this.`,
      stop: ar ? "إيقاف" : "Stop",
      back: ar ? "رجوع" : "Back",
      plugTitle: ar ? "صِل هاتفك" : "Plug in your phone",
      plugNote: ar
        ? "استخدم كابل الشحن، وافتح قفل الهاتف. لا حاجة إلى أي إعدادات للمطورين. يكفي iPhone أو iPad شبكة Wi-Fi نفسها."
        : "Use the charging cable and unlock the phone. No developer settings are needed. For an iPhone or iPad the same Wi-Fi is enough.",
      needsApp: ar
        ? "يجب أن يكون Jarvis مثبّتًا على الهاتف أولًا. امسح الرمز بالهاتف ونزّل ملف APK وثبّته."
        : "The phone needs the Jarvis app first. Scan the code with it, download the APK and install it.",
      noApp: ar ? "Jarvis ليس على الهاتف بعد؟" : "Jarvis is not on the phone yet?",
      phoneOf: (maker: string): string => (ar ? `هاتف ${maker}` : `${maker} phone`),
      found: ar ? "وجدت هاتفك" : "Found your phone",
      send: ar ? "أرسل إلى هذا الهاتف" : "Send to this phone",
      connecting: ar ? "جارٍ الاتصال بالهاتف" : "Connecting to the phone",
      openApp: ar ? "انظر إلى الهاتف" : "Look at the phone",
      openAppNote: ar
        ? "افتح قفله. إذا سألك أندرويد عن فتح Jarvis فاضغط موافق."
        : "Unlock it. When Android asks to open Jarvis, press OK.",
      asking: (model: string): string => (ar ? `وافق على ${model}` : `Accept on ${model}`),
      askingNote: ar ? "اضغط تثبيت على الهاتف." : "Press Install on the phone.",
      installing: ar ? "جارٍ الإرسال والتثبيت" : "Sending and installing",
      copying: (percent: number): string => (ar ? `جارٍ النسخ ${percent}%` : `Copying ${percent}%`),
      settingUp: ar ? "جارٍ التثبيت" : "Installing",
      works: ar ? "مثبّت" : "Installed",
      unplugged: ar ? "انفصل الكابل" : "The cable came out",
      unpluggedNote: ar
        ? "لم يُفقد شيء. أعد توصيله ليتابع من حيث توقف."
        : "Nothing is lost. Plug it back in and it goes on where it stopped.",
      readyTitle: ar ? "هاتفك جاهز" : "Your phone is ready",
      readyNote: ar
        ? "سجّل الدخول إلى Claude و Codex و Copilot على الهاتف مرة واحدة. ثم اقرنه بهذا الحاسوب ليأخذ مهاراتك وإعداداتك وذاكرتك، وحسابات GitHub التي تحددها."
        : "Sign in to Claude, Codex and Copilot on the phone once. Then pair it with this computer: it takes your skills, settings and memories, and the GitHub accounts you tick.",
      change: ar ? "غيّر شيئًا" : "Change something",
      another: ar ? "جهّز هاتفًا آخر" : "Set up another phone",
      changeNote: ar ? "لا يُرسل إلا الفرق." : "Only the difference is sent.",
      problems: {
        refused: ar
          ? "اخترت «ليس الآن» على الهاتف. الصورة محفوظة هنا."
          : "You said not now on the phone. The image stays here.",
        cancelled: ar ? "أُوقف. الصورة محفوظة هنا." : "Stopped. The image stays here.",
        "no-answer": ar
          ? "لم يجب Jarvis على الهاتف. تأكد أنه مثبّت ومحدّث، ثم افتحه وحاول مرة أخرى."
          : "Jarvis on the phone did not answer. Check that it is installed and up to date, open it, and try again.",
        "app-too-old": ar
          ? "إصدارا Jarvis على الهاتف واللابتوب لا يتوافقان. حدّث كليهما."
          : "The Jarvis versions on the phone and here do not fit. Update both.",
        "no-linux": ar
          ? "هذا الهاتف لا يستطيع تشغيل لينكس داخل Jarvis."
          : "This phone cannot run Linux inside Jarvis.",
        space: ar
          ? "لا توجد مساحة كافية على الهاتف. أفرغ مساحة أو أزل جزءًا."
          : "The phone has not enough free space. Free some, or remove a part.",
        failed: ar ? "توقف التثبيت على الهاتف." : "The phone could not finish the installation.",
        gone: ar ? "لم يعد الهاتف موصولًا." : "The phone is not plugged in any more.",
        busy: ar
          ? "برنامج آخر يستخدم الهاتف عبر USB، أو لا يُسمح لـJarvis بفتحه. أغلق برامج نقل الملفات وحاول مرة أخرى."
          : "Another program holds the phone's USB, or Jarvis may not open it. Close file transfer programs and try again.",
        unsupported: ar
          ? "هذا الهاتف لا يدعم الإعداد عبر الكابل."
          : "This phone does not support setup over the cable.",
        switch: ar
          ? "لم ينتقل الهاتف إلى وضع الكابل. افتح قفله، وافصل الكابل وأعد توصيله، ثم حاول مرة أخرى."
          : "The phone did not switch to the cable. Unlock it, unplug the cable, plug it in and try again.",
      },
    };
  },
  builderUi: (language: "ar" | "en") => {
    const ar = language === "ar";
    return {
      title: ar ? "جهّز هاتفك" : "Build your phone",
      intro: ar
        ? "ينظر Jarvis في عملك ويقترح ما يحتاجه الهاتف، وأنت تختار. لا يُشغَّل شيء، ولا تُقرأ ملفات تبدو سرية."
        : "Jarvis looks at your work and suggests what the phone needs. You choose. Nothing is run, and files that look secret are not read.",
      accounts: ar ? "الحسابات" : "Accounts",
      projects: ar ? "المشاريع" : "Projects",
      live: ar ? "مباشر فقط، فلا يُقرأ" : "Live only, so it is not read",
      quick: ar ? "استخدم الاقتراحات" : "Use suggestions",
      choose: ar ? "أختار بنفسي" : "Let me choose",
      looking: ar ? "جارٍ النظر في عملك…" : "Looking at your work…",
      failed: ar ? "لم ينجح ذلك. حاول مرة أخرى." : "That did not work. Try again.",
      secret: ar
        ? "سطر في الدليل يشبه كلمة سر. احذفه ثم أرسل."
        : "A line of a guide looks like a secret. Take it out, then send.",
      groups: {
        project: ar ? "تحتاجها مشاريعك وحساباتك" : "Needed by your projects and accounts",
        skill: ar ? "تستخدمها مهاراتك وأدواتك" : "Used by your skills and tools",
      },
      nothing: ar
        ? "لا شيء إضافي: ما على الهاتف يكفي."
        : "Nothing extra: what the phone has is enough.",
      cannot: ar ? "لا يعمل على الهاتف" : "Does not go to the phone",
      ready: ar ? "جاهز" : "Ready-made",
      own: ar ? "يثبّته الهاتف" : "Installed by the phone",
      fresh: ar ? "جديد" : "New",
      packs: {
        php: ar ? "PHP وMySQL وRedis" : "PHP, MySQL and Redis",
        go: ar ? "Go وMariaDB" : "Go and MariaDB",
        browser: ar ? "متصفح وPlaywright" : "Browser and Playwright",
        editor: ar ? "المحرر وصفحات قواعد البيانات" : "Editor and database pages",
        copilot: "Copilot",
        codex: "Codex",
      },
      docker: ar
        ? "Docker: يشغّل الهاتف الخدمات بنفسه، والدليل يوضح ذلك"
        : "Docker: the phone runs the services itself, and the guide says how",
      mac: ar ? "برامج ماك فقط" : "Mac only",
      production: ar ? "يصل إلى خوادم خارجية" : "Reaches outside servers",
      stops: (n: number): string =>
        ar
          ? `بدونه لا تعمل مهارات كاملة: ${n}`
          : n === 1
            ? "1 skill will not fully work without it"
            : `${n} skills will not fully work without it`,
      size: (mb: number, own: number): string =>
        ar
          ? `نحو ${mb} ميجابايت جاهزة${own > 0 ? `، و${own} يثبّتها الهاتف` : ""}`
          : `About ${mb} MB ready-made${own > 0 ? `, and ${own} installed by the phone` : ""}`,
      guides: ar ? "ما يعرفه كل حساب على الهاتف" : "What each account knows on the phone",
      guidesNote: ar
        ? "على الهاتف فقط. مهاراتك وجلساتك على اللابتوب تبقى كما هي."
        : "Only on the phone. Your skills and your laptop sessions stay as they are.",
      general: ar ? "عام" : "In general",
      edited: ar ? "عدّلته أنت" : "Edited by you",
      undo: ar ? "ارجع إلى اقتراح Jarvis" : "Back to what Jarvis wrote",
      ask: (accounts: string): string =>
        ar ? `اسأل ${accounts} عن المزيد` : `Ask ${accounts} for more`,
      askNote: ar
        ? "يستهلك من حصة الحساب. يقرأ كل حساب مهاراته وقواعده وذاكرته فقط، دون أي أدوات."
        : "Uses that account's quota. Each account reads only its own skills, rules and memories, with no tools.",
      asking: ar ? "جارٍ السؤال…" : "Asking…",
      cancelAsk: ar ? "إلغاء" : "Cancel",
      suggested: ar ? "اقترحها الذكاء الاصطناعي" : "Suggested by AI",
      byAi: ar ? "من الذكاء الاصطناعي" : "From AI",
      added: (n: number): string =>
        ar
          ? `اقتراحات الذكاء الاصطناعي: ${n}. لا شيء منها محدد.`
          : n === 1
            ? "1 suggestion from AI, not ticked."
            : `${n} suggestions from AI, none ticked.`,
      askState: {
        ok: (id: string): string => (ar ? `${id}: أجاب.` : `${id}: answered.`),
        empty: (id: string): string =>
          ar ? `${id}: لا يوجد ما يقرؤه.` : `${id}: has nothing to read.`,
        failed: (id: string): string =>
          ar
            ? `${id}: لم يرد بإجابة مفيدة. تأكد من تسجيل الدخول.`
            : `${id}: gave no usable answer. Check that it is signed in.`,
        timeout: (id: string): string =>
          ar ? `${id}: استغرق وقتًا طويلًا.` : `${id}: took too long.`,
        cancelled: (id: string): string => (ar ? `${id}: أُلغي.` : `${id}: cancelled.`),
        unsupported: (id: string): string =>
          ar
            ? `${id}: لا يُسأل، فلا يمكن تشغيله دون أدوات.`
            : `${id}: not asked, it cannot run without tools.`,
      },
      send: ar ? "أرسل إلى الهاتف" : "Send to the phone",
      back: ar ? "رجوع" : "Back",
      sent: ar
        ? "محفوظ. يسألك الهاتف مرة واحدة عند اتصاله، ثم يثبّت ما اخترته."
        : "Saved. The phone asks you once when it connects, then installs what you chose.",
      summary: (parts: number, guides: number): string =>
        ar ? `الأجزاء: ${parts}. الأدلة: ${guides}.` : `Parts: ${parts}. Guides: ${guides}.`,
      again: ar ? "ابحث عن جديد" : "Look for changes",
      change: ar ? "غيّر القائمة" : "Change the list",
      changed: (n: number): string =>
        ar ? `اقتراحات جديدة: ${n}` : n === 1 ? "1 new suggestion" : `${n} new suggestions`,
      none: ar ? "لا جديد." : "Nothing new.",
    };
  },
  setupUi: (language: "ar" | "en") => {
    const ar = language === "ar";
    return {
      title: ar ? "إعداد الطرفية" : "Terminal setup",
      intro: ar
        ? "يأخذ الهاتف ما تحدده هنا: الحسابات، واختصارات الصدفة، وإعدادات Claude و Codex و Copilot، وgit. سجّل الدخول إلى Claude و Codex و Copilot على الهاتف مرة لكل حساب، وحسابات GitHub تحت «تسجيلات الدخول على الهاتف». الطرفيات الجديدة على الهاتف تلتقط التغييرات."
        : "The phone takes what you tick here: accounts, shell shortcuts, Claude, Codex and Copilot settings, and git. Sign in to Claude, Codex and Copilot on the phone once per account; GitHub accounts are under Sign-ins on phone. New terminals on the phone pick up changes.",
      send: ar ? "أرسل إعداد الطرفية" : "Send my terminal setup",
      agents: ar ? "الحسابات" : "Accounts",
      noAgents: ar ? "لا توجد حسابات في jarvis.yaml." : "No accounts in jarvis.yaml.",
      shell: ar ? "اختصارات الصدفة" : "Shell shortcuts",
      noShell: ar ? "لم يُعثر على اختصارات." : "No shortcuts found.",
      tickAll: ar ? "تحديد كل ما يعمل" : "Tick all that work",
      untickAll: ar ? "إلغاء الكل" : "Untick all",
      search: ar ? "ابحث في الاختصارات" : "Search shortcuts",
      ticked: (n: number, of: number): string =>
        ar ? `محدَّد ${n} من ${of}` : `${n} of ${of} ticked`,
      works: ar ? "تعمل على الهاتف" : "Works on the phone",
      worksNot: ar ? "لا تعمل على الهاتف أو لا تُرسل" : "Does not work there, or is not sent",
      noMatch: ar ? "لا نتيجة." : "Nothing matches.",
      kind: {
        alias: ar ? "اسم مستعار" : "alias",
        function: ar ? "دالة" : "function",
        export: ar ? "متغير" : "variable",
      },
      problem: {
        mac: ar ? "لن يعمل على الهاتف" : "Won't work on the phone",
        zsh: ar ? "يحتاج zsh، وصدفة الهاتف bash" : "Needs zsh; the phone's shell is bash",
        secret: ar
          ? "يحوي سرًّا فلا يُرسل: أضفه في «الأسرار على الهاتف»"
          : "Holds a secret, so not sent: add it in Secrets on phone",
        "too-large": ar ? "كبير جدًا" : "Too large",
      },
      folder: (id: string): string => (ar ? `إعدادات ${id}` : `Settings of ${id}`),
      part: {
        instructions: ar ? "ملف التعليمات" : "Instructions file",
        settings: ar ? "الإعدادات" : "Settings",
        skills: ar ? "المهارات" : "Skills",
        commands: ar ? "الأوامر" : "Commands",
        agents: ar ? "الوكلاء الفرعيون" : "Subagents",
        keybindings: ar ? "اختصارات المفاتيح" : "Keybindings",
        plugins: ar ? "الإضافات (تُثبَّت على الهاتف)" : "Plugins (installed on the phone)",
        tools: ar ? "الأدوات (خوادم MCP)" : "Tools (MCP servers)",
        memories: ar ? "الذاكرة (في الاتجاهين)" : "Memories (both ways)",
      },
      git: ar ? "اسمك وبريدك وتفضيلات git" : "git name, email and preferences",
      everything: ar ? "أرسل كل شيء للحسابات المحددة" : "Send everything for the ticked accounts",
      everythingNote: ar
        ? "يحدد المهارات والإعدادات والذاكرة والأدوات والإضافات واختصارات الصدفة وgit. الذاكرة وأدوات المشروع تذهب فقط للمشاريع التي يتجاوز مستواها «مباشر فقط»."
        : "Ticks their skills, settings, memories, tools and plugins, plus shell shortcuts and git. Memories and project tools go only for projects above Live only.",
      everythingOn: ar
        ? "كل شيء محدد للحسابات المحددة."
        : "Everything is ticked for the ticked accounts.",
      skipped: ar ? "لم يُرسل" : "Not sent",
      why: {
        secret: ar
          ? "يبدو سرًّا: أضفه في «الأسرار على الهاتف»"
          : "looks secret: add it in Secrets on phone",
        "too-large": ar ? "كبير جدًا" : "too large",
        outside: ar
          ? "يقود إلى خارج مجلده أو لا يمكن تثبيته"
          : "leads outside its folder, or cannot be installed there",
        "not-text": ar ? "ليس نصًا يمكن قراءته" : "not readable text",
        "over-cap": ar ? "تجاوز الحد الأقصى" : "over the limit",
        program: ar
          ? "يحتاج برنامجًا أو خدمة على هذا الحاسوب"
          : "needs a program or service on this computer",
      },
      hooks: ar ? "الخطافات" : "Hooks",
      hook: {
        guarded: ar
          ? "يعمل فقط إن كان برنامجه موجودًا على الهاتف"
          : "runs only if its program is on the phone",
        removed: ar ? "أُزيل: يعمل على Mac فقط" : "removed: Mac only",
      },
    };
  },
  phoneUi: (language: "ar" | "en") => {
    const ar = language === "ar";
    const at = (ms: number): string => new Date(ms).toLocaleString(ar ? "ar" : "en");
    return {
      accessNav: ar ? "وصول الهاتف" : "Phone access",
      accessTitle: ar ? "ما يمكن للهاتف الاحتفاظ به" : "What the phone may keep",
      accessIntro: ar
        ? "«مباشر فقط» يعني ألا تغادر أي نسخة هذا الحاسوب، وهو الافتراضي لكل مشروع. المستوى لا يقيّد أبدًا ما يستطيعه هاتف مسجَّل الدخول مباشرةً."
        : "Live only means no copy leaves this computer. That is the default for every project. A level never limits what a signed-in phone can already do live.",
      level: {
        live: ar ? "مباشر فقط" : "Live only",
        read: ar ? "قراءة فقط" : "Read only",
        edit: ar ? "تعديل" : "Edit",
        full: ar ? "كامل" : "Full",
      },
      explain: {
        live: ar
          ? "يستخدم الهاتف المشروع مباشرةً على هذا الحاسوب كما اليوم. لا تغادر أي نسخة."
          : "The phone uses it live on this computer, as today. No copy leaves.",
        read: ar
          ? "يمكن للهاتف الاحتفاظ بنسخة للتصفح. لا يستطيع إرسال تغييرات منها."
          : "The phone may keep a copy to browse. It cannot send changes back.",
        edit: ar
          ? "يمكن للهاتف الاحتفاظ بنسخة وتعديلها وإرسال تعديلاته المحفوظة (commits)."
          : "The phone may keep a copy, change it and send its commits back.",
        full: ar
          ? "التعديل، ومعه الأوامر ومهام المشغّل من الهاتف."
          : "Edit, plus commands and runner jobs from the phone.",
      },
      accessFor: (project: string): string =>
        ar ? `وصول الهاتف إلى ${isolateName(project)}` : `Phone access for ${project}`,
      runnerSwitch: ar ? "السماح بمهام المشغّل" : "Allow runner jobs",
      runnerNote: ar
        ? "لا تأثير له بعد: المشغّلات ليست ضمن هذا الإصدار."
        : "Has no effect yet: runners are not part of this version.",
      noProjects: ar ? "لا توجد مشاريع بعد." : "No projects yet.",
      accessLoadFailed: ar ? "تعذّرت قراءة وصول المشاريع." : "Could not read project access.",
      saveFailed: (project: string): string =>
        ar
          ? `تعذّر حفظ التغيير لمشروع ${isolateName(project)}. عاد الإعداد السابق.`
          : `Could not save the change to ${project}. The old setting is back.`,
      syncNav: ar ? "المزامنة" : "Sync",
      noPhones: ar ? "لا يوجد هاتف مقترن." : "No phone is paired.",
      connected: ar ? "متصل" : "Connected",
      notConnected: ar ? "غير متصل" : "Not connected",
      lastSynced: (ms: number): string => (ar ? `آخر مزامنة: ${at(ms)}` : `Last synced ${at(ms)}`),
      neverSynced: ar
        ? "لم تتم مزامنة شيء من هذا الهاتف بعد."
        : "Nothing synced from this phone yet.",
      offlineNote: ar
        ? "الهاتف غير متصل. تصل التغييرات التي تُجرى عليه عند عودته، وتبقى على الهاتف حتى ذلك الحين."
        : "The phone is not connected. Changes made on it arrive when it reconnects, and stay on the phone until then.",
      refusedTitle: ar ? "تغييرات مرفوضة" : "Refused changes",
      refused: (kind: string | undefined, reason: string): string => {
        const what =
          kind === "todo.quickAdd"
            ? ar
              ? "مهمة جديدة"
              : "A new todo"
            : kind === "todo.addSubtask"
              ? ar
                ? "مهمة فرعية جديدة"
                : "A new sub-task"
              : kind === "todo.setStatus"
                ? ar
                  ? "تغيير حالة"
                  : "A status change"
                : kind === "todo.comment"
                  ? ar
                    ? "تعليق"
                    : "A comment"
                  : ar
                    ? "تغيير"
                    : "A change";
        const why =
          reason === "malformed"
            ? ar
              ? "تعذّرت قراءته على هذا الحاسوب"
              : "this computer could not read it"
            : reason === "too-large"
              ? ar
                ? "أطول من المسموح"
                : "it is too long"
              : reason === "not-found"
                ? ar
                  ? "العنصر لم يعد موجودًا"
                  : "the item is no longer here"
                : reason === "not-allowed"
                  ? ar
                    ? "العنصر للقراءة فقط"
                    : "the item is read-only"
                  : ar
                    ? "لم يُقبل"
                    : "it was not accepted";
        return `${what}: ${why}`;
      },
      syncLoadFailed: ar ? "تعذّرت قراءة حالة المزامنة." : "Could not read the sync state.",
      revokeAsk: (name: string): string =>
        ar
          ? `إلغاء اقتران ${isolateName(name)}؟ يرفضه هذا الحاسوب فورًا. لا تُمسح نسخته دون اتصال إلا عندما يصل الهاتف إلى هذا الحاسوب مرة أخرى؛ وحتى ذلك الحين تُقفل بعد 7 أيام من آخر اتصال. يضيع العمل الذي لم تتم مزامنته.`
          : `Revoke ${name}? This computer refuses it at once. Its offline copy is wiped only when the phone next reaches this computer; until then it locks 7 days after its last contact. Work that has not synced is lost.`,
      revokeOnlyPhone: ar
        ? "هذا هو الهاتف المقترن الوحيد، لذا يُغلق حذفه الوصول عن بُعد أيضًا. لن يعلم بالحذف إلا بعد إقران هاتف آخر أو تشغيل الوصول عبر Tailscale."
        : "This is the only paired phone, so removing it also closes remote access. It hears about the removal only once another phone is paired or Tailscale access is on.",
      revokeKeep: ar ? "إبقاء" : "Keep",
      revoked: (name: string): string =>
        ar
          ? `أُلغي اقتران ${isolateName(name)}. تُمسح نسخته دون اتصال عندما يصل إلى هذا الحاسوب مرة أخرى؛ وحتى ذلك الحين تُقفل بعد 7 أيام من آخر اتصال.`
          : `${name} is revoked. Its offline copy is wiped when it next reaches this computer; until then it locks 7 days after its last contact.`,
    };
  },
  // Phase 1: browser access — its switch, what it does, and its state line,
  // which (like remoteCertificateReal) comes from the bridge's own status,
  // never the draft. A closed table: a web state added without a
  // translation here is a compile error.
  remoteWebLabel: (language: "ar" | "en"): string =>
    language === "ar" ? "الوصول من المتصفح" : "browser access",
  remoteWebNote: (language: "ar" | "en"): string =>
    language === "ar"
      ? "يفتح منفذًا ثانيًا ليعمل Jarvis في متصفح على جهاز مقترن. يحتاج إلى شهادة Tailscale وكلمة مرور المالك."
      : "Opens a second port so Jarvis runs in a browser on a paired device. Needs a Tailscale certificate and the owner password.",
  remoteWebState: (state: RemoteWebState, language: "ar" | "en"): string => {
    const ar: Record<RemoteWebState, string> = {
      off: "متوقف",
      "port-conflict": "متوقف: منفذ المتصفح هو نفسه منفذ الوصول عن بُعد.",
      "listen-failed": "متوقف: تعذّر فتح منفذ المتصفح. قد يكون برنامج آخر يستخدمه.",
      "needs-certificate": "يحتاج إلى شهادة حقيقية (Tailscale) قبل أن يعمل.",
      "needs-owner-password": "يحتاج إلى كلمة مرور المالك قبل أن يعمل.",
      "not-built": "نسخة المتصفح غير مضمّنة في هذا الإصدار.",
      on: "مفعّل",
    };
    const en: Record<RemoteWebState, string> = {
      off: "Off",
      "port-conflict": "Off: the browser port is the same as the remote access port.",
      "listen-failed":
        "Off: the browser port could not be opened. Another program may be using it.",
      "needs-certificate": "Needs a real (Tailscale) certificate before it can run.",
      "needs-owner-password": "Needs the owner password before it can run.",
      "not-built": "The browser version is not included in this build.",
      on: "On",
    };
    return (language === "ar" ? ar : en)[state];
  },
  remoteWebOpen: (language: "ar" | "en"): string =>
    language === "ar" ? "افتح في المتصفح" : "Open in browser",
  // Under the QR: while a pairing window is open it carries the pairing
  // link, otherwise just the address.
  remoteWebQrNote: (pairing: boolean, language: "ar" | "en"): string => {
    if (language === "ar") {
      return pairing
        ? "امسح الرمز بكاميرا الهاتف لإقران متصفحه."
        : "امسح الرمز لفتح Jarvis في متصفح جهاز مقترن.";
    }
    return pairing
      ? "Scan with a phone's camera to pair its browser."
      : "Scan to open Jarvis in a paired device's browser.";
  },
  // Paired devices: which client paired (RemoteDeviceStatus.client).
  remoteWebDeviceClient: (client: "web" | "app", language: "ar" | "en"): string => {
    if (language === "ar") return client === "web" ? "متصفح" : "تطبيق";
    return client === "web" ? "Browser" : "App";
  },
  // The seven RemoteProblem values the bridge's own gate can land on
  // (bridge.ts). Closed table for the same reason remoteErrorText is: a
  // problem added to the protocol without a translation here is a compile
  // error, not a silent English-only gap.
  remoteProblem: (problem: RemoteProblem, language: "ar" | "en"): string => {
    const text: Record<RemoteProblem, { ar: string; en: string }> = {
      "bad-address": {
        ar: "عنوان الاستماع المضبوط ليس عنوان IP صالحًا.",
        en: "The configured listening address is not a valid IP literal.",
      },
      "listen-failed": {
        ar: "تعذّر فتح منفذ الاستماع. قد يكون برنامج آخر يستخدمه.",
        en: "Could not open the listening port. Another program may be using it.",
      },
      "certificate-failed": {
        ar: "تعذّر تجهيز شهادة TLS.",
        en: "Could not prepare a TLS certificate.",
      },
      "devices-unreadable": {
        ar: "تعذّرت قراءة ملف الأجهزة المقترنة، فبقي الوصول عن بُعد متوقفًا.",
        en: "The paired-devices file could not be read, so remote access stays off.",
      },
      "devices-write-failed": {
        ar: "تعذّر حفظ التغيير على الأجهزة المقترنة.",
        en: "Could not save that change to the paired devices.",
      },
      "no-owner-password": {
        ar: "الوصول عن بُعد متوقف حتى تعيّن كلمة مرور المالك أدناه.",
        en: "Remote access stays off until you set an owner password below.",
      },
      "owner-unreadable": {
        ar: "تعذّرت قراءة ملف حساب المالك، فبقي الوصول عن بُعد متوقفًا.",
        en: "The owner account file could not be read, so remote access stays off.",
      },
      "sessions-unreadable": {
        ar: "تعذّرت قراءة ملف جلسات الدخول، فبقي الوصول عن بُعد متوقفًا.",
        en: "The sign-in sessions file could not be read, so remote access stays off.",
      },
    };
    return text[problem][language];
  },
  // Phase 0: the desktop OS notification for a remote-login security event
  // (remote-access.ts → main.ts's Electron Notification). Only a
  // device-lockout notice names a device (its paired name); never an
  // address, a password or a token.
  remoteSecurityNotice: (
    kind: DesktopNoticeKind,
    language: "ar" | "en",
    deviceName?: string,
  ): { title: string; body: string } => {
    const device =
      deviceName !== undefined && deviceName !== ""
        ? { ar: `«${deviceName}»`, en: `"${deviceName}"` }
        : { ar: "جهاز مقترن", en: "a paired device" };
    const text: Record<DesktopNoticeKind, Record<"ar" | "en", { title: string; body: string }>> = {
      "locked-out-global": {
        ar: {
          title: "تم إيقاف تسجيل الدخول عن بُعد مؤقتًا",
          body: "فشلت محاولات دخول كثيرة خلال الساعة الأخيرة، فرُفضت كل محاولات الدخول لمدة 15 دقيقة.",
        },
        en: {
          title: "Remote sign-in paused",
          body: "Too many failed sign-in attempts in the last hour, so every sign-in is refused for 15 minutes.",
        },
      },
      "locked-out-device": {
        ar: {
          title: "تم إيقاف تسجيل الدخول من جهاز",
          body: `أُدخلت كلمة مرور خاطئة عدة مرات من ${device.ar}، فرُفضت محاولات الدخول منه مؤقتًا.`,
        },
        en: {
          title: "Remote sign-in paused for a device",
          body: `A wrong password was entered several times from ${device.en}, so sign-ins from it are refused for a while.`,
        },
      },
      "refresh-reuse": {
        ar: {
          title: "أُعيد استخدام جلسة دخول قديمة",
          body: "استُخدمت جلسة دخول سبق تجديدها، فأُلغيت تلك الجلسة. سجّل الدخول من جديد على جهازك.",
        },
        en: {
          title: "An old sign-in session was reused",
          body: "A sign-in session that had already been renewed was presented again, so that session was ended. Sign in again on your device.",
        },
      },
      // The title stays free of the name: the daemon logs the title of an
      // alert it queues.
      "device-joined": {
        ar: {
          title: "انضم جهاز عبر Tailscale",
          body: `انضم ${device.ar} بكلمة مرور المالك. إن لم يكن هذا أنت، ألغِ اقترانه من الإعدادات وغيّر كلمة المرور.`,
        },
        en: {
          title: "A device joined over Tailscale",
          body: `${device.en} joined with the owner password. If this was not you, revoke it in Settings and change the password.`,
        },
      },
    };
    return text[kind][language];
  },
  // Phase 0, owner login: Settings → Remote access → Owner account. The
  // password itself never appears in any of these strings.
  remoteOwnerTitle: (language: "ar" | "en"): string =>
    language === "ar" ? "حساب المالك" : "Owner account",
  remoteOwnerNote: (language: "ar" | "en"): string =>
    language === "ar"
      ? "بعد الإقران، يجب على كل هاتف أو متصفح تسجيل الدخول بهذه الكلمة أو بمفتاح مرور. لا يمكن تعيينها أو تغييرها إلا من هنا."
      : "After pairing, every phone or browser must sign in with this password or a passkey. It can only be set or changed here.",
  remoteOwnerHasPassword: (language: "ar" | "en"): string =>
    language === "ar" ? "كلمة مرور المالك معيّنة." : "An owner password is set.",
  remoteOwnerNoPassword: (language: "ar" | "en"): string =>
    language === "ar"
      ? "لا توجد كلمة مرور للمالك بعد. عيّن واحدة لتشغيل الوصول عن بُعد."
      : "No owner password yet. Set one to turn on remote access.",
  remoteOwnerCurrentLabel: (language: "ar" | "en"): string =>
    language === "ar" ? "كلمة المرور الحالية" : "Current password",
  remoteOwnerNewLabel: (language: "ar" | "en"): string =>
    language === "ar" ? "كلمة المرور الجديدة" : "New password",
  remoteOwnerConfirmLabel: (language: "ar" | "en"): string =>
    language === "ar" ? "تأكيد كلمة المرور" : "Confirm password",
  remoteOwnerLengthNote: (language: "ar" | "en"): string =>
    language === "ar" ? "12 حرفًا على الأقل." : "At least 12 characters.",
  remoteOwnerSetButton: (language: "ar" | "en"): string =>
    language === "ar" ? "تعيين كلمة المرور" : "Set password",
  remoteOwnerChangeButton: (language: "ar" | "en"): string =>
    language === "ar" ? "تغيير كلمة المرور" : "Change password",
  remoteOwnerCancelButton: (language: "ar" | "en"): string =>
    language === "ar" ? "إلغاء" : "Cancel",
  remoteOwnerSaved: (language: "ar" | "en"): string =>
    language === "ar" ? "حُفظت كلمة المرور." : "Password saved.",
  remoteOwnerError: (
    code:
      | "mismatch"
      | "too-short"
      | "too-long"
      | "current-required"
      | "current-wrong"
      | "unavailable"
      | "write-failed",
    language: "ar" | "en",
  ): string => {
    const text = {
      mismatch: { ar: "كلمتا المرور غير متطابقتين.", en: "The passwords do not match." },
      "too-short": {
        ar: "يجب أن تتكون كلمة المرور من 12 حرفًا على الأقل.",
        en: "The password must be at least 12 characters.",
      },
      "too-long": { ar: "كلمة المرور طويلة جدًا.", en: "The password is too long." },
      "current-required": {
        ar: "أدخل كلمة المرور الحالية أولًا.",
        en: "Enter the current password first.",
      },
      "current-wrong": {
        ar: "كلمة المرور الحالية غير صحيحة.",
        en: "The current password is not correct.",
      },
      unavailable: {
        ar: "تعذّر الوصول إلى حساب المالك الآن.",
        en: "The owner account is not available right now.",
      },
      "write-failed": {
        ar: "تعذّر حفظ كلمة المرور.",
        en: "Could not save the password.",
      },
    };
    return text[code][language];
  },
  remoteOwnerPasskeysTitle: (language: "ar" | "en"): string =>
    language === "ar" ? "مفاتيح المرور" : "Passkeys",
  remoteOwnerNoPasskeys: (language: "ar" | "en"): string =>
    language === "ar"
      ? "لا توجد مفاتيح مرور. يمكن لمتصفح مسجَّل الدخول إضافة واحد."
      : "No passkeys. A signed-in browser can add one.",
  remoteOwnerPasskeyAdded: (at: number, language: "ar" | "en"): string => {
    const formatted = new Date(at).toLocaleString(language === "ar" ? "ar" : "en");
    return language === "ar" ? `أضيف في ${formatted}` : `added ${formatted}`;
  },
  remoteOwnerPasskeyDelete: (language: "ar" | "en"): string =>
    language === "ar" ? "حذف" : "Delete",
  remoteOwnerPasskeyDeleteFailed: (language: "ar" | "en"): string =>
    language === "ar" ? "تعذّر حذف مفتاح المرور هذا." : "Could not delete that passkey.",
  remoteOwnerSignOutEverywhere: (language: "ar" | "en"): string =>
    language === "ar" ? "تسجيل الخروج من كل مكان" : "Sign out everywhere",
  remoteOwnerSignOutNote: (language: "ar" | "en"): string =>
    language === "ar"
      ? "يجب على كل هاتف ومتصفح تسجيل الدخول من جديد."
      : "Every phone and browser will have to sign in again.",
  remoteOwnerSignedOut: (language: "ar" | "en"): string =>
    language === "ar" ? "سُجِّل الخروج من كل مكان." : "Signed out everywhere.",
  remoteOwnerEnableBlocked: (language: "ar" | "en"): string =>
    language === "ar"
      ? "عيّن كلمة مرور المالك أولًا — يبقى الوصول عن بُعد متوقفًا حتى توجد واحدة."
      : "Set an owner password first — remote access stays off until one exists.",
  // The topbar's listening indicator (#remote-pill). "pairing open" mirrors
  // Settings' own pair-area note — the same fact, said briefly. Always
  // carries a short state word (never bare host:port), so `ar` and `en`
  // differ in both the open and the plain-listening case, not only the
  // former.
  remoteIndicator: (
    host: string,
    port: number,
    pairingOpen: boolean,
    language: "ar" | "en",
  ): string => {
    const address = `${host}:${port}`;
    const state =
      language === "ar"
        ? pairingOpen
          ? "الإقران مفتوح"
          : "يستمع"
        : pairingOpen
          ? "pairing open"
          : "listening";
    return `${address} · ${state}`;
  },
  remoteIndicatorTitle: (connected: number, language: "ar" | "en"): string =>
    language === "ar" ? `الأجهزة المتصلة: ${connected}` : `${connected} device(s) connected`,
  remoteIndicatorIdleAt: (disableAt: number, language: "ar" | "en"): string => {
    const time = new Date(disableAt).toLocaleTimeString(language === "ar" ? "ar-EG" : "en-GB", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
    return language === "ar" ? `خامل، سيتوقف عند ${time}` : `Idle, off at ${time}`;
  },
  remoteConfirmTitle: (language: "ar" | "en"): string =>
    language === "ar" ? "طلب إقران جهاز" : "Pairing request",
  // The redesigned dialog's header subtitle, under the title — a plain
  // sentence, no name spliced in (the name has its own "Device" row below).
  remoteConfirmSubtitle: (language: "ar" | "en"): string =>
    language === "ar"
      ? "يريد جهاز الاقتران بهذا الكمبيوتر"
      : "A device wants to pair with this computer",
  // Facts-block row labels: "Device" / "From", sitting beside #remote-confirm-body
  // and #remote-confirm-from's values — no name/address spliced in.
  remoteConfirmDeviceLabel: (language: "ar" | "en"): string =>
    language === "ar" ? "الجهاز" : "Device",
  remoteConfirmFromLabel: (language: "ar" | "en"): string => (language === "ar" ? "من" : "From"),
  // The name is spliced in by the caller (a <bdi> around a text node), never
  // baked into the sentence's own markup — see remote-status.ts's
  // withNameInBdi and remoteConfirmBodyParts below.
  remoteConfirmBody: (name: string, language: "ar" | "en"): string => {
    const { before, after } = splitOnNamePlaceholder(REMOTE_CONFIRM_BODY_TEMPLATE[language]);
    return `${before}${name}${after}`;
  },
  remoteConfirmBodyParts: (language: "ar" | "en"): { before: string; after: string } =>
    splitOnNamePlaceholder(REMOTE_CONFIRM_BODY_TEMPLATE[language]),
  // P15/D4: the connecting address, shown as a second line under the
  // phone-chosen name — a label, not a sentence, so there is nothing to
  // splice: the caller puts `address` in its own <bdi dir="ltr"> beside
  // this text, exactly like remoteConfirmBody's name.
  remoteConfirmApprove: (language: "ar" | "en"): string =>
    language === "ar" ? "موافقة" : "Approve",
  remoteConfirmDeny: (language: "ar" | "en"): string => (language === "ar" ? "رفض" : "Deny"),
  // The spec's own sentence. A token is an interactive shell on this laptop;
  // the panel admits it rather than implying a lower-privilege feature.
  remoteWarning: (language: "ar" | "en"): string =>
    language === "ar"
      ? "⚠ ما دام هذا مفعّلًا، يستطيع أي جهاز مقترن تشغيل أوامر على هذا الحاسوب باسمك وبصلاحياتك."
      : "⚠ While this is on, a paired device can run commands on this machine as you.",
  // The question every user will have, answered before they ask it.
  remoteNoCredential: (language: "ar" | "en"): string =>
    language === "ar"
      ? "لا تُستخدم أي بيانات اعتماد خاصة بـ Tailscale إطلاقًا. إن كنت تستخدمه فكل ما يفعله أنه يضيف شبكة إلى هذه القائمة، ولا يطلب جارفيس حسابًا ولا مفتاح API ولا مفتاح مصادقة."
      : "No Tailscale credential is ever involved. If you use Tailscale, all it does is add a network to this list; Jarvis never asks for an account, API key or auth key.",
  // The wire-level error codes @jarvis/remote's protocol defines
  // (REMOTE_ERROR_CODES). Sent to a phone verbatim as `err.text` — never a
  // stack, a path or a handler's own thrown message, per the spec's
  // "errors are values" rule. Kept as a closed table so a code added to the
  // protocol without a translation here is a compile error, not a runtime
  // gap that ships an English-only sentence to an Arabic-primary user.
  remoteErrorText: (code: RemoteErrorCode, language: "ar" | "en"): string => {
    const text: Record<RemoteErrorCode, { ar: string; en: string }> = {
      "bad-request": { ar: "طلب غير صالح.", en: "Invalid request." },
      "unknown-channel": { ar: "هذه القناة غير معروفة.", en: "That channel is unknown." },
      forbidden: {
        ar: "هذا الإجراء غير مسموح به من جهاز عن بُعد.",
        en: "That action is not allowed from a remote device.",
      },
      internal: { ar: "حدث خطأ داخلي.", en: "An internal error occurred." },
      "rate-limited": {
        ar: "عدد كبير جدًا من الطلبات — حاول مرة أخرى بعد قليل.",
        en: "Too many requests — try again shortly.",
      },
      unsupported: {
        ar: "هذا النوع من الطلبات غير مدعوم.",
        en: "That kind of request is not supported.",
      },
      locked: {
        ar: "سجّل الدخول إلى جارفيس أولًا.",
        en: "Log in to Jarvis first.",
      },
    };
    return text[code][language];
  },
  // D9: an auth channel's own refusal, worded for what actually happened —
  // never the generic "not allowed from a remote device", and never saying
  // whether an owner password exists at all. `undefined` means the plain
  // remoteErrorText above fits (locked, bad-request, internal...).
  remoteAuthErrorText: (
    channel: AuthChannel,
    code: RemoteErrorCode,
    language: "ar" | "en",
  ): string | undefined => {
    const pick = (ar: string, en: string): string => (language === "ar" ? ar : en);
    if (code === "rate-limited") {
      return pick(
        "محاولات تسجيل دخول كثيرة جدًا، فتوقّف تسجيل الدخول مؤقتًا. حاول لاحقًا.",
        "Too many sign-in attempts, so sign-in is paused. Try again later.",
      );
    }
    if (code !== "forbidden") return undefined;
    switch (channel) {
      case "auth:login":
      case "auth:passkeyRegisterBegin":
        return pick("كلمة المرور غير صحيحة.", "Wrong password.");
      case "auth:passkeyBegin":
      case "auth:passkeyFinish":
        return pick(
          "لم يُسجّل مفتاح المرور هذا دخولك. حاول مجددًا أو استخدم كلمة المرور.",
          "That passkey didn't sign you in. Try again or use your password.",
        );
      case "auth:passkeyRegisterFinish":
        return pick(
          "تعذّرت إضافة مفتاح المرور هذا. حاول مجددًا.",
          "Couldn't add that passkey. Try again.",
        );
      case "auth:resume":
        return pick("انتهت صلاحية جلستك. سجّل الدخول مجددًا.", "Your session expired. Log in again.");
      case "auth:refresh":
      case "auth:status":
      case "auth:logout":
        return pick("تم تسجيل خروجك. سجّل الدخول مجددًا.", "You were signed out. Log in again.");
    }
  },
  // remote:pair's three outcomes (dispatch.ts).
  remotePairingDisabled: (language: "ar" | "en"): string =>
    language === "ar" ? "الوصول عن بُعد متوقف حاليًا." : "Remote access is currently turned off.",
  remotePairingUnavailable: (language: "ar" | "en"): string =>
    language === "ar" ? "تعذّر بدء الإقران الآن." : "Pairing is not available right now.",
  // remote:revoke's failure (dispatch.ts) — the device store's own detail
  // never rides along; only that the revoke did not take.
  remoteRevokeFailed: (language: "ar" | "en"): string =>
    language === "ar" ? "تعذّر إلغاء هذا الجهاز." : "Could not revoke that device.",
  // M11 Task 4: a remote editor:open/database:open/cluster:open whose
  // sidecar publish was refused (dispatch.ts). Four of the six reasons
  // collapse into one generic sentence — not-listening, unknown-device,
  // locked (Phase 0: the phone is answered `locked` anyway) and bad-target are never something the user on the phone can act on, only
  // something dispatch.ts's own console log (`sidecar publish refused:
  // <reason>`) is for — so the specific value never has to be translated
  // six ways for what is really only two user-facing meanings.
  sidecarProxyUnavailable: (
    reason:
      | "off"
      | "needs-certificate"
      | "not-listening"
      | "unknown-device"
      | "locked"
      | "bad-target",
    language: "ar" | "en",
  ): string => {
    if (reason === "off") {
      return language === "ar"
        ? "وكيل الأنفاق (sidecar proxy) متوقف من الإعدادات ← الوصول عن بُعد على هذا الحاسوب."
        : "The sidecar proxy is off in Settings → Remote access on the laptop.";
    }
    if (reason === "needs-certificate") {
      return language === "ar"
        ? "تحتاج ألسنة المحرر وقاعدة البيانات والعنقود إلى شهادة حقيقية على هذا الحاسوب (tailscale cert) — راجع الوصول عن بُعد في الإعدادات."
        : "The Editor, Database and Cluster tabs need a real certificate on the laptop (`tailscale cert`) — see Remote access in Settings.";
    }
    return language === "ar"
      ? "تعذّر على هذا الحاسوب فتح هذا التبويب عن بُعد."
      : "The laptop could not open this tab remotely.";
  },
  // Settings' certificate-state note, under the sidecar proxy toggle (Task
  // 4 rule 5) — said to the person who can fix it, the same fact
  // sidecarProxyUnavailable's "needs-certificate" text names to a phone.
  remoteCertificateReal: (hostname: string, language: "ar" | "en"): string =>
    language === "ar"
      ? `✓ شهادة حقيقية لـ ${hostname} — المحرر وقاعدة البيانات والعنقود متاحة على الهاتف.`
      : `✓ Real certificate for ${hostname} — Editor, Database and Cluster available on the phone.`,
  remoteCertificateSelfSigned: (language: "ar" | "en"): string =>
    language === "ar"
      ? "شهادة موقّعة ذاتيًا — المحرر وقاعدة البيانات والعنقود غير متاحة على الهاتف. شهادة حقيقية تأتي من tailscale cert؛ راجع الوصول عن بُعد في الوثائق."
      : "Self-signed certificate — Editor, Database and Cluster are not available on the phone. A real one comes from `tailscale cert`; see Remote access in the docs.",
  remoteProxyNeedsCertificate: (language: "ar" | "en"): string =>
    language === "ar"
      ? "وكيل الأنفاق مفعّل، لكن الشهادة موقّعة ذاتيًا أو بلا اسم DNS — تبقى تلك الألسنة غير متاحة حتى إعداد شهادة حقيقية."
      : "Sidecar proxy is on, but the certificate is self-signed or has no DNS name — those tabs stay unavailable until a real certificate is configured.",

  // The "Get certificate from Tailscale" row, under the sidecar proxy
  // switch — remote:tailscaleCert's own status/action text (settings.ts,
  // dispatch.ts). remoteCertNamed/-Path read from `draft.remote.tls`, never
  // from the bridge's own live status (unlike remoteCertificateReal/
  // SelfSigned above, which describe what is actually being served).
  remoteCertNone: (language: "ar" | "en"): string =>
    language === "ar" ? "الشهادة: لا شيء" : "Certificate: none",
  remoteCertNamed: (name: string, language: "ar" | "en"): string =>
    language === "ar" ? `الشهادة: ${name} (من Tailscale)` : `Certificate: ${name} (from Tailscale)`,
  remoteCertPath: (path: string, language: "ar" | "en"): string =>
    language === "ar" ? `الشهادة: ${path}` : `Certificate: ${path}`,
  remoteCertGetButton: (language: "ar" | "en"): string =>
    language === "ar" ? "احصل على شهادة من Tailscale" : "Get certificate from Tailscale",
  remoteCertRenewButton: (language: "ar" | "en"): string => (language === "ar" ? "تجديد" : "Renew"),
  remoteCertBusy: (mode: "get" | "renew", language: "ar" | "en"): string => {
    if (mode === "renew") {
      return language === "ar" ? "جارٍ التجديد…" : "Renewing…";
    }
    return language === "ar" ? "جارٍ الحصول على الشهادة…" : "Getting certificate…";
  },
  // remote:tailscaleCert's "no-tailscale"/"not-connected" outcomes.
  remoteCertNoTailscale: (language: "ar" | "en"): string =>
    language === "ar" ? "ثبّت Tailscale على هذا الحاسوب." : "Install Tailscale on this Mac.",
  remoteCertNotConnected: (language: "ar" | "en"): string =>
    language === "ar" ? "اتصل بـ Tailscale أولًا." : "Connect Tailscale first.",
  // The "https-disabled" outcome: the middle piece becomes a clickable
  // control (settings.ts) that opens the admin console through the same
  // existing external-link path every other in-app link uses
  // (window.jarvis.openTab against the reserved personal-browser project) —
  // never window.open, which the main window's own webContents denies
  // outright (main.ts's setWindowOpenHandler).
  remoteCertHttpsDisabled: (
    language: "ar" | "en",
  ): { before: string; link: string; after: string } =>
    language === "ar"
      ? {
          before: "فعّل شهادات HTTPS في ",
          link: "لوحة تحكم Tailscale",
          after: " (DNS ← شهادات HTTPS)، ثم حاول مرة أخرى.",
        }
      : {
          before: "Turn on HTTPS certificates in your ",
          link: "Tailscale admin console",
          after: " (DNS → HTTPS Certificates), then try again.",
        },
  // Any other failure — `detail` (the CLI's own last line) rides alongside
  // this, the same settingsSaveFailed pattern.
  remoteCertFailed: (language: "ar" | "en"): string =>
    language === "ar"
      ? "تعذّر الحصول على شهادة — التفاصيل أدناه."
      : "Couldn't get a certificate — see below.",
  // The one-line hint under the sidecar proxy switch when bindAddress is
  // already a Tailscale (mesh) address but no certificate is configured yet
  // — shown regardless of whether the proxy switch itself is on, since the
  // switch alone does nothing for those tabs without a certificate either way.
  remoteCertHint: (language: "ar" | "en"): string =>
    language === "ar"
      ? "يحتاج المحرر وقاعدة البيانات والعنقود على الهاتف إلى شهادة — احصل على واحدة من Tailscale."
      : "The phone's Editor, Database and Cluster need a certificate — get one from Tailscale.",

  // The "Tailscale access" switch (settings.ts, tailnet-switch.ts). The state
  // line comes only from RemoteStatus.tailnet.
  remoteTailnetLabel: (language: "ar" | "en"): string =>
    language === "ar" ? "الوصول عبر Tailscale" : "Tailscale access",
  remoteTailnetNote: (language: "ar" | "en"): string =>
    language === "ar"
      ? "يستطيع أي جهاز على شبكة Tailscale الخاصة بك أن يجرّب كلمة مرور المالك للانضمام إلى هذا الجهاز. المحاولات محدودة، وكل انضمام يطلق تنبيهًا."
      : "Any device on your Tailscale network can try the owner password to join this machine. Attempts are limited, and each join raises an alert.",
  remoteTailnetState: (tailnet: RemoteStatus["tailnet"], language: "ar" | "en"): string => {
    const key = tailnet.kind === "blocked" ? tailnet.reason : tailnet.kind;
    const text: Record<typeof key, Record<"ar" | "en", string>> = {
      off: { ar: "متوقف.", en: "Off." },
      on: {
        ar: "يعمل. تستطيع أجهزة شبكة Tailscale الانضمام بكلمة مرور المالك.",
        en: "On. Devices on your Tailscale network can join with the owner password.",
      },
      "no-owner-password": {
        ar: "محجوب: عيّن كلمة مرور للمالك أولًا.",
        en: "Blocked: set an owner password first.",
      },
      "no-certificate": {
        ar: "محجوب: لا توجد شهادة Tailscale صالحة على هذا الجهاز.",
        en: "Blocked: this machine has no usable Tailscale certificate.",
      },
      "bad-bind": {
        ar: "محجوب: عنوان الاستماع ليس عنوان Tailscale. أوقف هذا المفتاح ثم شغّله من جديد.",
        en: "Blocked: the listening address is not a Tailscale address. Turn this switch off and on again.",
      },
      funnel: {
        ar: "متوقف للحماية: تكشف ميزة Funnel في Tailscale أحد منافذ جارفيس على الإنترنت العام، فأُغلق كل استماع. أوقف Funnel، ثم أوقف هذا المفتاح وشغّله من جديد.",
        en: "Stopped for safety: Tailscale Funnel puts a Jarvis port on the public internet, so every listener is closed. Turn Funnel off, then turn this switch off and on again.",
      },
      "relay-missing": {
        ar: "محجوب: توجيه Tailscale إلى جارفيس غير موجود، فلا يمكن لأي جهاز الانضمام. أوقف هذا المفتاح ثم شغّله لإعادة إنشائه.",
        en: "Blocked: the Tailscale forward to Jarvis is missing, so no device can join. Turn this switch off and on again to set it up.",
      },
      unverified: {
        ar: "محجوب: لم يتمكن جارفيس بعد من قراءة إعدادات Tailscale للتأكد من أن Funnel لا يكشفه، فلا يمكن لأي جهاز جديد الانضمام. تأكد من أن Tailscale مثبّت ويعمل؛ تُعاد المحاولة كل دقيقة.",
        en: "Blocked: Jarvis has not yet been able to read Tailscale's settings to confirm Funnel does not expose it, so no new device can join. Check that Tailscale is installed and running; this is retried every minute.",
      },
    };
    return text[key][language];
  },
  remoteTailnetRelayLabel: (language: "ar" | "en"): string =>
    language === "ar" ? "التوجيه عبر Tailscale (relay)" : "Forward through Tailscale (relay)",
  remoteTailnetRelayNote: (language: "ar" | "en"): string =>
    language === "ar"
      ? "لجهاز يحجب جداره الناري عنوان Tailscale: يستمع جارفيس على هذا الجهاز فقط ويوجّه Tailscale الاتصالات إليه. يُختار قبل التشغيل. ومع تفعيله يُرفض أي اتصال مباشر بعنوان هذا الجهاز المحلي، ويشمل ذلك الهاتف الموصول بـ USB عبر adb reverse."
      : "For a machine whose firewall blocks the Tailscale address: Jarvis listens on this machine only and Tailscale forwards to it. Chosen before turning access on. With it on, any direct connection to this machine's loopback address is dropped, including a USB phone using adb reverse.",
  remoteTailnetBackgroundOff: (language: "ar" | "en"): string =>
    language === "ar"
      ? "خدمة الخلفية متوقفة، فيتوقف الوصول عبر Tailscale عند إغلاق جارفيس. شغّلها من قسم عام ليبقى هذا الجهاز متاحًا."
      : "The background service is off, so Tailscale access stops when Jarvis quits. Turn it on under General to keep this machine reachable.",
  remoteTailnetPairAgain: (language: "ar" | "en"): string =>
    language === "ar"
      ? "سيحتاج جهاز مقترن إلى الاقتران من جديد: تشغيل هذا المفتاح يغيّر الشهادة أو العنوان الذي يعرفه ذلك الجهاز."
      : "A paired device will need to pair again: turning this on changes the certificate or the address it knows.",
  remoteTailnetConfirm: (language: "ar" | "en"): string =>
    language === "ar" ? "شغّله رغم ذلك" : "Turn on anyway",
  remoteTailnetCancel: (language: "ar" | "en"): string => (language === "ar" ? "إلغاء" : "Cancel"),
  remoteTailnetRefused: (
    reason:
      | "no-owner-password"
      | "funnel"
      | "funnel-unread"
      | "forward-present"
      | "no-address"
      | "relay-failed"
      | "write-failed",
    language: "ar" | "en",
    detail?: string,
  ): string => {
    const text = {
      "no-owner-password": {
        ar: "عيّن كلمة مرور للمالك قبل تشغيل الوصول عبر Tailscale.",
        en: "Set an owner password before turning on Tailscale access.",
      },
      funnel: {
        ar: "لم يُشغَّل: تكشف ميزة Funnel في Tailscale أحد منافذ جارفيس على الإنترنت العام. أوقف Funnel ثم حاول من جديد.",
        en: "Not turned on: Tailscale Funnel puts a Jarvis port on the public internet. Turn Funnel off, then try again.",
      },
      "funnel-unread": {
        ar: "لم يُشغَّل: تعذّرت قراءة إعدادات Tailscale للتأكد من أن Funnel لا يكشف جارفيس. تأكد من أن Tailscale مثبّت ويعمل.",
        en: "Not turned on: could not read Tailscale's settings to confirm Funnel does not expose Jarvis. Check that Tailscale is installed and running.",
      },
      "forward-present": {
        ar: "لم يُشغَّل: لدى Tailscale توجيه على أحد منافذ جارفيس، وسيتوقف عن العمل لو استمع جارفيس على عنوان Tailscale. اختر التوجيه عبر Tailscale (relay) ثم حاول من جديد.",
        en: "Not turned on: Tailscale already has a forward on a Jarvis port, and it would stop working if Jarvis listened on the Tailscale address. Choose Forward through Tailscale (relay), then try again.",
      },
      "no-address": {
        ar: "لم يُشغَّل: ليس لهذا الجهاز عنوان Tailscale. اتصل بـ Tailscale أولًا.",
        en: "Not turned on: this machine has no Tailscale address. Connect Tailscale first.",
      },
      "relay-failed": {
        ar: "لم يُشغَّل: رفض Tailscale إنشاء التوجيه. جرّب الأمر أدناه لمعرفة السبب.",
        en: "Not turned on: Tailscale refused to create the forward. Try the command below to see why.",
      },
      "write-failed": {
        ar: "تعذّر حفظ الإعدادات.",
        en: "Could not save the settings.",
      },
    } as const;
    const line = text[reason][language];
    return detail === undefined ? line : `${line} ${detail}`;
  },
  // A failed `off` may only mean there was no forward on that port, so this
  // does not call it a failure.
  remoteTailnetForwardLeft: (language: "ar" | "en"): string =>
    language === "ar"
      ? "الوصول متوقف. لم يؤكد Tailscale إزالة التوجيه؛ إن كان ما زال موجودًا فنفّذ:"
      : "Access is off. Tailscale did not confirm removing the forward; if it is still there, run:",
  // The commands then include one that puts a forward back, so "removing" would
  // be wrong, and a failed restore does mean the forward is not back.
  remoteTailnetRestoreLeft: (language: "ar" | "en"): string =>
    language === "ar"
      ? "الوصول متوقف. لم يؤكد Tailscale إعادة توجيهك السابق. لإعادة الأمور كما كانت، نفّذ:"
      : "Access is off. Tailscale did not confirm putting your earlier forward back. To put things as they were, run:",
  remoteTailnetNotApplied: (change: "on" | "off", language: "ar" | "en"): string => {
    const text = {
      on: {
        ar: "حُفظ التغيير، لكن تعذّر على جارفيس تطبيقه الآن. إن بقيت الحالة أعلاه غير صحيحة فأعد تشغيل جارفيس.",
        en: "Saved, but Jarvis could not apply the change just now. Restart Jarvis if the state above stays wrong.",
      },
      off: {
        ar: "حُفظ الإيقاف، لكن تعذّر على جارفيس تطبيقه الآن، فقد يظل هذا الجهاز يقبل الانضمام. أعد تشغيل جارفيس للتأكد.",
        en: "Saved as off, but Jarvis could not apply the change just now, so this machine may still accept joins. Restart Jarvis to be sure.",
      },
    } as const;
    return text[change][language];
  },
  remoteTailnetFailed: (language: "ar" | "en"): string =>
    language === "ar" ? "تعذّر إتمام التغيير." : "The change could not be made.",
  remoteTailnetNotRefreshed: (language: "ar" | "en"): string =>
    language === "ar"
      ? "تم التغيير، لكن تعذّر تحديث هذه الصفحة. أعد فتح الإعدادات لمتابعة التعديل."
      : "The change was made, but this page could not refresh. Reopen Settings to keep editing.",

  // M10 Task 3: the push notification catalogue — the only text a
  // notification's title/body carry, built in the *device's* registered
  // language (never the app's own PRIMARY_LANGUAGE unless that's the
  // fallback). `pushTitle`/`pushBody` never see a session summary, a
  // command, a path, a device name or a token: `pushBody`'s only
  // interpolated value is the project name (session-* kinds only, and only
  // when the caller passed one — notify.ts gates that on
  // remote.push.includeProjectNames before calling), and command-finished's
  // `detail` carries only a rounded minute count and a boolean, never the
  // command that ran.
  pushTitle: (language: "ar" | "en"): string => (language === "ar" ? "جارفيس" : "Jarvis"),
  pushBody: (
    kind: PushKind,
    project: string | undefined,
    language: "ar" | "en",
    detail?: { ok: boolean; seconds: number },
    // Reviews: the PR a review-* push is about — its number always, its
    // `owner/name` only when notify.ts passed it (includeProjectNames).
    // Never the comment's own text: this builder is never handed it.
    pr?: { number: number; repo?: string },
    // review-digest: how many updates it stands for.
    count?: number,
  ): string => {
    const prLabel =
      pr === undefined
        ? language === "ar"
          ? "طلب دمج"
          : "a pull request"
        : `${pr.repo ?? ""}#${pr.number}`;
    switch (kind) {
      case "session-done":
        return language === "ar"
          ? project
            ? `انتهت جلسة ${project}.`
            : "انتهت جلستك."
          : project
            ? `${project} is done.`
            : "Your session is done.";
      case "session-failed":
        return language === "ar"
          ? project
            ? `فشلت جلسة ${project}.`
            : "فشلت جلستك."
          : project
            ? `${project} failed.`
            : "Your session failed.";
      case "session-waiting":
        return language === "ar"
          ? project
            ? `جلسة ${project} تنتظر ردّك.`
            : "جلستك تنتظر ردّك."
          : project
            ? `${project} is waiting for you.`
            : "Your session is waiting for you.";
      case "command-finished": {
        // No detail: a neutral line, never a fabricated duration or
        // outcome — "about 1 min — succeeded" when nothing of the kind was
        // actually known would be a lie, not a default.
        if (detail === undefined) {
          return language === "ar" ? "انتهى تنفيذ أمر." : "A command finished.";
        }
        // Minimum 1 minute, rounded to the nearest — never the raw seconds
        // and never the command that ran.
        const minutes = Math.max(1, Math.round(detail.seconds / 60));
        const succeeded = detail.ok;
        return language === "ar"
          ? `انتهى تنفيذ أمر (نحو ${minutes} د) — ${succeeded ? "نجح" : "فشل"}.`
          : `A command finished (about ${minutes} min) — ${succeeded ? "succeeded" : "failed"}.`;
      }
      case "reply":
        return language === "ar" ? "ردّ جارفيس على رسالتك." : "Jarvis replied to your message.";
      case "call":
        return language === "ar" ? "مكالمة واردة." : "Incoming call.";
      case "chat":
        return language === "ar" ? "رسالة جديدة." : "New message.";
      case "review-comment":
        return language === "ar"
          ? `تعليق مراجعة جديد على ${prLabel}.`
          : `New review comment on ${prLabel}.`;
      case "review-queued":
        return language === "ar"
          ? `تعليق مراجعة على ${prLabel} ينتظر جلسة تستلمه.`
          : `A review comment on ${prLabel} is waiting for a session.`;
      case "review-requested":
        return language === "ar"
          ? `طُلبت مراجعتك على ${prLabel}.`
          : `Your review was requested on ${prLabel}.`;
      case "review-ci-failed":
        return language === "ar" ? `فشل فحص CI على ${prLabel}.` : `CI failed on ${prLabel}.`;
      case "review-approved":
        return language === "ar" ? `تمت الموافقة على ${prLabel}.` : `${prLabel} was approved.`;
      case "review-conflict":
        return language === "ar"
          ? `${prLabel} فيه تعارضات تمنع الدمج.`
          : `${prLabel} has merge conflicts.`;
      case "review-stale":
        if (pr === undefined && count !== undefined && count > 1) {
          return language === "ar"
            ? `${count} طلبات مراجعة تنتظر منذ أكثر من يومين.`
            : `${count} review requests are waiting over 2 days.`;
        }
        return language === "ar"
          ? `طلب مراجعة على ${prLabel} ينتظر منذ مدة.`
          : `A review request on ${prLabel} has been waiting a while.`;
      case "review-digest": {
        const n = count ?? 0;
        const updates =
          language === "ar"
            ? n === 1
              ? "تحديث مراجعة واحد"
              : n === 2
                ? "تحديثان للمراجعة"
                : n >= 3 && n <= 10
                  ? `${n} تحديثات مراجعة`
                  : `${n} تحديثًا للمراجعة`
            : n === 1
              ? "1 review update"
              : `${n} review updates`;
        if (pr === undefined) return `${updates}.`;
        return language === "ar" ? `${updates} على ${prLabel}.` : `${updates} on ${prLabel}.`;
      }
      case "device-joined":
        return language === "ar"
          ? "انضم جهاز جديد إلى جارفيس بكلمة مرور المالك."
          : "A new device joined Jarvis with the owner password.";
    }
  },
  // ── Reviews page (renderer/reviews-view.ts, Task 11) ──────────────────
  reviewsTitle: (language: "ar" | "en"): string => (language === "ar" ? "المراجعات" : "Reviews"),
  reviewsSearch: (language: "ar" | "en"): string =>
    language === "ar" ? "ابحث في طلبات الدمج" : "Search pull requests",
  reviewsRepoLabel: (language: "ar" | "en"): string =>
    language === "ar" ? "المستودع" : "Repository",
  reviewsAllRepos: (language: "ar" | "en"): string =>
    language === "ar" ? "كل المستودعات" : "All repos",
  reviewsRoleLabel: (language: "ar" | "en"): string => (language === "ar" ? "الدور" : "Role"),
  reviewsGroup: (
    group: "needs-review" | "changes-requested" | "approved" | "waiting" | "reviewed" | "drafts",
    language: "ar" | "en",
  ): string => {
    switch (group) {
      case "needs-review":
        return language === "ar" ? "تحتاج مراجعتك" : "Needs your review";
      case "changes-requested":
        return language === "ar" ? "طُلبت تعديلات" : "Changes requested";
      case "approved":
        return language === "ar" ? "تمت الموافقة" : "Approved";
      case "waiting":
        return language === "ar" ? "بانتظار المراجعين" : "Waiting on reviewers";
      case "reviewed":
        return language === "ar" ? "راجعتها" : "Reviewed by you";
      case "drafts":
        return language === "ar" ? "مسودات" : "Drafts";
    }
  },
  reviewsNeedsYou: (n: number, language: "ar" | "en"): string =>
    language === "ar" ? `${n} تحتاج إليك` : `${n} need you`,
  reviewsTabAll: (n: number, language: "ar" | "en"): string =>
    language === "ar" ? `الكل · ${n}` : `All · ${n}`,
  reviewsTabMine: (n: number, language: "ar" | "en"): string =>
    language === "ar" ? `طلباتي · ${n}` : `Mine · ${n}`,
  reviewsTabRequests: (n: number, language: "ar" | "en"): string =>
    language === "ar" ? `الطلبات · ${n}` : `Requests · ${n}`,
  reviewsTabReviewed: (n: number, language: "ar" | "en"): string =>
    language === "ar" ? `راجعتها · ${n}` : `Reviewed · ${n}`,
  reviewsDraft: (language: "ar" | "en"): string => (language === "ar" ? "مسودة" : "Draft"),
  /** CI is always a word beside the glyph, never colour alone. */
  reviewsCi: (state: "success" | "failure" | "pending", language: "ar" | "en"): string => {
    switch (state) {
      case "success":
        return language === "ar" ? "الفحوصات ناجحة" : "CI passing";
      case "failure":
        return language === "ar" ? "الفحوصات فاشلة" : "CI failing";
      case "pending":
        return language === "ar" ? "الفحوصات قيد التشغيل" : "CI running";
    }
  },
  reviewsConflicts: (language: "ar" | "en"): string =>
    language === "ar" ? "تعارضات" : "Conflicts",
  /** Digits stay Latin in both languages, like format.ts. */
  reviewsSize: (add: number, del: number, files: number, language: "ar" | "en"): string =>
    language === "ar"
      ? `+${add} −${del} · ${files} ${files === 1 ? "ملف" : "ملفات"}`
      : `+${add} −${del} · ${files} ${files === 1 ? "file" : "files"}`,
  reviewsOpened: (ago: string, language: "ar" | "en"): string =>
    language === "ar" ? `فُتح ${ago}` : `opened ${ago}`,
  reviewsUpdated: (ago: string, language: "ar" | "en"): string =>
    language === "ar" ? `حُدّث ${ago}` : `updated ${ago}`,
  reviewsStaleRequest: (language: "ar" | "en"): string =>
    language === "ar" ? "طلب مراجعة قديم" : "Review request is stale",
  /** `status` tells done (merged/closed) from an open thread nobody is waiting on. */
  reviewsPrThread: (
    turn: "me" | "them" | "none",
    language: "ar" | "en",
    status?: string,
  ): string => {
    const done = status === undefined || status === "merged" || status === "closed";
    if (language === "ar") {
      return turn === "me"
        ? "سلسلة PR · دورك"
        : turn === "them"
          ? "سلسلة PR · دورهم"
          : done
            ? "سلسلة PR · منتهية"
            : "سلسلة PR";
    }
    return turn === "me"
      ? "PR thread · your turn"
      : turn === "them"
        ? "PR thread · their turn"
        : done
          ? "PR thread · done"
          : "PR thread";
  },
  reviewsOpenPrThread: (language: "ar" | "en"): string =>
    language === "ar" ? "فتح سلسلة PR" : "Open PR thread",
  reviewsFixRoom: (state: string, language: "ar" | "en"): string => {
    const closed = state === "closed";
    if (language === "ar") return closed ? "غرفة إصلاح · مغلقة" : "غرفة إصلاح";
    return closed ? "Fix room · closed" : "Fix room";
  },
  reviewsOpenFixRoom: (language: "ar" | "en"): string =>
    language === "ar" ? "فتح غرفة الإصلاح" : "Open fix room",
  reviewsSendFindings: (count: number, language: "ar" | "en"): string =>
    language === "ar"
      ? `إرسال هذه الملاحظات إلى غرفة الإصلاح (${count})`
      : `Send these findings to the fix room (${count})`,
  reviewsFindingsSent: (language: "ar" | "en"): string =>
    language === "ar" ? "أُرسلت الملاحظات إلى غرفة الإصلاح" : "Findings sent to the fix room",
  reviewsIncludeFinding: (language: "ar" | "en"): string =>
    language === "ar" ? "تضمين في الملاحظات" : "Include in findings",
  reviewsStartFixRoom: (language: "ar" | "en"): string =>
    language === "ar" ? "بدء غرفة إصلاح" : "Start fix room",
  reviewsListeningAt: (login: string, time: string, language: "ar" | "en"): string =>
    language === "ar"
      ? `يستمع · gh ${login} · آخر فحص ${time}`
      : `listening · gh ${login} · checked ${time}`,
  reviewsNotChecked: (language: "ar" | "en"): string =>
    language === "ar" ? "لم يُفحص بعد" : "not checked yet",
  reviewsStale: (time: string, language: "ar" | "en"): string =>
    language === "ar"
      ? `لا فحص جديد منذ ${time}، قد تكون البيانات قديمة`
      : `no new check since ${time}, data may be out of date`,
  reviewsRefreshFailed: (time: string, language: "ar" | "en"): string =>
    language === "ar"
      ? `تعذّر التحديث، البيانات من ${time}`
      : `Couldn't refresh, showing data from ${time}`,
  reviewsShowMoreRows: (n: number, language: "ar" | "en"): string =>
    language === "ar" ? `عرض ${n} صفوف أخرى` : `Show ${n} more`,
  reviewsRetry: (language: "ar" | "en"): string => (language === "ar" ? "أعد المحاولة" : "Retry"),
  reviewsThreadFailed: (language: "ar" | "en"): string =>
    language === "ar" ? "تعذّر تحميل التعليقات." : "Couldn't load the comments.",
  reviewsThreadGone: (language: "ar" | "en"): string =>
    language === "ar"
      ? "لم يعد طلب الدمج هذا في القائمة، ربما دُمج أو أُغلق."
      : "This pull request is no longer listed. It may have been merged or closed.",
  reviewsOpenGithubFailed: (language: "ar" | "en"): string =>
    language === "ar" ? "تعذّر فتح GitHub." : "Couldn't open GitHub.",
  reviewsDockDeliverFailed: (language: "ar" | "en"): string =>
    language === "ar"
      ? "تعذّر إرسال التعليقات إلى الجلسة."
      : "Couldn't send the comments to the session.",
  reviewsOff: (language: "ar" | "en"): string =>
    language === "ar" ? "المراجعات متوقفة من الإعدادات" : "Reviews are off in Settings",
  reviewsCheckNow: (language: "ar" | "en"): string =>
    language === "ar" ? "افحص الآن" : "Check now",
  reviewsCheckCooldown: (seconds: number, language: "ar" | "en"): string =>
    language === "ar"
      ? `فُحص للتو. حاول بعد ${seconds} ث`
      : `Just checked. Try again in ${seconds}s`,
  reviewsChecking: (language: "ar" | "en"): string =>
    language === "ar" ? "جارٍ الفحص…" : "Checking…",
  reviewsTruncated: (repo: string, language: "ar" | "en"): string =>
    language === "ar"
      ? `${repo}: يوجد أكثر من 100 طلب دمج، وتُعرض أول 100 فقط`
      : `${repo}: more than 100 pull requests, showing the first 100`,
  reviewsColPr: (language: "ar" | "en"): string =>
    language === "ar" ? "طلب الدمج" : "PULL REQUEST",
  reviewsColState: (language: "ar" | "en"): string => (language === "ar" ? "الحالة" : "STATE"),
  reviewsColLast: (language: "ar" | "en"): string => (language === "ar" ? "آخر نشاط" : "LAST"),
  reviewsEmpty: (language: "ar" | "en"): string =>
    language === "ar" ? "لا توجد طلبات دمج مفتوحة." : "No open pull requests.",
  reviewsNoMatch: (language: "ar" | "en"): string =>
    language === "ar" ? "لا شيء يطابق هذه التصفية." : "Nothing matches this filter.",
  reviewsConversation: (language: "ar" | "en"): string =>
    language === "ar" ? "المحادثة" : "Conversation",
  reviewsResolved: (language: "ar" | "en"): string => (language === "ar" ? "محلول" : "Resolved"),
  reviewsOutdated: (language: "ar" | "en"): string => (language === "ar" ? "قديم" : "Outdated"),
  reviewsShowResolved: (count: number, language: "ar" | "en"): string =>
    language === "ar" ? `عرض المحلولة (${count})` : `Show resolved (${count})`,
  reviewsAuthorLine: (author: string, language: "ar" | "en"): string =>
    language === "ar" ? `بواسطة @${author}` : `by @${author}`,
  reviewsBaseHead: (base: string, head: string, language: "ar" | "en"): string =>
    language === "ar" ? `${head} إلى ${base}` : `${base} ← ${head}`,
  reviewsLastPushed: (ago: string, language: "ar" | "en"): string =>
    language === "ar" ? `آخر دفع ${ago}` : `last pushed ${ago}`,
  reviewsDescription: (language: "ar" | "en"): string =>
    language === "ar" ? "الوصف" : "Description",
  reviewsLabels: (language: "ar" | "en"): string => (language === "ar" ? "الوسوم" : "Labels"),
  reviewsAssignees: (language: "ar" | "en"): string =>
    language === "ar" ? "المكلّفون" : "Assignees",
  reviewsDockPickPr: (language: "ar" | "en"): string =>
    language === "ar" ? "اختر طلب الدمج" : "Choose a pull request",
  reviewsPickPr: (language: "ar" | "en"): string =>
    language === "ar" ? "اختر طلب دمج لعرض تعليقاته." : "Pick a pull request to see its comments.",
  reviewsStateQueued: (count: number, language: "ar" | "en"): string =>
    language === "ar" ? `${count} في الانتظار` : `${count} queued`,
  reviewsStateWaiting: (count: number, language: "ar" | "en"): string =>
    language === "ar" ? `${count} معلّق` : `${count} waiting`,
  reviewsStateDelivered: (language: "ar" | "en"): string =>
    language === "ar" ? "سُلّم" : "delivered",
  reviewsStateToReview: (language: "ar" | "en"): string =>
    language === "ar" ? "للمراجعة" : "to review",
  reviewsStateNone: (language: "ar" | "en"): string =>
    language === "ar" ? "لا تعليقات" : "no comments",
  reviewsChipLinked: (label: string, language: "ar" | "en"): string =>
    language === "ar" ? `مرتبط · ${label}` : `linked · ${label}`,
  reviewsChipNone: (language: "ar" | "en"): string =>
    language === "ar" ? "بلا جلسة" : "no session",
  reviewsChipAmbiguous: (language: "ar" | "en"): string =>
    language === "ar" ? "اختر تبويبًا" : "pick a tab",
  reviewsChipRequested: (author: string, language: "ar" | "en"): string =>
    language === "ar" ? `مطلوب مراجعتك · @${author}` : `review requested · @${author}`,
  reviewsLinkedAuto: (branch: string, language: "ar" | "en"): string =>
    language === "ar"
      ? `ربط تلقائي: نفس المستودع والفرع ${branch}`
      : `auto-linked: same repo, branch ${branch}`,
  reviewsLinkedManual: (language: "ar" | "en"): string =>
    language === "ar" ? "ربطته أنت" : "linked by you",
  reviewsAmbiguous: (language: "ar" | "en"): string =>
    language === "ar"
      ? "أكثر من تبويب يطابق طلب الدمج — اختر واحدًا:"
      : "Several tabs match this PR — pick one:",
  reviewsPaneFallback: (language: "ar" | "en"): string =>
    language === "ar" ? "الطرفية" : "Terminal",
  reviewsOpenTab: (language: "ar" | "en"): string =>
    language === "ar" ? "افتح التبويب" : "Open tab",
  reviewsChangeLink: (language: "ar" | "en"): string =>
    language === "ar" ? "غيّر الربط" : "Change link",
  reviewsLinkTab: (language: "ar" | "en"): string =>
    language === "ar" ? "اربط تبويبًا" : "Link a tab",
  reviewsChooseTab: (language: "ar" | "en"): string =>
    language === "ar" ? "اختر تبويبًا…" : "Choose a tab…",
  reviewsUnlink: (language: "ar" | "en"): string => (language === "ar" ? "ألغِ الربط" : "Unlink"),
  reviewsNoTabs: (language: "ar" | "en"): string =>
    language === "ar" ? "لا توجد تبويبات طرفية مفتوحة." : "No Terminal tabs are open.",
  reviewsDeliverNow: (language: "ar" | "en"): string =>
    language === "ar" ? "سلّم الآن" : "Deliver now",
  reviewsPostSummary: (language: "ar" | "en"): string =>
    language === "ar" ? "انشر ملخص الجلسة" : "Post session summary",
  reviewsOpenGithub: (language: "ar" | "en"): string =>
    language === "ar" ? "افتح على GitHub" : "Open on GitHub",
  reviewsAskReview: (language: "ar" | "en"): string =>
    language === "ar" ? "اطلب المراجعة من الجلسة" : "Ask the session to review",
  reviewsSendToSession: (language: "ar" | "en"): string =>
    language === "ar" ? "أرسل إلى الجلسة" : "Send to session",
  reviewsReply: (language: "ar" | "en"): string => (language === "ar" ? "رد" : "Reply"),
  reviewsReplyLabel: (language: "ar" | "en"): string =>
    language === "ar" ? "رد على GitHub" : "Reply on GitHub",
  reviewsReplyPlaceholder: (login: string, language: "ar" | "en"): string =>
    language === "ar" ? `رد على GitHub باسم ${login}…` : `Reply on GitHub as ${login}…`,
  reviewsReplyingTo: (author: string, language: "ar" | "en"): string =>
    language === "ar" ? `رد على @${author}` : `Replying to @${author}`,
  reviewsCancel: (language: "ar" | "en"): string => (language === "ar" ? "إلغاء" : "Cancel"),
  reviewsApprove: (language: "ar" | "en"): string => (language === "ar" ? "اعتمد" : "Approve"),
  reviewsRequestChanges: (language: "ar" | "en"): string =>
    language === "ar" ? "اطلب تعديلات" : "Request changes",
  reviewsConfirmApprove: (n: number, login: string, language: "ar" | "en"): string =>
    language === "ar"
      ? `ستعتمد طلب الدمج #${n} على GitHub${login === "" ? "" : ` باسم @${login}`}.`
      : `This approves #${n} on GitHub${login === "" ? "" : ` as @${login}`}.`,
  reviewsConfirmRequestChanges: (n: number, login: string, language: "ar" | "en"): string =>
    language === "ar"
      ? `ستطلب تعديلات على طلب الدمج #${n} على GitHub${login === "" ? "" : ` باسم @${login}`}.`
      : `This requests changes on #${n} on GitHub${login === "" ? "" : ` as @${login}`}.`,
  reviewsSubmitOnGithub: (kind: "approve" | "request-changes", language: "ar" | "en"): string =>
    kind === "approve"
      ? language === "ar"
        ? "اعتمد على GitHub"
        : "Approve on GitHub"
      : language === "ar"
        ? "اطلب تعديلات على GitHub"
        : "Request changes on GitHub",
  reviewsReviewBody: (language: "ar" | "en"): string =>
    language === "ar" ? "نص المراجعة" : "Review body",
  reviewsResolve: (language: "ar" | "en"): string => (language === "ar" ? "حُلّ" : "Resolve"),
  reviewsUnresolve: (language: "ar" | "en"): string =>
    language === "ar" ? "أعد الفتح" : "Unresolve",
  reviewsCheckout: (branch: string, language: "ar" | "en"): string =>
    language === "ar" ? `افتح طرفية على ${branch}` : `Open terminal on ${branch}`,
  reviewsConfirmCheckout: (project: string, branch: string, language: "ar" | "en"): string =>
    language === "ar"
      ? `سيُبدَّل فرع المشروع ${project} إلى ${branch}.`
      : `This switches the ${project} checkout to ${branch}.`,
  reviewsCopyLink: (language: "ar" | "en"): string =>
    language === "ar" ? "انسخ الرابط" : "Copy link",
  reviewsCopied: (language: "ar" | "en"): string => (language === "ar" ? "تم النسخ" : "Copied"),
  reviewsNoProject: (language: "ar" | "en"): string =>
    language === "ar"
      ? "لا يوجد مشروع مُعدّ لهذا المستودع."
      : "No configured project matches this repository.",
  reviewsReviewSubmitted: (language: "ar" | "en"): string =>
    language === "ar" ? "أُرسلت المراجعة إلى GitHub." : "Review sent to GitHub.",
  reviewsReplyFailed: (language: "ar" | "en"): string =>
    language === "ar" ? "لم يُنشر الرد." : "The reply was not posted.",
  reviewsReplyTooLong: (max: number, language: "ar" | "en"): string =>
    language === "ar"
      ? `الرد أطول من الحد المسموح (${max} حرفًا). اختصره ثم أعد الإرسال.`
      : `The reply is longer than GitHub allows (${max} characters). Shorten it and send again.`,
  /** The words for a service refusal we know ("Unknown thread", "the fix room is not open", …);
   *  undefined for anything else (gh's own stderr), which shows the generic message instead. */
  reviewsKnownError: (raw: string, language: "ar" | "en"): string | undefined => {
    const text = raw.trim().toLowerCase();
    const pick = (en: string, ar: string): string => (language === "ar" ? ar : en);
    if (text === "unknown pr" || text.startsWith("unknown pull request")) {
      return pick("That pull request is no longer listed.", "لم يعد طلب السحب هذا في القائمة.");
    }
    if (text === "no fix room") {
      return pick("This pull request has no fix room.", "لا توجد غرفة إصلاح لطلب السحب هذا.");
    }
    if (text === "the fix room is not open") {
      return pick("The fix room is not open.", "غرفة الإصلاح غير مفتوحة.");
    }
    if (text === "nothing to send") {
      return pick("There is nothing to send.", "لا يوجد ما يُرسل.");
    }
    if (text === "findings too long to send") {
      return pick(
        "The findings are too long to send. Tick fewer comments.",
        "الملاحظات أطول من أن تُرسل. حدّد تعليقات أقل.",
      );
    }
    if (text === "cannot review your own pull request") {
      return pick(
        "You cannot review your own pull request.",
        "لا يمكنك مراجعة طلب السحب الخاص بك.",
      );
    }
    if (text === "unknown thread") {
      return pick(
        "That thread is no longer on the pull request.",
        "لم تعد هذه المحادثة ضمن طلب السحب.",
      );
    }
    return undefined;
  },
  reviewsActionFailed: (language: "ar" | "en"): string =>
    language === "ar" ? "لم ينجح ذلك. حاول مجددًا." : "That did not work. Try again.",
  reviewsSent: (language: "ar" | "en"): string =>
    language === "ar" ? "أُرسل إلى الجلسة." : "Sent to the session.",
  reviewsNotSent: (reason: string, language: "ar" | "en"): string =>
    language === "ar" ? `لم يُرسل: ${reason}` : `Not sent: ${reason}`,
  /** A review request or session summary held by the idle gate: it stays queued. */
  reviewsInstructionQueued: (language: "ar" | "en"): string =>
    language === "ar"
      ? "في الانتظار — سيُرسل عندما يتوقف الوكيل"
      : "Queued — will send when the agent is idle",
  /** A kept "Ask agent to review" waiting for the agent (time = when it was asked). */
  reviewsPendingReview: (time: string, language: "ar" | "en"): string =>
    language === "ar"
      ? `في انتظار اللصق: اطلب المراجعة من الجلسة · ${time}`
      : `Waiting to paste: Ask agent to review · ${time}`,
  reviewsPendingSummary: (time: string, language: "ar" | "en"): string =>
    language === "ar"
      ? `في انتظار اللصق: انشر ملخص الجلسة · ${time}`
      : `Waiting to paste: Post session summary · ${time}`,
  reviewsCancelPending: (language: "ar" | "en"): string =>
    language === "ar" ? "إلغاء الطلب" : "Cancel",
  reviewsAlreadyWaiting: (language: "ar" | "en"): string =>
    language === "ar"
      ? "هذا الطلب في الانتظار بالفعل — سيُلصق عندما يتوقف الوكيل"
      : "Already waiting — it will be pasted when the agent is idle",
  reviewsRequeued: (language: "ar" | "en"): string =>
    language === "ar" ? "أُضيف إلى انتظار الجلسة." : "Queued for the session.",
  reviewsCommentQueued: (time: string, language: "ar" | "en"): string =>
    language === "ar" ? `في الانتظار ${time}` : `queued ${time}`,
  reviewsCommentDelivered: (time: string, language: "ar" | "en"): string =>
    language === "ar" ? `✓ سُلّم ${time}` : `✓ delivered ${time}`,
  reviewsCommentReplied: (language: "ar" | "en"): string =>
    language === "ar" ? "تم الرد" : "replied",
  reviewsHeld: (language: "ar" | "en"): string => (language === "ar" ? "محجوز" : "held"),
  reviewsHeldHint: (language: "ar" | "en"): string =>
    language === "ar"
      ? "من خارج فريق المستودع — لم يُرسل إلى الوكيل"
      : "From outside the repository's team — not sent to the agent",
  reviewsTrustLabel: (language: "ar" | "en"): string =>
    language === "ar" ? "لصق التعليقات من" : "Paste comments from",
  reviewsTrustCollaborators: (language: "ar" | "en"): string =>
    language === "ar" ? "المتعاونين فقط (موصى به)" : "Collaborators only (recommended)",
  reviewsTrustAnyone: (language: "ar" | "en"): string => (language === "ar" ? "أي شخص" : "Anyone"),
  reviewsCommentHistory: (language: "ar" | "en"): string =>
    language === "ar" ? "سابق · لم يُرسل" : "earlier · not sent",
  reviewsCommentSkippedMarker: (language: "ar" | "en"): string =>
    language === "ar" ? "تم التخطي · علامة Jarvis" : "skipped · Jarvis marker",
  reviewsYou: (language: "ar" | "en"): string => (language === "ar" ? "أنت" : "you"),
  reviewsListLabel: (language: "ar" | "en"): string =>
    language === "ar" ? "طلبات السحب" : "Pull requests",
  reviewsShowMore: (language: "ar" | "en"): string =>
    language === "ar" ? "عرض المزيد" : "Show more",
  reviewsShowLess: (language: "ar" | "en"): string => (language === "ar" ? "عرض أقل" : "Show less"),
  reviewsHideBots: (language: "ar" | "en"): string =>
    language === "ar" ? "إخفاء تعليقات البوتات" : "Hide bots",
  reviewsBotCollapsed: (author: string, language: "ar" | "en"): string =>
    language === "ar" ? `تعليق من البوت @${author}` : `Bot comment from @${author}`,
  reviewsSuggestedChange: (language: "ar" | "en"): string =>
    language === "ar" ? "تغيير مقترح" : "Suggested change",
  reviewsKindIssue: (language: "ar" | "en"): string =>
    language === "ar" ? "تعليق على الطلب" : "PR comment",
  reviewsKindReview: (language: "ar" | "en"): string => (language === "ar" ? "مراجعة" : "review"),
  reviewsSetupNoGh: (language: "ar" | "en"): string =>
    language === "ar" ? "أداة GitHub (gh) غير مثبتة" : "GitHub CLI (gh) not installed",
  reviewsSetupNoGhHint: (language: "ar" | "en"): string =>
    language === "ar" ? "ثبّت gh ثم شغّل gh auth login." : "Install gh, then run gh auth login.",
  reviewsSetupLoggedOut: (language: "ar" | "en"): string =>
    language === "ar" ? "gh غير مسجّل الدخول" : "gh not signed in",
  reviewsSetupLoggedOutHint: (language: "ar" | "en"): string =>
    language === "ar" ? "شغّل gh auth login في الطرفية." : "Run gh auth login in a terminal.",
  reviewsSetupChecking: (language: "ar" | "en"): string =>
    language === "ar" ? "جارٍ فحص gh…" : "Checking gh…",
  reviewsSetupUnreachable: (
    reason: "network" | "rate-limited" | "api",
    language: "ar" | "en",
  ): string => {
    const ar = language === "ar";
    switch (reason) {
      case "network":
        return ar ? "تعذّر الوصول إلى GitHub" : "Can't reach GitHub";
      case "rate-limited":
        return ar ? "حدّ GitHub من الطلبات مؤقتًا" : "GitHub is rate-limiting requests";
      case "api":
        return ar ? "ردّ GitHub بشيء غير متوقع" : "GitHub gave an unexpected answer";
    }
  },
  reviewsSetupUnreachableHint: (language: "ar" | "en"): string =>
    language === "ar"
      ? "gh مثبّت وربما مسجّل الدخول. سيعيد جارفيس المحاولة تلقائيًا."
      : "gh is installed and may well be signed in. Jarvis will keep trying.",
  reviewsOffTitle: (language: "ar" | "en"): string =>
    language === "ar" ? "المراجعات متوقفة" : "Reviews are off",
  reviewsOffHint: (language: "ar" | "en"): string =>
    language === "ar"
      ? "فعّل المراجعات من الإعدادات ليبدأ جارفيس بمتابعة طلبات الدمج."
      : "Turn Reviews on in Settings and Jarvis starts watching your pull requests.",
  reviewsOpenSettings: (language: "ar" | "en"): string =>
    language === "ar" ? "افتح الإعدادات" : "Open Settings",
  reviewsRateLimited: (time: string, language: "ar" | "en"): string =>
    language === "ar"
      ? `حدّ GitHub من الطلبات، وسنعيد المحاولة الساعة ${time}`
      : `GitHub rate limit, retrying at ${time}`,
  reviewsSetupNote: (language: "ar" | "en"): string =>
    language === "ar"
      ? "تستخدم المراجعات تسجيل دخول gh. لا يخزّن جارفيس أي رمز."
      : "Reviews uses your gh login. Jarvis stores no token.",
  reviewsCheckAgain: (language: "ar" | "en"): string =>
    language === "ar" ? "افحص مجددًا" : "Check again",
  /** Why a PR's queued comments are not pasted yet (core's DeliveryWait),
   *  plus "unsupported": an agent whose idle state Jarvis cannot read. */
  reviewsWait: (reason: string, language: "ar" | "en"): string => {
    const labels: Record<string, { ar: string; en: string }> = {
      "no-link": { en: "no linked tab", ar: "لا يوجد تبويب مرتبط" },
      ambiguous: { en: "several tabs match — pick one", ar: "أكثر من تبويب مطابق — اختر واحدًا" },
      "no-agent": { en: "agent not running in this tab", ar: "لا يعمل وكيل في هذا التبويب" },
      "approval-prompt": {
        en: "agent is waiting for an approval",
        ar: "الوكيل بانتظار موافقة",
      },
      busy: { en: "agent busy · pastes when idle", ar: "الوكيل مشغول · يُلصق عند التفرغ" },
      typing: { en: "you are typing · pastes after a pause", ar: "أنت تكتب · يُلصق بعد توقفك" },
      batching: {
        en: "collecting comments · pastes shortly",
        ar: "جارٍ جمع التعليقات · يُلصق قريبًا",
      },
      paused: { en: "delivery paused for this tab", ar: "التسليم متوقف لهذا التبويب" },
      nothing: { en: "nothing queued", ar: "لا شيء في الانتظار" },
      unsupported: {
        en: "agent not supported for auto-delivery",
        ar: "الوكيل غير مدعوم للتسليم التلقائي",
      },
    };
    const label = labels[reason];
    return label === undefined ? reason : label[language];
  },
  /** The readable first line of a shared-task marker message (collab-tasks.ts), in the sender's
   *  language. Never starts with "jarvis-". Variables: who, title, status, assignee, owner, old, sub. */
  taskLine: (key: TaskLineKey, vars: Record<string, string>, language: "ar" | "en"): string => {
    const ar = language === "ar";
    const who = vars.who ? `@${vars.who}` : ar ? "أحدهم" : "Someone";
    const title = vars.title ?? "";
    const sub = vars.sub ?? "";
    const states: Record<string, { ar: string; en: string }> = {
      todo: { en: "to do", ar: "للتنفيذ" },
      doing: { en: "doing", ar: "قيد التنفيذ" },
      blocked: { en: "blocked", ar: "معلّقة" },
      done: { en: "done", ar: "منجزة" },
    };
    const status = states[vars.status ?? ""]?.[language] ?? vars.status ?? "";
    switch (key) {
      case "shared":
        return ar
          ? `${who} شارك مهمة: ${title}${vars.assignee ? ` · لـ @${vars.assignee}` : ""}`
          : `${who} shared a task: ${title}${vars.assignee ? ` · for @${vars.assignee}` : ""}`;
      case "assigned":
        return ar
          ? `${who} أسند «${title}» إلى @${vars.assignee ?? ""}`
          : `${who} assigned "${title}" to @${vars.assignee ?? ""}`;
      case "unassigned":
        return ar ? `${who} ألغى إسناد «${title}»` : `${who} unassigned "${title}"`;
      case "status":
        return ar ? `${who} جعل «${title}» ${status}` : `${who} set "${title}" to ${status}`;
      case "done":
        return ar ? `${who} أنجز «${title}»` : `${who} marked "${title}" done`;
      case "title":
        return ar
          ? `${who} غيّر اسم «${vars.old ?? ""}» إلى «${title}»`
          : `${who} renamed "${vars.old ?? ""}" to "${title}"`;
      case "subAdded":
        return ar ? `${who} أضاف مهمة فرعية «${sub}»` : `${who} added sub-task "${sub}"`;
      case "subDone":
        return ar ? `${who} أنجز المهمة الفرعية «${sub}»` : `${who} finished sub-task "${sub}"`;
      case "subRemoved":
        return ar ? `${who} حذف المهمة الفرعية «${sub}»` : `${who} removed sub-task "${sub}"`;
      case "owner":
        return ar
          ? `${who} جعل @${vars.owner ?? ""} مالك «${title}»`
          : `${who} made @${vars.owner ?? ""} the owner of "${title}"`;
      case "unshared":
        return ar ? `${who} أوقف مشاركة «${title}»` : `${who} stopped sharing "${title}"`;
      case "dropped":
        return ar
          ? `تغيير على «${title}» لم يعد ينطبق`
          : `A change to "${title}" no longer applied`;
      case "resync":
        return ar
          ? `${who} طلب آخر حالة لـ «${title}»`
          : `${who} asked for the latest state of "${title}"`;
      case "edited":
        return ar ? `${who} عدّل «${title}»` : `${who} edited "${title}"`;
    }
  },
  /** The alert for a shared task that needs me (assigned to me, done, handed to me). An empty
   *  `title` (message previews off) says "a task" instead of quoting it. */
  taskAlert: (kind: TaskLoud, by: string, title: string, language: "ar" | "en"): string => {
    const who = `@${by}`;
    const ar = language === "ar";
    const what = title === "" ? (ar ? "مهمة" : "a task") : ar ? `«${title}»` : `"${title}"`;
    if (ar) {
      return kind === "assigned"
        ? `${who} أسند إليك ${what}`
        : kind === "done"
          ? `${who} أنجز ${what}`
          : `${who} جعلك مالك ${what}`;
    }
    return kind === "assigned"
      ? `${who} assigned you ${what}`
      : kind === "done"
        ? `${who} marked ${what} done`
        : `${who} made you the owner of ${what}`;
  },
  /** The Activity line's title for news on a shared task (its readable line is the body). */
  taskActivityTitle: (by: string, language: "ar" | "en"): string =>
    language === "ar" ? `@${by} حدّث مهمة مشتركة` : `@${by} updated a shared task`,
  /** Short UI strings for shared todos (the Todos view, the Tasks view, the thread card). */
  taskUi: (key: TaskUiKey, language: "ar" | "en", login = ""): string => {
    const t = TASK_UI[key];
    // The one argument fills {login}, or {title} for the share dialog's heading.
    return t[language].replace("{login}", login).replace("{title}", login);
  },
  /** Why a share was refused (TaskShareError / TaskCapError reason). */
  taskShareRefusal: (reason: TaskRefusalReason, language: "ar" | "en"): string =>
    TASK_REFUSALS[reason][language],
  // The only `registered: false` text the laptop ever sends (PushRegisterResult,
  // @jarvis/wire's push.ts) — the phone builds every other registration line
  // (laptop off, pending, denied…) from its own i18n table plus the boolean
  // `laptopEnabled`.
  pushRegisterInvalid: (language: "ar" | "en"): string =>
    language === "ar"
      ? "تعذّر تسجيل هذا الجهاز لتلقّي الإشعارات"
      : "This device could not be registered for notifications",

  // phone-push: the two control notes a laptop sends through the user's own Firebase
  // project, and the labels a ringing push carries (the phone shows them without Jarvis running).
  pushTestTitle: (language: "ar" | "en"): string =>
    language === "ar" ? "إشعارات جارفيس تعمل" : "Jarvis push works",
  pushTestBody: (language: "ar" | "en"): string =>
    language === "ar" ? "هذا اختبار من حاسوبك المحمول." : "This is a test from your laptop.",
  pushOffTitle: (language: "ar" | "en"): string =>
    language === "ar" ? "إشعارات الهاتف متوقفة" : "Phone push is off",
  pushOffBody: (language: "ar" | "en"): string =>
    language === "ar"
      ? "أزال حاسوبك المحمول إعداد Firebase. يُشعرك جارفيس عندما يكون متصلاً."
      : "Your laptop removed its Firebase setup. Jarvis notifies while it is connected.",
  // phone-push: Settings → Remote access → Phone push (Firebase).
  firebaseText: (key: FirebaseTextKey, language: "ar" | "en"): string =>
    FIREBASE_TEXT[key][language],
  /** Error codes map one-to-one to these (FirebaseErrorCode, core/push-firebase.ts). */
  firebaseReason: (code: FirebaseErrorCode, language: "ar" | "en"): string =>
    FIREBASE_REASONS[code][language],
  firebasePhonesRegistered: (count: number, language: "ar" | "en"): string =>
    language === "ar"
      ? arabicPhonesRegistered(count)
      : `${count} ${count === 1 ? "phone" : "phones"} registered`,
  firebaseTestSent: (count: number, language: "ar" | "en"): string =>
    language === "ar"
      ? `أُرسل الاختبار إلى ${arabicPhonesCount(count)}`
      : `Test sent to ${count} ${count === 1 ? "phone" : "phones"}`,
  callAccept: (language: "ar" | "en"): string => (language === "ar" ? "قبول" : "Accept"),
  callDecline: (language: "ar" | "en"): string => (language === "ar" ? "رفض" : "Decline"),
};

export type MessageKey = keyof typeof MESSAGES;

// phone-push: the Phone push (Firebase) settings copy. `*Before`/`*After` wrap a link.
const FIREBASE_TEXT = {
  title: { en: "Phone push (Firebase)", ar: "إشعارات الهاتف (Firebase)" },
  step1: {
    en: "Open the Firebase console and create a project:",
    ar: "افتح وحدة تحكم Firebase وأنشئ مشروعًا:",
  },
  consoleLink: { en: "console.firebase.google.com", ar: "console.firebase.google.com" },
  step2: {
    en: "Add an Android app with package dev.jarvis.mobile, then download google-services.json.",
    ar: "أضف تطبيق Android بالحزمة dev.jarvis.mobile ثم نزّل ملف google-services.json.",
  },
  step3: {
    en: "Go to Project settings → Service accounts → Generate new private key.",
    ar: "اذهب إلى إعدادات المشروع ← حسابات الخدمة ← إنشاء مفتاح خاص جديد.",
  },
  step4: { en: "Load both files below and Save.", ar: "حمّل الملفين أدناه ثم اضغط حفظ." },
  step5: {
    en: "On the phone: Settings → Notifications on.",
    ar: "على الهاتف: الإعدادات ← تشغيل الإشعارات.",
  },
  appConfigLabel: { en: "google-services.json", ar: "ملف google-services.json" },
  keyLabel: { en: "Service-account key", ar: "مفتاح حساب الخدمة" },
  choose: { en: "Choose file…", ar: "اختر ملفًا…" },
  save: { en: "Save", ar: "حفظ" },
  test: { en: "Send test notification", ar: "أرسل إشعارًا تجريبيًا" },
  remove: { en: "Remove", ar: "إزالة" },
  removeConfirm: {
    en: "Phones registered to this laptop go back to connected mode.",
    ar: "تعود الهواتف المسجّلة على هذا الحاسوب إلى وضع الاتصال.",
  },
  keyPlaceholder: {
    en: "Paste the service-account key JSON",
    ar: "الصق مفتاح حساب الخدمة (JSON)",
  },
  keyPlaceholderSaved: {
    en: "Saved. Paste a new key to replace it.",
    ar: "تم الحفظ. الصق مفتاحًا جديدًا لاستبداله.",
  },
  appConfigPlaceholder: {
    en: "Paste the contents of google-services.json",
    ar: "الصق محتوى google-services.json",
  },
  limits: {
    en: "A force-stopped app, or one in Samsung's Sleeping apps, gets nothing until opened.",
    ar: "التطبيق المُوقَف قسرًا، أو الموجود في «التطبيقات النائمة» في سامسونج، لا يصله شيء حتى يُفتح.",
  },
  statusOff: { en: "Not set up", ar: "غير مُعدّ" },
  statusReady: { en: "Ready", ar: "جاهز" },
  statusError: { en: "Error", ar: "خطأ" },
  statusProject: { en: "project", ar: "المشروع" },
  fileReadFailed: { en: "Could not read that file.", ar: "تعذّرت قراءة هذا الملف." },
  failed: { en: "That did not work. Try again.", ar: "لم تنجح العملية. حاول مرة أخرى." },
} as const satisfies Record<string, { en: string; ar: string }>;

type FirebaseTextKey = keyof typeof FIREBASE_TEXT;

export const FIREBASE_TEXT_KEYS = Object.keys(FIREBASE_TEXT) as FirebaseTextKey[];

const FIREBASE_REASONS: Record<FirebaseErrorCode, { en: string; ar: string }> = {
  "too-large": { en: "The file is too large.", ar: "الملف كبير جدًا." },
  "not-json": { en: "The file is not valid JSON.", ar: "الملف ليس JSON صالحًا." },
  "no-android-app": {
    en: "google-services.json has no Android app with package dev.jarvis.mobile.",
    ar: "لا يحتوي google-services.json على تطبيق Android بالحزمة dev.jarvis.mobile.",
  },
  "bad-field": {
    en: "google-services.json is missing a field or has an invalid one.",
    ar: "في google-services.json حقل ناقص أو غير صالح.",
  },
  "not-service-account": {
    en: "That file is not a service-account key.",
    ar: "هذا الملف ليس مفتاح حساب خدمة.",
  },
  "project-mismatch": {
    en: "The key belongs to a different Firebase project than google-services.json.",
    ar: "المفتاح من مشروع Firebase مختلف عن google-services.json.",
  },
  "bad-private-key": {
    en: "The private key in the file is not usable.",
    ar: "المفتاح الخاص في الملف غير صالح للاستخدام.",
  },
  "write-failed": {
    en: "Could not save the setup on this laptop.",
    ar: "تعذّر حفظ الإعداد على هذا الحاسوب.",
  },
  "remove-failed": {
    en: "Could not delete the key from this laptop. This laptop stopped sending, but the key file is still there. Try Remove again.",
    ar: "تعذّر حذف المفتاح من هذا الحاسوب. توقّف الحاسوب عن الإرسال لكن ملف المفتاح ما زال موجودًا. جرّب الإزالة مرة أخرى.",
  },
  "not-set-up": { en: "Firebase is not set up.", ar: "Firebase غير مُعدّ." },
  "oauth-refused": {
    en: "Google refused the key. Generate a new one.",
    ar: "رفضت Google المفتاح. أنشئ مفتاحًا جديدًا.",
  },
  "no-phones": {
    en: "No phone is registered yet. On the phone: Settings → Notifications on.",
    ar: "لا يوجد هاتف مسجّل بعد. على الهاتف: الإعدادات ← تشغيل الإشعارات.",
  },
  "push-off": {
    en: "Phone notifications are switched off above.",
    ar: "إشعارات الهاتف متوقفة في الأعلى.",
  },
};

/** Standing alone, nominative (arabicSessionsCount's position). */
function arabicPhonesCount(count: number): string {
  if (count === 0) return "لا هواتف";
  if (count === 1) return "هاتف واحد";
  if (count === 2) return "هاتفين";
  if (count <= 10) return `${count} هواتف`;
  return `${count} هاتفًا`;
}

function arabicPhonesRegistered(count: number): string {
  if (count === 0) return "لا هواتف مسجّلة";
  if (count === 1) return "هاتف واحد مسجّل";
  if (count === 2) return "هاتفان مسجّلان";
  if (count <= 10) return `${count} هواتف مسجّلة`;
  return `${count} هاتفًا مسجّلًا`;
}

// NOT the same table as arabicSessionsCount below, even though the two
// started out identical (that copy-paste is exactly the bug this comment
// exists to prevent someone re-introducing). The two counted nouns sit in
// grammatically different positions:
//   - arabicSessionsCount's output is a standalone label value ("عدد
//     الجلسات: جلستان") — a bare counted noun, nominative, same as it would
//     be as the subject of a sentence.
//   - arabicFilesCount's output is always the mudaf ilayhi of "حفظ" (an
//     iḍāfa: "حفظ ملفين" = "the committing of two files"), which the masdar
//     "حفظ" governs into the *genitive* — not nominative.
// That only actually shows up at count === 2, where the genitive dual
// (ملفين) differs in spelling from the nominative dual (ملفان) that
// arabicSessionsCount's shape would produce. Every other count (1, 3-10,
// 11+) is spelled the same in both cases once diacritics are dropped, which
// is exactly how the wrong table went unnoticed here. If this file's
// counted noun ever needs to appear standalone too, give it its own
// function rather than reusing this one — don't merge the two tables back
// together.
function arabicFilesCount(count: number): string {
  if (count === 1) return "ملف واحد";
  if (count === 2) return "ملفين"; // genitive dual (not ملفان — see comment above)
  if (count <= 10) return `${count} ملفات`;
  return `${count} ملفًا`;
}

function arabicSessionsCount(count: number): string {
  if (count === 0) return "لا جلسات";
  if (count === 1) return "جلسة واحدة";
  if (count === 2) return "جلستان";
  if (count <= 10) return `${count} جلسات`;
  return `${count} جلسة`;
}

/** Tabs, standing alone (nominative) — arabicSessionsCount's position, with a
 *  noun of its own. */
function arabicTabsCount(count: number): string {
  if (count === 0) return "لا علامات تبويب";
  if (count === 1) return "علامة تبويب واحدة";
  if (count === 2) return "علامتا تبويب";
  if (count <= 10) return `${count} علامات تبويب`;
  return `${count} علامة تبويب`;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Whether this is a Wayland session.
 *
 * Only used to explain a failed globalShortcut registration, which is why it
 * takes the environment rather than reading it: the message that comes out is
 * a user-visible string, and messages.test.ts asserts both branches.
 *
 * Both variables are checked because neither is universal — XDG_SESSION_TYPE
 * is set by the login manager and missing under some, while WAYLAND_DISPLAY is
 * set by the compositor and missing when an app runs through XWayland (where
 * the shortcut does in fact work, and this correctly says so).
 */
export function isWayland(env: NodeJS.ProcessEnv): boolean {
  if (env["XDG_SESSION_TYPE"] === "wayland") return true;
  const display = env["WAYLAND_DISPLAY"];
  return display !== undefined && display !== "";
}

/** Arabic counts tools with the same singular/dual/plural split
 *  arabicFilesCount and arabicSessionsCount already handle for their nouns —
 *  see the conventions doc on why these are separate tables that look alike. */
function arabicToolsCount(count: number): string {
  if (count === 1) return "أداة واحدة";
  if (count === 2) return "أداتين";
  if (count >= 3 && count <= 10) return `${count} أدوات`;
  return `${count} أداة`;
}

// The first-run welcome wizard (renderer/welcome.ts). A table rather than a
// function per line: there are a hundred of them, and a missing Arabic string
// is a type error here instead of a blank on screen. `*word*` marks the
// gradient word in a heading, `{key}` the hotkey cap, `{n}` a count and
// `{name}` a name — filled in by `welcomeText`.
const WELCOME_TEXT = {
  dialogLabel: { en: "Welcome to Jarvis", ar: "مرحبًا بك في جارفيس" },
  close: { en: "Skip setup", ar: "تخطَّ الإعداد" },
  back: { en: "Back", ar: "رجوع" },
  skip: { en: "Skip", ar: "تخطَّ" },
  getStarted: { en: "Get started", ar: "هيا نبدأ" },
  continue: { en: "Continue", ar: "متابعة" },
  openJarvis: { en: "Open Jarvis", ar: "افتح جارفيس" },
  addProjects: { en: "Add {n} projects", ar: "أضف {n} مشاريع" },
  addOneProject: { en: "Add 1 project", ar: "أضف مشروعًا واحدًا" },
  installTools: { en: "Install {n} tools", ar: "ثبِّت {n} أدوات" },
  installOneTool: { en: "Install 1 tool", ar: "ثبِّت أداة واحدة" },
  stepOf: { en: "Step {n} of {m}", ar: "الخطوة {n} من {m}" },

  welcomeKicker: { en: "Welcome", ar: "أهلًا" },
  welcomeHello: { en: "Hello, I'm *Jarvis*.", ar: "مرحبًا، أنا *جارفيس*." },
  welcomeLead: {
    en: "Your agents, your projects and your voice, in one place. Let's set things up — it takes about two minutes, and you can skip anything.",
    ar: "وكلاؤك ومشاريعك وصوتك في مكان واحد. لنجهّز كل شيء — يستغرق الأمر دقيقتين تقريبًا، ويمكنك تخطي أي خطوة.",
  },

  agentsKicker: { en: "Step 1 · Agents", ar: "الخطوة ١ · الوكلاء" },
  agentsTitle: { en: "First, your *agents*.", ar: "أولًا، *وكلاؤك*." },
  agentsLead: {
    en: "Jarvis runs the coding agents you already use. Here's what I found on this computer.",
    ar: "يشغّل جارفيس وكلاء البرمجة الذين تستخدمهم أصلًا. هذا ما وجدته على هذا الحاسوب.",
  },
  agentLooking: { en: "Looking…", ar: "جارٍ البحث…" },
  agentReady: { en: "Ready", ar: "جاهز" },
  agentNotInstalled: { en: "Not installed", ar: "غير مثبَّت" },
  agentUnregistered: {
    en: "Installed · add in Settings → Agents",
    ar: "مثبَّت · أضفه من الإعدادات ← الوكلاء",
  },
  agentUnavailable: { en: "Not available on this computer", ar: "غير متاح على هذا الحاسوب" },
  agentInstall: { en: "Install", ar: "ثبِّت" },
  agentInstalling: { en: "Installing…", ar: "جارٍ التثبيت…" },
  agentFailed: { en: "Install failed", ar: "فشل التثبيت" },
  retry: { en: "Retry", ar: "أعد المحاولة" },

  voiceKicker: { en: "Step 2 · Voice", ar: "الخطوة ٢ · الصوت" },
  voiceTitle: { en: "Talk to me.", ar: "تحدّث إليّ." },
  voiceLead: {
    en: "Press {key} anywhere to talk, and {stop} to stop. Speech stays on this computer — recognition and voices run locally.",
    ar: "اضغط {key} في أي مكان لتتحدث، و{stop} للإيقاف. يبقى الكلام على هذا الحاسوب — التعرف والأصوات يعملان محليًا.",
  },
  voiceLeadNoKey: {
    en: "Set a voice shortcut in Settings. Speech stays on this computer — recognition and voices run locally.",
    ar: "عيّن اختصار الصوت من الإعدادات. يبقى الكلام على هذا الحاسوب — التعرف والأصوات يعملان محليًا.",
  },
  micIdle: { en: "Click the mic to check it hears you", ar: "اضغط الميكروفون للتأكد أنه يسمعك" },
  micListening: { en: "Listening… say something", ar: "أستمع… قل شيئًا" },
  micWorks: { en: "Your microphone works.", ar: "الميكروفون يعمل." },
  micDenied: {
    en: "The microphone is blocked — allow it in your system settings.",
    ar: "الميكروفون محجوب — اسمح به من إعدادات النظام.",
  },
  speechWaiting: {
    en: "Speech works once it finishes installing",
    ar: "يعمل الكلام بعد اكتمال التثبيت",
  },
  speechReady: {
    en: "Speech is ready — press {key} to talk, {stop} to stop.",
    ar: "الكلام جاهز — اضغط {key} لتتحدث و{stop} للإيقاف.",
  },
  speechReadyNoKey: {
    en: "Speech is ready — set a voice shortcut in Settings.",
    ar: "الكلام جاهز — عيّن اختصار الصوت من الإعدادات.",
  },
  speechManual: {
    en: "Speech needs {name} — install it yourself, see Settings → Tools",
    ar: "يحتاج الكلام إلى {name} — ثبّته بنفسك، انظر الإعدادات ← الأدوات",
  },
  speechFailed: {
    en: "Speech setup failed: {name}",
    ar: "فشل إعداد الكلام: {name}",
  },
  voiceEnName: { en: "English", ar: "الإنجليزية" },
  voiceEnSub: { en: "Alan · British, calm", ar: "آلان · بريطاني، هادئ" },
  voiceArName: { en: "العربية", ar: "العربية" },
  voiceArSub: { en: "Kareem · clear", ar: "كريم · واضح" },
  voicePlay: { en: "Play a sample", ar: "شغّل عيّنة" },
  voicePlayLater: {
    en: "A sample plays once the voice is installed",
    ar: "تُشغَّل العيّنة بعد تثبيت الصوت",
  },

  projectsKicker: { en: "Step 3 · Projects", ar: "الخطوة ٣ · المشاريع" },
  projectsTitle: { en: "Where do you *work*?", ar: "أين *تعمل*؟" },
  projectsLead: {
    en: "Pick the folders Jarvis should know. Each one gets its own agents, terminals and tabs.",
    ar: "اختر المجلدات التي ينبغي أن يعرفها جارفيس. لكل منها وكلاؤه وطرفياته وتبويباته.",
  },
  projectsScanning: { en: "Looking for projects…", ar: "جارٍ البحث عن المشاريع…" },
  projectsFound: { en: "Found in {name}", ar: "وُجدت في {name}" },
  projectsNone: {
    en: "No git projects in the usual folders. Choose one below.",
    ar: "لا مشاريع git في المجلدات المعتادة. اختر مجلدًا أدناه.",
  },
  projectsChosen: { en: "Chosen by you", ar: "اخترتها بنفسك" },
  projectAdded: { en: "Added", ar: "مضاف" },
  projectsDrop: { en: "Drop a folder here, or choose…", ar: "أسقط مجلدًا هنا، أو اختر…" },
  projectsAddFailed: {
    en: "Could not add the projects: {name}",
    ar: "تعذّرت إضافة المشاريع: {name}",
  },
  ageToday: { en: "edited today", ar: "عُدّل اليوم" },
  ageYesterday: { en: "edited yesterday", ar: "عُدّل أمس" },
  ageDays: { en: "{n} days ago", ar: "قبل {n} أيام" },
  ageWeeks: { en: "{n} weeks ago", ar: "قبل {n} أسابيع" },
  ageMonths: { en: "{n} months ago", ar: "قبل {n} أشهر" },

  toolsKicker: { en: "Step 4 · Workspace", ar: "الخطوة ٤ · مساحة العمل" },
  toolsTitle: { en: "Your tools, *inside* Jarvis.", ar: "أدواتك، *داخل* جارفيس." },
  toolsLead: {
    en: "Open these as tabs next to your agents. They install in the background while you carry on.",
    ar: "افتحها كتبويبات بجانب وكلائك. تُثبَّت في الخلفية بينما تواصل.",
  },
  toolEditor: { en: "Editor", ar: "المحرر" },
  toolEditorSub: { en: "VS Code in a tab", ar: "VS Code في تبويب" },
  toolDatabase: { en: "Database", ar: "قواعد البيانات" },
  toolDatabaseSub: { en: "Browse and query", ar: "تصفّح واستعلم" },
  toolDocker: { en: "Docker", ar: "Docker" },
  toolDockerSub: { en: "Containers and logs", ar: "الحاويات والسجلات" },
  toolKubernetes: { en: "Kubernetes", ar: "Kubernetes" },
  toolKubernetesSub: { en: "Clusters and pods", ar: "العناقيد والحاويات" },
  toolInstalled: { en: "Installed", ar: "مثبَّت" },
  toolGet: { en: "Get {name}", ar: "احصل على {name}" },
  toolInstalling: { en: "Installing…", ar: "جارٍ التثبيت…" },
  toolFailed: { en: "Install failed", ar: "فشل التثبيت" },

  peopleKicker: { en: "Step 5 · People", ar: "الخطوة ٥ · الأشخاص" },
  peopleTitle: { en: "Work *together*.", ar: "اعملوا *معًا*." },
  peopleLead: {
    en: "Chat, call and share your agents with people you invite. No account with us — just your GitHub.",
    ar: "تحدّث واتصل وشارك وكلاءك مع من تدعوهم. بلا حساب لدينا — حساب GitHub فقط.",
  },
  peopleSignIn: { en: "Continue with GitHub", ar: "المتابعة عبر GitHub" },
  peopleFine: {
    en: "Only your public profile and one signing key. You can do this later in People.",
    ar: "ملفك العام ومفتاح توقيع واحد فقط. يمكنك فعل ذلك لاحقًا من الأشخاص.",
  },
  peopleEnterCode: { en: "Enter this code on GitHub", ar: "أدخل هذا الرمز في GitHub" },
  peopleOpenGithub: { en: "Open GitHub", ar: "افتح GitHub" },
  peopleCopy: { en: "Copy", ar: "انسخ" },
  peopleCopied: { en: "Copied", ar: "نُسخ" },
  peopleWaiting: { en: "Waiting for you to approve on GitHub…", ar: "بانتظار موافقتك في GitHub…" },
  peopleCancel: { en: "Cancel", ar: "إلغاء" },
  peopleSignedIn: { en: "Signed in as {name}", ar: "سجّلت الدخول باسم {name}" },
  peopleUnconfigured: {
    en: "GitHub sign-in is not set up in this build. You can finish it later in People.",
    ar: "تسجيل الدخول عبر GitHub غير مُعدّ في هذه النسخة. يمكنك إكماله لاحقًا من الأشخاص.",
  },
  peopleFailed: {
    en: "Sign-in did not start. Try again.",
    ar: "لم يبدأ تسجيل الدخول. حاول مجددًا.",
  },

  phoneKicker: { en: "Step 6 · Phone", ar: "الخطوة ٦ · الهاتف" },
  phoneTitle: { en: "Take me *with you*.", ar: "خذني *معك*." },
  phoneLead: {
    en: "Your sessions, calls and approvals on your phone — straight to this computer, nothing in between.",
    ar: "جلساتك ومكالماتك وموافقاتك على هاتفك — مباشرة إلى هذا الحاسوب، بلا وسيط.",
  },
  phoneStep1: { en: "Install Jarvis on your phone", ar: "ثبّت جارفيس على هاتفك" },
  phoneStep2: { en: "Tap *Pair a computer*", ar: "اضغط *اقتران بحاسوب*" },
  phoneStep3: { en: "Scan this code", ar: "امسح هذا الرمز" },
  phoneOff: {
    en: "Phone access is off. Turning it on lets a paired phone reach this computer; you approve every phone here.",
    ar: "الوصول من الهاتف متوقف. تشغيله يتيح لهاتف مقترن الوصول إلى هذا الحاسوب؛ وأنت توافق على كل هاتف هنا.",
  },
  phonePassword: {
    en: "Choose an owner password (12 or more characters)",
    ar: "اختر كلمة مرور المالك (١٢ حرفًا أو أكثر)",
  },
  phonePasswordConfirm: { en: "Type it again", ar: "اكتبها مرة أخرى" },
  phoneEnable: { en: "Turn on phone access", ar: "شغّل الوصول من الهاتف" },
  phoneEnabling: { en: "Turning on…", ar: "جارٍ التشغيل…" },
  phonePreparing: { en: "Preparing your code…", ar: "جارٍ تجهيز الرمز…" },
  phoneNewCode: { en: "Show a new code", ar: "اعرض رمزًا جديدًا" },
  phoneLoopback: {
    en: "Phone access only listens on this computer right now. Pick a network address in Settings → Devices so your phone can reach it.",
    ar: "الوصول من الهاتف يستمع على هذا الحاسوب فقط حاليًا. اختر عنوان شبكة من الإعدادات ← الأجهزة ليصل إليه هاتفك.",
  },
  phoneOpenSettings: { en: "Open Settings", ar: "افتح الإعدادات" },
  phoneProblem: {
    en: "Phone access could not start: {name}",
    ar: "تعذّر تشغيل الوصول من الهاتف: {name}",
  },
  passwordTooShort: {
    en: "The password must be at least 12 characters.",
    ar: "يجب أن تتكون كلمة المرور من ١٢ حرفًا على الأقل.",
  },

  doneKicker: { en: "All set", ar: "اكتمل كل شيء" },
  doneTitle: { en: "Ready when *you are*.", ar: "جاهز *متى شئت*." },
  doneLead: {
    en: "Everything still installing will finish in the background. You'll find all of this again in Settings.",
    ar: "كل ما لا يزال يُثبَّت سيكتمل في الخلفية. ستجد هذا كله في الإعدادات مرة أخرى.",
  },
  chipClaude: { en: "Claude Code", ar: "Claude Code" },
  chipCodex: { en: "Codex", ar: "Codex" },
  chipSpeech: { en: "Speech recognition", ar: "التعرف على الكلام" },
  chipVoiceEn: { en: "English voice", ar: "صوت إنجليزي" },
  chipVoiceAr: { en: "Arabic voice", ar: "صوت عربي" },
  chipProject: { en: "1 project", ar: "مشروع واحد" },
  chipProjects: { en: "{n} projects", ar: "{n} مشاريع" },
  chipProjectsLabel: { en: "Projects", ar: "المشاريع" },
  chipEditor: { en: "Editor", ar: "المحرر" },
  chipDatabase: { en: "Database", ar: "قواعد البيانات" },
  chipDocker: { en: "Docker", ar: "Docker" },
  chipKubernetes: { en: "Kubernetes", ar: "Kubernetes" },
  chipPeople: { en: "People", ar: "الأشخاص" },
  chipPhone: { en: "Phone", ar: "الهاتف" },
  chipLater: { en: "later", ar: "لاحقًا" },
  chipAddInSettings: { en: "add in Settings", ar: "أضفه من الإعدادات" },
  chipFailed: { en: "failed", ar: "فشل" },
  chipCouldNotCheck: { en: "couldn't check", ar: "تعذّر الفحص" },
  chipInstalling: { en: "installing", ar: "قيد التثبيت" },

  installingItem: {
    en: "Installing {name} · {n} of {m}",
    ar: "جارٍ تثبيت {name} · {n} من {m}",
  },
  installsDone: { en: "Everything installed", ar: "اكتمل التثبيت كله" },
  installFailedItem: { en: "Could not install {name}", ar: "تعذّر تثبيت {name}" },

  settingsWelcome: { en: "Show welcome again", ar: "اعرض الترحيب مرة أخرى" },
  settingsWelcomeHint: {
    en: "Walk through the first-run setup again: agents, voice, projects, tools, people and phone.",
    ar: "مرّ على إعداد التشغيل الأول مجددًا: الوكلاء والصوت والمشاريع والأدوات والأشخاص والهاتف.",
  },
} as const;

export type WelcomeKey = keyof typeof WELCOME_TEXT;

/**
 * A name from git (a branch, an environment, a feature id) in an Arabic sentence, between FSI
 * (U+2068) and PDI (U+2069): its LTR run is isolated, so the arrows and punctuation around it
 * keep the sentence's direction instead of being pulled into the name's.
 */
function isolateName(name: string): string {
  return `\u2068${name}\u2069`;
}

function arabicDigits(n: number): string {
  return String(n).replace(/\d/g, (d) => "٠١٢٣٤٥٦٧٨٩"[Number(d)] ?? d);
}

/** One Arabic counted phrase: the noun's singular and dual stand alone, 3-10
 *  take the plural, 11 and up take the singular accusative. */
function arabicCounted(n: number, one: string, two: string, few: string, many: string): string {
  if (n === 1) return one;
  if (n === 2) return two;
  if (n >= 3 && n <= 10) return `${arabicDigits(n)} ${few}`;
  return `${arabicDigits(n)} ${many}`;
}

const ARABIC_COUNTED: Partial<Record<WelcomeKey, (n: number) => string>> = {
  addProjects: (n) => `أضف ${arabicCounted(n, "مشروعًا واحدًا", "مشروعين", "مشاريع", "مشروعًا")}`,
  installTools: (n) => `ثبِّت ${arabicCounted(n, "أداة واحدة", "أداتين", "أدوات", "أداة")}`,
  chipProjects: (n) => arabicCounted(n, "مشروع واحد", "مشروعان", "مشاريع", "مشروعًا"),
  ageDays: (n) => `قبل ${arabicCounted(n, "يوم", "يومين", "أيام", "يومًا")}`,
  ageWeeks: (n) => `قبل ${arabicCounted(n, "أسبوع", "أسبوعين", "أسابيع", "أسبوعًا")}`,
  ageMonths: (n) => `قبل ${arabicCounted(n, "شهر", "شهرين", "أشهر", "شهرًا")}`,
};

/** What each prerequisite is called, and the one line saying why anyone would
 *  want it. Kept beside the other bilingual strings rather than in the
 *  catalogue, so a tool cannot gain an entry without gaining both languages. */
const PREREQUISITE_TEXT: Record<
  PrerequisiteId,
  { en: { name: string; unlocks: string }; ar: { name: string; unlocks: string } }
> = {
  agent: {
    en: { name: "Claude Code", unlocks: "Sessions — the point of the app" },
    ar: { name: "Claude Code", unlocks: "الجلسات — وهي جوهر التطبيق" },
  },
  codex: {
    en: { name: "Codex", unlocks: "Codex sessions, beside Claude Code" },
    ar: { name: "Codex", unlocks: "جلسات Codex بجانب Claude Code" },
  },
  ffmpeg: {
    en: { name: "ffmpeg", unlocks: "Recording your voice" },
    ar: { name: "ffmpeg", unlocks: "تسجيل صوتك" },
  },
  player: {
    en: { name: "An audio player", unlocks: "Hearing replies out loud" },
    ar: { name: "مشغّل صوت", unlocks: "سماع الردود بصوت مسموع" },
  },
  whisper: {
    en: { name: "whisper.cpp", unlocks: "Turning what you said into text" },
    ar: { name: "whisper.cpp", unlocks: "تحويل ما تقوله إلى نص" },
  },
  piper: {
    en: { name: "Piper", unlocks: "The voice that speaks replies" },
    ar: { name: "Piper", unlocks: "الصوت الذي ينطق الردود" },
  },
  "voice-en": {
    en: { name: "English voice", unlocks: "Spoken replies in English" },
    ar: { name: "صوت إنجليزي", unlocks: "ردود منطوقة بالإنجليزية" },
  },
  "voice-ar": {
    en: { name: "Arabic voice", unlocks: "Spoken replies in Arabic" },
    ar: { name: "صوت عربي", unlocks: "ردود منطوقة بالعربية" },
  },
  "code-server": {
    en: { name: "code-server", unlocks: "The Editor tab" },
    ar: { name: "code-server", unlocks: "تبويب المحرر" },
  },
  dbgate: {
    en: { name: "DbGate", unlocks: "The Database tab" },
    ar: { name: "DbGate", unlocks: "تبويب قواعد البيانات" },
  },
  headlamp: {
    en: { name: "Headlamp", unlocks: "The Cluster tab" },
    ar: { name: "Headlamp", unlocks: "تبويب العناقيد" },
  },
  docker: {
    en: { name: "Docker", unlocks: "The Docker tab" },
    ar: { name: "Docker", unlocks: "تبويب Docker" },
  },
  kubectl: {
    en: { name: "kubectl", unlocks: "Not needed by Jarvis; reported if present" },
    ar: { name: "kubectl", unlocks: "لا يحتاجه جارفيس؛ يُعرض إن كان موجودًا" },
  },
  git: {
    en: { name: "git 2.39+", unlocks: "The Tracker route (it needs git patch-id --verbatim)" },
    ar: { name: "git 2.39+", unlocks: "مسار المتتبّع (يحتاج git patch-id --verbatim)" },
  },
};

/** The first message a fix-room session gets, by side: the author fixes and asks for pushes
 *  (Jarvis pushes, after the author approves); the reviewer files findings and re-checks. */
export const FIX_BRIEFS = {
  en: {
    author: (title: string): string =>
      `Read the findings in room "${title}". Claim one at a time, fix it, run the tests, commit locally, then mark it done and request a push. Never push yourself: Jarvis pushes after the author approves.`,
    reviewer: (title: string): string =>
      `File each finding in room "${title}" as a task: title, file:line, and why. When the room says a commit was pushed, re-check the done tasks and confirm each, or reopen it with a reason. Mark a task blocked with a reason ("needs human") if you disagree or need a person.`,
  },
  ar: {
    author: (title: string): string =>
      `اقرأ الملاحظات في الغرفة "${title}". استلم ملاحظة واحدة كل مرة، وأصلحها، وشغّل الاختبارات، واعمل commit محلياً، ثم علّمها منجزة واطلب push. لا تعمل push بنفسك أبداً: Jarvis يدفع بعد موافقة صاحب الـ PR.`,
    reviewer: (title: string): string =>
      `سجّل كل ملاحظة في الغرفة "${title}" كمهمة: العنوان، الملف:السطر، والسبب. عندما تقول الغرفة إن commit قد دُفع، أعد فحص المهام المنجزة وأكّد كل واحدة، أو أعد فتحها مع السبب. علّم المهمة كمحجوبة مع السبب ("تحتاج إنساناً") إذا لم توافق أو احتجت إلى شخص.`,
  },
} as const;
