// "People on phone", in the phone app. Spread into STRINGS (i18n.ts).

export const PEOPLE_PHONE_STRINGS = {
  "peoplePhone.onPhone": { en: "People runs on this phone", ar: "المحادثات تعمل على هذا الهاتف" },
  "peoplePhone.onLaptop": { en: "People runs on your laptop", ar: "المحادثات تعمل على حاسوبك" },
  "peoplePhone.nowhere": {
    en: "Your laptop is not answering. This phone takes over shortly.",
    ar: "حاسوبك لا يستجيب. يتولى هذا الهاتف المهمة بعد قليل.",
  },
  "peoplePhone.waiting": { en: "Waiting to send: {n}", ar: "بانتظار الإرسال: {n}" },
  "peoplePhone.take": { en: "Use on this phone", ar: "استخدام على هذا الهاتف" },
  "peoplePhone.switch": { en: "Switch to the laptop", ar: "الانتقال إلى الحاسوب" },
  "peoplePhone.behind": {
    en: "Not synced with the laptop yet. New messages from this phone may be missing there.",
    ar: "لم تتم المزامنة مع الحاسوب بعد. قد تنقصه رسائل جديدة من هذا الهاتف.",
  },
  "peoplePhone.syncNow": { en: "Sync now", ar: "مزامنة الآن" },
  "peoplePhone.local": {
    en: "Your relay is on Tailscale or your local network. With the laptop off this needs a Cloudflare or public relay.",
    ar: "مُرحِّلك على Tailscale أو الشبكة المحلية. ومع إيقاف الحاسوب يلزم مُرحِّل Cloudflare أو عام.",
  },
  "peoplePhone.background": {
    en: "Calls and messages reach you while This phone is the computer on screen, also in the background. Not if Android closes Jarvis.",
    ar: "تصلك المكالمات والرسائل ما دام «هذا الهاتف» هو الحاسوب المعروض، حتى في الخلفية. ولا تصلك إذا أغلق Android تطبيق Jarvis.",
  },
  "peoplePhone.background.ios": {
    en: "Calls and messages reach you while This phone is the computer on screen and Jarvis is open. iOS pauses them while you use another app.",
    ar: "تصلك المكالمات والرسائل ما دام «هذا الهاتف» هو الحاسوب المعروض وJarvis مفتوحًا. ويوقفها iOS مؤقتًا أثناء استخدامك تطبيقًا آخر.",
  },
  "peoplePhone.unlock": {
    en: "Unlock Jarvis to receive calls",
    ar: "افتح قفل Jarvis لتصلك المكالمات",
  },
  "peoplePhone.asking": { en: "Claude is asking", ar: "Claude يسأل" },
  "peoplePhone.otherPhone": {
    en: "Another phone holds People. Turn the switch off and on again on the laptop.",
    ar: "هاتف آخر يحتفظ بالمحادثات. أوقف الخيار على الحاسوب ثم شغّله من جديد.",
  },
  "peoplePhone.ownIdentity": {
    en: "This phone's Jarvis is signed in to GitHub itself. Sign out there to use your laptop's identity.",
    ar: "‏Jarvis على هذا الهاتف مسجَّل الدخول إلى GitHub بنفسه. سجّل الخروج منه لاستخدام هوية حاسوبك.",
  },
  "peoplePhone.handedBack": {
    en: "People was switched off on the laptop. It no longer runs on this phone.",
    ar: "أُوقفت المحادثات من الحاسوب. لم تعد تعمل على هذا الهاتف.",
  },
  "peoplePhone.handback": {
    en: "The laptop did not take back what you did here. Nothing is deleted, and Jarvis tries again. If this stays, switch People on for this phone again on the laptop.",
    ar: "لم يستعد الحاسوب ما قمت به هنا. لم يُحذف شيء، وسيحاول Jarvis مجددًا. إذا استمر ذلك، شغّل المحادثات لهذا الهاتف من جديد على الحاسوب.",
  },
  "peoplePhone.handbackVersion": {
    en: "Jarvis on the laptop is older than on this phone, so it cannot take back what you did here. Nothing is deleted. Update Jarvis on the laptop.",
    ar: "إصدار Jarvis على الحاسوب أقدم من إصدار هذا الهاتف، فلا يمكنه استعادة ما قمت به هنا. لم يُحذف شيء. حدِّث Jarvis على الحاسوب.",
  },
  "peoplePhone.files": {
    en: "Attached files stay on the device that received them.",
    ar: "تبقى الملفات المرفقة على الجهاز الذي استلمها.",
  },
  "peoplePhone.failed": { en: "That did not work. Try again.", ar: "لم يتم ذلك. حاول مجددًا." },
} as const;
