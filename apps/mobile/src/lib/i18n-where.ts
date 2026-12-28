// Where work runs: the laptop or this phone.
export const WHERE_STRINGS = {
  "where.laptop": { en: "Laptop", ar: "الحاسوب" },
  "where.runsOn": { en: "Runs on", ar: "يعمل على" },
  "where.runsOnLaptop": {
    en: "Stops if the laptop sleeps or turns off.",
    ar: "يتوقف إذا دخل الحاسوب في السكون أو أُغلق.",
  },
  "where.runsOnPhone": {
    en: "Keeps going when the laptop is off.",
    ar: "يستمر عندما يكون الحاسوب مغلقًا.",
  },
  "where.start": { en: "Start session", ar: "ابدأ الجلسة" },
  "where.startTerminal": { en: "Open terminal", ar: "افتح الطرفية" },
  "where.notReached": {
    en: "The other machine did not answer. Try again in a moment.",
    ar: "لم يستجب الجهاز الآخر. حاول مرة أخرى بعد قليل.",
  },
  "where.both": {
    en: "{laptop} on the laptop, {phone} on this phone",
    ar: "{laptop} على الحاسوب، {phone} على هذا الهاتف",
  },
  "where.allLaptop": { en: "All on the laptop", ar: "كلها على الحاسوب" },
  "where.allPhone": { en: "All on this phone", ar: "كلها على هذا الهاتف" },
  "where.oneLaptop": { en: "On the laptop", ar: "على الحاسوب" },
  "where.onePhone": { en: "On this phone", ar: "على هذا الهاتف" },
  "where.onLaptop": { en: "ON THE LAPTOP", ar: "على الحاسوب" },
  "where.onPhone": { en: "ON THIS PHONE", ar: "على هذا الهاتف" },
  "where.openLaptop": { en: "OPEN ON THE LAPTOP", ar: "المفتوح على الحاسوب" },
  "where.openPhone": { en: "OPEN ON THIS PHONE", ar: "المفتوح على هذا الهاتف" },
  "where.nothing": { en: "Nothing running", ar: "لا شيء يعمل" },
  "where.nothingOpen": { en: "Nothing open", ar: "لا شيء مفتوح" },
  "where.agents": { en: "{count} agents open", ar: "وكلاء مفتوحون: {count}" },
  "where.agentOne": { en: "1 agent open", ar: "وكيل واحد مفتوح" },
  "where.noAgents": { en: "No agents open", ar: "لا وكلاء مفتوحون" },
  "where.lastSeen": { en: "as of {when}", ar: "حتى {when}" },
  "where.terminal": { en: "Terminal {n}", ar: "الطرفية {n}" },
} as const;
