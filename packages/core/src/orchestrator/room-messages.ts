// Room tool replies (A2), in English and Arabic.

// `@login` is wrapped in Unicode isolates in Arabic so it keeps its direction inside RTL text.
export const at = (login: string, language: "ar" | "en"): string =>
  language === "ar" ? `\u2066@${login}\u2069` : `@${login}`;

/** The most a brain post may be: all of it is read back in the question, and no more is sent. */
export const POST_QUOTE_MAX = 300;
// Invisible and format characters (Unicode tags, soft hyphen, variation selectors, bidi marks,
// zero-width, BOM...) are dropped; controls and whitespace runs (a newline included) fold to one
// space.
const POST_DROP = /[\p{Default_Ignorable_Code_Point}\p{Cf}]/gu;
const POST_FOLD = /[\p{Cc}\s]+/gu;

/** The text a brain post sends, exactly as its question shows it: one line with invisible
 *  characters dropped. The caller refuses it when longer than POST_QUOTE_MAX code points. */
export function cleanPost(text: string): string {
  return text.replace(POST_DROP, "").replace(POST_FOLD, " ").trim();
}

/** Quote marks inside quoted text swapped for lookalikes, so it can't fake the quote's end. */
const unquote = (text: string): string =>
  text.replace(/"/g, "\u2033").replace(/«/g, "\u2039").replace(/»/g, "\u203a");

export const ROOM_MESSAGES = {
  unavailable: (language: "ar" | "en"): string =>
    language === "ar" ? "الغرف غير متاحة الآن." : "Rooms aren't available right now.",
  noKey: (project: string, language: "ar" | "en"): string =>
    language === "ar"
      ? `المشروع ${project} ليس له مستودع git بعنوان بعيد، لذا لا يمكن أن تكون له غرف.`
      : `${project} has no git remote, so it can't have rooms.`,
  created: (title: string, project: string, language: "ar" | "en"): string =>
    language === "ar"
      ? `أنشأت الغرفة "${title}" للمشروع ${project}.`
      : `Created the room "${title}" for ${project}.`,
  createFailed: (message: string, language: "ar" | "en"): string =>
    language === "ar" ? `تعذر إنشاء الغرفة: ${message}` : `I couldn't create that room: ${message}`,
  notContact: (login: string, language: "ar" | "en"): string =>
    language === "ar"
      ? `${at(login, language)} ليس من جهات اتصالك، لذا لم أدعُه.`
      : `${at(login, language)} isn't one of your contacts, so I didn't invite them.`,
  notActive: (login: string, language: "ar" | "en"): string =>
    language === "ar"
      ? `${at(login, language)} ليس جهة اتصال نشطة بعد، لذا لم أدعُه.`
      : `${at(login, language)} isn't an active contact yet, so I didn't invite them.`,
  invited: (login: string, project: string, language: "ar" | "en"): string =>
    language === "ar"
      ? `أصبح بإمكان ${at(login, language)} الانضمام إلى غرف ${project} مع وكيله (دور: محادثة الوكيل).`
      : `${at(login, language)} can now join ${project}'s rooms with their agent (role: agent-chat).`,
  alreadyInvited: (login: string, project: string, language: "ar" | "en"): string =>
    language === "ar"
      ? `${at(login, language)} يستطيع بالفعل الانضمام إلى غرف ${project}؛ لم أغيّر شيئًا.`
      : `${at(login, language)} can already join ${project}'s rooms; I changed nothing.`,
  inviteFailed: (message: string, language: "ar" | "en"): string =>
    language === "ar" ? `تعذرت الدعوة: ${message}` : `I couldn't invite them: ${message}`,
  noRooms: (project: string, language: "ar" | "en"): string =>
    language === "ar"
      ? `لا توجد غرف مفتوحة في ${project} بعد. اطلب مني إنشاء غرفة، أو اطلب من جهة اتصال أن تدعوك إلى غرفها.`
      : `${project} has no open rooms yet. Ask me to create one, or ask a contact to invite you to theirs.`,
  noSuchRoom: (room: string, names: string, language: "ar" | "en"): string =>
    language === "ar"
      ? `لا أجد غرفة باسم "${room}". الغرف المفتوحة: ${names}.`
      : `I can't find a room called "${room}". Open rooms: ${names}.`,
  whichRoom: (names: string, language: "ar" | "en"): string =>
    language === "ar" ? `أي غرفة؟ الغرف المفتوحة: ${names}.` : `Which room? Open rooms: ${names}.`,
  emptyPost: (language: "ar" | "en"): string =>
    language === "ar" ? "ماذا أكتب في الغرفة؟" : "What should I post?",
  posted: (title: string, language: "ar" | "en"): string =>
    language === "ar" ? `نشرت الرسالة في "${title}".` : `Posted to "${title}".`,
  postFailed: (message: string, language: "ar" | "en"): string =>
    language === "ar" ? `تعذر النشر: ${message}` : `I couldn't post that: ${message}`,
  none: (language: "ar" | "en"): string =>
    language === "ar"
      ? "لا توجد غرف بعد. اطلب مني إنشاء واحدة لأحد مشاريعك."
      : "No rooms yet. Ask me to create one for a project.",
  hosted: (project: string, open: number, members: number, language: "ar" | "en"): string =>
    language === "ar"
      ? `${project}: غرف مفتوحة تستضيفها: ${open} (الأعضاء: ${members}).`
      : open === 0
        ? `${project}: you host no open rooms (${members} members).`
        : `${project}: you host ${open} open room${open === 1 ? "" : "s"} (${members} members).`,
  remote: (
    host: string,
    open: number,
    status: "ready" | "host-offline" | "not-allowed",
    language: "ar" | "en",
  ): string => {
    const state =
      status === "ready"
        ? ""
        : language === "ar"
          ? status === "host-offline"
            ? "، المضيف غير متصل"
            : "، لم يعد مسموحًا لك"
          : status === "host-offline"
            ? ", host offline"
            : ", no longer allowed";
    return language === "ar"
      ? `غرف ${at(host, language)}: المفتوحة ${open}${state}.`
      : `${at(host, language)}'s rooms: ${open} open${state}.`;
  },
  remoteRefused: (language: "ar" | "en"): string =>
    language === "ar"
      ? "افعل ذلك على اللابتوب: لا أنشئ غرفًا ولا أسمح لجهات الاتصال بالدخول بطلب من الهاتف."
      : "Do that on the laptop: I don't create rooms or let contacts in from a phone.",
  confirmInvite: (login: string, project: string, language: "ar" | "en"): string =>
    language === "ar"
      ? `هل أمنح ${at(login, language)} وصول الوكيل إلى ${project}؟ قل "نعم" للتأكيد.`
      : `Grant ${at(login, language)} agent access to ${project}? Say yes to confirm.`,
  /** `text` must already be cleanPost()ed: it is shown as is, and is what gets posted. */
  confirmPost: (
    text: string,
    title: string,
    host: string | undefined,
    language: "ar" | "en",
  ): string => {
    const quoted = unquote(text);
    const room = unquote(title);
    if (host === undefined) {
      return language === "ar"
        ? `هل أنشر في غرفتك «${room}» باسمك: «${quoted}»؟ قل "نعم" للتأكيد.`
        : `Post to your room «${room}» as you: «${quoted}»? Say yes to confirm.`;
    }
    return language === "ar"
      ? `هل أنشر في «${room}» لدى ${at(host, language)} باسمك: «${quoted}»؟ قل "نعم" للتأكيد.`
      : `Post to «${room}» on ${at(host, language)}'s laptop as you: «${quoted}»? Say yes to confirm.`;
  },
  /** I3: `text` must already be cleanPost()ed, as for confirmPost. */
  confirmSend: (text: string, session: string, language: "ar" | "en"): string =>
    language === "ar"
      ? `هل أكتب في جلسة ${unquote(session)}: «${unquote(text)}»؟ قل "نعم" للتأكيد.`
      : `Type into the ${unquote(session)} session: «${unquote(text)}»? Say yes to confirm.`,
  confirmTask: (text: string, project: string, language: "ar" | "en"): string =>
    language === "ar"
      ? `فتحت ${unquote(project)}. هل أعطي الجلسة هذه المهمة: «${unquote(text)}»؟ قل "نعم" للتأكيد.`
      : `I opened ${unquote(project)}. Give it this task: «${unquote(text)}»? Say yes to confirm.`,
  confirmCommit: (message: string, project: string, language: "ar" | "en"): string =>
    language === "ar"
      ? `هل أعمل commit للتغييرات في ${unquote(project)} بالرسالة «${unquote(message)}»؟ قل "نعم" للتأكيد.`
      : `Commit the changes in ${unquote(project)} with the message «${unquote(message)}»? Say yes to confirm.`,
  sent: (session: string, language: "ar" | "en"): string =>
    language === "ar" ? `أرسلتها إلى ${session}.` : `Sent it to ${session}.`,
  taskTooLong: (language: "ar" | "en"): string =>
    language === "ar"
      ? `هذا أطول من أن أؤكده بالصوت (أكثر من ${POST_QUOTE_MAX} حرف). اكتبه في الجلسة بنفسك.`
      : `That's too long to confirm by voice (over ${POST_QUOTE_MAX} characters) — type it into the session yourself.`,
  postTooLong: (language: "ar" | "en"): string =>
    language === "ar"
      ? `هذا أطول من أن أنشره بالصوت (أكثر من ${POST_QUOTE_MAX} حرف). استخدم لوحة الغرف.`
      : `That's too long to post by voice (over ${POST_QUOTE_MAX} characters) — use the Rooms panel.`,
  thenNext: (count: number, language: "ar" | "en"): string =>
    language === "ar"
      ? count === 1
        ? "بعد ذلك سأسألك عن الطلب الآخر."
        : `بعد ذلك سأسألك عن الطلبات الـ${count} الأخرى، واحدًا تلو الآخر.`
      : count === 1
        ? "After that I'll ask you about the other one."
        : `After that I'll ask you about the other ${count}, one at a time.`,
  confirmExpired: (language: "ar" | "en"): string =>
    language === "ar"
      ? "انتهت مهلة ذلك الطلب، فلم أفعل شيئًا. اطلبه مرة أخرى."
      : "That request expired, so I did nothing. Ask again.",
  projectNone: (project: string, language: "ar" | "en"): string =>
    language === "ar" ? `${project}: لا توجد غرف.` : `${project}: no rooms.`,
};
