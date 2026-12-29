// Every string the app itself shows comes from here — ar and en, both
// non-empty, ar != en for every key (see i18n.test.ts). Server-originated
// text (err.text, project names, session titles) is never routed through
// this table: it is displayed verbatim.

import { CHAT_STRINGS } from "./chat-strings";
import type { ClientPlatform } from "./client-platform";
import { ALWAYS_ON_STRINGS } from "./i18n-always-on";
import { MOVE_STRINGS } from "./i18n-move";
import { WHERE_STRINGS } from "./i18n-where";
import { PHONE_BROWSER_STRINGS } from "./i18n-phone-browser";
import { PHONE2_STRINGS } from "./i18n-phone2";
import { TASK_STRINGS } from "./i18n-tasks";
import { deviceWords, onIos } from "./device-words";
import { isOnThisPhone } from "./on-this-phone";
import { PEOPLE_PHONE_STRINGS } from "./i18n-people-phone";
import { SECRETS_STRINGS } from "./i18n-secrets";
import { TRACKER_STRINGS } from "./i18n-tracker";
import { THIS_PHONE_STRINGS } from "./i18n-this-phone";
import { WELCOME_STRINGS } from "./i18n-welcome";

export type Language = "ar" | "en";

export const STRINGS = {
  "app.title": {
    en: "Jarvis",
    ar: "جارفيس",
  },
  "nav.dashboard": {
    en: "Home",
    ar: "الرئيسية",
  },
  "nav.settings": {
    en: "Settings",
    ar: "الإعدادات",
  },
  "nav.sessions": {
    en: "Sessions",
    ar: "الجلسات",
  },
  "nav.voice": { en: "Voice", ar: "الصوت" },
  "nav.changes": { en: "Changes", ar: "التغييرات" },
  "nav.history": { en: "History", ar: "السجل" },
  "nav.capacity": { en: "CAPACITY", ar: "السعة" },
  "nav.talk": { en: "Talk to Jarvis", ar: "تحدّث إلى جارفيس" },
  "plans.close": { en: "Close the plan", ar: "أغلق الخطة" },
  "plans.openPlan": { en: "Open the plan", ar: "افتح الخطة" },
  "plans.stripTitle": { en: "PLAN", ar: "الخطة" },
  "plans.stripProgress": { en: "PLAN · {done} OF {total}", ar: "الخطة · {done} من {total}" },
  "plans.stripNow": { en: "Now: {step}", ar: "الآن: {step}" },
  "plans.stripOpen": { en: "Open the plan", ar: "افتح الخطة" },
  "plans.notesCount": { en: "{count} notes", ar: "{count} ملاحظات" },
  "terminal.find": { en: "Find in output", ar: "ابحث في المخرجات" },
  "terminal.findPlaceholder": { en: "Find in output", ar: "ابحث في المخرجات" },
  "terminal.findNext": { en: "Next match", ar: "التطابق التالي" },
  "terminal.findPrev": { en: "Previous match", ar: "التطابق السابق" },
  "terminal.findClose": { en: "Close find", ar: "أغلق البحث" },
  "terminal.findNone": { en: "No match in the output.", ar: "لا تطابق في المخرجات." },
  "terminal.prevCommand": { en: "Previous command", ar: "الأمر السابق" },
  "terminal.nextCommand": { en: "Next command", ar: "الأمر التالي" },
  "terminal.latest": { en: "Latest", ar: "الأحدث" },
  "terminal.fit": { en: "Fit to phone", ar: "ملاءمة للهاتف" },
  "terminal.fitOn": {
    en: "Desktop view is narrow while Fit is on",
    ar: "عرض سطح المكتب ضيق ما دامت الملاءمة مفعّلة",
  },
  "terminal.scrolledBack": { en: "Scrolled back", ar: "تم التمرير للخلف" },
  "terminal.pane": { en: "Pane {n}", ar: "لوحة {n}" },
  "terminal.typePlaceholder": { en: "Type a command or reply", ar: "اكتب أمرًا أو ردًّا" },
  "terminal.arrowPad": { en: "Arrow pad", ar: "لوحة الأسهم" },
  "terminal.arrowPadHint": {
    en: "drag to move the cursor",
    ar: "اسحب لتحريك المؤشر",
  },
  "laptopSettings.title": { en: "On the laptop", ar: "على الحاسوب" },
  "laptopSettings.agents": { en: "AGENTS", ar: "الوكلاء" },
  "laptopSettings.projects": { en: "PROJECTS", ar: "المشاريع" },
  "laptopSettings.worktrees": { en: "WORKTREE PER SESSION", ar: "worktree لكل جلسة" },
  "laptopSettings.worktreesOff": { en: "Off", ar: "معطّل" },
  "laptopSettings.worktreesParallel": {
    en: "When sessions run in parallel",
    ar: "عند تشغيل جلسات متوازية",
  },
  "laptopSettings.worktreesAlways": { en: "Always", ar: "دائمًا" },
  "laptopSettings.none": { en: "None configured.", ar: "لا شيء مُعدّ." },
  "laptopSettings.unavailable": {
    en: "Couldn't read the laptop's settings.",
    ar: "تعذّرت قراءة إعدادات الحاسوب.",
  },
  "laptopSettings.edit": {
    en: "Tap a mode to change it. Agents and projects are changed on the laptop.",
    ar: "اضغط على وضع لتغييره. الوكلاء والمشاريع تُغيَّر من الحاسوب.",
  },
  "laptopSettings.saving": { en: "Saving…", ar: "جارٍ الحفظ…" },
  "laptopSettings.saved": { en: "Saved on the laptop.", ar: "تم الحفظ على الحاسوب." },
  "laptopSettings.saveFailed": {
    en: "Couldn't save to the laptop.",
    ar: "تعذّر الحفظ على الحاسوب.",
  },
  "rename.action": { en: "Rename", ar: "إعادة تسمية" },
  "rename.save": { en: "Save", ar: "حفظ" },
  "rename.empty": { en: "The name can't be blank.", ar: "لا يمكن أن يكون الاسم فارغًا." },
  "rename.tooLong": {
    en: "The title is too long (80 characters at most).",
    ar: "العنوان طويل جدًا (80 حرفًا كحد أقصى).",
  },
  "rename.control": {
    en: "The name can't contain control characters.",
    ar: "لا يمكن أن يحتوي الاسم على رموز تحكم.",
  },
  "workspace.rename": { en: "Rename tab", ar: "إعادة تسمية التبويب" },
  "workspace.renameLabel": { en: "Tab title", ar: "عنوان التبويب" },
  "workspace.renameTab": { en: "Rename {title}", ar: "إعادة تسمية {title}" },
  "workspace.closeConfirmTitle": {
    en: "Close this tab on the laptop?",
    ar: "إغلاق هذا التبويب على الحاسوب؟",
  },
  "workspace.closeConfirmMessage": {
    en: '"{title}" will close on the laptop. Anything running in it stops.',
    ar: 'سيُغلق "{title}" على الحاسوب. سيتوقف كل ما يعمل فيه.',
  },
  "workspace.closeConfirm": { en: "Close tab", ar: "إغلاق التبويب" },
  "resume.action": { en: "Resume", ar: "استئناف" },
  "resume.busy": { en: "Resuming…", ar: "جارٍ الاستئناف…" },
  "files.rename": { en: "Rename", ar: "إعادة تسمية" },
  "files.trash": { en: "Move to Trash", ar: "نقل إلى سلة المهملات" },
  "files.trashTitle": { en: "Move to the laptop's Trash?", ar: "نقل إلى سلة مهملات الحاسوب؟" },
  "files.trashMessage": {
    en: '"{name}" goes to the Trash on the laptop.',
    ar: 'سيُنقل "{name}" إلى سلة المهملات على الحاسوب.',
  },
  "files.errInvalidName": { en: "That isn't a valid name.", ar: "هذا الاسم غير صالح." },
  "files.errExists": {
    en: "Something with that name already exists.",
    ar: "يوجد عنصر بهذا الاسم بالفعل.",
  },
  "files.errOutside": {
    en: "That is outside the project, so it was refused.",
    ar: "هذا خارج المشروع، لذلك تم رفضه.",
  },
  "files.errFailed": { en: "The laptop couldn't do that.", ar: "تعذّر على الحاسوب تنفيذ ذلك." },
  "files.title": { en: "Files", ar: "الملفات" },
  "files.root": { en: "project", ar: "المشروع" },
  "files.loading": { en: "Loading…", ar: "جارٍ التحميل…" },
  "files.empty": { en: "This folder is empty.", ar: "هذا المجلد فارغ." },
  "files.unavailable": {
    en: "Couldn't list this folder.",
    ar: "تعذّر عرض هذا المجلد.",
  },
  "files.insertPath": { en: "Type its path into the terminal", ar: "اكتب مساره في الطرفية" },
  "prompt.waiting": { en: "WAITING FOR YOU", ar: "بانتظارك" },
  "home.needsYou": { en: "NEEDS YOU", ar: "يحتاجك" },
  "home.open": { en: "Open", ar: "افتح" },
  "home.working": { en: "{count} agents working", ar: "{count} وكلاء يعملون" },
  "home.workingOne": { en: "1 agent working", ar: "وكيل واحد يعمل" },
  "home.agentsOpen": { en: "{count} agents open", ar: "{count} وكلاء مفتوحون" },
  "home.agentOpen": { en: "1 agent open", ar: "وكيل واحد مفتوح" },
  "home.idle": { en: "No agents working", ar: "لا يعمل أي وكيل" },
  "home.waitingCount": {
    en: "{count} waiting for your answer",
    ar: "{count} بانتظار إجابتك",
  },
  "home.allClear": { en: "Nothing needs you right now", ar: "لا شيء يحتاجك الآن" },
  "home.capacity": { en: "CAPACITY", ar: "السعة" },
  "home.lastDay": { en: "last 24h", ar: "آخر 24 ساعة" },
  "home.window5h": { en: "5h", ar: "5 س" },
  "home.windowMonth": { en: "month", ar: "الشهر" },
  "home.windowOther": { en: "window", ar: "النافذة" },
  "home.left": { en: "{percent}% left", ar: "متبقٍ {percent}%" },
  "home.resetsIn": { en: "resets in {time}", ar: "يُعاد بعد {time}" },
  "home.resetPassed": { en: "reset due", ar: "حان موعد الإعادة" },
  "home.sessionsPerDay": { en: "SESSIONS", ar: "الجلسات" },
  "home.sessionsDays": { en: "last {days} days", ar: "آخر {days} يومًا" },
  "home.sessionsTotal": { en: "{count} started", ar: "بدأت {count}" },
  "home.active": { en: "ACTIVE", ar: "النشطة" },
  "home.running": { en: "running {time}", ar: "يعمل منذ {time}" },
  "home.waiting": { en: "waiting", ar: "بانتظارك" },
  "home.newTerminal": { en: "New terminal", ar: "طرفية جديدة" },
  "home.newSession": { en: "New session", ar: "جلسة جديدة" },
  "home.connectedTo": { en: "{name} connected", ar: "{name} متصل" },
  "home.laptop": { en: "Laptop", ar: "الحاسوب" },
  "home.sessions14": { en: "Sessions · 14 days", ar: "الجلسات · 14 يومًا" },
  "home.activeSessions": { en: "ACTIVE SESSIONS", ar: "الجلسات النشطة" },
  "home.capacityWindow": { en: "{name} · {window}", ar: "{name} — {window}" },
  "home.resetsOn": { en: "resets {date}", ar: "يُعاد في {date}" },
  "nav.workspace": { en: "Workspace", ar: "مساحة العمل" },
  "nav.people": { en: "People", ar: "الأشخاص" },
  // The wide shell's top bar (desktop renderer's "N running" pill).
  "shell.running": { en: "{count} running", ar: "{count} قيد التشغيل" },
  "conn.connected": { en: "Connected", ar: "متصل" },
  "sessions.now": { en: "NOW", ar: "الآن" },
  "sessions.search": { en: "Search sessions", ar: "ابحث في الجلسات" },
  "sessions.searchPlaceholder": {
    en: "Search by task, project or agent",
    ar: "ابحث بالمهمة أو المشروع أو الوكيل",
  },
  "sessions.searchHint": { en: "Search  ( / )", ar: "بحث  ( / )" },
  "sessions.clearSearch": { en: "Clear search", ar: "امسح البحث" },
  "sessions.noMatch": { en: "No sessions match.", ar: "لا جلسات مطابقة." },
  "sessions.filterAll": { en: "All", ar: "الكل" },
  "sessions.filterWaiting": { en: "Waiting", ar: "بالانتظار" },
  "sessions.filterRunning": { en: "Running", ar: "قيد التشغيل" },
  "sessions.filterDone": { en: "Done", ar: "منتهية" },
  "sessions.today": { en: "TODAY", ar: "اليوم" },
  "sessions.yesterday": { en: "YESTERDAY", ar: "أمس" },
  "sessions.new": { en: "New", ar: "جديدة" },
  "sessions.newTitle": { en: "New session", ar: "جلسة جديدة" },
  "sessions.newHint": {
    en: "Open a terminal in a project",
    ar: "افتح طرفية في أحد المشاريع",
  },
  "sessions.newAskJarvis": { en: "Ask Jarvis", ar: "اسأل جارفيس" },
  "sessions.newNoProjects": { en: "No projects found.", ar: "لا توجد مشاريع." },
  "sessions.project": { en: "Project", ar: "المشروع" },
  "sessions.allProjects": { en: "All projects", ar: "كل المشاريع" },
  "sessions.asks": { en: "Asks: {question}", ar: "يسأل: {question}" },
  "sessions.imported": { en: "imported", ar: "مستورَدة" },
  "sessions.loadMore": { en: "Load older sessions", ar: "حمّل جلسات أقدم" },
  "voice.readAloud": { en: "Read aloud", ar: "قراءة بصوت عالٍ" },
  "common.back": { en: "Back", ar: "رجوع" },
  "pair.title": {
    en: "Pair with your computer",
    ar: "الاقتران بجهاز الكمبيوتر",
  },
  "dashboard.title": {
    en: "Dashboard",
    ar: "لوحة التحكم",
  },
  "settings.title": {
    en: "Settings",
    ar: "الإعدادات",
  },
  "settings.section.general": {
    en: "General",
    ar: "عام",
  },
  "settings.section.addPasskey": {
    en: "Add a passkey",
    ar: "إضافة مفتاح مرور",
  },
  "settings.section.remoteAccess": {
    en: "Remote access",
    ar: "الوصول عن بُعد",
  },
  "settings.thisDevice": { en: "This device", ar: "هذا الجهاز" },
  "settings.thisDevice.web": { en: "This browser", ar: "هذا المتصفح" },
  "settings.theLaptop": { en: "The laptop", ar: "الحاسوب" },
  "settings.scopeTabs": { en: "Settings scope", ar: "نطاق الإعدادات" },
  "settings.pairedDevices": { en: "Paired devices", ar: "الأجهزة المقترنة" },
  "settings.devicesNote": {
    en: "Pairing a new device and changing the owner password stay on the laptop.",
    ar: "اقتران جهاز جديد وتغيير كلمة مرور المالك يبقيان على الحاسوب.",
  },
  "settings.current": { en: "current", ar: "الحالي" },
  "settings.saveToLaptop": { en: "Save to the laptop", ar: "حفظ على الحاسوب" },
  "settings.discard": { en: "Discard", ar: "تجاهل" },
  "settings.worktreeHint": {
    en: "Give parallel agents their own checkout",
    ar: "امنح الوكلاء المتوازيين نسخة عمل خاصة بكل منهم",
  },
  "laptopSettings.worktreesLabel": { en: "Worktree per session", ar: "worktree لكل جلسة" },
  "settings.language": {
    en: "Language",
    ar: "اللغة",
  },
  "settings.language.ar": {
    en: "Arabic",
    ar: "العربية",
  },
  "settings.language.en": {
    en: "English",
    ar: "الإنجليزية",
  },
  "settings.restartToApply": {
    en: "Restart {app} to apply {language}.",
    ar: "أعد تشغيل {app} لتطبيق {language}.",
  },
  "settings.pairedLaptop": {
    en: "Paired computer",
    ar: "الكمبيوتر المقترن",
  },
  "settings.address": {
    en: "Address: {value}",
    ar: "العنوان: {value}",
  },
  "settings.fingerprintTail": {
    en: "Certificate ends in …{tail}",
    ar: "الشهادة تنتهي بـ …{tail}",
  },
  "settings.deviceId": {
    en: "Device ID: {value}",
    ar: "معرّف الجهاز: {value}",
  },
  "settings.pairedAt": {
    en: "Paired on {date}",
    ar: "تم الاقتران في {date}",
  },
  "settings.unpair": {
    en: "Unpair this device",
    ar: "إلغاء اقتران هذا الجهاز",
  },
  "settings.unpairConfirm": {
    en: "Remove this pairing from this device? You'll need to scan a new QR code to pair again. To fully revoke access, also remove this device in the computer's Settings.",
    ar: "هل تريد إزالة هذا الاقتران من هذا الجهاز؟ ستحتاج إلى مسح رمز QR جديد للاقتران مرة أخرى. لإلغاء الوصول بالكامل، احذف هذا الجهاز أيضًا من إعدادات الكمبيوتر.",
  },
  "settings.connection": {
    en: "Connection",
    ar: "الاتصال",
  },
  "settings.lastFrame": {
    en: "Last data {seconds}s ago",
    ar: "آخر بيانات منذ {seconds} ثانية",
  },
  "settings.reconnect": {
    en: "Reconnect",
    ar: "إعادة الاتصال",
  },
  "settings.connected": {
    en: "Connected",
    ar: "متصل",
  },
  "settings.appVersion": {
    en: "App version {version}",
    ar: "إصدار التطبيق {version}",
  },
  "updates.title": { en: "Updates", ar: "التحديثات" },
  "updates.installed": { en: "Installed: {version}", ar: "المثبّت: {version}" },
  "updates.newest": { en: "Newest: {version}", ar: "الأحدث: {version}" },
  "updates.lastChecked": { en: "Last checked {time}", ar: "آخر تحقق {time}" },
  "updates.betas": { en: "Get beta versions", ar: "استلام الإصدارات التجريبية" },
  "updates.betasHint": {
    en: "New features before everyone else, with rough edges. Off, only finished versions are offered.",
    ar: "تصلك الميزات الجديدة قبل غيرك، وقد تكون بها أخطاء. عند إيقافه لا تُعرض عليك إلا الإصدارات النهائية.",
  },
  "updates.checkNow": { en: "Check now", ar: "تحقّق الآن" },
  "updates.checking": { en: "Checking…", ar: "جارٍ التحقق…" },
  "updates.current": {
    en: "You're on the latest version ({version}).",
    ar: "هذا أحدث إصدار ({version}).",
  },
  "updates.update": { en: "Update", ar: "حدّث" },
  "updates.downloading": { en: "Downloading {percent}%", ar: "جارٍ التنزيل {percent}%" },
  "updates.verifying": {
    en: "Verifying {percent}%",
    ar: "جارٍ التحقق من الملف {percent}%",
  },
  "updates.installElsewhere": {
    en: "This phone can't install updates from here. Install the new build the same way you installed this one.",
    ar: "لا يمكن لهذا الهاتف تثبيت التحديثات من هنا. ثبّت الإصدار الجديد بالطريقة نفسها التي ثبّتّ بها هذا الإصدار.",
  },
  "updates.ready": {
    en: "Jarvis {version} is downloaded and verified. Tap Install on Android's screen.",
    ar: "نُزِّل الإصدار {version} وتم التحقق منه. اضغط «تثبيت» في شاشة أندرويد.",
  },
  "updates.showNotes": { en: "Show release notes", ar: "اعرض ملاحظات الإصدار" },
  "updates.hideNotes": { en: "Hide release notes", ar: "أخفِ ملاحظات الإصدار" },
  "updates.error.offline": {
    en: "Couldn't check for updates. Check your connection and try again.",
    ar: "تعذّر التحقق من التحديثات. تحقّق من اتصالك وحاول مرة أخرى.",
  },
  "updates.error.download": {
    en: "The download failed. Tap Update to try again.",
    ar: "فشل التنزيل. اضغط «حدّث» للمحاولة مرة أخرى.",
  },
  "updates.error.checksum": {
    en: "The download didn't match its checksum, so it was deleted. Tap Update to try again.",
    ar: "لم يطابق الملف المنزَّل بصمته، فحُذف. اضغط «حدّث» للمحاولة مرة أخرى.",
  },
  "updates.error.unverifiable": {
    en: "This release has no checksum for the phone app, so it can't be installed safely.",
    ar: "لا يحتوي هذا الإصدار على بصمة لتطبيق الهاتف، لذا لا يمكن تثبيته بأمان.",
  },
  "updates.error.install": {
    en: "Allow installs from Jarvis, then tap Update again.",
    ar: "اسمح بالتثبيت من جارفيس، ثم اضغط «حدّث» مرة أخرى.",
  },
  "updates.bannerAvailable": {
    en: "Update available: Jarvis {version}",
    ar: "يتوفر تحديث: جارفيس {version}",
  },
  "updates.bannerReady": {
    en: "Jarvis {version} is ready to install",
    ar: "جارفيس {version} جاهز للتثبيت",
  },
  "updates.bannerOpen": { en: "Open Updates in Settings", ar: "افتح التحديثات في الإعدادات" },
  "settings.notPaired": {
    en: "Not paired.",
    ar: "غير مقترن.",
  },
  "settings.reconnectFailed": {
    en: "Couldn't reconnect. Try again.",
    ar: "تعذّرت إعادة الاتصال. حاول مرة أخرى.",
  },
  // M10 Task 6: the Notifications switch and its status line
  // (task-6-brief.md, i18n keys). Server-originated text (a registration
  // failure's own explanation) is never routed through this table — see
  // this file's header comment.
  "settings.notifications": {
    en: "Notifications",
    ar: "الإشعارات",
  },
  "settings.notificationsHint": {
    en: "Tell this device when an agent finishes or is waiting for you. Nothing from the terminal is ever sent.",
    ar: "أخبر هذا الجهاز عندما ينتهي وكيل أو ينتظرك. لا يُرسل أي شيء من الطرفية أبدًا.",
  },
  "settings.notifications.requesting": {
    en: "Requesting permission…",
    ar: "جارٍ طلب الإذن…",
  },
  "settings.notifications.on": {
    en: "On",
    ar: "مفعّلة",
  },
  "settings.notifications.laptopOff": {
    en: "On, but turned off on the laptop — Settings → Remote access → push notifications",
    ar: "مفعّلة، لكنها معطّلة على الكمبيوتر — الإعدادات ← الوصول عن بُعد ← الإشعارات",
  },
  "settings.notifications.denied": {
    en: "Permission denied",
    ar: "تم رفض الإذن",
  },
  "settings.notifications.blocked": {
    en: "Blocked in system settings",
    ar: "محظورة في إعدادات النظام",
  },
  "settings.notifications.unavailable": {
    en: "Not available on this device or build",
    ar: "غير متاحة على هذا الجهاز أو هذا الإصدار",
  },
  "settings.notifications.pending": {
    en: "Will register when connected",
    ar: "ستُسجَّل عند الاتصال",
  },
  "settings.notifications.error": {
    en: "Couldn't register for notifications",
    ar: "تعذّر التسجيل للإشعارات",
  },
  "settings.notifications.openSettings": {
    en: "Open Settings",
    ar: "فتح الإعدادات",
  },
  "notifications.channelName": {
    en: "Jarvis",
    ar: "جارفيس",
  },
  // An iPhone or iPad app signed with a free Apple Account opens for 7 days (provisioning-expiry.ts).
  "expiry.today": {
    en: "Jarvis stops opening here today",
    ar: "سيتوقف جارفيس عن العمل هنا اليوم",
  },
  "expiry.tomorrow": {
    en: "Jarvis stops opening here tomorrow",
    ar: "سيتوقف جارفيس عن العمل هنا غدًا",
  },
  "expiry.how": {
    en: "Plug this device in to your Mac and renew it in Jarvis, under Settings, Phones and tablets. Nothing here is lost.",
    ar: "وصّل هذا الجهاز بجهاز Mac وجدّده من جارفيس: الإعدادات، الهواتف والأجهزة اللوحية. لن تفقد شيئًا.",
  },
  "expiry.hide": { en: "Hide", ar: "إخفاء" },
  "common.retry": {
    en: "Retry",
    ar: "إعادة المحاولة",
  },
  "common.cancel": {
    en: "Cancel",
    ar: "إلغاء",
  },
  "common.ok": {
    en: "OK",
    ar: "موافق",
  },
  "plans.header": { en: "Plan · {count}", ar: "الخطة · {count}" },
  "plans.doneOf": { en: "{done} of {total} done", ar: "{done} من {total} منجزة" },
  "plans.sentTogether": {
    en: "sent together as one message",
    ar: "تُرسل معًا في رسالة واحدة",
  },
  "plans.title": { en: "Plan", ar: "الخطة" },
  "plans.session": { en: "Session", ar: "الجلسة" },
  "plans.planMode": { en: "Plan mode", ar: "وضع الخطة" },
  "plans.repo": { en: "Repository", ar: "المستودع" },
  "plans.noPlans": { en: "No plans found.", ar: "لم يتم العثور على خطط." },
  "plans.loadFailed": { en: "Couldn't load plans.", ar: "تعذّر تحميل الخطط." },
  "plans.error.busy": {
    en: "Agent busy — try again when idle",
    ar: "الوكيل مشغول — حاول مجددًا عندما يصبح جاهزًا",
  },
  "plans.error.approval": {
    en: "The agent is waiting for an approval — answer it in the terminal first",
    ar: "الوكيل ينتظر موافقة — أجب عنها في الطرفية أولًا",
  },
  "plans.error.noAgent": {
    en: "No agent is running in this pane",
    ar: "لا يوجد وكيل يعمل في هذه اللوحة",
  },
  "plans.error.sendFailed": { en: "Couldn't send comments.", ar: "تعذّر إرسال التعليقات." },
  "plans.error.saveFailed": { en: "Couldn't save changes.", ar: "تعذّر حفظ التغييرات." },
  "plans.error.conflict": { en: "Changed on disk", ar: "تغيّرت الخطة على القرص" },
  "plans.error.tooLarge": { en: "This plan is too large.", ar: "هذه الخطة كبيرة جدًا." },
  "plans.error.forbidden": { en: "This action isn't allowed.", ar: "هذا الإجراء غير مسموح." },
  "plans.error.noPane": {
    en: "The terminal pane is no longer available.",
    ar: "لم تعد لوحة الطرفية متاحة.",
  },
  "plans.error.noComments": {
    en: "There are no comments to send.",
    ar: "لا توجد تعليقات لإرسالها.",
  },
  "plans.comments": { en: "Comments", ar: "التعليقات" },
  "plans.comment": { en: "Comment", ar: "تعليق" },
  "plans.editBlock": { en: "Edit block", ar: "تعديل المقطع" },
  "plans.quotedText": { en: "Quoted text", ar: "النص المقتبس" },
  "plans.commentPlaceholder": { en: "Add a comment…", ar: "أضف تعليقًا…" },
  "plans.queue": { en: "Queue", ar: "إضافة إلى الانتظار" },
  "plans.sendNow": { en: "Send now", ar: "إرسال الآن" },
  "plans.save": { en: "Save", ar: "حفظ" },
  "plans.changedOnDiskKept": {
    en: "The plan changed on disk — your text is kept. Save again to apply it.",
    ar: "تغيّرت الخطة على القرص — نصّك محفوظ. احفظ مرة أخرى لتطبيقه.",
  },
  "plans.blockGoneKept": {
    en: "This section is gone — your text is kept below, but can't be saved.",
    ar: "لم يعد هذا القسم موجودًا — نصّك محفوظ أدناه، لكن لا يمكن حفظه.",
  },
  "plans.queuedCount": { en: "{count} comments queued", ar: "{count} تعليقات في الانتظار" },
  "plans.sendToClaude": { en: "Send to Claude", ar: "إرسال إلى Claude" },
  "plans.sendCountToClaude": {
    en: "Send {count} to Claude",
    ar: "إرسال {count} إلى Claude",
  },
  "plans.queued": { en: "Queued", ar: "في الانتظار" },
  "plans.sent": { en: "Sent", ar: "مُرسلة" },
  "plans.pastesInto": {
    en: "Pastes into {title} as one message.",
    ar: "يُلصق في {title} كرسالة واحدة.",
  },
  // Fix round 1 (Important 3): a shared fallback for any screen's
  // `failed`/`stale` state that has no server text to show verbatim
  // (a timeout or offline refusal carries none) — used by Changes,
  // History and the transcript route instead of leaving the screen blank
  // or showing a misleading empty-state copy.
  "common.loadFailed": {
    en: "Couldn't load. Try again.",
    ar: "تعذّر التحميل. حاول مرة أخرى.",
  },
  "common.stale": {
    en: "This may be out of date.",
    ar: "قد تكون هذه البيانات قديمة.",
  },
  "pair.scan": {
    en: "Scan the QR code shown by the desktop app",
    ar: "امسح رمز QR الظاهر في تطبيق سطح المكتب",
  },
  "pair.pasteLink": {
    en: "Or paste the pairing link",
    ar: "أو الصق رابط الاقتران",
  },
  "pair.linkInvalid": {
    en: "This isn't a Jarvis pairing code. On the computer, open Settings, Remote access, press New code, and scan the code shown there.",
    ar: "هذا ليس رمز اقتران من Jarvis. على الكمبيوتر، افتح الإعدادات ثم الوصول عن بُعد، واضغط على رمز جديد وامسح الرمز الظاهر هناك.",
  },
  "pair.deviceName": {
    en: "Device name",
    ar: "اسم الجهاز",
  },
  "pair.hostNeeded": {
    en: "Enter your computer's address on the network",
    ar: "أدخل عنوان جهاز الكمبيوتر على الشبكة",
  },
  "pair.hostInvalid": {
    en: "That's not a valid network address.",
    ar: "هذا ليس عنوان شبكة صالحًا.",
  },
  "pair.waitingApproval": {
    en: "Waiting for approval on your computer…",
    ar: "بانتظار الموافقة على جهاز الكمبيوتر…",
  },
  "pair.denied": {
    en: "Pairing was refused on the computer. To try again, make a new code there and press Allow when it asks.",
    ar: "تم رفض الاقتران على الكمبيوتر. للمحاولة مرة أخرى، أنشئ رمزًا جديدًا هناك واضغط على السماح عندما يسألك.",
  },
  "pair.expired": {
    en: "This code has expired or was already used. A code works once, for 2 minutes. On the computer, press New code and scan it.",
    ar: "انتهت صلاحية هذا الرمز أو استُخدم من قبل. يعمل الرمز مرة واحدة ولمدة دقيقتين. على الكمبيوتر، اضغط على رمز جديد ثم امسحه.",
  },
  "pair.fingerprintMismatch": {
    en: "The computer's certificate didn't match the code — make a new code and try again. If this keeps happening, someone may be intercepting the connection.",
    ar: "شهادة الكمبيوتر لا تطابق الرمز — أنشئ رمزًا جديدًا وحاول مرة أخرى. إذا تكرر ذلك، فقد يكون هناك من يتنصت على الاتصال.",
  },
  "pair.unreachable": {
    en: "Couldn't reach the computer. Check that Jarvis is open there, and that both devices are on the same network.",
    ar: "تعذّر الوصول إلى الكمبيوتر. تأكد من أن Jarvis مفتوح عليه وأن الجهازين على نفس الشبكة.",
  },
  "pair.unreachable.tailscale": {
    en: "Couldn't reach {host}, the computer's Tailscale address.\n1. Open the Tailscale app on this device and turn it on.\n2. Sign in with the same account as the computer.\n3. On the computer, press New code and scan it.",
    ar: "تعذّر الوصول إلى {host}، وهو عنوان الكمبيوتر على Tailscale.\n1. افتح تطبيق Tailscale على هذا الجهاز وشغّله.\n2. سجّل الدخول بنفس حساب الكمبيوتر.\n3. على الكمبيوتر، اضغط على رمز جديد وامسحه.",
  },
  "pair.unreachable.local": {
    en: "Couldn't reach {host}, the computer's Wi-Fi address.\n1. Connect this device to the same Wi-Fi as the computer.\n2. Check that the computer is awake, and that its firewall allows Jarvis.\n3. On the computer, press New code and scan it.",
    ar: "تعذّر الوصول إلى {host}، وهو عنوان الكمبيوتر على شبكة Wi-Fi.\n1. صِل هذا الجهاز بنفس شبكة Wi-Fi الخاصة بالكمبيوتر.\n2. تأكد من أن الكمبيوتر يعمل وأن جدار الحماية يسمح لـ Jarvis.\n3. على الكمبيوتر، اضغط على رمز جديد وامسحه.",
  },
  "pair.unreachable.localIos": {
    en: "Couldn't reach {host}, the computer's Wi-Fi address.\n1. Connect this device to the same Wi-Fi as the computer.\n2. In this device's Settings, open Privacy & Security, Local Network, and turn Jarvis on.\n3. Check that the computer is awake, and that its firewall allows Jarvis.\n4. On the computer, press New code and scan it.",
    ar: "تعذّر الوصول إلى {host}، وهو عنوان الكمبيوتر على شبكة Wi-Fi.\n1. صِل هذا الجهاز بنفس شبكة Wi-Fi الخاصة بالكمبيوتر.\n2. في إعدادات هذا الجهاز، افتح الخصوصية والأمن ثم الشبكة المحلية وشغّل Jarvis.\n3. تأكد من أن الكمبيوتر يعمل وأن جدار الحماية يسمح لـ Jarvis.\n4. على الكمبيوتر، اضغط على رمز جديد وامسحه.",
  },
  "pair.unreachable.thisDevice": {
    en: "This code only works on the computer itself.\n1. On the computer, open Settings, Remote access.\n2. Under Reachable on, choose Tailscale or Local Wi-Fi.\n3. Press New code and scan it.",
    ar: "يعمل هذا الرمز على الكمبيوتر نفسه فقط.\n1. على الكمبيوتر، افتح الإعدادات ثم الوصول عن بُعد.\n2. تحت متاح على، اختر Tailscale أو شبكة Wi-Fi المحلية.\n3. اضغط على رمز جديد وامسحه.",
  },
  "pair.success": {
    en: "Paired successfully",
    ar: "تم الاقتران بنجاح",
  },
  "pair.cameraPermission": {
    en: "Camera access is needed to scan the QR code.",
    ar: "الوصول إلى الكاميرا مطلوب لمسح رمز QR.",
  },
  // Only the browser build refuses a held machine: a phone holds many.
  "pair.alreadyPaired": {
    en: "This browser is already paired. Unpair in Settings first.",
    ar: "هذا المتصفح مقترن بالفعل. ألغِ الاقتران من الإعدادات أولًا.",
  },
  "pair.confirm": {
    en: "Pair with {host}:{port}? Certificate ends in …{tail}.",
    ar: "الاقتران بـ {host}:{port}؟ الشهادة تنتهي بـ …{tail}.",
  },
  "pair.confirmName": {
    en: "Computer name: {name}",
    ar: "اسم الكمبيوتر: {name}",
  },
  "pair.trustSystem": {
    en: "Trusts the certificate through the phone's own trust store (Tailscale)",
    ar: "يثق بالشهادة عبر مخزن الثقة الخاص بالهاتف (Tailscale)",
  },
  "pair.trustPinned": {
    en: "Pins the laptop's certificate fingerprint",
    ar: "يثبّت بصمة شهادة الكمبيوتر المحمول",
  },
  "pair.timeout": {
    en: "The computer was reached, but nobody pressed Allow there in time. On the computer, press New code, scan it, then press Allow.",
    ar: "تم الوصول إلى الكمبيوتر، لكن لم يضغط أحد على السماح في الوقت المحدد. على الكمبيوتر، اضغط على رمز جديد وامسحه ثم اضغط على السماح.",
  },
  "pair.protocol": {
    en: "The laptop answered in a way this app doesn't understand — update Jarvis on both.",
    ar: "أجاب الكمبيوتر بطريقة لا يفهمها هذا التطبيق — حدّث Jarvis على الجهازين.",
  },
  "pair.saveFailed": {
    en: "Couldn't save the pairing on this phone. Try again.",
    ar: "تعذّر حفظ الاقتران على هذا الهاتف. حاول مرة أخرى.",
  },
  "pair.checkFailed": {
    en: "Couldn't check whether this phone is already paired. Try again.",
    ar: "تعذّر التحقق مما إذا كان هذا الهاتف مقترنًا بالفعل. حاول مرة أخرى.",
  },
  "pair.confirmButton": {
    en: "Pair",
    ar: "اقتران",
  },
  "pair.webNeedsCertificate": {
    en: "Browser access needs Tailscale with a real certificate.",
    ar: "الوصول من المتصفح يحتاج إلى Tailscale بشهادة حقيقية.",
  },
  "pair.clearFailed": {
    en: "Couldn't remove the old pairing from this phone.",
    ar: "تعذّرت إزالة الاقتران القديم من هذا الهاتف.",
  },
  "conn.connecting": {
    en: "Connecting…",
    ar: "جارٍ الاتصال…",
  },
  "conn.reconnecting": {
    en: "Reconnecting…",
    ar: "جارٍ إعادة الاتصال…",
  },
  "conn.stale": {
    en: "Connection may be stale — no data recently.",
    ar: "قد يكون الاتصال غير محدث — لا توجد بيانات جديدة مؤخرًا.",
  },
  "conn.offline": {
    en: "Offline. Tap to retry.",
    ar: "غير متصل. اضغط لإعادة المحاولة.",
  },
  "conn.unpaired": {
    en: "This phone was unpaired.",
    ar: "تم إلغاء اقتران هذا الهاتف.",
  },
  "conn.refused": {
    en: "The computer did not accept this phone. Pair again. Unsent changes are kept.",
    ar: "لم يقبل الحاسوب هذا الهاتف. أعد الاقتران. التغييرات غير المرسلة محفوظة.",
  },
  "conn.incompatible": {
    en: "Update the Jarvis app. If it's already up to date, update Jarvis on your computer.",
    ar: "حدّث تطبيق Jarvis. إذا كان محدّثًا بالفعل، فحدّث Jarvis على جهاز الكمبيوتر.",
  },
  "conn.locked": {
    en: "Locked. Unlock to continue.",
    ar: "مقفل. افتح القفل للمتابعة.",
  },
  "conn.pinMismatch": {
    en: "The computer's certificate doesn't match the one this phone paired with. If you didn't change the computer, someone may be intercepting the connection. Tap \"Pair again\" if this continues.",
    ar: 'شهادة الكمبيوتر لا تطابق الشهادة التي اقترن بها هذا الهاتف. إذا لم تُغيّر جهاز الكمبيوتر، فقد يكون هناك من يتنصت على الاتصال. اضغط "إعادة الاقتران" إذا استمر ذلك.',
  },
  "conn.pairAgain": {
    en: "Pair again",
    ar: "إعادة الاقتران",
  },
  "conn.pairAgainConfirmTitle": {
    en: "Pair again?",
    ar: "إعادة الاقتران؟",
  },
  "conn.pairAgainConfirmBody": {
    en: "This removes the pairing from this phone. You'll need to scan a new QR code to pair again. The computer keeps this device listed until you also remove it in its Settings.",
    ar: "سيؤدي هذا إلى إزالة الاقتران من هذا الهاتف. ستحتاج إلى مسح رمز QR جديد للاقتران مرة أخرى. سيظل الكمبيوتر يدرج هذا الجهاز حتى تحذفه أيضًا من إعداداته.",
  },
  "dashboard.projects": {
    en: "Projects",
    ar: "المشاريع",
  },
  "dashboard.noProjects": {
    en: "No projects configured.",
    ar: "لا توجد مشاريع معدة.",
  },
  "dashboard.sessions": {
    en: "Sessions",
    ar: "الجلسات",
  },
  "dashboard.whenConnected": {
    en: "Shows here once connected.",
    ar: "تظهر هنا بعد الاتصال.",
  },
  "dashboard.noSessions": {
    en: "No sessions running.",
    ar: "لا توجد جلسات قيد التشغيل.",
  },
  "dashboard.system": {
    en: "System",
    ar: "النظام",
  },
  "metric.cpu": {
    en: "CPU",
    ar: "المعالج",
  },
  "metric.memory": {
    en: "Memory",
    ar: "الذاكرة",
  },
  "metric.disk": {
    en: "Disk",
    ar: "التخزين",
  },
  "metric.network": {
    en: "Network",
    ar: "الشبكة",
  },
  "metric.uptime": {
    en: "Uptime",
    ar: "مدة التشغيل",
  },
  "metric.temperature": {
    en: "Temperature",
    ar: "الحرارة",
  },
  "metric.unavailable": {
    en: "Not available",
    ar: "غير متوفر",
  },
  "dashboard.allSessions": {
    en: "All sessions",
    ar: "كل الجلسات",
  },
  "sessions.title": {
    en: "Sessions",
    ar: "الجلسات",
  },
  "sessions.active": {
    en: "Active",
    ar: "نشطة",
  },
  "sessions.ended": {
    en: "Ended",
    ar: "منتهية",
  },
  "sessions.none": {
    en: "No sessions.",
    ar: "لا توجد جلسات.",
  },
  "sessions.pick": {
    en: "Select a session to see it here.",
    ar: "اختر جلسة لعرضها هنا.",
  },
  "sessions.back": {
    en: "All sessions",
    ar: "كل الجلسات",
  },
  "sessions.state.starting": {
    en: "Starting",
    ar: "قيد البدء",
  },
  "sessions.state.running": {
    en: "Running",
    ar: "قيد التشغيل",
  },
  "sessions.state.waiting": {
    en: "Waiting",
    ar: "بالانتظار",
  },
  "sessions.state.done": {
    en: "Done",
    ar: "منتهية",
  },
  "sessions.finished": { en: "Finished", ar: "انتهت" },
  "sessions.state.dead": {
    en: "Stopped",
    ar: "متوقفة",
  },
  // A row process-scan.ts (the laptop's own scan) found running outside
  // Jarvis — the same chip desktop's Sessions view shows.
  "sessions.external": {
    en: "outside Jarvis",
    ar: "خارج جارفيس",
  },
  // One the user typed into a Jarvis Terminal pane on the laptop: live, but
  // not a session Jarvis started — desktop's Sessions chip says the same.
  "sessions.inJarvisTerminal": {
    en: "in Jarvis terminal",
    ar: "في طرفية جارفيس",
  },
  "session.views": { en: "Session views", ar: "عروض الجلسة" },
  "session.live": { en: "Live", ar: "مباشر" },
  "session.notFound": { en: "Session not found.", ar: "الجلسة غير موجودة." },
  "session.ended": { en: "This session has ended.", ar: "انتهت هذه الجلسة." },
  "session.attaching": { en: "Loading terminal…", ar: "جارٍ تحميل الطرفية…" },
  "session.waiting": { en: "Waiting for the connection…", ar: "بانتظار الاتصال…" },
  "session.listFailed": {
    en: "Couldn't load sessions. Try again.",
    ar: "تعذّر تحميل الجلسات. حاول مرة أخرى.",
  },
  "session.attachFailed": {
    en: "Could not load the terminal. Retry.",
    ar: "تعذّر تحميل الطرفية. أعد المحاولة.",
  },
  "session.trimmed": { en: "Output trimmed: {amount}", ar: "تم اقتطاع المخرجات: {amount}" },
  "session.sendText": { en: "Send text", ar: "إرسال النص" },
  "session.promptChanged": {
    en: "That prompt changed before the answer reached it, so nothing was typed.",
    ar: "تغيّر السؤال قبل وصول الإجابة، فلم يُكتب شيء.",
  },
  "session.promptOffline": {
    en: "Not connected — nothing was typed.",
    ar: "غير متصل — لم يُكتب شيء.",
  },
  "session.composePlaceholder": {
    en: "Type text; use ⏎ to submit",
    ar: "اكتب النص؛ استخدم ⏎ للتنفيذ",
  },
  "session.offline": { en: "Not sent: phone is disconnected.", ar: "لم يُرسل: الهاتف غير متصل." },
  "session.uncertain": {
    en: "Connection lost; the text may have been sent. Check before trying again.",
    ar: "فُقد الاتصال؛ ربما أُرسل النص. تحقق قبل المحاولة مجددًا.",
  },
  "session.rateLimited": {
    en: "Too many requests. Try again shortly.",
    ar: "طلبات كثيرة جدًا. حاول بعد قليل.",
  },
  "session.tooLong": { en: "Text is too long.", ar: "النص طويل جدًا." },
  "session.ctrlInvalid": {
    en: "Ctrl needs one letter or control character.",
    ar: "يتطلب Ctrl حرفًا واحدًا صالحًا.",
  },
  "session.altArmed": {
    en: "Alt is armed for the next key.",
    ar: "Alt مفعّل للمفتاح التالي.",
  },
  "session.ctrlArmed": {
    en: "Ctrl is armed for the next character.",
    ar: "Ctrl مفعّل للحرف التالي.",
  },
  "key.esc": { en: "Escape", ar: "إلغاء" },
  "key.tab": { en: "Tab", ar: "جدولة" },
  "key.shiftTab": { en: "Shift Tab", ar: "جدولة عكسية" },
  "key.ctrl": { en: "Control", ar: "تحكم" },
  "key.alt": { en: "Alt", ar: "بديل" },
  "key.ctrlC": { en: "Interrupt", ar: "مقاطعة" },
  "key.ctrlR": { en: "Reverse search", ar: "بحث عكسي" },
  "key.pipe": { en: "Pipe", ar: "الشريط العمودي" },
  "key.tilde": { en: "Tilde", ar: "تيلدا" },
  "keys.more": { en: "More keys", ar: "مفاتيح إضافية" },
  "keys.less": { en: "Fewer keys", ar: "مفاتيح أقل" },
  "session.more": { en: "More actions", ar: "المزيد من الإجراءات" },
  "session.files": { en: "Files", ar: "الملفات" },
  "session.sendHint": { en: "( {key} Enter to send )", ar: "( {key} Enter للإرسال )" },
  "session.send": { en: "Send", ar: "إرسال" },
  "session.branch": { en: "branch", ar: "الفرع" },
  "session.keys": { en: "Keys", ar: "المفاتيح" },
  "plans.ofTotal": { en: "{done} of {total}", ar: "{done} من {total}" },
  "session.messagePlaceholder": { en: "Message {agent}", ar: "رسالة إلى {agent}" },
  "key.left": { en: "Left arrow", ar: "سهم لليسار" },
  "key.up": { en: "Up arrow", ar: "سهم للأعلى" },
  "key.down": { en: "Down arrow", ar: "سهم للأسفل" },
  "key.right": { en: "Right arrow", ar: "سهم لليمين" },
  "key.backspace": { en: "Backspace", ar: "حذف الحرف السابق" },
  "key.enter": { en: "Enter", ar: "إدخال" },
  "dashboard.voice": { en: "Voice", ar: "الصوت" },
  "dashboard.changes": { en: "Changes", ar: "التغييرات" },
  "dashboard.history": { en: "History", ar: "السجل" },
  "dashboard.workspace": { en: "Workspace", ar: "مساحة العمل" },
  "changes.title": { en: "Changes", ar: "التغييرات" },
  "changes.sessions": { en: "Session", ar: "الجلسة" },
  "changes.noSessions": { en: "No sessions yet.", ar: "لا توجد جلسات بعد." },
  "changes.loading": { en: "Loading changes…", ar: "جارٍ تحميل التغييرات…" },
  "changes.prUncommittedTitle": {
    en: "Some changes are not committed",
    ar: "بعض التغييرات لم تُحفظ في commit",
  },
  "changes.prUncommitted": {
    en: "Uncommitted files: {count}. They will not be in the pull request. Commit and push first to include them.",
    ar: "ملفات غير محفوظة في commit: {count}. لن تكون في طلب السحب. احفظها وارفعها أولًا لتضمينها.",
  },
  "changes.prAnyway": { en: "Open anyway", ar: "افتح على أي حال" },
  "changes.noProjects": {
    en: "No projects here yet.",
    ar: "لا توجد مشاريع هنا بعد.",
  },
  "changes.projectsFailed": {
    en: "The list of projects did not load.",
    ar: "لم يتم تحميل قائمة المشاريع.",
  },
  "changes.endedWarning": {
    en: "This session has ended. These are the current working tree changes.",
    ar: "انتهت هذه الجلسة. هذه تغييرات شجرة العمل الحالية.",
  },
  "changes.uncertain": {
    en: "Connection dropped after the request was sent. Refresh before trying again.",
    ar: "انقطع الاتصال بعد إرسال الطلب. حدّث قبل المحاولة مجددًا.",
  },
  "changes.clean": { en: "No changed files.", ar: "لا توجد ملفات متغيرة." },
  "changes.binary": { en: "Binary file.", ar: "ملف ثنائي." },
  "changes.tooLarge": { en: "Diff is too large to display.", ar: "الفرق كبير جدًا للعرض." },
  "changes.stage": { en: "Stage", ar: "إضافة" },
  "changes.unstage": { en: "Unstage", ar: "إزالة" },
  "changes.commitPlaceholder": { en: "Commit message", ar: "رسالة الحفظ" },
  "changes.commit": { en: "Commit", ar: "حفظ" },
  "changes.commitCount": { en: "Commit {count}", ar: "احفظ {count}" },
  "changes.staged": { en: "Staged", ar: "مُضاف" },
  "changes.fileCount": { en: "{count} FILES", ar: "{count} ملفات" },
  "changes.pull": { en: "Pull", ar: "سحب" },
  "changes.push": { en: "Push", ar: "دفع" },
  "changes.openPr": { en: "Open PR", ar: "افتح طلب سحب" },
  "changes.pushCount": { en: "Push {count}", ar: "دفع {count}" },
  "changes.stageAll": { en: "Stage all", ar: "إضافة الكل" },
  "changes.unstageAll": { en: "Unstage all", ar: "إزالة الكل" },
  "changes.base": { en: "base", ar: "الأساس" },
  "changes.pullRequest": { en: "Pull request", ar: "طلب سحب" },
  "changes.noUpstream": { en: "not on a remote yet", ar: "ليس على البعيد بعد" },
  "changes.branches": { en: "Branch", ar: "الفرع" },
  "changes.newBranchPlaceholder": { en: "New branch name", ar: "اسم فرع جديد" },
  "changes.createBranch": { en: "Create", ar: "أنشئ" },
  "changes.pulled": { en: "Pulled.", ar: "تم السحب." },
  "changes.upToDate": { en: "Already up to date.", ar: "محدّث بالفعل." },
  "changes.pushed": { en: "Pushed.", ar: "تم الدفع." },
  "changes.switched": { en: "Switched branch.", ar: "تم تبديل الفرع." },
  "changes.prCreated": { en: "Opened a new pull request:", ar: "فُتح طلب سحب جديد:" },
  "changes.prExisting": { en: "The pull request for this branch:", ar: "طلب السحب لهذا الفرع:" },
  "changes.worktree": { en: "Own worktree", ar: "worktree منفصلة" },
  "changes.mergeInto": { en: "Merge into {branch}", ar: "ادمج في {branch}" },
  "changes.merged": { en: "Merged into {branch}.", ar: "تم الدمج في {branch}." },
  "changes.removeWorktree": { en: "Remove worktree", ar: "أزل الـ worktree" },
  "changes.worktreeRemoved": {
    en: "Removed the worktree; its branch is kept.",
    ar: "أُزيلت الـ worktree، وبقي فرعها.",
  },
  // Fix round 1 (Important 1 + Minor): a mutation the store refused because
  // the connection isn't open — distinct from a server-side error, so the
  // draft is kept and the user is told to reconnect, not just left silent.
  "changes.offline": {
    en: "Not connected — your message is kept. Reconnect and try again.",
    ar: "غير متصل — تم الاحتفاظ برسالتك. أعد الاتصال وحاول مرة أخرى.",
  },
  // Fix round 2 (New Breakage 2): a mutation dropped because the session
  // changed while it was queued — distinct from being offline, since the
  // connection was fine the whole time.
  "changes.sessionChanged": {
    en: "Switched sessions before this went through — nothing was sent. Your message is kept.",
    ar: "تم تبديل الجلسة قبل إتمام هذا الإجراء — لم يُرسل شيء. تم الاحتفاظ برسالتك.",
  },
  // Fix round 1 (Minor): the raw RPC error kind "unsupported" was shown as
  // a literal English word in both languages.
  "changes.unsupported": {
    en: "The connected computer doesn't support this action yet.",
    ar: "الكمبيوتر المتصل لا يدعم هذا الإجراء بعد.",
  },
  // Fix round 1 (Important 3): a reply that didn't match the expected
  // shape — no real server text exists for this, so `""` would render as
  // nothing at all.
  "changes.malformedReply": {
    en: "The server's reply couldn't be read.",
    ar: "تعذّرت قراءة رد الخادم.",
  },
  // Wide Changes: grouped file lists, the diff mode switch, the commit box.
  "changes.stagedCount": { en: "STAGED {count}", ar: "مُضاف {count}" },
  "changes.notStaged": { en: "NOT STAGED {count}", ar: "غير مُضاف {count}" },
  "changes.unified": { en: "Unified", ar: "موحّد" },
  "changes.split": { en: "Split", ar: "متجاور" },
  "changes.diffView": { en: "Diff view", ar: "عرض الفروقات" },
  "changes.commitMessage": { en: "Commit message", ar: "رسالة الحفظ" },
  "changes.commitOne": { en: "Commit 1 file", ar: "احفظ ملفًا واحدًا" },
  "changes.commitTwo": { en: "Commit 2 files", ar: "احفظ ملفين" },
  "changes.commitFiles": { en: "Commit {count} files", ar: "احفظ {count} ملفات" },
  "changes.commitMany": { en: "Commit {count} files", ar: "احفظ {count} ملفًا" },
  "history.search": { en: "Search history", ar: "ابحث في السجل" },
  "history.searchPlaceholder": {
    en: "Search tasks, projects and agents",
    ar: "ابحث في المهام والمشاريع والوكلاء",
  },
  "history.pick": {
    en: "Pick a session to read its conversation.",
    ar: "اختر جلسة لقراءة محادثتها.",
  },
  "history.loadMore": { en: "Load older sessions", ar: "حمّل جلسات أقدم" },
  "history.loadingMore": { en: "Loading…", ar: "جارٍ التحميل…" },
  "history.title": { en: "History", ar: "السجل" },
  "collab.title": { en: "Collaboration", ar: "التعاون" },
  "collab.loading": { en: "Loading…", ar: "جارٍ التحميل…" },
  "collab.requests": { en: "Requests", ar: "الطلبات" },
  "collab.contacts": { en: "Contacts", ar: "جهات الاتصال" },
  "collab.addSomeone": { en: "Add someone", ar: "إضافة شخص" },
  "collab.approve": { en: "Approve", ar: "قبول" },
  "collab.decline": { en: "Decline", ar: "رفض" },
  "collab.check": { en: "Check", ar: "تحقق" },
  "collab.add": { en: "Add", ar: "إضافة" },
  "collab.placeholder": { en: "paste invite link…", ar: "الصق رابط الدعوة…" },
  "collab.online": { en: "online", ar: "متصل" },
  "collab.offline": { en: "offline", ar: "غير متصل" },
  "collab.request": {
    en: "@{login} wants to connect",
    ar: "\u2066@{login}\u2069 يريد التواصل معك",
  },
  "collab.verified": {
    en: "@{login} — verified on GitHub ✓",
    ar: "\u2066@{login}\u2069 — تم التحقق منه على GitHub ✓",
  },
  "collab.nameGiven": { en: "(name they gave: {name})", ar: "(الاسم الذي قدّمه: {name})" },
  "collab.status.unconfigured": {
    en: "Collaboration isn't set up on your laptop.",
    ar: "التعاون غير مُعدّ على حاسوبك.",
  },
  "collab.status.signedOut": {
    en: "Sign in with GitHub on your laptop to use collaboration.",
    ar: "سجّل الدخول عبر GitHub على حاسوبك لاستخدام التعاون.",
  },
  "collab.status.signingIn": {
    en: "Signing in on your laptop…",
    ar: "جارٍ تسجيل الدخول على حاسوبك…",
  },
  "collab.rv.ready": { en: "Online", ar: "متصل" },
  "collab.rv.connecting": { en: "Connecting…", ar: "جارٍ الاتصال…" },
  "collab.rv.offline": {
    en: "Offline — can't reach the rendezvous",
    ar: "غير متصل — تعذّر الوصول إلى نقطة اللقاء",
  },
  "collab.rv.unconfigured": {
    en: "No rendezvous configured",
    ar: "لم تُضبط نقطة لقاء",
  },
  "collab.rv.replaced": {
    en: "Another Jarvis is using this identity on the rendezvous",
    ar: "نسخة Jarvis أخرى تستخدم هذه الهوية على نقطة اللقاء",
  },
  "collab.state.pending-outgoing": {
    en: "pending — waiting for them",
    ar: "قيد الانتظار — بانتظار ردّهم",
  },
  "collab.state.pending-incoming": { en: "wants to connect", ar: "يريد التواصل" },
  "collab.state.active": { en: "connected", ar: "متصل بك" },
  "collab.state.blocked": { en: "blocked", ar: "محظور" },
  "collab.err.status": {
    en: "Couldn't read collaboration status.",
    ar: "تعذّرت قراءة حالة التعاون.",
  },
  "collab.err.contacts": { en: "Couldn't read contacts.", ar: "تعذّرت قراءة جهات الاتصال." },
  "collab.err.requests": { en: "Couldn't read requests.", ar: "تعذّرت قراءة الطلبات." },
  "collab.err.request": { en: "Couldn't update that request.", ar: "تعذّر تحديث هذا الطلب." },
  "collab.err.check": { en: "Couldn't check that invite.", ar: "تعذّر التحقق من هذه الدعوة." },
  "collab.err.add": { en: "Couldn't add that contact.", ar: "تعذّرت إضافة جهة الاتصال هذه." },
  // Working together (B3): cards from contacts, shares. Contacts' text is
  // only ever interpolated into these, never translated.
  "work.title": { en: "Working together", ar: "العمل معًا" },
  "work.open": { en: "Working together", ar: "العمل معًا" },
  "work.empty": { en: "No requests from contacts.", ar: "لا توجد طلبات من جهات الاتصال." },
  "work.cards": { en: "Requests", ar: "الطلبات" },
  "work.msgFrom": {
    en: "@{login} asks your agent ({project})",
    ar: "\u2066@{login}\u2069 يسأل وكيلك ({project})",
  },
  "work.editFrom": {
    en: "@{login} proposes an edit ({project}): {title}",
    ar: "\u2066@{login}\u2069 يقترح تعديلًا ({project}): {title}",
  },
  "work.agentReply": { en: "Your agent's reply", ar: "رد وكيلك" },
  "work.waiting": { en: "Waiting for your agent…", ar: "بانتظار وكيلك…" },
  "work.approve": { en: "Approve", ar: "قبول" },
  "work.reject": { en: "Reject", ar: "رفض" },
  "work.apply": { en: "Apply", ar: "تطبيق" },
  "work.sendReply": { en: "Send reply", ar: "إرسال الرد" },
  "work.replyMore": {
    en: "The agent added more since this reply.",
    ar: "أضاف الوكيل المزيد بعد هذا الرد.",
  },
  "work.refreshReply": { en: "Refresh", ar: "تحديث" },
  "work.decline": { en: "Decline", ar: "رفض" },
  "work.truncated": {
    en: "Open on the laptop to review the whole change.",
    ar: "افتحه على الحاسوب لمراجعة التغيير كاملًا.",
  },
  "work.sensitive": {
    en: "Can run code or change how the repository behaves:",
    ar: "قد يشغّل شيفرة أو يغيّر سلوك المستودع:",
  },
  "work.sensitiveLaptop": {
    en: "This diff touches files that can run code: apply it on your laptop.",
    ar: "يمس هذا الفرق ملفات قد تشغّل شيفرة: طبّقه من حاسوبك.",
  },
  "work.guardBlocked": {
    en: "This session is blocked by a room guard",
    ar: "هذه الجلسة محجوبة بواسطة حارس الغرفة",
  },
  "work.editOnLaptop": {
    en: "To change the diff before applying, use your laptop.",
    ar: "لتغيير الفرق قبل تطبيقه، استخدم حاسوبك.",
  },
  "work.state.sent": { en: "Reply sent", ar: "أُرسل الرد" },
  "work.state.rejected": { en: "Rejected", ar: "مرفوض" },
  "work.state.applied": { en: "Applied", ar: "طُبّق" },
  "work.state.failed": { en: "Failed", ar: "فشل" },
  "work.state.expired": { en: "Expired", ar: "انتهت صلاحيته" },
  "work.state.applying": { en: "Applying…", ar: "جارٍ التطبيق…" },
  "work.state.waitingIdle": {
    en: "Waiting for the agent to be idle…",
    ar: "بانتظار أن يتفرّغ الوكيل…",
  },
  "work.state.ended": { en: "Agent session ended", ar: "انتهت جلسة الوكيل" },
  "work.sharing": {
    en: "Sharing {title} with @{login}",
    ar: "تتم مشاركة {title} مع \u2066@{login}\u2069",
  },
  "work.stopSharing": { en: "Stop sharing", ar: "إيقاف المشاركة" },
  "work.viewingTitle": { en: "Shared with you", ar: "تمت مشاركته معك" },
  "work.viewingFrom": {
    en: "@{login} shares {title}",
    ar: "\u2066@{login}\u2069 يشارك {title}",
  },
  "work.viewOnly": { en: "View only", ar: "للعرض فقط" },
  "work.stopped": { en: "Sharing stopped", ar: "توقفت المشاركة" },
  "work.watch": { en: "Watch", ar: "مشاهدة" },
  "work.hide": { en: "Hide", ar: "إخفاء" },
  "work.stopViewing": { en: "Stop viewing", ar: "إيقاف المشاهدة" },
  "work.err.load": { en: "Couldn't read requests.", ar: "تعذّرت قراءة الطلبات." },
  "work.fail.no-role": {
    en: "They no longer have a role that allows this.",
    ar: "لم يعد لديهم دور يسمح بذلك.",
  },
  "work.fail.not-pending": { en: "This was already handled.", ar: "تمت معالجة هذا بالفعل." },
  "work.fail.unknown-session": { en: "That session is gone.", ar: "تلك الجلسة لم تعد موجودة." },
  "work.fail.start-failed": {
    en: "Couldn't start an agent for this project.",
    ar: "تعذّر تشغيل وكيل لهذا المشروع.",
  },
  "work.fail.does-not-apply": {
    en: "The diff does not apply to your working tree.",
    ar: "لا يمكن تطبيق الفرق على شجرة العمل لديك.",
  },
  "work.fail.not-a-repo": {
    en: "The project folder is not the root of a git repository.",
    ar: "مجلد المشروع ليس جذر مستودع git.",
  },
  "work.fail.refused": {
    en: "The diff was refused as unsafe.",
    ar: "رُفض الفرق لأنه غير آمن.",
  },
  "work.fail.offline": {
    en: "They are not reachable right now.",
    ar: "لا يمكن الوصول إليهم الآن.",
  },
  "work.fail.not-claude": {
    en: "Messages only go to a Claude Code agent; this project's agent is not one.",
    ar: "تُرسل الرسائل إلى وكيل Claude Code فقط، ووكيل هذا المشروع ليس كذلك.",
  },
  "work.fail.stale": {
    en: "The reply changed since you read it. Read it again before sending.",
    ar: "تغيّر الرد منذ قرأته. اقرأه مجددًا قبل الإرسال.",
  },
  "work.fail.generic": { en: "That didn't work.", ar: "لم ينجح ذلك." },
  "collab.fail.malformed": {
    en: "That isn't a complete Jarvis invite link.",
    ar: "هذا ليس رابط دعوة Jarvis كاملاً.",
  },
  "collab.fail.expired": {
    en: "This invite has expired; ask for a new one.",
    ar: "انتهت صلاحية هذه الدعوة؛ اطلب دعوة جديدة.",
  },
  "collab.fail.too-long": {
    en: "This invite's expiry is too far away; ask for a new one.",
    ar: "موعد انتهاء هذه الدعوة بعيد جدًا؛ اطلب دعوة جديدة.",
  },
  "collab.fail.self": { en: "That's your own invite.", ar: "هذه دعوتك أنت." },
  "collab.fail.already-contact": {
    en: "Already in your contacts.",
    ar: "موجود بالفعل في جهات اتصالك.",
  },
  "collab.fail.blocked": { en: "You blocked this person.", ar: "لقد حظرت هذا الشخص." },
  "collab.fail.unknown-key": {
    en: "This invite's key isn't on {who}'s GitHub account any more.",
    ar: "مفتاح هذه الدعوة لم يعد موجودًا في حساب {who} على GitHub.",
  },
  "collab.fail.bad-signature": {
    en: "This invite was not signed by {who} — don't trust it.",
    ar: "هذه الدعوة لم يوقّعها {who} — لا تثق بها.",
  },
  "collab.fail.github-unreachable": {
    en: "Couldn't reach GitHub to check this invite; try again.",
    ar: "تعذّر الوصول إلى GitHub للتحقق من هذه الدعوة؛ حاول مجددًا.",
  },
  "collab.thatPerson": { en: "that person", ar: "ذلك الشخص" },
  "collab.fail.generic": { en: "That invite can't be used.", ar: "لا يمكن استخدام هذه الدعوة." },
  "coedit.title": { en: "Live sessions", ar: "الجلسات المباشرة" },
  "coedit.sharing": { en: "Sharing {project}", ar: "مشاركة {project}" },
  "coedit.files": { en: "{count} file(s)", ar: "عدد الملفات: {count}" },
  "coedit.participant.joined": { en: "editing", ar: "يحرّر" },
  "coedit.participant.invited": { en: "invited", ar: "مدعو" },
  "coedit.noParticipants": { en: "Nobody has joined yet.", ar: "لم ينضم أحد بعد." },
  "coedit.end": { en: "End session", ar: "إنهاء الجلسة" },
  "coedit.joinedWith": {
    en: "Editing {project} with @{login}",
    ar: "تحرير {project} مع \u2066@{login}\u2069",
  },
  "coedit.alsoHere": { en: "Also here: {logins}", ar: "حاضرون أيضًا: {logins}" },
  "coedit.err.end": {
    en: "Couldn't end the session.",
    ar: "تعذّر إنهاء الجلسة.",
  },
  "collab.calls": { en: "Calls", ar: "المكالمات" },
  // B2 calls (call-store.ts, app/call.tsx). The English copy matches
  // packages/desktop/renderer/call-window.ts (END_COPY / ERROR_COPY).
  "call.title": { en: "Calls", ar: "المكالمات" },
  "call.loading": { en: "Loading…", ar: "جارٍ التحميل…" },
  "call.webUnsupported": {
    en: "Calls work in the Jarvis phone app, not in the browser.",
    ar: "تعمل المكالمات في تطبيق Jarvis على الهاتف، وليس في المتصفح.",
  },
  "call.incoming.audio": { en: "@{login} is calling", ar: "@{login} يتصل بك" },
  "call.incoming.video": {
    en: "@{login} is video calling",
    ar: "@{login} يتصل بك بالفيديو",
  },
  "call.incoming.group": { en: "with {others}", ar: "مع {others}" },
  "call.accept": { en: "Accept", ar: "رد" },
  "call.decline": { en: "Decline", ar: "رفض" },
  "call.hangup": { en: "Hang up", ar: "إنهاء" },
  // Call extras (parity with the laptop): reactions, raise hand, captions, flip camera.
  "call.react": { en: "Reactions", ar: "التفاعلات" },
  "call.react.group": { en: "Pick a reaction", ar: "اختر تفاعلًا" },
  "call.react.send": { en: "React with {emoji}", ar: "أرسل {emoji}" },
  "call.hand.raise": { en: "Raise hand", ar: "رفع اليد" },
  "call.hand.lower": { en: "Lower hand", ar: "خفض اليد" },
  "call.hand.raised": { en: "{login} raised their hand", ar: "{login} رفع يده" },
  "call.hand.badge": { en: "Hand raised", ar: "رفع يده" },
  "call.flip": { en: "Flip camera", ar: "قلب الكاميرا" },
  "call.cc": { en: "Captions", ar: "الترجمة النصية" },
  "call.cc.show": { en: "Show captions", ar: "إظهار الترجمة النصية" },
  "call.cc.translate": { en: "Translate to", ar: "ترجمة إلى" },
  "call.cc.speak": { en: "I speak", ar: "أتحدث" },
  "call.cc.off": { en: "Original only", ar: "النص الأصلي فقط" },
  "call.cc.done": { en: "Done", ar: "تم" },
  "call.cc.note": {
    en: "Your speech is turned to text on this phone and only the text is sent. Nothing is stored.",
    ar: "يتحول كلامك إلى نص على هذا الهاتف ويُرسل النص فقط. لا يُحفظ شيء.",
  },
  "call.cc.unavailable": {
    en: "This phone can't turn speech to text on the device, so you only see others' captions.",
    ar: "لا يستطيع هذا الهاتف تحويل الكلام إلى نص على الجهاز، فتظهر لك ترجمة الآخرين فقط.",
  },
  "call.cc.nolang": {
    en: "Download this language for offline speech in Android settings to send your captions.",
    ar: "نزّل هذه اللغة للتعرف على الكلام دون اتصال من إعدادات أندرويد لإرسال ترجمتك.",
  },
  "call.cc.permission": {
    en: "Allow the microphone to send your captions.",
    ar: "اسمح بالميكروفون لإرسال ترجمتك.",
  },
  "call.cc.failed": {
    en: "Your captions stopped. Turn captions off and on to retry.",
    ar: "توقفت ترجمتك. أوقف الترجمة النصية ثم شغّلها للمحاولة.",
  },
  "call.lang.auto": { en: "Auto (device language)", ar: "تلقائي (لغة الجهاز)" },
  "call.lang.ar-EG": { en: "Arabic (Egypt)", ar: "العربية (مصر)" },
  "call.lang.en-US": { en: "English", ar: "الإنجليزية" },
  "call.lang.en": { en: "English", ar: "الإنجليزية" },
  "call.lang.ar": { en: "Arabic", ar: "العربية" },
  "call.lang.fr": { en: "French", ar: "الفرنسية" },
  "call.lang.es": { en: "Spanish", ar: "الإسبانية" },
  "call.lang.de": { en: "German", ar: "الألمانية" },
  "call.lang.tr": { en: "Turkish", ar: "التركية" },
  "call.lang.ur": { en: "Urdu", ar: "الأردية" },
  "call.lang.hi": { en: "Hindi", ar: "الهندية" },
  "call.lang.pt": { en: "Portuguese", ar: "البرتغالية" },
  "call.lang.ru": { en: "Russian", ar: "الروسية" },
  "call.mute": { en: "Mute", ar: "كتم" },
  "call.unmute": { en: "Unmute", ar: "إلغاء الكتم" },
  "call.camOn": { en: "Camera on", ar: "تشغيل الكاميرا" },
  "call.camOff": { en: "Camera off", ar: "إيقاف الكاميرا" },
  "call.shareScreen": { en: "Share screen", ar: "مشاركة الشاشة" },
  "call.stopShare": { en: "Stop sharing", ar: "إيقاف المشاركة" },
  "call.voice": { en: "Call", ar: "اتصال" },
  "call.video": { en: "Video", ar: "فيديو" },
  "call.dnd": { en: "Do not disturb", ar: "عدم الإزعاج" },
  "call.contacts": { en: "Contacts", ar: "جهات الاتصال" },
  "call.noContacts": {
    en: "No contacts yet. Add someone in Collaboration.",
    ar: "لا توجد جهات اتصال بعد. أضف شخصًا من التعاون.",
  },
  "call.history": { en: "Recent calls", ar: "المكالمات الأخيرة" },
  "call.filter.all": { en: "All", ar: "الكل" },
  "call.filter.missed": { en: "Missed", ar: "الفائتة" },
  "call.filter.incoming": { en: "Incoming", ar: "الواردة" },
  "call.filter.outgoing": { en: "Outgoing", ar: "الصادرة" },
  "call.filter.video": { en: "Video", ar: "الفيديو" },
  "call.callBack": { en: "Call back", ar: "معاودة الاتصال" },
  "call.screenShared": { en: "screen shared", ar: "تمت مشاركة الشاشة" },
  "call.historyIn": { en: "from @{login}", ar: "من @{login}" },
  "call.historyOut": { en: "to @{login}", ar: "إلى @{login}" },
  "call.kind.audio": { en: "Voice", ar: "صوت" },
  "call.kind.video": { en: "Video", ar: "فيديو" },
  "call.phase.ringing": { en: "Ringing…", ar: "يرن…" },
  "call.phase.connected": { en: "In call", ar: "في مكالمة" },
  "call.peer.connecting": { en: "connecting…", ar: "جارٍ الاتصال…" },
  "call.peer.connected": { en: "connected", ar: "متصل" },
  "call.peer.failed": { en: "connection failed", ar: "فشل الاتصال" },
  "call.member.ringing": { en: "ringing", ar: "يرن" },
  "call.member.joined": { en: "joined", ar: "انضم" },
  "call.member.declined": { en: "declined", ar: "رفض" },
  "call.member.left": { en: "left", ar: "غادر" },
  "call.member.missed": { en: "missed", ar: "فائتة" },
  "call.end.completed": { en: "Call ended", ar: "انتهت المكالمة" },
  "call.end.cancelled": { en: "Call cancelled", ar: "أُلغيت المكالمة" },
  "call.end.declined": { en: "Call declined", ar: "رُفضت المكالمة" },
  "call.end.missed": { en: "Missed call", ar: "مكالمة فائتة" },
  "call.end.no-answer": { en: "No answer", ar: "لا يوجد رد" },
  "call.end.busy": { en: "Busy — they're on another call", ar: "مشغول — في مكالمة أخرى" },
  "call.end.failed": {
    en: "Call failed — couldn't be verified",
    ar: "فشلت المكالمة — تعذّر التحقق منها",
  },
  "call.end.lost": {
    en: "Call ended — lost the connection to your computer",
    ar: "انتهت المكالمة — انقطع الاتصال بالكمبيوتر",
  },
  "call.elsewhere": { en: "In a call on another device", ar: "في مكالمة على جهاز آخر" },
  "call.handoff.laptop": {
    en: "In a call with {names} on your laptop",
    ar: "في مكالمة مع {names} على حاسوبك",
  },
  "call.handoff.phone": {
    en: "In a call with {names} on your phone",
    ar: "في مكالمة مع {names} على هاتفك",
  },
  "call.handoff.join": { en: "Join here", ar: "انضم هنا" },
  "call.pip": { en: "Picture-in-picture", ar: "صورة داخل صورة" },
  "call.handoff.moveToLaptop": { en: "Move to laptop", ar: "نقل المكالمة إلى الحاسوب" },
  "call.err.handoff": {
    en: "Couldn't move the call; it stays on your other device.",
    ar: "تعذّر نقل المكالمة؛ بقيت على جهازك الآخر.",
  },
  "call.moved.laptop": { en: "The call moved to your laptop", ar: "نُقلت المكالمة إلى حاسوبك" },
  "call.moved.asked": {
    en: "Asked your laptop to take the call",
    ar: "طُلب من حاسوبك استلام المكالمة",
  },
  "call.err.not-signed-in": {
    en: "Sign in to GitHub in Collaboration settings on your computer to make calls.",
    ar: "سجّل الدخول إلى GitHub من إعدادات التعاون على الكمبيوتر لإجراء المكالمات.",
  },
  "call.err.not-a-contact": {
    en: "That person is not an active contact.",
    ar: "هذا الشخص ليس جهة اتصال نشطة.",
  },
  "call.err.busy": { en: "You're already in a call.", ar: "أنت في مكالمة بالفعل." },
  "call.err.unknown-call": { en: "That call has ended.", ar: "انتهت تلك المكالمة." },
  "call.err.not-owner": {
    en: "This call is answered on another device.",
    ar: "تم الرد على هذه المكالمة من جهاز آخر.",
  },
  "call.err.bad-state": {
    en: "That call can't be answered any more.",
    ar: "لم يعد بالإمكان الرد على تلك المكالمة.",
  },
  "call.err.unknown-session": {
    en: "The connection was reset; try again.",
    ar: "أُعيد تعيين الاتصال؛ حاول مرة أخرى.",
  },
  "call.err.setup": {
    en: "The connection couldn't be set up.",
    ar: "تعذّر إعداد الاتصال.",
  },
  "call.err.screen-busy": {
    en: "Someone else is sharing their screen.",
    ar: "شخص آخر يشارك شاشته.",
  },
  "call.err.share-unreachable": {
    en: "Couldn't reach the call host to start sharing.",
    ar: "تعذّر الوصول إلى مضيف المكالمة لبدء المشاركة.",
  },
  "call.err.permission": {
    en: "Jarvis can't use the camera or microphone. Allow it in Settings and try again.",
    ar: "لا يستطيع Jarvis استخدام الكاميرا أو الميكروفون. اسمح بذلك من الإعدادات وحاول مرة أخرى.",
  },
  "call.err.permissionAudio": {
    en: "Jarvis can't use the microphone. Allow it in Settings and try again.",
    ar: "لا يستطيع Jarvis استخدام الميكروفون. اسمح بذلك من الإعدادات وحاول مرة أخرى.",
  },
  "call.err.screen": {
    en: "Couldn't share your screen.",
    ar: "تعذّرت مشاركة شاشتك.",
  },
  "call.err.load": {
    en: "Couldn't load calls from your computer.",
    ar: "تعذّر تحميل المكالمات من الكمبيوتر.",
  },
  "call.err.dnd": {
    en: "Couldn't change Do not disturb.",
    ar: "تعذّر تغيير وضع عدم الإزعاج.",
  },
  "dashboard.collab": { en: "Collaboration", ar: "التعاون" },
  "chat.title": { en: "Chat", ar: "المحادثات" },
  "chat.open": { en: "Chat", ar: "المحادثات" },
  "chat.loading": { en: "Loading…", ar: "جارٍ التحميل…" },
  "chat.empty": { en: "No conversations yet.", ar: "لا توجد محادثات بعد." },
  "chat.back": { en: "Conversations", ar: "المحادثات" },
  "chat.newPlaceholder": { en: "Contact's GitHub login", ar: "اسم جهة الاتصال على GitHub" },
  "chat.message": { en: "Message", ar: "مراسلة" },
  "chat.placeholder": { en: "Message", ar: "رسالة" },
  "chat.send": { en: "Send", ar: "إرسال" },
  "chat.deleted": { en: "message deleted", ar: "تم حذف الرسالة" },
  "chat.edited": { en: "(edited)", ar: "(معدّلة)" },
  "chat.you": { en: "You", ar: "أنت" },
  "chat.receipt.sent": { en: "Sent", ar: "أُرسلت" },
  "chat.receipt.delivered": { en: "Delivered", ar: "وصلت" },
  "chat.receipt.read": { en: "Read", ar: "قُرئت" },
  "chat.unreachable": {
    en: "@{login} isn't your contact: you can't reach them.",
    ar: "\u2066@{login}\u2069 ليس من جهات اتصالك: لا يمكنك الوصول إليه.",
  },
  "chat.cantReach": {
    en: "@{from} can't reach @{to}.",
    ar: "\u2066@{from}\u2069 لا يمكنه الوصول إلى \u2066@{to}\u2069.",
  },
  "chat.groupDesktop": {
    en: "Groups and file sending are on the laptop.",
    ar: "إنشاء المجموعات وإرسال الملفات متاحان من الحاسوب.",
  },
  "chat.file.offer": {
    en: "Accept {name} ({size}) from @{login}?",
    ar: "قبول \u2066{name}\u2069 ({size}) من \u2066@{login}\u2069؟",
  },
  "chat.file.accept": { en: "Accept", ar: "قبول" },
  "chat.file.decline": { en: "Decline", ar: "رفض" },
  "chat.file.receiving": {
    en: "Receiving {name}… {received} of {size}",
    ar: "جارٍ استلام \u2066{name}\u2069… {received} من {size}",
  },
  "chat.file.saved": {
    en: "Saved {name} on the laptop: {path}",
    ar: "حُفظ \u2066{name}\u2069 على الحاسوب: \u2066{path}\u2069",
  },
  "chat.file.declined": { en: "Declined {name}", ar: "رُفض \u2066{name}\u2069" },
  "chat.file.failed": {
    en: "{name} failed: {error}",
    ar: "فشل \u2066{name}\u2069: {error}",
  },
  "chat.file.waiting": {
    en: "Waiting for @{login} to accept {name}",
    ar: "بانتظار قبول \u2066@{login}\u2069 للملف \u2066{name}\u2069",
  },
  "chat.file.sending": {
    en: "Sending {name}… {received} of {size}",
    ar: "جارٍ إرسال \u2066{name}\u2069… {received} من {size}",
  },
  "chat.file.sent": { en: "Sent {name}", ar: "أُرسل \u2066{name}\u2069" },
  "chat.file.theyDeclined": {
    en: "@{login} declined {name}",
    ar: "رفض \u2066@{login}\u2069 الملف \u2066{name}\u2069",
  },
  "chat.err.list": { en: "Couldn't read your conversations.", ar: "تعذّرت قراءة محادثاتك." },
  "chat.err.messages": { en: "Couldn't read the messages.", ar: "تعذّرت قراءة الرسائل." },
  "chat.err.send": { en: "Couldn't send the message.", ar: "تعذّر إرسال الرسالة." },
  "chat.err.tooLong": {
    en: "Messages are limited to 16 KB.",
    ar: "الحد الأقصى للرسالة 16 كيلوبايت.",
  },
  "chat.err.file": { en: "Couldn't answer that file offer.", ar: "تعذّر الرد على عرض الملف هذا." },
  "chat.err.login": { en: "Enter a contact's GitHub login.", ar: "أدخل اسم جهة اتصال على GitHub." },
  "dashboard.rooms": { en: "Rooms", ar: "الغرف" },
  "rooms.title": { en: "Rooms", ar: "الغرف" },
  "rooms.loading": { en: "Loading…", ar: "جارٍ التحميل…" },
  "rooms.empty": {
    en: "No rooms yet. Create and join rooms on your laptop.",
    ar: "لا توجد غرف بعد. أنشئ الغرف وانضم إليها من حاسوبك.",
  },
  "rooms.hostedByMe": { en: "Hosted by me", ar: "أستضيفها أنا" },
  "rooms.hostedBy": { en: "@{host}'s rooms", ar: "غرف \u2066@{host}\u2069" },
  "rooms.noRooms": { en: "No rooms listed.", ar: "لا توجد غرف." },
  "rooms.member": { en: "{count} member", ar: "الأعضاء: {count}" },
  "rooms.members": { en: "{count} members", ar: "الأعضاء: {count}" },
  "rooms.closed": { en: "closed", ar: "مغلقة" },
  "rooms.untitled": { en: "(untitled)", ar: "(بلا عنوان)" },
  "rooms.me": { en: "me", ar: "أنا" },
  "rooms.agent": { en: "agent", ar: "وكيل" },
  "rooms.hostAgent": { en: "@{login}'s agent", ar: "وكيل \u2066@{login}\u2069" },
  "rooms.back": { en: "All rooms", ar: "كل الغرف" },
  "rooms.blocked": { en: "blocked", ar: "متوقفة" },
  "rooms.task.open": { en: "open", ar: "مفتوحة" },
  "rooms.task.claimed": { en: "claimed", ar: "قيد التنفيذ" },
  "rooms.task.done": { en: "done", ar: "منجزة" },
  "rooms.task.confirmed": { en: "confirmed", ar: "مؤكدة" },
  "rooms.noMessages": { en: "No messages yet.", ar: "لا توجد رسائل بعد." },
  "rooms.compose": { en: "Message as yourself…", ar: "اكتب رسالة باسمك…" },
  "rooms.send": { en: "Send", ar: "إرسال" },
  "rooms.restartAgents": {
    en: "Restart agent to pick up room changes.",
    ar: "أعد تشغيل العميل ليلتقط تغييرات الغرف.",
  },
  "rooms.banner.offline": {
    en: "Host offline — showing saved history",
    ar: "المضيف غير متصل — يُعرض السجل المحفوظ",
  },
  "rooms.banner.notAllowed": {
    en: "You no longer have access to @{host}'s rooms for this project",
    ar: "لم يعد لديك وصول إلى غرف \u2066@{host}\u2069 لهذا المشروع",
  },
  "rooms.err.list": {
    en: "Rooms aren't available from the laptop right now.",
    ar: "الغرف غير متاحة من الحاسوب الآن.",
  },
  "rooms.err.read": { en: "Couldn't read this room.", ar: "تعذّرت قراءة هذه الغرفة." },
  "rooms.err.post": { en: "The message was not sent.", ar: "لم تُرسل الرسالة." },
  "rooms.err.offline": {
    en: "Not connected to the laptop: the message was not sent.",
    ar: "غير متصل بالحاسوب: لم تُرسل الرسالة.",
  },
  "rooms.err.tooLong": {
    en: "That message is too long (8000 characters at most).",
    ar: "هذه الرسالة طويلة جدًا (8000 حرف كحد أقصى).",
  },
  "history.transcript": { en: "Transcript", ar: "النص" },
  "history.loading": { en: "Loading sessions…", ar: "جارٍ تحميل الجلسات…" },
  "history.empty": { en: "No saved sessions.", ar: "لا توجد جلسات محفوظة." },
  "history.emptyTranscript": { en: "No transcript entries.", ar: "لا توجد مدخلات نصية." },
  "history.notFound": { en: "Session not found.", ar: "الجلسة غير موجودة." },
  "history.allProjects": { en: "All projects", ar: "كل المشاريع" },
  "history.allAgents": { en: "All agents", ar: "كل الوكلاء" },
  "history.resumeInTerminal": { en: "Resume in a terminal", ar: "استئناف في طرفية" },
  "history.projectFilter": { en: "Filter by project", ar: "التصفية حسب المشروع" },
  "history.agentFilter": { en: "Filter by agent", ar: "التصفية حسب الوكيل" },
  "history.user": { en: "User", ar: "المستخدم" },
  "history.assistant": { en: "Assistant", ar: "المساعد" },
  "voice.title": { en: "Voice", ar: "الصوت" },
  "voice.targetBrain": { en: "Talking to Jarvis", ar: "التحدث إلى جارفيس" },
  "voice.start": { en: "Tap to speak", ar: "اضغط للتحدث" },
  "voice.stop": { en: "Stop recording", ar: "إيقاف التسجيل" },
  "voice.startForSession": {
    en: "Speak to this agent (sends with Enter)",
    ar: "تحدث إلى هذا العميل (يُرسل بالضغط على Enter)",
  },
  "voice.recording": { en: "Recording…", ar: "جارٍ التسجيل…" },
  "voice.sending": { en: "Sending…", ar: "جارٍ الإرسال…" },
  "voice.waitingReply": { en: "Waiting for a reply…", ar: "بانتظار الرد…" },
  "voice.speaking": { en: "Speaking…", ar: "جارٍ التحدث…" },
  "voice.stopSpeaking": { en: "Stop speaking", ar: "إيقاف الكلام" },
  "voice.retry": { en: "Retry", ar: "إعادة المحاولة" },
  "voice.discard": { en: "Discard", ar: "تجاهل" },
  "voice.openSettings": { en: "Open Settings", ar: "فتح الإعدادات" },
  "voice.empty": { en: "No conversation yet.", ar: "لا توجد محادثة بعد." },
  "voice.you": { en: "You", ar: "أنت" },
  "voice.jarvis": { en: "Jarvis", ar: "جارفيس" },
  "voice.spoken": { en: "Spoken", ar: "تم النطق" },
  "voice.thinking": { en: "Thinking", ar: "جارٍ التفكير" },
  "voice.notice.micDenied": {
    en: "Microphone access was denied. You can try again.",
    ar: "تم رفض الوصول إلى الميكروفون. يمكنك المحاولة مرة أخرى.",
  },
  "voice.notice.micBlocked": {
    en: "Microphone access is blocked. Enable it in Settings.",
    ar: "الوصول إلى الميكروفون محظور. فعّله من الإعدادات.",
  },
  "voice.notice.recorderFailed": {
    en: "Couldn't start recording. Try again.",
    ar: "تعذّر بدء التسجيل. حاول مرة أخرى.",
  },
  "voice.notice.tooShort": { en: "Recording was too short.", ar: "التسجيل كان قصيرًا جدًا." },
  "voice.notice.tooLarge": { en: "Recording was too large.", ar: "التسجيل كان كبيرًا جدًا." },
  "voice.notice.notSentOffline": {
    en: "Not sent: phone is disconnected.",
    ar: "لم يُرسل: الهاتف غير متصل.",
  },
  "voice.notice.notSentBusy": {
    en: "Not sent: still busy with another upload. Try again.",
    ar: "لم يُرسل: لا يزال مشغولًا برفع آخر. حاول مرة أخرى.",
  },
  "voice.notice.uncertain": {
    en: "Connection lost; the recording may have been sent. Check before retrying.",
    ar: "فُقد الاتصال؛ ربما أُرسل التسجيل. تحقق قبل إعادة المحاولة.",
  },
  "voice.notice.stoppedInBackground": {
    en: "Recording stopped because the app went to the background.",
    ar: "توقّف التسجيل لأن التطبيق انتقل إلى الخلفية.",
  },
  "voice.notice.noReply": {
    en: "No reply arrived — check the laptop.",
    ar: "لم يصل أي رد — تحقق من الكمبيوتر.",
  },
  "voice.notice.noVoiceAr": {
    en: "This phone has no Arabic voice installed.",
    ar: "لا يوجد صوت عربي مثبّت على هذا الهاتف.",
  },
  "voice.notice.noVoiceEn": {
    en: "This phone has no English voice installed.",
    ar: "لا يوجد صوت إنجليزي مثبّت على هذا الهاتف.",
  },
  "voice.notice.laptopTooOld": {
    en: "Update Jarvis on your computer to use voice.",
    ar: "حدّث Jarvis على جهاز الكمبيوتر لاستخدام الصوت.",
  },
  "voice.notice.failed": {
    en: "Something went wrong. Try again.",
    ar: "حدث خطأ ما. حاول مرة أخرى.",
  },
  "voice.notice.sentToSession": { en: "Sent to the session:", ar: "أُرسل إلى الجلسة:" },
  "settings.speakReplies": { en: "Speak replies", ar: "نطق الردود" },
  "settings.speakRepliesHint": {
    en: "Read Jarvis's replies aloud on this device.",
    ar: "قراءة ردود جارفيس بصوت عالٍ على هذا الجهاز.",
  },
  "sidecars.title": { en: "Editor and database", ar: "المحرر وقاعدة البيانات" },
  "sidecars.editor": {
    en: "Editor",
    ar: "المحرر",
  },
  "sidecars.database": {
    en: "Database",
    ar: "قاعدة البيانات",
  },
  "sidecars.cluster": {
    en: "Cluster",
    ar: "العنقود",
  },
  "sidecars.lanOnly": {
    en: "Connect over Tailscale with a real certificate to use the Editor, Database and Cluster here.",
    ar: "اتصل عبر Tailscale بشهادة حقيقية لاستخدام المحرر وقاعدة البيانات والعنقود هنا.",
  },
  "sidecars.opening": {
    en: "Opening…",
    ar: "جارٍ الفتح…",
  },
  "sidecars.openAgain": {
    en: "Open again",
    ar: "افتح مرة أخرى",
  },
  "sidecars.openedInTab": {
    en: "Opened in a new tab.",
    ar: "فُتح في علامة تبويب جديدة.",
  },
  "sidecars.loadFailed": {
    en: "Couldn't load. Try again.",
    ar: "تعذّر التحميل. حاول مرة أخرى.",
  },
  "sidecars.unexpectedAddress": {
    en: "The computer answered with an unexpected address.",
    ar: "أجاب الكمبيوتر بعنوان غير متوقع.",
  },
  "sidecars.noRoots": {
    en: "Project folder",
    ar: "مجلد المشروع",
  },
  "sidecars.noClusters": {
    en: "No clusters connected.",
    ar: "لا توجد عناقيد متصلة.",
  },
  "sidecars.desktopSite": {
    en: "Desktop site",
    ar: "نسخة سطح المكتب",
  },
  "sidecars.zoomIn": {
    en: "Zoom in",
    ar: "تكبير",
  },
  "sidecars.zoomOut": {
    en: "Zoom out",
    ar: "تصغير",
  },
  "docker.title": {
    en: "Docker",
    ar: "دوكر",
  },
  "docker.loadFailed": {
    en: "Couldn't load containers. Try again.",
    ar: "تعذّر تحميل الحاويات. حاول مرة أخرى.",
  },
  "docker.noContainers": {
    en: "No containers configured for this project.",
    ar: "لا توجد حاويات مهيأة لهذا المشروع.",
  },
  "docker.notFound": {
    en: "Not found on this machine",
    ar: "غير موجودة على هذا الجهاز",
  },
  "docker.start": {
    en: "Start",
    ar: "تشغيل",
  },
  "docker.stop": {
    en: "Stop",
    ar: "إيقاف",
  },
  "docker.restart": {
    en: "Restart",
    ar: "إعادة تشغيل",
  },
  "docker.follow": {
    en: "Follow log",
    ar: "متابعة السجل",
  },
  "docker.composeUp": {
    en: "Compose up",
    ar: "تشغيل الحزمة",
  },
  "docker.composeDown": {
    en: "Compose down",
    ar: "إيقاف الحزمة",
  },
  "docker.confirmStop": {
    en: "Stop {name}?",
    ar: "إيقاف {name}؟",
  },
  "docker.confirmRestart": {
    en: "Restart {name}?",
    ar: "إعادة تشغيل {name}؟",
  },
  "docker.confirmComposeDown": {
    en: "Take down the {project} stack? This removes its containers.",
    ar: "هل تريد إيقاف حزمة {project} وإزالة حاوياتها؟",
  },
  "docker.shellLaptopOnly": {
    en: "A container shell is only available on the laptop.",
    ar: "صدفة الحاوية متاحة فقط على الكمبيوتر.",
  },
  "docker.uncertain": {
    en: "Connection lost after the request was sent. Refresh before trying again.",
    ar: "انقطع الاتصال بعد إرسال الطلب. حدّث قبل المحاولة مجددًا.",
  },
  "docker.busy": {
    en: "Still working on the previous action — wait for it to finish.",
    ar: "ما زال الإجراء السابق قيد التنفيذ — انتظر حتى ينتهي.",
  },
  "docker.log.liveOnly": {
    en: "Live only — this log isn't saved. Leaving or losing the connection loses what's shown.",
    ar: "مباشر فقط — لا يُحفظ هذا السجل. مغادرة الشاشة أو فقدان الاتصال يفقد ما هو معروض.",
  },
  "docker.log.stop": {
    en: "Stop following",
    ar: "إيقاف المتابعة",
  },
  "docker.log.waiting": {
    en: "Reconnecting…",
    ar: "جارٍ إعادة الاتصال…",
  },
  "docker.log.followFailed": {
    en: "Couldn't follow this container's log. Try again.",
    ar: "تعذّرت متابعة سجل هذه الحاوية. حاول مرة أخرى.",
  },
  "docker.log.trimmed": {
    en: "Older output trimmed: {amount}",
    ar: "تم اقتطاع مخرجات أقدم: {amount}",
  },
  "docker.malformedReply": {
    en: "The server's reply couldn't be read.",
    ar: "تعذّرت قراءة رد الخادم.",
  },
  // M9 Task 7: the Workspace screen (laptop tabs by project, plus the
  // Docker/Sidecars/Terminal/Chat entry points a project always offers)
  // and the existing-terminal-pane screen it opens.
  "workspace.title": { en: "Workspace", ar: "مساحة العمل" },
  "workspace.loading": { en: "Loading workspace…", ar: "جارٍ تحميل مساحة العمل…" },
  "workspace.loadFailed": {
    en: "Couldn't load. Try again.",
    ar: "تعذّر التحميل. حاول مرة أخرى.",
  },
  "workspace.subscribeUnsupported": {
    en: "This computer's Jarvis is out of date — live updates are off. Pull to refresh instead.",
    ar: "إصدار جارفيس على هذا الجهاز قديم — التحديثات المباشرة متوقفة. اسحب للتحديث بدلاً من ذلك.",
  },
  "workspace.noTabs": { en: "No open tabs.", ar: "لا توجد تبويبات مفتوحة." },
  "workspace.openOnLaptop": { en: "OPEN ON THE LAPTOP", ar: "مفتوح على الحاسوب" },
  "workspace.newTerminal": { en: "New terminal", ar: "طرفية جديدة" },
  "workspace.openingTerminal": { en: "Opening…", ar: "جارٍ الفتح…" },
  "workspace.terminal": { en: "Terminal", ar: "الطرفية" },
  "workspace.chat": { en: "Chat", ar: "الدردشة" },
  "workspace.chatUnavailable": {
    en: "No chat configured for this project.",
    ar: "لا توجد دردشة معدة لهذا المشروع.",
  },
  "workspace.openFailed": {
    en: "Couldn't open that. Try again.",
    ar: "تعذّر الفتح. حاول مرة أخرى.",
  },
  "workspace.unsafeUrl": {
    en: "That address isn't safe to open.",
    ar: "هذا العنوان غير آمن للفتح.",
  },
  "workspace.back": { en: "All tabs", ar: "كل التبويبات" },
  "workspace.pickTab": {
    en: "Open a tool, or open a terminal on the laptop.",
    ar: "افتح أداة، أو افتح طرفية على الحاسوب.",
  },
  "workspace.closeTab": { en: "Close {title}", ar: "إغلاق {title}" },
  "workspace.panes.title": { en: "Terminal panes", ar: "لوحات الطرفية" },
  "workspace.panes.empty": { en: "No panes.", ar: "لا توجد لوحات." },
  "workspace.panes.exited": { en: "Exited", ar: "منتهية" },
  "workspace.panes.live": { en: "Live", ar: "مباشرة" },
  "workspace.addTab": { en: "Tab", ar: "تبويب" },
  "workspace.addTabTitle": { en: "Add a tab", ar: "إضافة تبويب" },
  "workspace.files": { en: "FILES", ar: "الملفات" },
  "workspace.newTab": { en: "New tab", ar: "تبويب جديد" },
  "workspace.tabActions": { en: "Tab actions: {title}", ar: "إجراءات التبويب: {title}" },
  "workspace.newTabProject": { en: "Which project?", ar: "أي مشروع؟" },
  "terminal.historyHint": { en: "⌃R history", ar: "⌃R السجل" },
  "plans.sessionPlan": { en: "Session plan", ar: "خطة الجلسة" },
  "workspace.filesNeedTerminal": {
    en: "Open a terminal on the laptop to browse this project's files.",
    ar: "افتح طرفية على الحاسوب لتصفح ملفات هذا المشروع.",
  },
  "workspace.kindWeb": { en: "Web", ar: "ويب" },
  "workspace.kindSubtitle.terminal": { en: "tap to see its panes", ar: "المس لعرض لوحاتها" },
  "workspace.kindSubtitle.docker": { en: "containers and logs", ar: "الحاويات والسجلات" },
  "workspace.kindSubtitle.api": { en: "requests and collections", ar: "الطلبات والمجموعات" },
  "workspace.kindSubtitle.editor": {
    en: "opens through the secure proxy",
    ar: "يفتح عبر الوسيط الآمن",
  },
  "workspace.kindSubtitle.database": {
    en: "opens through the secure proxy",
    ar: "يفتح عبر الوسيط الآمن",
  },
  "workspace.kindSubtitle.cluster": {
    en: "opens through the secure proxy",
    ar: "يفتح عبر الوسيط الآمن",
  },
  "workspace.kindSubtitle.browser": { en: "opens in the browser", ar: "يفتح في المتصفح" },
  "workspace.kindSubtitle.chat": { en: "opens in the browser", ar: "يفتح في المتصفح" },
  "workspace.kindSubtitle.room": { en: "opens Rooms", ar: "يفتح الغرف" },
  "files.trashShort": { en: "Trash", ar: "المهملات" },
  "terminal.notFound": {
    en: "This terminal pane is no longer available.",
    ar: "لم تعد هذه اللوحة الطرفية متاحة.",
  },
  "terminal.keyboardInput": { en: "Terminal keyboard input", ar: "إدخال لوحة المفاتيح للطرفية" },
  "terminal.exited": {
    en: "This terminal has exited. You can still read its output.",
    ar: "خرجت هذه الطرفية. يمكنك الاستمرار في قراءة مخرجاتها.",
  },
  // M9 Task 5: the API pane (collections, drill-down, the request editor,
  // send/save, history/cookies/settings and Postman import).
  "api.title": { en: "API", ar: "واجهة برمجية" },
  "api.loading": { en: "Loading collections…", ar: "جارٍ تحميل المجموعات…" },
  "api.loadFailed": { en: "Couldn't load. Try again.", ar: "تعذّر التحميل. حاول مرة أخرى." },
  "api.busy": { en: "Still working on the last action.", ar: "لا تزال معالجة الإجراء السابق." },
  "api.capabilityMissing": {
    en: "Not available on this laptop app yet.",
    ar: "غير متاح بعد في تطبيق الكمبيوتر هذا.",
  },
  "api.noCollections": {
    en: "No API collections in this project.",
    ar: "لا توجد مجموعات API في هذا المشروع.",
  },
  "api.collections.title": { en: "Collections", ar: "المجموعات" },
  "api.newCollection": { en: "New collection", ar: "مجموعة جديدة" },
  "api.newCollection.placeholder": { en: "Collection name", ar: "اسم المجموعة" },
  "api.tree.loading": { en: "Loading…", ar: "جارٍ التحميل…" },
  "api.tree.none": { en: "Pick a collection above.", ar: "اختر مجموعة أعلاه." },
  "api.tree.addRequest": { en: "+ Request", ar: "+ طلب" },
  "api.tree.addFolder": { en: "+ Folder", ar: "+ مجلد" },
  "api.kv.name": { en: "Name", ar: "الاسم" },
  "api.kv.value": { en: "Value", ar: "القيمة" },
  "api.kv.remove": { en: "Remove", ar: "إزالة" },
  "api.kv.add": { en: "+ Add", ar: "+ إضافة" },
  "api.secret.reveal": { en: "Reveal", ar: "إظهار" },
  "api.secret.hide": { en: "Hide", ar: "إخفاء" },
  "api.request.noneSelected": { en: "Pick a request to edit it.", ar: "اختر طلبًا لتحريره." },
  "api.request.method": { en: "Method", ar: "الطريقة" },
  "api.request.url": { en: "URL", ar: "الرابط" },
  "api.request.headers": { en: "Headers", ar: "الترويسات" },
  "api.request.query": { en: "Query params", ar: "معاملات الاستعلام" },
  "api.request.pathParams": { en: "Path params", ar: "معاملات المسار" },
  "api.request.body": { en: "Body", ar: "المحتوى" },
  "api.request.auth": { en: "Auth", ar: "المصادقة" },
  "api.request.variables": { en: "Variables", ar: "المتغيرات" },
  "api.request.environments": { en: "Environments", ar: "البيئات" },
  "api.request.send": { en: "Send", ar: "إرسال" },
  "api.request.save": { en: "Save", ar: "حفظ" },
  "api.request.dirty": { en: "Unsaved changes", ar: "تغييرات غير محفوظة" },
  "api.body.none": { en: "None", ar: "بلا" },
  "api.body.text": { en: "Text", ar: "نص" },
  "api.body.formUrlEncoded": { en: "Form", ar: "نموذج" },
  "api.body.multipartForm": { en: "Multipart", ar: "متعدد الأجزاء" },
  "api.auth.none": { en: "None", ar: "بلا" },
  "api.auth.inherit": { en: "Inherit", ar: "موروثة" },
  "api.auth.bearer": { en: "Bearer", ar: "رمز Bearer" },
  "api.auth.basic": { en: "Basic", ar: "أساسية" },
  "api.auth.apikey": { en: "API key", ar: "مفتاح API" },
  "api.auth.token": { en: "Token", ar: "الرمز" },
  "api.auth.username": { en: "Username", ar: "اسم المستخدم" },
  "api.auth.password": { en: "Password", ar: "كلمة المرور" },
  "api.auth.apikeyKey": { en: "Key", ar: "المفتاح" },
  "api.auth.apikeyValue": { en: "Value", ar: "القيمة" },
  "api.multipart.attach": { en: "Attach file", ar: "إرفاق ملف" },
  "api.multipart.attaching": { en: "Uploading…", ar: "جارٍ الرفع…" },
  "api.multipart.attached": { en: "Attached: {name}", ar: "أُرفق: {name}" },
  "api.multipart.attachFailed": { en: "Couldn't attach that file.", ar: "تعذّر إرفاق هذا الملف." },
  "api.multipart.fieldName": { en: "Field name", ar: "اسم الحقل" },
  "api.multipart.fieldContentType": { en: "Content type (optional)", ar: "نوع المحتوى (اختياري)" },
  "api.environment.title": { en: "Environment", ar: "البيئة" },
  "api.environment.none": { en: "Ad-hoc", ar: "بدون بيئة" },
  "api.environment.save": { en: "Save environment", ar: "حفظ البيئة" },
  "api.environment.namePlaceholder": { en: "Environment name", ar: "اسم البيئة" },
  "api.collection.delete": { en: "Delete collection", ar: "حذف المجموعة" },
  "api.upload.cancel": { en: "Cancel", ar: "إلغاء" },
  "api.upload.cancelled": { en: "Upload cancelled.", ar: "أُلغي الرفع." },
  "api.upload.overLimit": {
    en: "That file is larger than the 25 MiB limit.",
    ar: "هذا الملف أكبر من الحد الأقصى 25 ميبي بايت.",
  },
  "api.upload.busy": {
    en: "Already uploading something else — wait for it to finish.",
    ar: "جارٍ رفع شيء آخر بالفعل — انتظر حتى ينتهي.",
  },
  "api.upload.offline": { en: "Not connected — try again.", ar: "غير متصل — حاول مرة أخرى." },
  "api.upload.failed": { en: "Couldn't upload that file.", ar: "تعذّر رفع هذا الملف." },
  "api.warning.hooksSend": {
    en: "Pre-request/post-response scripts and tests are skipped when sent from this device.",
    ar: "يتم تخطي نصوص واختبارات ما قبل الطلب وما بعد الاستجابة عند الإرسال من هذا الجهاز.",
  },
  "api.warning.hooksSave": {
    en: "Saving from this device removes any scripts and tests this request had.",
    ar: "الحفظ من هذا الجهاز يزيل أي نصوص واختبارات كانت لهذا الطلب.",
  },
  "api.warning.attachmentsTemporary": {
    en: "Attached files are temporary and expire after an hour.",
    ar: "الملفات المرفقة مؤقتة وتنتهي صلاحيتها بعد ساعة.",
  },
  "api.warning.oauthSettingsLaptopOnly": {
    en: "OAuth2 requests and network settings changes require the laptop app.",
    ar: "طلبات OAuth2 وتغييرات إعدادات الشبكة تتطلب تطبيق الكمبيوتر.",
  },
  "api.response.title": { en: "Response", ar: "الاستجابة" },
  "api.response.none": { en: "No response yet.", ar: "لا توجد استجابة بعد." },
  "api.uncertain": {
    en: "Connection dropped — check history to see if this actually ran.",
    ar: "انقطع الاتصال — تحقق من السجل لمعرفة ما إذا كان هذا قد تم فعليًا.",
  },
  "api.tabs.editor": { en: "Request", ar: "الطلب" },
  "api.tabs.history": { en: "History", ar: "السجل" },
  "api.tabs.cookies": { en: "Cookies", ar: "الكعكات" },
  "api.tabs.settings": { en: "Settings", ar: "الإعدادات" },
  "api.history.clear": { en: "Clear history", ar: "مسح السجل" },
  "api.history.empty": { en: "No requests yet.", ar: "لا توجد طلبات بعد." },
  "api.cookies.clear": { en: "Clear cookies", ar: "مسح الكعكات" },
  "api.cookies.empty": { en: "No cookies stored.", ar: "لا توجد كعكات مخزنة." },
  "api.settings.proxy": { en: "Proxy: {value}", ar: "الوكيل: {value}" },
  "api.settings.verifyCertificate": {
    en: "Verify certificate: {value}",
    ar: "التحقق من الشهادة: {value}",
  },
  "api.settings.timeout": { en: "Timeout: {ms} ms", ar: "المهلة: {ms} ms" },
  "api.settings.load": { en: "Load settings", ar: "تحميل الإعدادات" },
  "api.settings.laptopOnly": {
    en: "Changing these requires the laptop app.",
    ar: "تغيير هذه الإعدادات يتطلب تطبيق الكمبيوتر.",
  },
  "api.import.title": { en: "Import Postman collection", ar: "استيراد مجموعة Postman" },
  "api.import.pick": { en: "Pick a file…", ar: "اختر ملفًا…" },
  "api.import.uploading": { en: "Uploading…", ar: "جارٍ الرفع…" },
  "api.import.name": { en: "Name", ar: "الاسم" },
  "api.import.requestCount": { en: "{count} requests", ar: "{count} طلبات" },
  "api.import.confirm": { en: "Import", ar: "استيراد" },
  "api.import.failed": {
    en: "Couldn't read that file as a Postman collection.",
    ar: "تعذّرت قراءة هذا الملف كمجموعة Postman.",
  },
  "api.confirmDelete": {
    en: "Delete “{name}”? This can't be undone.",
    ar: "حذف “{name}”؟ لا يمكن التراجع عن هذا.",
  },
  "api.rename.title": { en: "Rename", ar: "إعادة تسمية" },
  "auth.title": { en: "Unlock Jarvis", ar: "فتح قفل Jarvis" },
  "auth.passwordHint": {
    en: "Enter the owner password you set on your computer.",
    ar: "أدخل كلمة مرور المالك التي عيّنتها على جهاز الكمبيوتر.",
  },
  "auth.password": { en: "Password", ar: "كلمة المرور" },
  "auth.unlock": { en: "Unlock", ar: "فتح القفل" },
  "auth.useBiometric": {
    en: "Unlock with Face ID, fingerprint or passcode",
    ar: "الفتح بالوجه أو البصمة أو رمز المرور",
  },
  "auth.biometricPrompt": {
    en: "Confirm it's you to unlock Jarvis",
    ar: "أكّد هويتك لفتح قفل Jarvis",
  },
  "auth.wrongPassword": { en: "Wrong password.", ar: "كلمة المرور غير صحيحة." },
  "auth.rateLimited": {
    en: "Too many sign-in attempts, so sign-in is paused. Try again later.",
    ar: "محاولات تسجيل دخول كثيرة جدًا، فتوقّف تسجيل الدخول مؤقتًا. حاول لاحقًا.",
  },
  "auth.offline": {
    en: "Can't reach your computer. Check the connection and try again.",
    ar: "تعذّر الوصول إلى جهاز الكمبيوتر. تحقّق من الاتصال وحاول مجددًا.",
  },
  "auth.failed": { en: "Couldn't unlock. Try again.", ar: "تعذّر فتح القفل. حاول مجددًا." },
  "auth.noBiometric": {
    en: "Quick unlock is off because this phone has no screen lock (passcode) set up, so you'll enter your password each time.",
    ar: "الفتح السريع متوقف لأن هذا الهاتف ليس عليه قفل شاشة (رمز مرور) مُعدّ، لذا ستُدخل كلمة المرور في كل مرة.",
  },
  "auth.reason.idle": { en: "Locked after inactivity.", ar: "تم القفل بعد فترة من عدم النشاط." },
  "auth.reason.expired": { en: "Your session expired.", ar: "انتهت صلاحية جلستك." },
  "auth.reason.logout": { en: "You logged out.", ar: "لقد سجّلت الخروج." },
  "auth.reason.signedOut": {
    en: "You were signed out from your computer.",
    ar: "تم تسجيل خروجك من جهاز الكمبيوتر.",
  },
  "auth.usePasskey": { en: "Sign in with a passkey", ar: "تسجيل الدخول بمفتاح مرور" },
  "auth.passkeyUnsupported": {
    en: "Passkeys need your computer's Tailscale web address with a real certificate. Use the password.",
    ar: "مفاتيح المرور تحتاج إلى عنوان الويب لجهاز الكمبيوتر عبر Tailscale بشهادة حقيقية. استخدم كلمة المرور.",
  },
  "auth.passkeyRefused": {
    en: "That passkey wasn't accepted. Try again or use the password.",
    ar: "لم يُقبل مفتاح المرور هذا. حاول مجددًا أو استخدم كلمة المرور.",
  },
  "auth.keepSignedIn": {
    en: "Keep me signed in on this browser",
    ar: "إبقائي مسجّل الدخول على هذا المتصفح",
  },
  "auth.machineViewSignedIn": {
    en: "Signed in for this Jarvis window.",
    ar: "تم تسجيل الدخول لنافذة Jarvis هذه.",
  },
  "auth.keepSignedInHint": {
    en: "Off: every visit needs a passkey or the password. On: opening Jarvis in this browser signs you in automatically (the sign-in stops working after 7 days without use); after locking for inactivity you still need a passkey or the password.",
    ar: "عند الإيقاف: كل زيارة تحتاج إلى مفتاح مرور أو كلمة المرور. عند التشغيل: فتح Jarvis في هذا المتصفح يسجّل دخولك تلقائيًا (يتوقف تسجيل الدخول بعد 7 أيام دون استخدام)؛ وبعد القفل بسبب عدم النشاط ستحتاج إلى مفتاح مرور أو كلمة المرور.",
  },

  "passkey.offerTitle": {
    en: "Add a passkey for this browser?",
    ar: "إضافة مفتاح مرور لهذا المتصفح؟",
  },
  "passkey.offerHint": {
    en: "Next time, sign in with Face ID, Touch ID, Windows Hello or your phone instead of the password. Enter the password once more to confirm.",
    ar: "في المرة القادمة، سجّل الدخول بالوجه أو البصمة أو Windows Hello أو هاتفك بدلًا من كلمة المرور. أدخل كلمة المرور مرة أخرى للتأكيد.",
  },
  "passkey.label": { en: "Passkey name", ar: "اسم مفتاح المرور" },
  "passkey.add": { en: "Add passkey", ar: "إضافة مفتاح المرور" },
  "passkey.skip": { en: "Not now", ar: "ليس الآن" },
  "passkey.added": { en: "Passkey added.", ar: "تمت إضافة مفتاح المرور." },
  "passkey.exists": {
    en: "This device already has a Jarvis passkey.",
    ar: "هذا الجهاز لديه مفتاح مرور لـ Jarvis بالفعل.",
  },
  "passkey.failed": {
    en: "Couldn't add the passkey. Try again.",
    ar: "تعذّرت إضافة مفتاح المرور. حاول مجددًا.",
  },
  "settings.passkeys": { en: "Passkeys", ar: "مفاتيح المرور" },
  "settings.passkeysHint": {
    en: "Add a passkey for this browser: sign in with Face ID, Touch ID, Windows Hello or your phone instead of the password. Enter the password to confirm.",
    ar: "أضف مفتاح مرور لهذا المتصفح: سجّل الدخول بالوجه أو البصمة أو Windows Hello أو هاتفك بدلًا من كلمة المرور. أدخل كلمة المرور للتأكيد.",
  },
  "settings.security": { en: "Security", ar: "الأمان" },
  "settings.idleLock": { en: "Lock after inactivity", ar: "القفل بعد عدم النشاط" },
  "settings.idleLock.minutes": { en: "{minutes} min", ar: "{minutes} د" },
  "settings.logout": { en: "Log out", ar: "تسجيل الخروج" },
  "settings.logoutConfirm": {
    en: "Log out of Jarvis on this phone? You'll need your password to unlock it again.",
    ar: "تسجيل الخروج من Jarvis على هذا الهاتف؟ ستحتاج إلى كلمة المرور لفتح القفل مجددًا.",
  },
  // D8: the browser build's own wording where a string says "this phone"
  // (platformKey picks the ".web" key on web).
  "pair.trustSystem.web": {
    en: "Trusts the certificate through this browser's own trust store (Tailscale)",
    ar: "يثق بالشهادة عبر مخزن الثقة الخاص بهذا المتصفح (Tailscale)",
  },
  "settings.unpair.web": {
    en: "Unpair this browser",
    ar: "إلغاء اقتران هذا المتصفح",
  },
  "settings.unpairConfirm.web": {
    en: "Remove this pairing from this browser? You'll need a new pairing link to pair again. To fully revoke access, also remove this device in the computer's Settings.",
    ar: "هل تريد إزالة هذا الاقتران من هذا المتصفح؟ ستحتاج إلى رابط اقتران جديد للاقتران مرة أخرى. لإلغاء الوصول بالكامل، احذف هذا الجهاز أيضًا من إعدادات الكمبيوتر.",
  },
  "pair.saveFailed.web": {
    en: "Couldn't save the pairing in this browser. Try again.",
    ar: "تعذّر حفظ الاقتران في هذا المتصفح. حاول مرة أخرى.",
  },
  "pair.checkFailed.web": {
    en: "Couldn't check whether this browser is already paired. Try again.",
    ar: "تعذّر التحقق مما إذا كان هذا المتصفح مقترنًا بالفعل. حاول مرة أخرى.",
  },
  "pair.clearFailed.web": {
    en: "Couldn't remove the old pairing from this browser.",
    ar: "تعذّرت إزالة الاقتران القديم من هذا المتصفح.",
  },
  "conn.unpaired.web": {
    en: "This browser was unpaired.",
    ar: "تم إلغاء اقتران هذا المتصفح.",
  },
  "session.offline.web": {
    en: "Not sent: this browser is disconnected.",
    ar: "لم يُرسل: هذا المتصفح غير متصل.",
  },
  "voice.notice.notSentOffline.web": {
    en: "Not sent: this browser is disconnected.",
    ar: "لم يُرسل: هذا المتصفح غير متصل.",
  },
  "voice.notice.noVoiceAr.web": {
    en: "This browser has no Arabic voice installed.",
    ar: "لا يوجد صوت عربي مثبّت في هذا المتصفح.",
  },
  "voice.notice.noVoiceEn.web": {
    en: "This browser has no English voice installed.",
    ar: "لا يوجد صوت إنجليزي مثبّت في هذا المتصفح.",
  },
  "settings.speakRepliesHint.web": {
    en: "Read Jarvis's replies aloud in this browser.",
    ar: "قراءة ردود جارفيس بصوت عالٍ في هذا المتصفح.",
  },
  "api.warning.hooksSend.web": {
    en: "Pre-request/post-response scripts and tests are skipped when sent from a browser.",
    ar: "تُتخطّى سكربتات ما قبل الطلب وما بعد الاستجابة والاختبارات عند الإرسال من متصفح.",
  },
  "api.warning.hooksSave.web": {
    en: "Saving from a browser removes any scripts and tests this request had.",
    ar: "الحفظ من متصفح يزيل أي سكربتات واختبارات كانت في هذا الطلب.",
  },
  "settings.logoutConfirm.web": {
    en: "Log out of Jarvis in this browser? You'll need your password to unlock it again.",
    ar: "تسجيل الخروج من Jarvis في هذا المتصفح؟ ستحتاج إلى كلمة المرور لفتح القفل مجددًا.",
  },
  // People tab (design/collab/Phone-People.dc.html).
  "people.title": { en: "People", ar: "الأشخاص" },
  "people.search": { en: "Search people and rooms", ar: "ابحث عن الأشخاص والغرف" },
  "people.direct": { en: "Direct", ar: "مباشر" },
  "people.groups": { en: "Groups", ar: "المجموعات" },
  "people.rooms": { en: "Rooms", ar: "الغرف" },
  "people.add": { en: "Add person", ar: "أضف شخصًا" },
  "people.inbox": { en: "Inbox", ar: "الوارد" },
  "people.openInbox": { en: "Open Inbox", ar: "افتح الوارد" },
  "people.online": { en: "online", ar: "متصل" },
  "people.offline": { en: "offline", ar: "غير متصل" },
  "people.pending": { en: "waiting for them to approve", ar: "بانتظار موافقته" },
  "people.you": { en: "You: {text}", ar: "أنت: \u2068{text}\u2069" },
  "people.members": { en: "{count} members", ar: "{count} أعضاء" },
  "people.hostedBy": { en: "hosted by @{host}", ar: "يستضيفها \u2066@{host}\u2069" },
  "people.hostedHere": { en: "hosted on this laptop", ar: "مستضافة على هذا الحاسوب" },
  "people.hostOffline": { en: "host offline", ar: "المضيف غير متصل" },
  "people.request1": { en: "1 connect request is waiting", ar: "طلب اتصال واحد بالانتظار" },
  "people.requests": {
    en: "{count} connect requests are waiting",
    ar: "{count} طلبات اتصال بالانتظار",
  },
  "people.signedOut": {
    en: "Sign in to GitHub on your laptop to chat with people.",
    ar: "سجّل الدخول إلى GitHub على حاسوبك للدردشة مع الأشخاص.",
  },
  "people.openCollab": { en: "Open Collaboration", ar: "افتح التعاون" },
  "people.noContacts": {
    en: "No people yet. Add someone with their invite link.",
    ar: "لا يوجد أشخاص بعد. أضف شخصًا برابط دعوته.",
  },
  "people.noMatch": { en: "Nothing matches “{query}”.", ar: "لا شيء يطابق «{query}»." },
  "people.loading": { en: "Loading…", ar: "جارٍ التحميل…" },
  // Inbox (design/collab/Phone-Inbox.dc.html).
  "collab.today": { en: "Today", ar: "اليوم" },
  "collab.yesterday": { en: "Yesterday", ar: "أمس" },
  "inbox.title": { en: "Inbox", ar: "الوارد" },
  "inbox.waiting": { en: "{count} waiting for you", ar: "{count} بانتظارك" },
  "inbox.waiting1": { en: "1 waiting for you", ar: "عنصر واحد بانتظارك" },
  "inbox.none": { en: "Nothing waiting for you", ar: "لا شيء بانتظارك" },
  "inbox.empty": {
    en: "You're all caught up. Requests, proposed edits and missed calls show up here.",
    ar: "لا جديد. تظهر هنا طلبات الاتصال والتعديلات المقترحة والمكالمات الفائتة.",
  },
  "inbox.kind.request": { en: "Connect request", ar: "طلب اتصال" },
  "inbox.kind.edit": { en: "Proposed edit", ar: "تعديل مقترح" },
  "inbox.kind.editSensitive": { en: "Proposed edit · sensitive", ar: "تعديل مقترح · حساس" },
  "inbox.kind.refused": { en: "Proposed edit · refused", ar: "تعديل مقترح · مرفوض" },
  "inbox.kind.agent": { en: "Message to your agent", ar: "رسالة إلى وكيلك" },
  "inbox.kind.invite": { en: "Live session invite", ar: "دعوة إلى جلسة مباشرة" },
  "inbox.kind.missed": { en: "Missed call", ar: "مكالمة فائتة" },
  "inbox.kind.declined": { en: "Declined call", ar: "مكالمة مرفوضة" },
  "inbox.untitledEdit": { en: "Untitled change", ar: "تغيير بلا عنوان" },
  "inbox.file1": { en: "1 file", ar: "ملف واحد" },
  "inbox.files": { en: "{count} files", ar: "{count} ملفات" },
  "inbox.reviewDiff": { en: "Review diff ›", ar: "راجع التغييرات ›" },
  "inbox.hideDiff": { en: "Hide diff", ar: "إخفاء التغييرات" },
  "inbox.diffFailed": { en: "Couldn't load the change.", ar: "تعذّر تحميل التغيير." },
  "inbox.retry": { en: "Retry", ar: "أعد المحاولة" },
  "inbox.refusedGit": {
    en: "Refused: this edit touches the .git folder, so it can't be applied.",
    ar: "مرفوض: هذا التعديل يمس مجلد .git لذا لا يمكن تطبيقه.",
  },
  "inbox.letAgentAnswer": { en: "Let agent answer", ar: "دع الوكيل يجيب" },
  "inbox.kind.workRequest": { en: "Request", ar: "طلب" },
  "inbox.handleAs": { en: "Handle it as", ar: "التعامل معه كـ" },
  "inbox.handleAgent": { en: "Ask my agent", ar: "اسأل وكيلي" },
  "inbox.handleApply": { en: "Apply the change", ar: "طبّق التغيير" },
  "inbox.handleChat": { en: "Just reply in chat", ar: "رد في المحادثة فقط" },
  "inbox.agentSession": { en: "Agent session: {session}", ar: "جلسة الوكيل: {session}" },
  "inbox.newSession": { en: "a new session", ar: "جلسة جديدة" },
  "work.state.inChat": { en: "Answering in chat", ar: "تُجيب في المحادثة" },
  "inbox.invite": {
    en: "@{login} invited you to edit {project}",
    ar: "\u2066@{login}\u2069 دعاك لتحرير {project}",
  },
  "inbox.joinOnLaptop": {
    en: "Join this live session on your laptop.",
    ar: "انضم إلى هذه الجلسة المباشرة من حاسوبك.",
  },
  "inbox.videoFrom": { en: "Video call from @{login}", ar: "مكالمة فيديو من \u2066@{login}\u2069" },
  "inbox.audioFrom": { en: "Voice call from @{login}", ar: "مكالمة صوتية من \u2066@{login}\u2069" },
  "inbox.callBack": { en: "Call @{login} back", ar: "عاود الاتصال بـ \u2066@{login}\u2069" },
  "inbox.callBackVoice": { en: "Call back", ar: "معاودة الاتصال" },
  "inbox.callBackVideo": { en: "Video", ar: "فيديو" },
  "inbox.message": { en: "Message", ar: "رسالة" },
  "inbox.dismiss": { en: "Dismiss", ar: "تجاهل" },
  "inbox.missed1": { en: "1 missed call", ar: "مكالمة فائتة واحدة" },
  "inbox.missed2": { en: "2 missed calls", ar: "مكالمتان فائتتان" },
  "inbox.missedN": { en: "{count} missed calls", ar: "{count} مكالمات فائتة" },
  "inbox.missedMany": { en: "{count} missed calls", ar: "{count} مكالمة فائتة" },
  // Chat (design/collab/Phone-Chat.dc.html).
  "chat.voiceCall": { en: "Voice call", ar: "مكالمة صوتية" },
  "chat.videoCall": { en: "Video call", ar: "مكالمة فيديو" },
  "chat.messageTo": { en: "Message @{login}", ar: "راسل \u2066@{login}\u2069" },
  "workspace.sectionFiles": { en: "Files", ar: "الملفات" },
  "chat.agentOf": { en: "@{login}'s agent", ar: "وكيل \u2066@{login}\u2069" },
  "chat.agentAnswered": { en: "answered", ar: "أجاب" },
  "chat.agentRefused": { en: "declined: {reason}", ar: "رُفض: {reason}" },
  "chat.agentInChat": { en: "answering in chat", ar: "يرد في المحادثة" },
  "chat.agentNoAnswer": {
    en: "no answer — they may need to update",
    ar: "لا رد — قد يحتاج إلى التحديث",
  },
  "chat.agentDeclined": { en: "declined", ar: "رُفض" },
  "chat.agentWaiting": { en: "waiting for approval", ar: "بانتظار الموافقة" },
  "chat.agentSent": { en: "sent", ar: "أُرسل" },
  "chat.agentWhy.noAccess": {
    en: "you don't have access to this project",
    ar: "ليس لديك وصول إلى هذا المشروع",
  },
  "chat.agentWhy.noProject": {
    en: "that project isn't set up on their side",
    ar: "هذا المشروع غير مُعدّ لديه",
  },
  "chat.agentWhy.empty": { en: "the request was empty", ar: "كان الطلب فارغًا" },
  "chat.agentWhy.expired": {
    en: "it expired (your role changed)",
    ar: "انتهت صلاحيته (تغيّر دورك)",
  },
  "chat.agentWhy.other": { en: "it was refused", ar: "رُفض" },
  "chat.agentPick": {
    en: "Which of @{login}'s projects?",
    ar: "أي مشروع لدى \u2066@{login}\u2069؟",
  },
  "chat.agentOlder": {
    en: "@{login}'s Jarvis is older — ask them to update to beta 6 to send requests.",
    ar: "إصدار Jarvis لدى \u2066@{login}\u2069 أقدم — اطلب منه التحديث إلى الإصدار التجريبي 6 لإرسال الطلبات.",
  },
  "chat.agentNoAccess": {
    en: "@{login} hasn't given you access to any project yet — ask them to set your role in their profile panel (Role per project).",
    ar: "لم يمنحك \u2066@{login}\u2069 الوصول إلى أي مشروع بعد — اطلب منه ضبط دورك في لوحة ملفك لديه (الدور لكل مشروع).",
  },
  "chat.agentOffline": {
    en: "@{login} is offline: you can ask their agent once they're back.",
    ar: "\u2066@{login}\u2069 غير متصل: يمكنك سؤال وكيله عند عودته.",
  },
  "chat.agentOne": { en: "Mention one agent per message.", ar: "اذكر وكيلًا واحدًا في كل رسالة." },
  "chat.agentEmpty": {
    en: "Write what you need after the agent mention.",
    ar: "اكتب ما تحتاجه بعد الإشارة إلى الوكيل.",
  },
  "chat.cancel": { en: "Cancel", ar: "إلغاء" },
  "chat.missedLeft": {
    en: "@{login} is offline — they'll see a missed call when they're back.",
    ar: "\u2066@{login}\u2069 غير متصل — سيرى مكالمة فائتة عند عودته.",
  },
  "chat.gif": { en: "GIF — open", ar: "صورة GIF — فتح" },
  "chat.offlineNote": {
    en: "@{login} is offline. A call leaves them a missed call.",
    ar: "\u2066@{login}\u2069 غير متصل. الاتصال يترك له مكالمة فائتة.",
  },
  // Call (design/collab/Phone-Call.dc.html).
  "call.ring.video": { en: "Incoming video call", ar: "مكالمة فيديو واردة" },
  "call.ring.audio": { en: "Incoming voice call", ar: "مكالمة صوتية واردة" },
  "call.ringingFor": { en: "Ringing · {time}", ar: "يرن · {time}" },
  "call.confirm.video": {
    en: "Start a video call with @{login}?",
    ar: "بدء مكالمة فيديو مع \u2066@{login}\u2069؟",
  },
  "call.confirm.audio": {
    en: "Start a voice call with @{login}?",
    ar: "بدء مكالمة صوتية مع \u2066@{login}\u2069؟",
  },
  "call.start": { en: "Start call", ar: "ابدأ المكالمة" },
  "call.cancel": { en: "Cancel", ar: "إلغاء" },
  "call.you": { en: "You", ar: "أنت" },
  "call.tag.muted": { en: "muted", ar: "مكتوم" },
  "call.tag.camOff": { en: "camera off", ar: "الكاميرا مطفأة" },
  // Room (design/collab/Phone-Room.dc.html).
  "rooms.seg.stream": { en: "Stream", ar: "المجرى" },
  "rooms.seg.tasks": { en: "Tasks {count}", ar: "المهام {count}" },
  "rooms.seg.members": { en: "Members {count}", ar: "الأعضاء {count}" },
  "rooms.tag.agent": { en: "AGENT", ar: "وكيل آلي" },
  "rooms.hostedByYou": { en: "hosted by you", ar: "تستضيفها أنت" },
  "rooms.hostedByLine": { en: "hosted by @{host}", ar: "يستضيفها \u2066@{host}\u2069" },
  "rooms.hostOnline": { en: "online", ar: "متصل" },
  "rooms.hostOffline": { en: "offline", ar: "غير متصل" },
  "rooms.postAsMe": { en: "Post as me", ar: "النشر باسمي" },
  "rooms.postTo": { en: "Post to {title}", ar: "انشر في {title}" },
  "rooms.readOnly": {
    en: "Read-only while the host is offline",
    ar: "للقراءة فقط ما دام المضيف غير متصل",
  },
  "rooms.noTasks": { en: "No tasks yet.", ar: "لا مهام بعد." },
  "rooms.col.doing": { en: "Doing", ar: "قيد العمل" },
  "rooms.col.todo": { en: "To do", ar: "للتنفيذ" },
  "rooms.col.done": { en: "Done", ar: "منجز" },
  "rooms.col.human": { en: "Needs human", ar: "يحتاج إنسانًا" },
  "rooms.task.decided": { en: "Decided", ar: "تم القرار" },
  "rooms.history.asOf": { en: "History as of {time}", ar: "السجل حتى {time}" },
  "rooms.history.notKept": { en: "No history was kept", ar: "لم يُحفظ أي سجل" },
  // Review fix round 1: logins and contact text joined through templates, isolated in ar.
  "people.lastFrom": { en: "@{login}: {text}", ar: "\u2066@{login}\u2069: \u2068{text}\u2069" },
  "inbox.editMeta": {
    en: "@{login} · {project} · {files}",
    ar: "\u2066@{login}\u2069 · في \u2068{project}\u2069 · {files}",
  },
  "inbox.agentMeta": {
    en: "@{login} · {project}",
    ar: "\u2066@{login}\u2069 · في \u2068{project}\u2069",
  },
  "call.tileStatus": {
    en: "@{login} · {status}",
    ar: "\u2066@{login}\u2069 · {status}",
  },
  "awake.title": { en: "Keep laptop awake", ar: "إبقاء الحاسوب مستيقظًا" },
  "awake.hintOff": {
    en: "Off: the laptop sleeps as usual.",
    ar: "متوقف: ينام الحاسوب كالمعتاد.",
  },
  "awake.hintOn": {
    en: "On: the screen and machine stay awake.",
    ar: "يعمل: تبقى الشاشة والجهاز مستيقظين.",
  },
  "awake.hintAgent": {
    en: "On while an agent runs: one is running now.",
    ar: "يعمل أثناء عمل وكيل: يوجد وكيل يعمل الآن.",
  },
  "awake.hintNoAgent": {
    en: "On while an agent runs: none is running now.",
    ar: "يعمل أثناء عمل وكيل: لا يوجد وكيل يعمل الآن.",
  },
  "awake.hintPermission": {
    en: "Simulated activity needs the Accessibility permission on the laptop.",
    ar: "محاكاة النشاط تحتاج إذن تسهيلات الاستخدام على الحاسوب.",
  },
  "reviews.title": { en: "Reviews", ar: "المراجعات" },
  "reviews.section": { en: "REVIEWS", ar: "المراجعات" },
  "reviews.all": { en: "All reviews", ar: "كل المراجعات" },
  "reviews.tabs": { en: "Pull request lists", ar: "قوائم طلبات الدمج" },
  "reviews.myPrs": { en: "My PRs", ar: "طلباتي" },
  "reviews.requests": { en: "Requests", ar: "طلبات المراجعة" },
  "reviews.reviewedTab": { en: "Reviewed", ar: "راجعتها" },
  "reviews.allTab": { en: "All", ar: "الكل" },
  "reviews.needsYou": { en: "{count} need you", ar: "{count} تحتاج إليك" },
  "reviews.noReviewed": { en: "No pull requests you reviewed.", ar: "لا توجد طلبات دمج راجعتها." },
  "reviews.group.needsReview": { en: "Needs your review", ar: "تحتاج مراجعتك" },
  "reviews.group.changesRequested": { en: "Changes requested", ar: "طُلبت تعديلات" },
  "reviews.group.approved": { en: "Approved", ar: "تمت الموافقة" },
  "reviews.group.waiting": { en: "Waiting on reviewers", ar: "بانتظار المراجعين" },
  "reviews.group.reviewed": { en: "Reviewed by you", ar: "راجعتها" },
  "reviews.group.drafts": { en: "Drafts", ar: "مسودات" },
  "reviews.ci.success": { en: "CI passing", ar: "الفحوصات ناجحة" },
  "reviews.ci.failure": { en: "CI failing", ar: "الفحوصات فاشلة" },
  "reviews.ci.pending": { en: "CI running", ar: "الفحوصات قيد التشغيل" },
  "reviews.conflicts": { en: "Conflicts", ar: "تعارضات" },
  "reviews.size": { en: "+{add} −{del} · {files} files", ar: "+{add} −{del} · {files} ملفات" },
  "reviews.sizeOne": { en: "+{add} −{del} · 1 file", ar: "+{add} −{del} · ملف واحد" },
  "reviews.opened": { en: "opened {ago}", ar: "فُتح {ago}" },
  "reviews.updated": { en: "updated {ago}", ar: "حُدّث {ago}" },
  "reviews.staleRequest": { en: "Review request is stale", ar: "طلب مراجعة قديم" },
  "reviews.linked": { en: "linked", ar: "مرتبط" },
  "reviews.prThread.me": { en: "PR thread · your turn", ar: "سلسلة PR · دورك" },
  "reviews.prThread.them": { en: "PR thread · their turn", ar: "سلسلة PR · دورهم" },
  "reviews.prThread.none": { en: "PR thread · done", ar: "سلسلة PR · منتهية" },
  "reviews.prThread.open": { en: "PR thread", ar: "سلسلة PR" },
  "reviews.openPrThread": { en: "Open PR thread", ar: "فتح سلسلة PR" },
  "reviews.fixRoom": { en: "Fix room", ar: "غرفة إصلاح" },
  "reviews.fixRoom.closed": { en: "Fix room · closed", ar: "غرفة إصلاح · مغلقة" },
  "reviews.openFixRoom": { en: "Open fix room", ar: "فتح غرفة الإصلاح" },
  "reviews.queued": { en: "{count} queued", ar: "{count} في الانتظار" },
  "reviews.waiting": { en: "{count} waiting", ar: "{count} معلّقة" },
  "reviews.delivered": { en: "delivered", ar: "تم التسليم" },
  "reviews.draft": { en: "draft", ar: "مسودة" },
  "reviews.by": { en: "by {author}", ar: "بواسطة {author}" },
  "reviews.openTerminalOn": { en: "open a terminal on {branch}", ar: "افتح طرفية على {branch}" },
  "reviews.noSession": { en: "no session", ar: "لا توجد جلسة" },
  "reviews.noPrs": { en: "No open pull requests.", ar: "لا توجد طلبات دمج مفتوحة." },
  "reviews.noRequests": { en: "No review requests.", ar: "لا توجد طلبات مراجعة." },
  "reviews.noComments": { en: "No comments yet.", ar: "لا توجد تعليقات بعد." },
  "reviews.loadFailed": { en: "Couldn't load reviews.", ar: "تعذّر تحميل المراجعات." },
  "reviews.loadFailedAt": {
    en: "Couldn't refresh. Showing data from {time}.",
    ar: "تعذّر التحديث. البيانات من {time}.",
  },
  "reviews.search": { en: "Search pull requests", ar: "ابحث في طلبات الدمج" },
  "reviews.allRepos": { en: "All repos", ar: "كل المستودعات" },
  "reviews.openGithub": { en: "Open on GitHub", ar: "افتح على GitHub" },
  "reviews.replyTooLong": {
    en: "That reply is too long to send.",
    ar: "الرد أطول من أن يُرسل.",
  },
  "reviews.charsLeft": { en: "{count} characters left", ar: "تبقّى {count} حرف" },
  "reviews.notFound": {
    en: "This pull request isn't being watched.",
    ar: "طلب الدمج هذا غير مُتابَع.",
  },
  "reviews.linkNone": { en: "No terminal linked", ar: "لا توجد طرفية مرتبطة" },
  "reviews.linkAmbiguous": { en: "Several terminals match", ar: "تطابق عدة طرفيات" },
  "reviews.wait.noLink": {
    en: "comments wait until a terminal opens on {branch}",
    ar: "تنتظر التعليقات حتى تُفتح طرفية على {branch}",
  },
  "reviews.wait.ambiguous": {
    en: "link one on the laptop to deliver",
    ar: "اربط واحدة على الحاسوب للتسليم",
  },
  "reviews.wait.unsupported": {
    en: "agent not supported for auto-delivery",
    ar: "الوكيل غير مدعوم للتسليم التلقائي",
  },
  "reviews.wait.noAgent": {
    en: "no agent running · start one to deliver",
    ar: "لا يوجد وكيل يعمل · شغّل واحدًا للتسليم",
  },
  "reviews.wait.approvalPrompt": {
    en: "waiting on an approval prompt",
    ar: "بانتظار الرد على طلب موافقة",
  },
  "reviews.wait.busy": {
    en: "agent busy · pastes when idle",
    ar: "الوكيل مشغول · يُلصق عند التوقف",
  },
  "reviews.wait.typing": {
    en: "you're typing · pastes after",
    ar: "أنت تكتب · يُلصق بعد ذلك",
  },
  "reviews.wait.batching": {
    en: "collecting comments · pastes shortly",
    ar: "جارٍ جمع التعليقات · يُلصق قريبًا",
  },
  "reviews.wait.paused": { en: "delivery paused", ar: "التسليم متوقف مؤقتًا" },
  "reviews.wait.nothing": { en: "up to date", ar: "لا جديد" },
  "reviews.state.queued": { en: "queued", ar: "في الانتظار" },
  "reviews.state.delivered": { en: "delivered", ar: "سُلّم" },
  "reviews.state.own": { en: "you", ar: "أنت" },
  "reviews.state.history": { en: "earlier", ar: "سابق" },
  "reviews.state.skippedMarker": { en: "skipped · Jarvis marker", ar: "تم التخطي · علامة Jarvis" },
  "reviews.state.replied": { en: "replied", ar: "تم الرد" },
  "reviews.now": { en: "now", ar: "الآن" },
  "reviews.held": { en: "held", ar: "محجوز" },
  "reviews.heldHint": {
    en: "From outside the repository's team — not sent to the agent",
    ar: "من خارج فريق المستودع — لم يُرسل إلى الوكيل",
  },
  "reviews.sendToSession": { en: "Send to session", ar: "أرسل إلى الجلسة" },
  "reviews.deliverNow": { en: "Deliver now", ar: "سلّم الآن" },
  "reviews.replyLabel": { en: "Reply on GitHub", ar: "رد على GitHub" },
  "reviews.replyPlaceholder": { en: "Reply on GitHub…", ar: "رد على GitHub…" },
  "reviews.replyingTo": { en: "Replying to @{author}", ar: "رد على @{author}" },
  "reviews.reply": { en: "Reply", ar: "رد" },
  "reviews.showMore": { en: "Show more", ar: "عرض المزيد" },
  "reviews.showLess": { en: "Show less", ar: "عرض أقل" },
  "reviews.hideBots": { en: "Hide bots", ar: "إخفاء تعليقات البوتات" },
  "reviews.botCollapsed": { en: "Bot comment from @{author}", ar: "تعليق من البوت @{author}" },
  "reviews.suggestedChange": { en: "Suggested change", ar: "تغيير مقترح" },
  "reviews.conversation": { en: "Conversation", ar: "المحادثة" },
  "reviews.resolved": { en: "Resolved", ar: "محلول" },
  "reviews.outdated": { en: "Outdated", ar: "قديم" },
  "reviews.showResolved": { en: "Show resolved ({count})", ar: "عرض المحلولة ({count})" },
  "reviews.authorLine": { en: "by @{author}", ar: "بواسطة @{author}" },
  "reviews.baseHead": { en: "{base} ← {head}", ar: "{head} إلى {base}" },
  "reviews.lastPushed": { en: "last pushed {ago}", ar: "آخر دفع {ago}" },
  "reviews.description": { en: "Description", ar: "الوصف" },
  "reviews.labels": { en: "Labels", ar: "الوسوم" },
  "reviews.assignees": { en: "Assignees", ar: "المكلّفون" },
  "reviews.cancelReply": { en: "Cancel reply", ar: "إلغاء الرد" },
  "reviews.send": { en: "Send", ar: "إرسال" },
  "reviews.setup.noGh": { en: "GitHub CLI isn't installed", ar: "أداة GitHub CLI غير مثبّتة" },
  "reviews.setup.loggedOut": { en: "GitHub isn't signed in", ar: "لم يتم تسجيل الدخول إلى GitHub" },
  "reviews.setup.off": { en: "Review watching is off", ar: "متابعة المراجعات متوقفة" },
  "reviews.setup.unreachable": { en: "GitHub can't be reached", ar: "تعذّر الوصول إلى GitHub" },
  "reviews.setup.checking": { en: "Checking GitHub…", ar: "جارٍ فحص GitHub…" },
  "reviews.setup.noGhHint": {
    en: "Install gh on your computer, then run gh auth login.",
    ar: "ثبّت gh على حاسوبك ثم شغّل gh auth login.",
  },
  "reviews.setup.loggedOutHint": {
    en: "Run gh auth login on your computer.",
    ar: "شغّل gh auth login على حاسوبك.",
  },
  "reviews.setup.offHint": {
    en: "Turn on Reviews in Jarvis on your computer.",
    ar: "فعّل المراجعات في Jarvis على حاسوبك.",
  },
  "reviews.setup.unreachableHint": {
    en: "Your computer can't talk to GitHub right now. It will retry.",
    ar: "حاسوبك لا يستطيع الاتصال بـ GitHub الآن. ستتم إعادة المحاولة.",
  },
  "reviews.rateLimited": {
    en: "GitHub rate limit — retrying around {time}",
    ar: "تم بلوغ حد GitHub — إعادة المحاولة حوالي {time}",
  },
  "reviews.truncated": {
    en: "{repo}: more than 100 pull requests, showing the first 100",
    ar: "{repo}: يوجد أكثر من 100 طلب دمج، وتُعرض أول 100 فقط",
  },
  "reviews.listening": {
    en: "listening · gh {login} · checked {time}",
    ar: "يستمع · gh {login} · آخر فحص {time}",
  },
  "reviews.notChecked": { en: "not checked yet", ar: "لم يُفحص بعد" },
  "reviews.stale": {
    en: "no new check since {time}, data may be out of date",
    ar: "لا فحص جديد منذ {time}، قد تكون البيانات قديمة",
  },
  "reviews.repoError": { en: "{repo}: {message}", ar: "{repo} — {message}" },
  "reviews.error.replyFailed": { en: "Couldn't post the reply.", ar: "تعذّر نشر الرد." },
  "reviews.pending.review": {
    en: "Waiting to paste: Ask agent to review · {time}",
    ar: "في انتظار اللصق: اطلب المراجعة من الجلسة · {time}",
  },
  "reviews.pending.summary": {
    en: "Waiting to paste: Post session summary · {time}",
    ar: "في انتظار اللصق: انشر ملخص الجلسة · {time}",
  },
  "reviews.pending.cancel": { en: "Cancel", ar: "إلغاء الطلب" },
  "reviews.error.cancelFailed": {
    en: "Couldn't cancel the request.",
    ar: "تعذّر إلغاء الطلب.",
  },
  "reviews.error.deliverFailed": {
    en: "Couldn't deliver the comments.",
    ar: "تعذّر تسليم التعليقات.",
  },
  "reviews.paneFallback": { en: "Terminal", ar: "الطرفية" },
  "reviews.instructionDuplicate": {
    en: "Already waiting — it will be pasted when the agent is idle",
    ar: "هذا الطلب في الانتظار بالفعل — سيُلصق عندما يتوقف الوكيل",
  },
  "reviews.checkNow": { en: "Check now", ar: "افحص الآن" },
  "reviews.checking": { en: "Checking…", ar: "جارٍ الفحص…" },
  "reviews.checkCooldown": {
    en: "Just checked. Try again in {seconds}s",
    ar: "فُحص للتو. حاول بعد {seconds} ث",
  },
  "reviews.changePane": { en: "Change terminal", ar: "غيّر الطرفية" },
  "reviews.unlink": { en: "Unlink", ar: "ألغِ الربط" },
  "reviews.approve": { en: "Approve", ar: "اعتمد" },
  "reviews.requestChanges": { en: "Request changes", ar: "اطلب تعديلات" },
  "reviews.confirmApprove": {
    en: "This approves #{n} on GitHub{as}.",
    ar: "ستعتمد طلب الدمج #{n} على GitHub{as}.",
  },
  "reviews.confirmRequestChanges": {
    en: "This requests changes on #{n} on GitHub{as}.",
    ar: "ستطلب تعديلات على طلب الدمج #{n} على GitHub{as}.",
  },
  "reviews.submitApprove": { en: "Approve on GitHub", ar: "اعتمد على GitHub" },
  "reviews.submitRequestChanges": {
    en: "Request changes on GitHub",
    ar: "اطلب تعديلات على GitHub",
  },
  "reviews.reviewBody": { en: "Review body", ar: "نص المراجعة" },
  "reviews.confirmCancel": { en: "Cancel", ar: "إلغاء" },
  "reviews.resolve": { en: "Resolve", ar: "حُلّ" },
  "reviews.unresolve": { en: "Unresolve", ar: "أعد الفتح" },
  "reviews.checkout": { en: "Open terminal on {branch}", ar: "افتح طرفية على {branch}" },
  "reviews.confirmCheckout": {
    en: "This switches the {project} checkout to {branch}.",
    ar: "سيُبدَّل فرع المشروع {project} إلى {branch}.",
  },
  "reviews.copyLink": { en: "Copy link", ar: "انسخ الرابط" },
  "reviews.reviewSent": { en: "Review sent to GitHub.", ar: "أُرسلت المراجعة إلى GitHub." },
  "reviews.copied": { en: "Copied", ar: "تم النسخ" },
  "reviews.noProject": {
    en: "No configured project matches this repository.",
    ar: "لا يوجد مشروع مُعدّ لهذا المستودع.",
  },
  "reviews.pausePane": { en: "Pause delivery", ar: "أوقف التسليم مؤقتًا" },
  "reviews.resumePane": { en: "Resume delivery", ar: "استأنف التسليم" },
  "reviews.askReview": { en: "Ask agent to review", ar: "اطلب من الوكيل المراجعة" },
  "reviews.postSummary": { en: "Post session summary", ar: "انشر ملخص الجلسة" },
  "reviews.pickPane": { en: "Choose a terminal", ar: "اختر طرفية" },
  "reviews.noPanes": { en: "No terminals are open.", ar: "لا توجد طرفيات مفتوحة." },
  "reviews.instructionQueued": {
    en: "Queued — will send when the agent is idle",
    ar: "في الانتظار — سيُرسل عندما يتوقف الوكيل",
  },
  "reviews.error.ownPr": {
    en: "You can't review your own pull request.",
    ar: "لا يمكنك مراجعة طلب السحب الخاص بك.",
  },
  "reviews.error.unknownThread": {
    en: "That thread is no longer on the pull request.",
    ar: "لم تعد هذه المحادثة ضمن طلب السحب.",
  },
  "reviews.error.unknownPr": {
    en: "That pull request is no longer listed.",
    ar: "لم يعد طلب السحب هذا في القائمة.",
  },
  "reviews.error.actionFailed": {
    en: "Couldn't do that. Check the laptop and try again.",
    ar: "تعذّر تنفيذ ذلك. تحقق من الحاسوب وحاول مجددًا.",
  },
  "todos.title": { en: "Todos", ar: "المهام" },
  "todos.section": { en: "TODOS", ar: "المهام" },
  "todos.all": { en: "All", ar: "الكل" },
  "todos.subtitle": {
    en: "{due} due today · {overdue} overdue",
    ar: "{due} مستحقة اليوم · {overdue} متأخرة",
  },
  "todos.lists": { en: "Lists", ar: "القوائم" },
  "todos.searchPlaceholder": { en: "Search or +tag", ar: "ابحث أو +وسم" },
  "todos.searchLabel": { en: "Search todos", ar: "ابحث في المهام" },
  "todos.section.overdue": { en: "Overdue", ar: "متأخرة" },
  "todos.section.today": { en: "Today", ar: "اليوم" },
  "todos.section.doing": { en: "Doing", ar: "قيد التنفيذ" },
  "todos.section.blocked": { en: "Blocked", ar: "معلّقة" },
  "todos.section.upcoming": { en: "Upcoming", ar: "قادمة" },
  "todos.section.noDate": { en: "No date", ar: "بدون تاريخ" },
  "todos.section.results": { en: "Results", ar: "النتائج" },
  "todos.empty": { en: "Nothing here.", ar: "لا شيء هنا." },
  "todos.dashboardEmpty": { en: "Nothing due today.", ar: "لا شيء مستحق اليوم." },
  "todos.openOffline": { en: "Open offline todos", ar: "فتح المهام دون اتصال" },
  "todos.offlineExpired": {
    en: "Offline todos are locked. Connect to your computer and sign in to open them again. Unsent changes are kept.",
    ar: "المهام دون اتصال مقفلة. اتصل بحاسوبك وسجّل الدخول لفتحها من جديد. التغييرات غير المرسلة محفوظة.",
  },
  "todos.unavailable": {
    en: "Todos are not available on this computer.",
    ar: "المهام غير متاحة على هذا الحاسوب.",
  },
  "todos.loadFailed": { en: "Couldn't load todos.", ar: "تعذّر تحميل المهام." },
  "todos.notFound": { en: "This todo no longer exists.", ar: "هذه المهمة لم تعد موجودة." },
  "todos.updateFailed": { en: "Couldn't update the todo.", ar: "تعذّر تحديث المهمة." },
  "todos.addFailed": {
    en: "Couldn't add it. Your text is kept.",
    ar: "تعذّرت الإضافة. نصك محفوظ.",
  },
  "todos.commentFailed": {
    en: "Couldn't post the comment. Your text is kept.",
    ar: "تعذّر نشر التعليق. نصك محفوظ.",
  },
  "todos.check": { en: "Mark done", ar: "وضع علامة منجز" },
  "todos.uncheck": { en: "Mark not done", ar: "إلغاء علامة منجز" },
  "todos.checkNamed": { en: "Mark done: {title}", ar: "وضع علامة منجز: {title}" },
  "todos.uncheckNamed": { en: "Mark not done: {title}", ar: "إلغاء علامة منجز: {title}" },
  "todos.retry": { en: "Retry", ar: "أعد المحاولة" },
  "todos.expand": { en: "Show sub-tasks", ar: "إظهار المهام الفرعية" },
  "todos.collapse": { en: "Hide sub-tasks", ar: "إخفاء المهام الفرعية" },
  "todos.addButton": { en: "New todo", ar: "مهمة جديدة" },
  "todos.addTitle": { en: "Quick add", ar: "إضافة سريعة" },
  "todos.addHint": { en: "#list !p1 due fri +tag", ar: "#قائمة !p1 due fri +وسم" },
  "todos.addPlaceholder": { en: "What needs doing?", ar: "ما الذي يجب إنجازه؟" },
  "todos.addLabel": { en: "New todo text", ar: "نص المهمة الجديدة" },
  "todos.addSubmit": { en: "Add", ar: "أضف" },
  "todos.status.todo": { en: "To do", ar: "للتنفيذ" },
  "todos.status.doing": { en: "Doing", ar: "قيد التنفيذ" },
  "todos.status.blocked": { en: "Blocked", ar: "معلّقة" },
  "todos.status.done": { en: "Done", ar: "منجزة" },
  "todos.statusLabel": { en: "Status", ar: "الحالة" },
  "todos.priority": { en: "Priority {n}", ar: "الأولوية {n}" },
  "todos.dueToday": { en: "Today", ar: "اليوم" },
  "todos.dueTomorrow": { en: "Tomorrow", ar: "غدًا" },
  "todos.dueYesterday": { en: "Yesterday", ar: "أمس" },
  "todos.weekdays": {
    en: "Sun,Mon,Tue,Wed,Thu,Fri,Sat",
    ar: "الأحد,الإثنين,الثلاثاء,الأربعاء,الخميس,الجمعة,السبت",
  },
  "todos.months": {
    en: "Jan,Feb,Mar,Apr,May,Jun,Jul,Aug,Sep,Oct,Nov,Dec",
    ar: "يناير,فبراير,مارس,أبريل,مايو,يونيو,يوليو,أغسطس,سبتمبر,أكتوبر,نوفمبر,ديسمبر",
  },
  "todos.notes": { en: "Notes", ar: "ملاحظات" },
  "todos.subtasks": { en: "Sub-tasks", ar: "المهام الفرعية" },
  "todos.subtaskPlaceholder": {
    en: "Add a sub-task… (+tag works too)",
    ar: "أضف مهمة فرعية… (يعمل +وسم أيضًا)",
  },
  "todos.subtaskLabel": { en: "New sub-task", ar: "مهمة فرعية جديدة" },
  "todos.sessions": { en: "Sessions", ar: "الجلسات" },
  "todos.thread": { en: "Thread", ar: "المحادثة" },
  "todos.noComments": { en: "No comments yet.", ar: "لا توجد تعليقات بعد." },
  "todos.commentPlaceholder": { en: "Write a comment…", ar: "اكتب تعليقًا…" },
  "todos.commentLabel": { en: "Comment", ar: "تعليق" },
  "todos.send": { en: "Send", ar: "إرسال" },
  "todos.offline": {
    en: "Offline — changes will sync when your laptop is back",
    ar: "غير متصل — ستتم مزامنة التغييرات عند عودة حاسوبك",
  },
  "todos.pending": { en: "Waiting", ar: "بالانتظار" },
  "todos.me": { en: "me", ar: "أنا" },
  "todos.waiting": { en: "Waiting to sync", ar: "بانتظار المزامنة" },
  "todos.syncDropped": {
    en: "{n} change(s) could not be synced and were dropped. Tap to dismiss",
    ar: "تعذّرت مزامنة {n} من التغييرات وتم تجاهلها. اضغط للإغلاق",
  },
  "sync.refused.malformed": {
    en: "The laptop could not read this change",
    ar: "لم يتمكن اللابتوب من قراءة هذا التغيير",
  },
  "sync.refused.tooLarge": {
    en: "Too long for the laptop to accept",
    ar: "النص أطول مما يقبله اللابتوب",
  },
  "sync.refused.notFound": {
    en: "The item it changes is no longer on the laptop",
    ar: "العنصر المقصود لم يعد موجودًا على اللابتوب",
  },
  "sync.refused.notAllowed": {
    en: "This item is read-only on the laptop",
    ar: "هذا العنصر للقراءة فقط على اللابتوب",
  },
  "sync.refused.rejected": {
    en: "The laptop did not accept this change",
    ar: "لم يقبل اللابتوب هذا التغيير",
  },
  "sync.refused.possibleDuplicate": {
    en: "Sent again; check the laptop for a duplicate",
    ar: "أُرسل مرة أخرى؛ تحقق من عدم تكراره على اللابتوب",
  },
  "sync.laptopOutdated": {
    en: "Update Jarvis on the laptop to send the waiting changes",
    ar: "حدّث Jarvis على اللابتوب لإرسال التغييرات المنتظرة",
  },
  "claude.chat": { en: "Chat", ar: "محادثة" },
  "claude.term": { en: "Term", ar: "الطرفية" },
  "claude.viewToggle": { en: "Chat or terminal", ar: "المحادثة أو الطرفية" },
  "claude.mode.default": { en: "default mode", ar: "الوضع الافتراضي" },
  "claude.mode.auto": { en: "auto mode", ar: "الوضع التلقائي" },
  "claude.mode.plan": { en: "plan mode", ar: "وضع التخطيط" },
  "claude.mode.acceptEdits": { en: "accept edits", ar: "قبول التعديلات" },
  "claude.modeHint": { en: "Mode: {mode}. Tap to switch", ar: "الوضع: {mode}. اضغط للتبديل" },
  "claude.sessionMeter": { en: "S", ar: "ج" },
  "claude.weekMeter": { en: "W", ar: "أ" },
  "claude.sessionUsed": { en: "Session used {n}%", ar: "المستخدم من الجلسة {n}%" },
  "claude.weekUsed": { en: "Week used {n}%", ar: "المستخدم من الأسبوع {n}%" },
  "claude.working": { en: "Claude is working", ar: "Claude يعمل" },
  "claude.empty": { en: "Claude's replies show here.", ar: "تظهر ردود Claude هنا." },
  "claude.asking": { en: "CLAUDE IS ASKING", ar: "Claude يسأل" },
  "claude.answerChanged": {
    en: "The question changed. Check the new options.",
    ar: "تغيّر السؤال. راجع الخيارات الجديدة.",
  },
  "claude.answerGone": { en: "Claude is no longer asking.", ar: "لم يعد Claude يسأل." },
  "claude.answerFailed": {
    en: "Couldn't send the answer. Try again.",
    ar: "تعذّر إرسال الإجابة. حاول مرة أخرى.",
  },
  "claude.answerFirst": {
    en: "Answer Claude's question first, here or in Term.",
    ar: "أجب عن سؤال Claude أولًا، هنا أو في الطرفية.",
  },
  "claude.notChecked": {
    en: "Couldn't check what this terminal shows. Nothing more was sent.",
    ar: "تعذّر التحقق مما تعرضه الطرفية. لم يُرسل شيء آخر.",
  },
  "claude.stillSending": {
    en: "Still sending. Try again in a moment.",
    ar: "ما زال الإرسال جاريًا. حاول بعد لحظة.",
  },
  "session.draftKept": { en: "Put back: {text}", ar: "استرجاع: {text}" },
  "claude.placeholder": { en: "Reply to Claude", ar: "رُدّ على Claude" },
  "claude.answerPlaceholder": { en: "Or type your own answer", ar: "أو اكتب إجابتك" },
  "claude.enter": {
    en: "Enter: type into the terminal and run",
    ar: "إدخال: اكتب في الطرفية ونفّذ",
  },
  "claude.enterWaiting": { en: "Enter, waiting for uploads", ar: "إدخال، بانتظار الرفع" },
  "claude.uploadWait": {
    en: "Wait for the uploads to finish.",
    ar: "انتظر حتى ينتهي الرفع.",
  },
  "claude.openLink": { en: "Open {host}", ar: "افتح {host}" },
  "claude.attach": { en: "Attach photo or file", ar: "أرفق صورة أو ملفًا" },
  "claude.attachTitle": { en: "Add to message", ar: "أضف إلى الرسالة" },
  "claude.attachClose": { en: "Close", ar: "إغلاق" },
  "claude.photos": { en: "Photos", ar: "الصور" },
  "claude.camera": { en: "Camera", ar: "الكاميرا" },
  "claude.files": { en: "Files", ar: "الملفات" },
  "claude.attachWhere": {
    en: "Saved on the laptop in the project's .jarvis/uploads/ and added to your message.",
    ar: "يُحفظ على الحاسوب في .jarvis/uploads/ داخل المشروع ويُضاف إلى رسالتك.",
  },
  "claude.attachFull": {
    en: "Up to {n} files per message.",
    ar: "حتى {n} ملفات لكل رسالة.",
  },
  "claude.photosDenied": {
    en: "Allow photo access in Settings to attach photos.",
    ar: "اسمح بالوصول إلى الصور من الإعدادات لإرفاقها.",
  },
  "claude.cameraDenied": {
    en: "Allow camera access in Settings to take a photo.",
    ar: "اسمح بالوصول إلى الكاميرا من الإعدادات لالتقاط صورة.",
  },
  "claude.uploaded": { en: "✓ uploaded", ar: "✓ تم الرفع" },
  "claude.removeFile": { en: "Remove {name}", ar: "أزل {name}" },
  "claude.cancelUpload": { en: "Cancel {name} upload", ar: "ألغِ رفع {name}" },
  "claude.upload.cancelled": { en: "Cancelled", ar: "أُلغي" },
  "claude.upload.overLimit": { en: "Over 25 MB", ar: "أكبر من 25 ميغابايت" },
  "claude.upload.busy": { en: "Another upload is running", ar: "يجري رفع آخر" },
  "claude.upload.offline": { en: "Not connected", ar: "غير متصل" },
  "claude.upload.failed": { en: "Upload failed", ar: "فشل الرفع" },
  "claude.upload.attach": { en: "Couldn't add it to the project", ar: "تعذّرت إضافته إلى المشروع" },
  "machines.removedNotice": {
    en: "{name} removed this phone. Its offline todos were wiped. Pair it again from Devices there.",
    ar: "أزال {name} هذا الهاتف. مُسحت مهامه المحفوظة دون اتصال. أعد الإقران من الأجهزة هناك.",
  },
  "machines.tapGone": {
    en: "That machine is no longer on this phone",
    ar: "لم يعد ذلك الجهاز موجودًا على هذا الهاتف",
  },
  "settings.pushOtherMachines": {
    en: "Other machines update when you next open them",
    ar: "تتحدّث الأجهزة الأخرى عندما تفتحها في المرة القادمة",
  },
  "machines.title": { en: "Machines", ar: "الأجهزة" },
  "machines.online": { en: "Online", ar: "متصل" },
  "machines.offline": { en: "Offline", ar: "غير متصل" },
  "machines.checking": { en: "Checking", ar: "جارٍ التحقق" },
  "machines.other": { en: "Other machines", ar: "أجهزة أخرى" },
  "machines.current": { en: "This one", ar: "هذا الجهاز" },
  "machines.openFailed": { en: "That machine could not be opened", ar: "تعذّر فتح ذلك الجهاز" },
  "machines.add": { en: "Add machine", ar: "إضافة جهاز" },
  "machines.foundAdd": { en: "Add", ar: "إضافة" },
  "machines.addLink": { en: "Add a machine's address", ar: "أضف عنوان جهاز" },
  "machines.removeLink": { en: "Remove", ar: "إزالة" },
  "pair.joinHere": { en: "Join with the owner password", ar: "انضم باستخدام كلمة مرور المالك" },
  "pair.joinTitle": { en: "Add by name", ar: "إضافة بالاسم" },
  "pair.joinName": {
    en: "Full name, like mac.tail1234.ts.net",
    ar: "الاسم الكامل، مثل mac.tail1234.ts.net",
  },
  "pair.joinPassword": { en: "Owner password", ar: "كلمة مرور المالك" },
  "pair.joinShortName": {
    en: "Use the full name ending in .ts.net",
    ar: "استخدم الاسم الكامل المنتهي بـ .ts.net",
  },
  "pair.joinInvalid": { en: "That name is not valid", ar: "هذا الاسم غير صالح" },
  "pair.joinRefused": {
    en: "Not accepted. Check the password, and that Tailscale access is on at that machine, or wait a while and try again",
    ar: "لم يُقبل الطلب. تحقق من كلمة المرور، ومن تفعيل الوصول عبر Tailscale على ذلك الجهاز، أو انتظر قليلًا ثم حاول مرة أخرى",
  },
  "pair.joinUnreachable": {
    en: "Couldn't reach that machine. Check the name, and that it's on and in your Tailscale network",
    ar: "تعذّر الوصول إلى ذلك الجهاز. تحقق من الاسم، ومن أنه يعمل وموجود في شبكة Tailscale الخاصة بك",
  },
  "pair.linkWarning": {
    en: "Only continue if you started this on your own machine. Never enter a password here unless you recognise this name.",
    ar: "لا تتابع إلا إذا بدأت هذا بنفسك على جهازك. لا تُدخل كلمة مرور هنا أبدًا ما لم تتعرّف على هذا الاسم.",
  },
  "pair.joinRateLimited": {
    en: "Too many attempts. Wait and try again",
    ar: "محاولات كثيرة جدًا. انتظر ثم حاول مرة أخرى",
  },
  "pair.sameMachine": { en: "This machine is already added", ar: "هذا الجهاز مضاف بالفعل" },
  "pair.openMachine": { en: "Open it", ar: "افتحه" },
  "pair.limit": {
    en: "This phone holds 16 machines. Unpair one first",
    ar: "يحمل هذا الهاتف 16 جهازًا. ألغِ اقتران أحدها أولًا",
  },
  "splash.opening": { en: "Opening your workspace…", ar: "جارٍ فتح مساحة عملك…" },
  ...CHAT_STRINGS,
  ...PHONE2_STRINGS,
  ...TASK_STRINGS,
  ...WELCOME_STRINGS,
  ...THIS_PHONE_STRINGS,
  ...PHONE_BROWSER_STRINGS,
  ...ALWAYS_ON_STRINGS,
  ...MOVE_STRINGS,
  ...WHERE_STRINGS,
  ...PEOPLE_PHONE_STRINGS,
  ...SECRETS_STRINGS,
  ...TRACKER_STRINGS,
} as const satisfies Record<string, Record<Language, string>>;

export type MessageKey = keyof typeof STRINGS;

const PLACEHOLDER_PATTERN = /\{(\w+)\}/g;

export function t(
  language: Language,
  key: MessageKey,
  params?: Record<string, string | number>,
): string {
  // A laptop's words are wrong while the machine on screen is this phone's own Linux.
  const phoneKey = `phone.${key}`;
  const place = isOnThisPhone() && Object.hasOwn(STRINGS, phoneKey) ? phoneKey : key;
  const iosKey = `${place}.ios`;
  const said = onIos() && Object.hasOwn(STRINGS, iosKey) ? iosKey : place;
  const template = deviceWords(language, STRINGS[said as MessageKey][language]);
  if (!params) {
    return template;
  }
  return template.replace(PLACEHOLDER_PATTERN, (match, name: string) =>
    Object.hasOwn(params, name) ? String(params[name]) : match,
  );
}

/** "2 panes": a counted noun. Arabic takes the singular "لوحة واحدة", the
 *  dual "لوحتان", the plural "N لوحات" for 3-10, and the singular again
 *  after a number for 11 and up ("11 لوحة"). */
export function paneCountText(language: Language, count: number): string {
  if (language === "en") return count === 1 ? "1 pane" : `${count} panes`;
  if (count === 1) return "لوحة واحدة";
  if (count === 2) return "لوحتان";
  const tail = count % 100;
  return tail >= 3 && tail <= 10 ? `${count} لوحات` : `${count} لوحة`;
}

/** Arabic counted noun: singular for 1, dual for 2, plural for 3-10, and the
 *  singular again after the number for 11 and up. */
function arabicCounted(
  count: number,
  forms: { one: string; two: string; few: string; many: string },
): string {
  if (count === 1) return forms.one;
  if (count === 2) return forms.two;
  const tail = count % 100;
  return tail >= 3 && tail <= 10 ? `${count} ${forms.few}` : `${count} ${forms.many}`;
}

/** The Home sessions tile's "today: 3 sessions". */
export function todaySessionsText(language: Language, count: number): string {
  if (language === "en") return `today: ${count} ${count === 1 ? "session" : "sessions"}`;
  return `اليوم: ${arabicCounted(count, { one: "جلسة واحدة", two: "جلستان", few: "جلسات", many: "جلسة" })}`;
}

/** The plan sheet's send button: "Send 3 notes to Claude". */
export function sendNotesText(language: Language, count: number): string {
  if (language === "en") return `Send ${count} ${count === 1 ? "note" : "notes"} to Claude`;
  return `إرسال ${arabicCounted(count, { one: "ملاحظة واحدة", two: "ملاحظتين", few: "ملاحظات", many: "ملاحظة" })} إلى Claude`;
}

/** Apple platforms send with Cmd; everything else with Ctrl. */
export function isApplePlatform(navigatorLike: { platform?: string; userAgent?: string }): boolean {
  return /mac|iphone|ipad|ipod/i.test(navigatorLike.platform || navigatorLike.userAgent || "");
}

/** The compose field's "( Cmd Enter to send )" hint. */
export function sendHintText(language: Language, apple: boolean): string {
  return t(language, "session.sendHint", { key: apple ? "⌘" : "Ctrl" });
}

export function languageFromLocale(localeTag: string): Language {
  const languageSubtag = localeTag.split(/[-_]/, 1)[0]?.toLowerCase();
  return languageSubtag === "ar" ? "ar" : "en";
}

export function isRtl(language: Language): boolean {
  return language === "ar";
}

/** D8: the browser build's variant of `key` (`<key>.web`) when one exists,
 *  so browser copy says "this browser" where the app says "this phone". */
export function platformKey(key: MessageKey, platform: ClientPlatform): MessageKey {
  if (platform !== "web") return key;
  const web = `${key}.web`;
  return Object.hasOwn(STRINGS, web) ? (web as MessageKey) : key;
}
