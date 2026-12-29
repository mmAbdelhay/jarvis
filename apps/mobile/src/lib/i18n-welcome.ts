// First-launch welcome strings (design/collab/beta2/welcome-wizard.html, phone counterpart).
// Spread into STRINGS (i18n.ts). en and ar are both required, and ar must differ from en.
// Each headline is two pieces (before, and the accent word that takes the blue-to-violet colour);
// the closing full stop is added by the screen.

export const WELCOME_STRINGS = {
  "welcome.kicker.welcome": { en: "STEP 1 · WELCOME", ar: "الخطوة 1 · الترحيب" },
  "welcome.kicker.notifications": { en: "STEP 2 · NOTIFICATIONS", ar: "الخطوة 2 · الإشعارات" },
  "welcome.kicker.pair": { en: "STEP 3 · PAIR", ar: "الخطوة 3 · الاقتران" },
  "welcome.h.welcome.pre": { en: "Hello, I'm ", ar: "مرحبًا، أنا " },
  "welcome.h.welcome.accent": { en: "Jarvis", ar: "جارفيس" },
  "welcome.h.notifications.pre": { en: "Stay in the ", ar: "ابقَ على " },
  "welcome.h.notifications.accent": { en: "loop", ar: "اطلاع" },
  "welcome.h.pair.pre": { en: "Take me ", ar: "خذني " },
  "welcome.h.pair.accent": { en: "with you", ar: "معك" },
  "welcome.lead.welcome": {
    en: "Your sessions, calls and approvals — straight from your computer.",
    ar: "جلساتك ومكالماتك وموافقاتك — مباشرةً من حاسوبك.",
  },
  "welcome.lead.notifications": {
    en: "Calls, approvals and messages reach you while Jarvis stays connected in the background. A quiet notification shows it is running.",
    ar: "تصلك المكالمات والموافقات والرسائل ما دام جارفيس متصلًا في الخلفية. يظهر إشعار هادئ يبيّن أنه يعمل.",
  },
  "welcome.lead.pair": {
    en: "Open Jarvis on your computer → Settings → Phones and tablets, then scan the code.",
    ar: "افتح جارفيس على حاسوبك ← الإعدادات ← الهواتف والأجهزة اللوحية، ثم امسح الرمز.",
  },
  "welcome.getStarted": { en: "Get started", ar: "ابدأ" },
  "welcome.allowNotifications": { en: "Allow notifications", ar: "السماح بالإشعارات" },
  "welcome.notNow": { en: "Not now", ar: "ليس الآن" },
  "welcome.scanCode": { en: "Scan code", ar: "امسح الرمز" },
  "welcome.done": { en: "Done", ar: "تم" },
  "welcome.back": { en: "Back", ar: "رجوع" },
  "welcome.stepOf": { en: "Step {n} of {total}", ar: "الخطوة {n} من {total}" },
  "welcome.show": { en: "Show welcome", ar: "عرض الترحيب" },
  "welcome.showHint": {
    en: "Replays the first-launch welcome. Your pairing stays.",
    ar: "يعيد عرض ترحيب أول تشغيل. يبقى اقترانك كما هو.",
  },
} as const satisfies Record<string, Record<"en" | "ar", string>>;
