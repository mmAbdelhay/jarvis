// Every string the app itself shows comes from here — ar and en, both
// non-empty, ar != en for every key (see i18n.test.ts). Server-originated
// text (err.text, project names, session titles) is never routed through
// this table: it is displayed verbatim.

import type { ClientPlatform } from "./client-platform";

export type Language = "ar" | "en";

export const STRINGS = {
  "app.title": {
    en: "Jarvis",
    ar: "جارفيس",
  },
  "nav.dashboard": {
    en: "Dashboard",
    ar: "لوحة التحكم",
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
  "nav.workspace": { en: "Workspace", ar: "مساحة العمل" },
  "nav.people": { en: "People", ar: "الأشخاص" },
  // The wide shell's top bar (desktop renderer's "N running" pill).
  "shell.running": { en: "{count} running", ar: "{count} قيد التشغيل" },
  "conn.connected": { en: "Connected", ar: "متصل" },
  "sessions.today": { en: "TODAY", ar: "اليوم" },
  "sessions.yesterday": { en: "YESTERDAY", ar: "أمس" },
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
  "settings.sectionNav": {
    en: "Settings sections",
    ar: "أقسام الإعدادات",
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
    en: "Unpair this phone",
    ar: "إلغاء اقتران هذا الهاتف",
  },
  "settings.unpairConfirm": {
    en: "Remove this pairing from this phone? You'll need to scan a new QR code to pair again. To fully revoke access, also remove this device in the computer's Settings.",
    ar: "هل تريد إزالة هذا الاقتران من هذا الهاتف؟ ستحتاج إلى مسح رمز QR جديد للاقتران مرة أخرى. لإلغاء الوصول بالكامل، احذف هذا الجهاز أيضًا من إعدادات الكمبيوتر.",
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
  "settings.notPaired": {
    en: "Not paired.",
    ar: "غير مقترن.",
  },
  "settings.unpairFailed": {
    en: "Couldn't unpair this phone. Try again.",
    ar: "تعذّر إلغاء اقتران هذا الهاتف. حاول مرة أخرى.",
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
    en: "Tell this phone when an agent finishes or is waiting for you. Nothing from the terminal is ever sent.",
    ar: "أخبر هذا الهاتف عندما ينتهي وكيل أو ينتظرك. لا يُرسل أي شيء من الطرفية أبدًا.",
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
    en: "That link isn't a valid pairing link.",
    ar: "هذا الرابط ليس رابط اقتران صالحًا.",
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
    en: "Pairing was denied on the computer.",
    ar: "تم رفض الاقتران على جهاز الكمبيوتر.",
  },
  "pair.expired": {
    en: "Expired or wrong code — make a new one on the computer.",
    ar: "انتهت الصلاحية أو الرمز غير صحيح — أنشئ رمزًا جديدًا على الكمبيوتر.",
  },
  "pair.fingerprintMismatch": {
    en: "The computer's certificate didn't match the code — make a new code and try again. If this keeps happening, someone may be intercepting the connection.",
    ar: "شهادة الكمبيوتر لا تطابق الرمز — أنشئ رمزًا جديدًا وحاول مرة أخرى. إذا تكرر ذلك، فقد يكون هناك من يتنصت على الاتصال.",
  },
  "pair.unreachable": {
    en: "Couldn't reach the computer. Check you're on the same network.",
    ar: "تعذّر الوصول إلى الكمبيوتر. تأكد من أنك على نفس الشبكة.",
  },
  "pair.success": {
    en: "Paired successfully",
    ar: "تم الاقتران بنجاح",
  },
  "pair.cameraPermission": {
    en: "Camera access is needed to scan the QR code.",
    ar: "الوصول إلى الكاميرا مطلوب لمسح رمز QR.",
  },
  "pair.alreadyPaired": {
    en: "This phone is already paired. Unpair in Settings first.",
    ar: "هذا الهاتف مقترن بالفعل. ألغِ الاقتران من الإعدادات أولًا.",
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
    en: "No approval arrived in time — make a new code on the laptop.",
    ar: "لم تصل الموافقة في الوقت المحدد — أنشئ رمزًا جديدًا على الكمبيوتر.",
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
  "session.ctrlArmed": {
    en: "Ctrl is armed for the next character.",
    ar: "Ctrl مفعّل للحرف التالي.",
  },
  "key.esc": { en: "Escape", ar: "إلغاء" },
  "key.tab": { en: "Tab", ar: "جدولة" },
  "key.shiftTab": { en: "Shift Tab", ar: "جدولة عكسية" },
  "key.ctrl": { en: "Control", ar: "تحكم" },
  "key.ctrlC": { en: "Interrupt", ar: "مقاطعة" },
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
    en: "Read Jarvis's replies aloud on this phone.",
    ar: "قراءة ردود جارفيس بصوت عالٍ على هذا الهاتف.",
  },
  "sidecars.title": {
    en: "Sidecars",
    ar: "الخدمات المساندة",
  },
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
    en: "Connect over Tailscale with a real certificate to use the Editor, Database and Cluster on the phone.",
    ar: "اتصل عبر Tailscale بشهادة حقيقية لاستخدام المحرر وقاعدة البيانات والعنقود على الهاتف.",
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
    en: "Default (no folders configured)",
    ar: "الافتراضي (لا توجد مجلدات معدة)",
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
  "workspace.openOnLaptop": { en: "Open on the laptop", ar: "مفتوح على الحاسوب" },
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
  "workspace.panes.title": { en: "Terminal panes", ar: "أجزاء الطرفية" },
  "workspace.panes.empty": { en: "No panes.", ar: "لا توجد أجزاء." },
  "workspace.panes.exited": { en: "Exited", ar: "منتهية" },
  "workspace.panes.live": { en: "Live", ar: "مباشرة" },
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
    en: "Pre-request/post-response scripts and tests are skipped when sent from a phone.",
    ar: "يتم تخطي نصوص واختبارات ما قبل الطلب وما بعد الاستجابة عند الإرسال من الهاتف.",
  },
  "api.warning.hooksSave": {
    en: "Saving from a phone removes any scripts and tests this request had.",
    ar: "الحفظ من الهاتف يزيل أي نصوص واختبارات كانت لهذا الطلب.",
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
  "settings.unpairFailed.web": {
    en: "Couldn't unpair this browser. Try again.",
    ar: "تعذّر إلغاء اقتران هذا المتصفح. حاول مرة أخرى.",
  },
  "pair.alreadyPaired.web": {
    en: "This browser is already paired. Unpair in Settings first.",
    ar: "هذا المتصفح مقترن بالفعل. ألغِ الاقتران من الإعدادات أولًا.",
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
  "inbox.refusedGit": {
    en: "Refused: this edit touches the .git folder, so it can't be applied.",
    ar: "مرفوض: هذا التعديل يمس مجلد .git لذا لا يمكن تطبيقه.",
  },
  "inbox.letAgentAnswer": { en: "Let agent answer", ar: "دع الوكيل يجيب" },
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
  // Chat (design/collab/Phone-Chat.dc.html).
  "chat.voiceCall": { en: "Voice call", ar: "مكالمة صوتية" },
  "chat.videoCall": { en: "Video call", ar: "مكالمة فيديو" },
  "chat.messageTo": { en: "Message @{login}", ar: "راسل \u2066@{login}\u2069" },
  "chat.offlineNote": {
    en: "@{login} is offline. Calls are off until they're back online.",
    ar: "\u2066@{login}\u2069 غير متصل. المكالمات متوقفة حتى يعود متصلًا.",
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
} as const satisfies Record<string, Record<Language, string>>;

export type MessageKey = keyof typeof STRINGS;

const PLACEHOLDER_PATTERN = /\{(\w+)\}/g;

export function t(
  language: Language,
  key: MessageKey,
  params?: Record<string, string | number>,
): string {
  const template = STRINGS[key][language];
  if (!params) {
    return template;
  }
  return template.replace(PLACEHOLDER_PATTERN, (match, name: string) =>
    Object.hasOwn(params, name) ? String(params[name]) : match,
  );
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
