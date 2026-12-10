// Beta 2 phone strings: statuses, the date and time picker, connected-mode notifications, the
// People segments and the Inbox/Changes/Collaboration states. Spread into STRINGS (i18n.ts);
// a separate file so the table itself stays in its own order. en and ar are both required.

export const PHONE2_STRINGS = {
  // ---- My status (design/collab/beta2/statuses.html) ----
  "status.available": { en: "Available", ar: "متاح" },
  "status.busy": { en: "Busy", ar: "مشغول" },
  "status.dnd": { en: "Do not disturb", ar: "عدم الإزعاج" },
  "status.brb": { en: "Be right back", ar: "سأعود قريبًا" },
  "status.away": { en: "Away", ar: "بالخارج" },
  "status.appearAway": { en: "Appear away", ar: "الظهور بالخارج" },
  "status.offline": { en: "Offline", ar: "غير متصل" },
  "status.appearOffline": { en: "Appear offline", ar: "الظهور غير متصل" },
  "status.ooo": { en: "Out of office", ar: "خارج المكتب" },
  "status.inCall": { en: "In a call", ar: "في مكالمة" },
  "status.busyHint": { en: "calls still ring", ar: "المكالمات ترنّ" },
  "status.dndHint": { en: "no rings", ar: "بلا رنين" },
  "status.myStatus": { en: "My status", ar: "حالتي" },
  "status.myAvatar": {
    en: "My status: {status}. Change it",
    ar: "حالتي: {status}. تغييرها",
  },
  "status.messageTitle": { en: "Status message", ar: "رسالة الحالة" },
  "status.loading": { en: "Loading your status…", ar: "جارٍ تحميل حالتك…" },
  "status.until": { en: "until {date}", ar: "حتى {date}" },
  "status.untilTime": { en: "until {time}", ar: "حتى {time}" },
  "status.clearMessage": { en: "Clear status message", ar: "مسح رسالة الحالة" },
  "status.setMessage": { en: "Set status message…", ar: "تعيين رسالة الحالة…" },
  "status.reset": { en: "Reset status", ar: "إعادة ضبط الحالة" },
  "status.emoji": { en: "Emoji", ar: "رمز تعبيري" },
  "status.message": { en: "Status message", ar: "رسالة الحالة" },
  "status.messagePlaceholder": { en: "What's happening?", ar: "ما الذي تفعله؟" },
  "status.clearAfter": { en: "Clear after", ar: "المسح بعد" },
  "status.endsAt": { en: "Ends", ar: "ينتهي في" },
  "status.hour": { en: "1 hour", ar: "ساعة" },
  "status.today": { en: "Today", ar: "اليوم" },
  "status.week": { en: "This week", ar: "هذا الأسبوع" },
  "status.pick": { en: "Pick a date…", ar: "اختيار تاريخ…" },
  "status.never": { en: "Never", ar: "أبدًا" },
  "status.autoReply": { en: "Automatic reply (optional)", ar: "الرد التلقائي (اختياري)" },
  "status.autoReplyPlaceholder": {
    en: "I'm out until Sunday. For urgent things, ask my agent.",
    ar: "أنا خارج المكتب حتى الأحد. للأمور العاجلة اسأل وكيلي.",
  },
  "status.autoReplySwitch": {
    en: "Send the reply once per person, only when they message me",
    ar: "إرسال الرد مرة واحدة لكل شخص، فقط عندما يراسلني",
  },
  "status.save": { en: "Save", ar: "حفظ" },
  "status.tooLong": {
    en: "The message is longer than 100 characters.",
    ar: "الرسالة أطول من ١٠٠ حرف.",
  },
  "status.badDate": { en: "Choose a time in the future.", ar: "اختر وقتًا في المستقبل." },
  "status.replyTooLong": {
    en: "The automatic reply is longer than 500 characters.",
    ar: "الرد التلقائي أطول من ٥٠٠ حرف.",
  },
  "status.err.load": {
    en: "Couldn't load your status. Your laptop may need updating.",
    ar: "تعذّر تحميل حالتك. قد يحتاج الكمبيوتر إلى تحديث.",
  },
  "status.err.save": { en: "Couldn't save the status.", ar: "تعذّر حفظ الحالة." },
  // Out of office banner in a chat: "Muhammad is out of office until Sun 7 Dec".
  "status.oooBanner": { en: "{who} is out of office", ar: "{who} خارج المكتب" },
  "status.oooBannerUntil": {
    en: "{who} is out of office until {date}",
    ar: "{who} خارج المكتب حتى {date}",
  },
  "status.oooStillArrive": { en: "Messages still arrive.", ar: "الرسائل تصل كالمعتاد." },

  // ---- Date and time picker ----
  "picker.quick": { en: "Quick picks", ar: "اختيارات سريعة" },
  "picker.in30": { en: "In 30 min", ar: "بعد 30 دقيقة" },
  "picker.in1h": { en: "In 1 hour", ar: "بعد ساعة" },
  "picker.tomorrow": { en: "Tomorrow 9:00", ar: "غدًا 9:00" },
  "picker.monday": { en: "Next Monday 9:00", ar: "الاثنين القادم 9:00" },
  "picker.prev": { en: "Previous month", ar: "الشهر السابق" },
  "picker.next": { en: "Next month", ar: "الشهر التالي" },
  "picker.time": { en: "Time", ar: "الوقت" },
  "picker.earlier": { en: "15 minutes earlier", ar: "قبل 15 دقيقة" },
  "picker.later": { en: "15 minutes later", ar: "بعد 15 دقيقة" },

  // ---- People: segments and the Calls list ----
  "people.segments": { en: "People sections", ar: "أقسام الأشخاص" },
  "people.seg.chats": { en: "Chats", ar: "المحادثات" },
  "people.seg.calls": { en: "Calls", ar: "المكالمات" },
  "people.seg.groups": { en: "Groups", ar: "المجموعات" },
  "people.callsOpen": {
    en: "Open Calls (do not disturb, contacts)",
    ar: "فتح المكالمات (عدم الإزعاج، جهات الاتصال)",
  },
  "people.callsLoading": { en: "Loading calls…", ar: "جارٍ تحميل المكالمات…" },
  "people.callsFailed": { en: "Couldn't load the calls.", ar: "تعذّر تحميل المكالمات." },
  "people.callsEmpty": { en: "No calls yet.", ar: "لا توجد مكالمات بعد." },
  "people.unreadA11y": { en: "{count} unread", ar: "{count} غير مقروءة" },
  "people.noGroups": { en: "No group chats yet.", ar: "لا توجد مجموعات بعد." },
  "people.startGroup": { en: "Start a group", ar: "ابدأ مجموعة" },
  "workspace.sections": { en: "Workspace sections", ar: "أقسام مساحة العمل" },
  "home.terminalConfirm": {
    en: "Open a terminal for {project} on your laptop?",
    ar: "فتح طرفية لمشروع {project} على الكمبيوتر؟",
  },
  "home.terminalOpen": { en: "Open", ar: "فتح" },
  "people.voice": { en: "Voice", ar: "صوتية" },
  "people.video": { en: "Video", ar: "فيديو" },
  "people.incoming": { en: "Incoming", ar: "واردة" },
  "people.outgoing": { en: "Outgoing", ar: "صادرة" },
  "people.inInbox": { en: "Waiting in your Inbox", ar: "بانتظارك في صندوق الوارد" },
  "people.dismissedInbox": { en: "Dismissed from your Inbox", ar: "أُزيلت من صندوق الوارد" },
  "people.olderInbox": {
    en: "Older than 7 days: history only",
    ar: "أقدم من 7 أيام: في السجل فقط",
  },
  "people.callBack": { en: "Call {name}", ar: "اتصل بـ {name}" },
  "people.videoBack": { en: "Video call {name}", ar: "مكالمة فيديو مع {name}" },

  // ---- Inbox, Changes, Collaboration ----
  "inbox.loading": { en: "Loading your Inbox…", ar: "جارٍ تحميل صندوق الوارد…" },
  "inbox.loadFailed": {
    en: "Couldn't load your Inbox. Check the connection to your laptop.",
    ar: "تعذّر تحميل صندوق الوارد. تحقق من الاتصال بالكمبيوتر.",
  },
  "changes.noOpenSessions": {
    en: "Changes shows the sessions that are open on your laptop, and none is open right now. Sessions you have finished are in Sessions.",
    ar: "تعرض التغييرات الجلسات المفتوحة على الكمبيوتر، ولا توجد جلسة مفتوحة الآن. الجلسات المنتهية في قسم الجلسات.",
  },
  "changes.goToSessions": { en: "Go to Sessions", ar: "الانتقال إلى الجلسات" },
  "collab.nav.chat": { en: "Chat", ar: "المحادثات" },
  "collab.nav.chatDesc": {
    en: "Message your contacts and groups",
    ar: "راسل جهات اتصالك ومجموعاتك",
  },
  "collab.nav.calls": { en: "Calls", ar: "المكالمات" },
  "collab.nav.callsDesc": {
    en: "Voice and video calls, and do not disturb",
    ar: "مكالمات صوتية ومرئية، وعدم الإزعاج",
  },
  "collab.nav.work": { en: "Working together", ar: "العمل معًا" },
  "collab.nav.workDesc": {
    en: "Requests, edits and shared sessions",
    ar: "الطلبات والتعديلات والجلسات المشتركة",
  },
  "collab.nav.inbox": { en: "Inbox", ar: "صندوق الوارد" },
  "collab.nav.inboxDesc": {
    en: "Everything waiting for you",
    ar: "كل ما ينتظرك",
  },

  // ---- Notifications without Firebase (connected mode) ----
  "settings.notifications.connected": {
    en: "On while Jarvis is connected to your laptop",
    ar: "مفعّلة أثناء اتصال Jarvis بالكمبيوتر",
  },
  "settings.notifications.noPush": {
    en: "Notifications that reach a closed app need push from Firebase, which this build does not have. Until then, Jarvis notifies you while it is connected.",
    ar: "الإشعارات التي تصل إلى تطبيق مغلق تحتاج إلى Firebase، وهذا الإصدار لا يحتويه. حتى ذلك الحين ينبّهك Jarvis أثناء اتصاله.",
  },
  "settings.keepConnected": {
    en: 'Stay connected in the background (shows a quiet "Jarvis is connected" notification)',
    ar: "البقاء متصلًا في الخلفية (يعرض إشعارًا هادئًا «Jarvis متصل»)",
  },
  "settings.timeFormat": { en: "Time format", ar: "تنسيق الوقت" },
  "settings.timeFormat.auto": { en: "Automatic (system)", ar: "تلقائي (النظام)" },
  "settings.timeFormat.12h": { en: "12-hour", ar: "12 ساعة" },
  "settings.timeFormat.24h": { en: "24-hour", ar: "24 ساعة" },
  "settings.timeFormat.hint": {
    en: "How times show in chat, calls and the Inbox.",
    ar: "كيف تظهر الأوقات في الدردشة والمكالمات وصندوق الوارد.",
  },
  "settings.notificationVolume": { en: "Notification volume", ar: "مستوى صوت الإشعارات" },
  "settings.notificationVolume.hint": {
    en: "The sound of a new message while the app is open. 0 keeps it silent; the phone's own volume sets how loud.",
    ar: "صوت الرسالة الجديدة أثناء فتح التطبيق. 0 يعني بلا صوت، ومستوى صوت الهاتف يحدد شدته.",
  },
  "settings.notificationVolume.down": { en: "Lower the volume", ar: "خفض الصوت" },
  "settings.notificationVolume.up": { en: "Raise the volume", ar: "رفع الصوت" },
  "settings.notificationPreviews": {
    en: "Show message previews in notifications",
    ar: "إظهار معاينة الرسائل في الإشعارات",
  },
  "settings.fullScreenCalls": {
    en: "Incoming calls can't ring over the lock screen until you allow full-screen notifications.",
    ar: "لن تظهر المكالمات الواردة على شاشة القفل حتى تسمح بالإشعارات بملء الشاشة.",
  },
  "settings.fullScreenCallsOpen": {
    en: "Allow full-screen calls",
    ar: "السماح بالمكالمات بملء الشاشة",
  },
  "notify.serviceTitle": { en: "Jarvis is connected", ar: "Jarvis متصل" },
  "notify.serviceText": {
    en: "Keeping your messages and calls coming in",
    ar: "لتصلك رسائلك ومكالماتك",
  },
  "notify.locked": {
    en: "Jarvis locked itself. Open it to keep notifications coming.",
    ar: "قفل Jarvis نفسه. افتحه لتستمر الإشعارات.",
  },
  "notify.channel.messages": { en: "Messages", ar: "الرسائل" },
  "notify.channel.quiet": { en: "Messages (quiet)", ar: "الرسائل (هادئة)" },
  "notify.channel.requests": { en: "Requests", ar: "الطلبات" },
  "notify.channel.missed": { en: "Missed calls", ar: "المكالمات الفائتة" },
  "notify.sentMessage": { en: "@{login} sent you a message", ar: "أرسل لك @{login} رسالة" },
  "notify.incomingVoice": { en: "Incoming voice call", ar: "مكالمة صوتية واردة" },
  "notify.incomingVideo": { en: "Incoming video call", ar: "مكالمة فيديو واردة" },
  "notify.accept": { en: "Accept", ar: "قبول" },
  "notify.decline": { en: "Decline", ar: "رفض" },
  "notify.missedTitle": { en: "Missed call", ar: "مكالمة فائتة" },
  "notify.missedVoice": { en: "Missed voice call from {who}", ar: "مكالمة صوتية فائتة من {who}" },
  "notify.missedVideo": { en: "Missed video call from {who}", ar: "مكالمة فيديو فائتة من {who}" },
  "notify.connectTitle": { en: "Connect request", ar: "طلب اتصال" },
  "notify.connectBody": { en: "{who} wants to connect", ar: "{who} يريد الاتصال بك" },
  "notify.requestTitle": { en: "Request waiting", ar: "طلب بانتظارك" },
  "notify.requestBody": {
    en: "{who} sent a request for your approval",
    ar: "{who} أرسل طلبًا بانتظار موافقتك",
  },
  "notify.replyReady": {
    en: "The reply to {who} is ready to send",
    ar: "الرد على {who} جاهز للإرسال",
  },
} as const satisfies Record<string, Record<"en" | "ar", string>>;
