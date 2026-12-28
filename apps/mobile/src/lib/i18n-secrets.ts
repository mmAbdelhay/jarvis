// "Secrets on phone", in the phone app. Spread into STRINGS (i18n.ts).

export const SECRETS_STRINGS = {
  "secrets.title": { en: "Secrets", ar: "الأسرار" },
  "secrets.explain": {
    en: "What you chose on the laptop, under Phone access. Programs on this phone, Claude included, can read it.",
    ar: "ما اخترته على الحاسوب ضمن «وصول الهاتف». تستطيع برامج هذا الهاتف، ومنها Claude، قراءته.",
  },
  "secrets.count": { en: "On this phone: {n}", ar: "على هذا الهاتف: {n}" },
  "secrets.updated": { en: "Last update: {when}", ar: "آخر تحديث: {when}" },
  "secrets.never": { en: "Nothing received yet.", ar: "لم يصل شيء بعد." },
  "setup.title": { en: "Terminal setup", ar: "إعداد الطرفية" },
  "setup.count": {
    en: "From the laptop: {n} files. New terminals pick up changes.",
    ar: "من الحاسوب: {n} ملف. الطرفيات الجديدة تلتقط التغييرات.",
  },
  "setup.none": {
    en: "Nothing yet. On the laptop, open Settings, Phone access, Terminal setup.",
    ar: "لا شيء بعد. على الحاسوب افتح الإعدادات ثم «وصول الهاتف» ثم «إعداد الطرفية».",
  },
  "setup.everything": { en: "Get everything from the laptop", ar: "اجلب كل شيء من الحاسوب" },
  "setup.everythingNote": {
    en: "Skills, settings, memories, tools and plugins of the accounts ticked on the laptop. New memories from this phone go back too.",
    ar: "المهارات والإعدادات والذاكرة والأدوات والإضافات للحسابات المحددة على الحاسوب. وتعود الذاكرة الجديدة من هذا الهاتف أيضًا.",
  },
  "setup.memories": {
    en: "Memories: {n}. The same on the laptop and here.",
    ar: "الذاكرة: {n}. نفسها على الحاسوب وهنا.",
  },
  "setup.memoriesNone": {
    en: "Memories: none yet. Each project's level must be above Live only.",
    ar: "الذاكرة: لا شيء بعد. يجب أن يتجاوز مستوى كل مشروع «مباشر فقط».",
  },
  "setup.accounts": { en: "Accounts and sign-in", ar: "الحسابات وتسجيل الدخول" },
  "setup.shell": { en: "Shell shortcuts", ar: "اختصارات الصدفة" },
  "setup.git": { en: "git settings", ar: "إعدادات git" },
  "setup.account": { en: "Account {name}", ar: "الحساب {name}" },
  "setup.tools": { en: "Tools of {name}", ar: "أدوات {name}" },
  "setup.plugins": { en: "Plugins of {name}", ar: "إضافات {name}" },
  "setup.file": { en: "{name}", ar: "\u200f{name}" },
  "accounts.title": { en: "Accounts", ar: "الحسابات" },
  "accounts.explain": {
    en: "Claude, Codex and Copilot: sign in here once per account. GitHub accounts can come from the laptop: tick them there under Settings → Phone access.",
    ar: "Claude و Codex و Copilot: سجّل الدخول هنا مرة لكل حساب. حسابات GitHub يمكن أن تأتي من الحاسوب: حدّدها هناك في الإعدادات ← وصول الهاتف.",
  },
  "accounts.in": { en: "Signed in", ar: "مسجَّل الدخول" },
  "accounts.out": { en: "Needs sign-in", ar: "يحتاج تسجيل الدخول" },
  "accounts.unknown": {
    en: "This tool cannot say whether it is signed in.",
    ar: "هذه الأداة لا تستطيع القول إن كانت مسجَّلة الدخول.",
  },
  "accounts.missing": {
    en: "Not installed. Add its pack under Packs.",
    ar: "غير مثبّتة. أضف حزمتها من «الحزم».",
  },
  "accounts.signIn": { en: "Sign in", ar: "تسجيل الدخول" },
  "accounts.signInAll": { en: "Sign in to all ({count})", ar: "تسجيل الدخول إلى الكل ({count})" },
  "accounts.signInAllNote": {
    en: "One after another in a terminal. Before each, switch the browser to that account.",
    ar: "واحدًا بعد الآخر في طرفية. قبل كل واحد، بدّل المتصفح إلى ذلك الحساب.",
  },
  "accounts.githubAdd": { en: "Add another account", ar: "أضف حسابًا آخر" },
  "accounts.githubDefault": {
    en: "Signed in. Used by projects with no account of their own.",
    ar: "مسجَّل الدخول. تستخدمه المشاريع التي ليس لها حساب خاص.",
  },
  "accounts.githubNeeded": {
    en: "Needs sign-in: a project here uses it",
    ar: "يحتاج تسجيل الدخول: مشروع هنا يستخدمه",
  },
  "accounts.plugins": { en: "Install plugins", ar: "تثبيت الإضافات" },
  "accounts.pluginsWaiting": { en: "Plugins: waiting to install", ar: "الإضافات: بانتظار التثبيت" },
  "accounts.pluginsInstalling": { en: "Plugins: installing…", ar: "الإضافات: جارٍ التثبيت…" },
  "accounts.pluginsInstalled": { en: "Plugins: installed", ar: "الإضافات: مثبّتة" },
  "accounts.pluginsFailed": {
    en: "Plugins: some could not be installed.",
    ar: "الإضافات: تعذّر تثبيت بعضها.",
  },
  "accounts.failed": {
    en: "Could not ask this phone. Start Linux and try again.",
    ar: "تعذّر سؤال هذا الهاتف. شغّل لينكس وحاول من جديد.",
  },
  "accounts.refresh": { en: "Check again", ar: "تحقّق من جديد" },
  "secrets.update": { en: "Update now", ar: "تحديث الآن" },
  "secrets.updating": { en: "Updating…", ar: "جارٍ التحديث…" },
  "secrets.failed": {
    en: "Could not update. The laptop and This phone must both be reachable.",
    ar: "تعذّر التحديث. يجب أن يكون الحاسوب وهذا الهاتف متاحين معًا.",
  },
  "secrets.signIn": {
    en: "Sign in to GitHub as {login} on this phone once. That sign-in is not copied.",
    ar: "سجّل الدخول إلى GitHub بحساب {login} على هذا الهاتف مرة واحدة. هذا الدخول لا يُنسخ.",
  },
  "secrets.edited": { en: "Changed on this phone: {name}", ar: "عُدِّل على هذا الهاتف: {name}" },
  "secrets.changed": {
    en: "{name} differs here and on the laptop.",
    ar: "{name} مختلف بين هذا الهاتف والحاسوب.",
  },
  "secrets.removed": {
    en: "{name} was unticked on the laptop, but you changed it here.",
    ar: "أُلغي تحديد {name} على الحاسوب، لكنك عدّلته هنا.",
  },
  "secrets.keepPhone": { en: "Keep the phone's", ar: "أبقِ نسخة الهاتف" },
  "secrets.useLaptop": { en: "Use the laptop's", ar: "استخدم نسخة الحاسوب" },
  "secrets.delete": { en: "Delete it here", ar: "احذفه من هنا" },
  "secrets.useLaptopAsk": {
    en: "The laptop's {name} replaces the one here. What you changed on this phone is lost.",
    ar: "ستحل نسخة الحاسوب من {name} محل النسخة هنا، ويضيع ما غيّرته على هذا الهاتف.",
  },
  "secrets.deleteAsk": {
    en: "{name} is deleted from this phone, with what you changed in it.",
    ar: "سيُحذف {name} من هذا الهاتف مع ما غيّرته فيه.",
  },
  "secrets.sshKey": { en: "This phone's SSH key", ar: "مفتاح SSH لهذا الهاتف" },
  "secrets.sshHelp": {
    en: "Select the key, copy it, and add it in GitHub under Settings, SSH and GPG keys.",
    ar: "حدّد المفتاح وانسخه ثم أضفه في GitHub ضمن الإعدادات، مفاتيح SSH و GPG.",
  },
  "secrets.sshFailed": { en: "Could not read the key.", ar: "تعذّرت قراءة المفتاح." },
  "secrets.claude": {
    en: "Claude signs in on this phone by itself.",
    ar: "يسجّل Claude دخوله على هذا الهاتف بنفسه.",
  },
} as const;
