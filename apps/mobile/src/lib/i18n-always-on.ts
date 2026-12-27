// Project access, the Sync screen and the locked and removed states.
// Spread into STRINGS (i18n.ts).

export const ALWAYS_ON_STRINGS = {
  "access.live": { en: "Live only", ar: "مباشر فقط" },
  "access.read": { en: "Read only", ar: "قراءة فقط" },
  "access.edit": { en: "Edit", ar: "تعديل" },
  "access.full": { en: "Full", ar: "كامل" },
  "access.live.line": {
    en: "You use this project on the laptop, live. No copy is kept here.",
    ar: "تستخدم هذا المشروع على اللابتوب مباشرةً. لا تُحفظ هنا أي نسخة.",
  },
  "access.read.line": {
    en: "This phone may keep a copy to browse. It cannot send changes back.",
    ar: "يمكن لهذا الهاتف الاحتفاظ بنسخة للتصفح. لا يستطيع إرسال تغييرات منها.",
  },
  "access.edit.line": {
    en: "This phone may keep a copy, change it and send its commits back.",
    ar: "يمكن لهذا الهاتف الاحتفاظ بنسخة وتعديلها وإرسال تعديلاته المحفوظة.",
  },
  "access.full.line": {
    en: "Edit, plus commands and runner jobs from this phone.",
    ar: "التعديل، ومعه الأوامر ومهام المشغّل من هذا الهاتف.",
  },
  "sync.title": { en: "Sync", ar: "المزامنة" },
  "sync.now": { en: "Sync now", ar: "زامن الآن" },
  "sync.busy": { en: "Syncing…", ar: "جارٍ المزامنة…" },
  "sync.done": { en: "Synced.", ar: "تمت المزامنة." },
  "sync.failed": {
    en: "Could not sync with the laptop. Nothing was lost; try again.",
    ar: "تعذرت المزامنة مع اللابتوب. لم يُفقد شيء، حاول مرة أخرى.",
  },
  "sync.onPhone": { en: "On this phone", ar: "على هذا الهاتف" },
  "sync.nothing": { en: "Nothing waiting.", ar: "لا شيء بالانتظار." },
  "sync.waitingCount": { en: "{n} waiting on this phone", ar: "{n} بالانتظار على هذا الهاتف" },
  "sync.notTaken": {
    en: "The laptop did not take {n}: their project is Live only or Read there. On the laptop, change it in Settings, Phone access.",
    ar: "لم يقبل اللابتوب {n}: مشروعها هناك مباشر فقط أو للقراءة. غيّر ذلك على اللابتوب من الإعدادات، Phone access.",
  },
  "sync.refusedCount": { en: "{n} refused", ar: "{n} مرفوضة" },
  "sync.refusedTitle": { en: "Refused by the laptop", ar: "رفضها اللابتوب" },
  "sync.dismiss": { en: "Dismiss", ar: "تجاهل" },
  "sync.lastSynced": { en: "Last synced {when}", ar: "آخر مزامنة: {when}" },
  "sync.never": { en: "Not synced yet", ar: "لم تتم المزامنة بعد" },
  "sync.offline": {
    en: "Offline. Your changes are safe on this phone.",
    ar: "غير متصل. تغييراتك محفوظة على هذا الهاتف.",
  },
  "sync.item.quickAdd": { en: "Todo: {text}", ar: "مهمة: {text}" },
  "sync.item.addSubtask": { en: "Sub-task: {text}", ar: "مهمة فرعية: {text}" },
  "sync.item.comment": { en: "Comment: {text}", ar: "تعليق: {text}" },
  "sync.item.setStatus": { en: "Status change: {text}", ar: "تغيير الحالة: {text}" },
  "locked.title": { en: "Locked after 7 days", ar: "مقفل بعد 7 أيام" },
  "locked.body": {
    en: "The phone has not reached the laptop for a week.",
    ar: "لم يصل الهاتف إلى اللابتوب منذ أسبوع.",
  },
  "locked.unsent": {
    en: "Unsent changes ({n}) are safe and encrypted.",
    ar: "التغييرات غير المرسلة ({n}) محفوظة ومشفّرة.",
  },
  "locked.kept": {
    en: "Your todos are still encrypted here.",
    ar: "مهامك ما زالت مشفّرة على هذا الهاتف.",
  },
  "locked.signIn": { en: "Sign in with the laptop", ar: "سجّل الدخول مع اللابتوب" },
  "conn.removed": {
    en: "This phone was removed. Its offline copy was wiped.",
    ar: "أُزيل هذا الهاتف. مُسحت نسخته المحفوظة دون اتصال.",
  },
  "conn.removed.web": {
    en: "This browser was removed. Its offline copy was wiped.",
    ar: "أُزيل هذا المتصفح. مُسحت نسخته المحفوظة دون اتصال.",
  },
  "conn.pairAgainRefusedBody": {
    en: "Your unsent changes are kept on this phone. Scan a new QR code from the laptop to send them.",
    ar: "تغييراتك غير المرسلة محفوظة على هذا الهاتف. امسح رمز QR جديدًا من اللابتوب لإرسالها.",
  },
  "removed.title": { en: "This phone was removed", ar: "أُزيل هذا الهاتف" },
  "removed.body": {
    en: "The offline todos and keys for that computer are gone from this phone. Pair it again from Devices on the laptop.",
    ar: "حُذفت من هذا الهاتف المهام المحفوظة ومفاتيح ذلك الحاسوب. أعد الإقران من الأجهزة على اللابتوب.",
  },
  "kept.title": { en: "Kept from an earlier pairing", ar: "محفوظ من اقتران سابق" },
  "kept.body": {
    en: "Unsent changes and offline todos for {name} are kept. Pair it again to send them.",
    ar: "التغييرات غير المرسلة والمهام المحفوظة الخاصة بـ {name} ما زالت هنا. أعد الاقتران لإرسالها.",
  },
  "kept.delete": { en: "Delete kept data", ar: "احذف البيانات المحفوظة" },
  "kept.confirmTitle": {
    en: "Delete what is kept for {name}?",
    ar: "حذف المحفوظ الخاص بـ {name}؟",
  },
  "kept.confirmBody": {
    en: "Unsent changes are lost. This cannot be undone.",
    ar: "ستضيع التغييرات غير المرسلة. لا يمكن التراجع.",
  },
} as const;
