// "Move work" between the laptop and this phone.
export const MOVE_STRINGS = {
  "move.link": { en: "Move work", ar: "نقل العمل" },
  "move.linkDescription": {
    en: "Between the laptop and this phone",
    ar: "بين الحاسوب وهذا الهاتف",
  },
  "move.toPhone": { en: "Move work here", ar: "انقل العمل إلى هنا" },
  "move.toLaptop": { en: "Move work to the laptop", ar: "انقل العمل إلى الحاسوب" },
  "move.allToPhone": { en: "Move everything here", ar: "انقل كل شيء إلى هنا" },
  "move.allToLaptop": { en: "Move everything to the laptop", ar: "انقل كل شيء إلى الحاسوب" },
  "move.at.phone": { en: "You are working on it here", ar: "تعمل عليه هنا" },
  "move.at.laptop": { en: "You are working on it on the laptop", ar: "تعمل عليه على الحاسوب" },
  "move.at.other": { en: "You are working on it there", ar: "تعمل عليه هناك" },
  "move.at.otherNote": {
    en: "To bring its newest work here, first move it to the laptop on {device}.",
    ar: "لإحضار أحدث عمل إلى هنا، انقله أولًا إلى الحاسوب من \u2068{device}\u2069.",
  },
  "move.since": { en: "since {when}", ar: "منذ {when}" },
  "move.oldLaptop": {
    en: "Moving work needs a newer Jarvis on the laptop.",
    ar: "نقل العمل يحتاج إلى إصدار أحدث من Jarvis على الحاسوب.",
  },
  "move.reading": { en: "Looking at what will move", ar: "جارٍ النظر فيما سينتقل" },
  "move.branch": { en: "Branch {branch}", ar: "الفرع \u2066{branch}\u2069" },
  "move.files": { en: "Unfinished files: {count}", ar: "ملفات غير مكتملة: {count}" },
  "move.noFiles": { en: "No unfinished files", ar: "لا توجد ملفات غير مكتملة" },
  "move.more": { en: "and {count} more", ar: "و{count} أخرى" },
  "move.chats": { en: "Claude chats", ar: "محادثات Claude" },
  "move.chatCount": { en: "Claude chats: {count}", ar: "محادثات Claude: {count}" },
  "move.stays": { en: "Stays where it is", ar: "يبقى في مكانه" },
  "move.staysNote": {
    en: "Settings files like .env, databases and running servers do not move.",
    ar: "ملفات الإعدادات مثل .env وقواعد البيانات والخوادم العاملة لا تنتقل.",
  },
  "move.elsewhere": {
    en: "Unfinished files in other worktrees, which stay: {count}",
    ar: "ملفات غير مكتملة في نسخ عمل أخرى، وتبقى: {count}",
  },
  "move.waits.busy": {
    en: "Claude is still working. The move waits until it finishes its step.",
    ar: "ما زال Claude يعمل. ينتظر النقل حتى ينهي خطوته.",
  },
  "move.waits.question": {
    en: "Claude is waiting for your answer. Answer it and the move goes on.",
    ar: "ينتظر Claude إجابتك. أجب عنه ليكمل النقل.",
  },
  "move.start": { en: "Move", ar: "انقل" },
  "move.nothing": { en: "Everything is there already.", ar: "كل شيء موجود هناك بالفعل." },
  "move.done.phone": {
    en: "Moved here, on {branch}.",
    ar: "انتقل إلى هنا، على \u2066{branch}\u2069.",
  },
  "move.done.laptop": {
    en: "Moved to the laptop, on {branch}.",
    ar: "انتقل إلى الحاسوب، على \u2066{branch}\u2069.",
  },
  "move.saved": {
    en: "The changes that were there are set aside. Put them back in Move work there.",
    ar: "التغييرات التي كانت هناك محفوظة جانبًا. أعدها من «نقل العمل» هناك.",
  },
  "move.review": {
    en: "Changed on both sides, left for you to review: {branches}",
    ar: "تغيّرت على الجهتين، وتُركت لتراجعها: \u2066{branches}\u2069",
  },
  "move.why.changed": {
    en: "You changed files here while it moved, so they are still here too.",
    ar: "غيّرت ملفات هنا أثناء النقل، لذا ما زالت هنا أيضًا.",
  },
  "move.why.read-only": {
    en: "This project is Read only, so the laptop keeps its copy as it was.",
    ar: "هذا المشروع للقراءة فقط، لذا يحتفظ الحاسوب بنسخته كما كانت.",
  },
  "move.chatsLeft": { en: "Chats that did not move: {count}", ar: "محادثات لم تنتقل: {count}" },
  "move.stillOpen": {
    en: "A chat that moved is still open on the first side. Close it there.",
    ar: "محادثة انتقلت ما زالت مفتوحة في الجهة الأولى. أغلقها هناك.",
  },
  "move.closeNews": { en: "Close", ar: "إغلاق" },
  "move.finishing": {
    en: "Finishing. This can take half a minute.",
    ar: "جارٍ الإنهاء. قد يستغرق ذلك نصف دقيقة.",
  },
  "move.openLaptop": {
    en: "Open the chat on the laptop",
    ar: "افتح المحادثة على الحاسوب",
  },
  "move.open": { en: "Open the chat", ar: "افتح المحادثة" },
  "move.both.dirty.laptop": {
    en: "The laptop has unfinished changes of its own. Nothing was changed.",
    ar: "في الحاسوب تغييرات غير مكتملة خاصة به. لم يتغيّر شيء.",
  },
  "move.both.dirty.phone": {
    en: "This phone has unfinished changes of its own. Nothing was changed.",
    ar: "في هذا الهاتف تغييرات غير مكتملة خاصة به. لم يتغيّر شيء.",
  },
  "move.both.newer": {
    en: "Both sides have new commits on this branch. Nothing was changed.",
    ar: "لدى الجهتين إيداعات جديدة على هذا الفرع. لم يتغيّر شيء.",
  },
  "move.both.in-use": {
    en: "The other side has this branch open in another worktree. Nothing was changed.",
    ar: "هذا الفرع مفتوح في نسخة عمل أخرى في الجهة الأخرى. لم يتغيّر شيء.",
  },
  "move.keepBoth.dirty.laptop": {
    en: "Set the laptop's changes aside and move",
    ar: "احفظ تغييرات الحاسوب جانبًا وانقل",
  },
  "move.keepBoth.dirty.phone": {
    en: "Set this phone's changes aside and move",
    ar: "احفظ تغييرات الهاتف جانبًا وانقل",
  },
  "move.keepBoth": { en: "Move to a new branch", ar: "انقل إلى فرع جديد" },
  "move.notNow": { en: "Not now", ar: "ليس الآن" },
  "move.kept": { en: "Set aside on this phone", ar: "محفوظ جانبًا على هذا الهاتف" },
  "move.kept.saved": {
    en: "Your changes on {branch}, files: {count}",
    ar: "تغييراتك على \u2066{branch}\u2069، الملفات: {count}",
  },
  "move.kept.moved": {
    en: "Moved away from {branch}, files: {count}. Kept for two weeks.",
    ar: "انتقلت من \u2066{branch}\u2069، الملفات: {count}. تُحفظ أسبوعين.",
  },
  "move.putBack": { en: "Put back", ar: "أعدها" },
  "move.putBackDone": { en: "They are on {branch}.", ar: "هي على \u2066{branch}\u2069." },
  "move.delete": { en: "Delete", ar: "احذف" },
  "move.deleteBody": {
    en: "These changes are kept nowhere else on this phone. This cannot be undone.",
    ar: "هذه التغييرات ليست محفوظة في مكان آخر على هذا الهاتف. لا يمكن التراجع.",
  },
} as const;
