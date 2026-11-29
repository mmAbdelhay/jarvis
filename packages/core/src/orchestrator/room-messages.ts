// Room tool replies (A2), in English and Arabic.

// `@login` is wrapped in Unicode isolates in Arabic so it keeps its direction inside RTL text.
export const at = (login: string, language: "ar" | "en"): string =>
  language === "ar" ? `\u2066@${login}\u2069` : `@${login}`;

export const POST_QUOTE_MAX = 300;
// C0/C1 controls (folded to a space), and bidi, zero-width and BOM marks (dropped).
// biome-ignore lint/suspicious/noControlCharactersInRegex: folding them is the point
const QUOTE_FOLD = /[\u0000-\u001f\u007f-\u009f\s]+/g;
const QUOTE_DROP = /[\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;

/** The exact text a post would send, as one safe line: controls folded, bidi/invisible marks
 *  dropped, at most POST_QUOTE_MAX characters (the last one "…" when cut). */
export function quotePost(text: string): string {
  const line = text.replace(QUOTE_DROP, "").replace(QUOTE_FOLD, " ").trim();
  const chars = Array.from(line);
  return chars.length <= POST_QUOTE_MAX ? line : `${chars.slice(0, POST_QUOTE_MAX - 1).join("")}…`;
}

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
  confirmPost: (
    text: string,
    title: string,
    host: string | undefined,
    language: "ar" | "en",
  ): string => {
    const quoted = quotePost(text);
    if (host === undefined) {
      return language === "ar"
        ? `هل أنشر «${quoted}» باسمك في غرفتك "${title}"؟ قل "نعم" للتأكيد.`
        : `Post "${quoted}" as you to your room "${title}"? Say yes to confirm.`;
    }
    return language === "ar"
      ? `هل أنشر «${quoted}» باسمك في "${title}" لدى ${at(host, language)}؟ قل "نعم" للتأكيد.`
      : `Post "${quoted}" as you to "${title}" on ${at(host, language)}'s laptop? Say yes to confirm.`;
  },
  oneAtATime: (language: "ar" | "en"): string =>
    language === "ar"
      ? "لا أستطيع فعل إلا واحد من هذه في كل مرة، فلم أفعل أيًّا منها. اطلب واحدًا مرة أخرى."
      : "I can only do one of those at a time, so I did none of them — ask again for one.",
  confirmExpired: (language: "ar" | "en"): string =>
    language === "ar"
      ? "انتهت مهلة ذلك الطلب، فلم أفعل شيئًا. اطلبه مرة أخرى."
      : "That request expired, so I did nothing. Ask again.",
  projectNone: (project: string, language: "ar" | "en"): string =>
    language === "ar" ? `${project}: لا توجد غرف.` : `${project}: no rooms.`,
};
