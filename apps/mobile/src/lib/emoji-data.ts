// The phone's copy of packages/desktop/renderer/emoji-data.ts (emoji-data.parity.test.ts keeps them equal).
// The emoji picker's data (beta 2): bundled, so picking an emoji never touches the network.
// One line per emoji: the emoji, then its English search words. Arabic search falls back to
// these words; the emoji themselves need no translation.

export type EmojiCategory = "smileys" | "people" | "nature" | "food" | "objects" | "symbols";

export type Emoji = { e: string; words: string; cat: EmojiCategory };

const DATA: Record<EmojiCategory, string> = {
  smileys: `
😀 grinning smile happy
😃 smiley happy joy
😄 smile happy laugh
😁 grin beaming
😆 laughing satisfied
😅 sweat smile relief
🤣 rofl rolling laughing
😂 joy tears laughing
🙂 slightly smiling
🙃 upside down
😉 wink
😊 blush smiling
😇 innocent halo angel
🥰 love hearts
😍 heart eyes love
🤩 star struck excited
😘 kiss blow
😋 yum tasty
😛 tongue
😜 wink tongue crazy
🤪 zany crazy
😎 cool sunglasses
🤓 nerd glasses
🧐 monocle curious
🤔 thinking hmm
🤨 raised eyebrow skeptical
😐 neutral
😑 expressionless
😶 no mouth silent
🙄 eye roll
😏 smirk
😬 grimace awkward
😌 relieved
😔 pensive sad
😪 sleepy
😴 sleeping zzz
🤤 drool
😷 mask sick
🤒 thermometer sick
🤯 mind blown exploding
🥳 party celebrate
🥺 pleading puppy eyes
😢 cry sad tear
😭 sob crying
😤 triumph huff
😡 angry rage
🤬 cursing swearing
😱 scream fear
😳 flushed embarrassed
🫠 melting
🫡 salute
🤗 hug hugging
🤭 hand over mouth oops
🤫 shush quiet
😈 devil smiling imp
💀 skull dead
🤖 robot bot agent
👻 ghost
💩 poop
🙈 see no evil monkey
`,
  people: `
👍 thumbs up yes ok like +1
👎 thumbs down no dislike -1
👌 ok hand perfect
✌️ victory peace
🤞 crossed fingers luck
🤟 love you
🤘 rock horns
👏 clap applause
🙌 raised hands hooray
👐 open hands
🤲 palms up
🙏 pray please thanks
🤝 handshake deal
💪 muscle strong flex
👋 wave hello bye
🤚 raised back hand
✋ raised hand stop high five
🖐️ hand fingers
👊 fist bump punch
✊ raised fist
👈 point left
👉 point right
👆 point up
👇 point down
☝️ index up
✍️ writing
🫶 heart hands
👀 eyes look watching
🧠 brain smart
👶 baby
🧑 person
👩 woman
👨 man
🧑‍💻 technologist developer coder
👩‍💻 woman developer coder
👨‍💻 man developer coder
🧑‍🚀 astronaut
🦸 superhero
🧙 mage wizard
🙋 raising hand question
🤷 shrug dunno
🤦 facepalm
🙇 bow sorry
💃 dancing
🕺 man dancing
🏃 running
🚶 walking
`,
  nature: `
🐶 dog puppy
🐱 cat kitten
🐭 mouse
🦊 fox
🐻 bear
🐼 panda
🐨 koala
🐯 tiger
🦁 lion
🐮 cow
🐷 pig
🐸 frog
🐵 monkey
🐔 chicken
🐧 penguin
🐦 bird
🦅 eagle
🦉 owl
🐝 bee honeybee
🐛 bug caterpillar
🦋 butterfly
🐢 turtle slow
🐍 snake python
🐙 octopus
🐳 whale docker
🐬 dolphin
🦀 crab rust
🐪 camel
🌵 cactus
🌲 tree evergreen
🌴 palm tree
🌱 seedling sprout
🍀 clover luck
🍁 maple leaf
🌸 cherry blossom
🌹 rose
🌻 sunflower
🌞 sun face
🌙 moon crescent night
⭐ star
🌟 glowing star
⚡ lightning zap fast
🔥 fire lit hot
🌈 rainbow
☀️ sunny
☁️ cloud
🌧️ rain
❄️ snow snowflake
🌊 wave ocean
`,
  food: `
🍎 apple
🍊 orange tangerine
🍋 lemon
🍌 banana
🍉 watermelon
🍇 grapes
🍓 strawberry
🍒 cherries
🍑 peach
🥑 avocado
🌶️ hot pepper chili
🥕 carrot
🌽 corn
🥐 croissant
🍞 bread
🧀 cheese
🍔 burger hamburger
🍟 fries
🍕 pizza
🌮 taco
🌯 burrito
🥙 falafel shawarma pita
🍜 ramen noodles
🍣 sushi
🍪 cookie
🎂 birthday cake
🍰 cake shortcake
🍩 doughnut donut
🍫 chocolate
🍿 popcorn
☕ coffee tea hot
🍵 tea
🧃 juice
🥤 soda cup
🍺 beer
🍷 wine
🥂 cheers toast
🍽️ plate dinner
`,
  objects: `
💻 laptop computer
🖥️ desktop computer
⌨️ keyboard
🖱️ mouse computer
📱 phone mobile
☎️ telephone call
🎧 headphones
🎤 microphone mic
🎥 movie camera video
📷 camera photo
💡 bulb idea
🔦 flashlight
🔋 battery
🔌 plug
🧲 magnet
🔧 wrench fix tool
🔨 hammer
🛠️ tools build
⚙️ gear settings
🧪 test tube experiment
🔬 microscope
🔭 telescope
📦 package box ship
📁 folder
📄 page document
📝 memo note write
📌 pin pushpin
📎 paperclip attach
✂️ scissors
🔒 lock secure
🔑 key
🗝️ old key
🛡️ shield security
🧯 extinguisher
🚀 rocket ship launch deploy
✈️ airplane
🚗 car
🚲 bicycle
⏰ alarm clock
⏳ hourglass waiting
📅 calendar date
📈 chart up growth
📉 chart down
📊 bar chart stats
🎉 tada party celebrate
🎊 confetti
🎁 gift present
🏆 trophy win
🥇 gold medal first
🎯 target bullseye goal
🎮 game controller
🧩 puzzle piece
📚 books
✏️ pencil
🖊️ pen
💰 money bag
💸 money flying
`,
  symbols: `
❤️ red heart love
🧡 orange heart
💛 yellow heart
💚 green heart
💙 blue heart
💜 purple heart
🖤 black heart
🤍 white heart
💔 broken heart
💯 hundred perfect
✅ check done yes
☑️ ballot check
✔️ check mark
❌ cross no wrong
❎ cross mark button
⭕ circle
🚫 prohibited forbidden
⛔ no entry
⚠️ warning
❗ exclamation important
❓ question
‼️ double exclamation
💤 zzz sleep
💬 speech chat comment
💭 thought
🗨️ speech left
🔔 bell notification
🔕 no bell mute
➕ plus add
➖ minus
✖️ multiply
➗ divide
♻️ recycle
🔁 repeat
🔄 refresh arrows
⬆️ up arrow
⬇️ down arrow
⬅️ left arrow
➡️ right arrow
🆗 ok button
🆕 new
🆒 cool button
🔴 red circle
🟠 orange circle
🟡 yellow circle
🟢 green circle
🔵 blue circle
🟣 purple circle
⚫ black circle
⚪ white circle
✨ sparkles
💥 boom collision
🎵 music note
🏁 finish flag
🚩 red flag
🏳️ white flag
🇪🇬 egypt flag
🇸🇦 saudi arabia flag
🇦🇪 uae flag
🇺🇸 usa flag
🇬🇧 uk flag
1️⃣ one keycap
2️⃣ two keycap
3️⃣ three keycap
`,
};

/** The picker's tabs (the design's five, after Frequent); food and drink sit under Nature. */
export const EMOJI_CATEGORIES: readonly EmojiCategory[] = [
  "smileys",
  "people",
  "nature",
  "objects",
  "symbols",
];
const SOURCES: readonly EmojiCategory[] = [
  "smileys",
  "people",
  "nature",
  "food",
  "objects",
  "symbols",
];

export const EMOJIS: readonly Emoji[] = SOURCES.flatMap((source) =>
  DATA[source]
    .trim()
    .split("\n")
    .map((line) => {
      const space = line.indexOf(" ");
      const cat: EmojiCategory = source === "food" ? "nature" : source;
      return { e: line.slice(0, space), words: line.slice(space + 1).toLowerCase(), cat };
    }),
);

/** Shown under "Frequently used" until the user has picked their own. */
export const DEFAULT_FREQUENT: readonly string[] = [
  "👍",
  "🚀",
  "🎉",
  "😂",
  "❤️",
  "🙏",
  "👀",
  "✅",
  "🔥",
];

/** Emoji whose words (or the emoji itself) match every word of `query`. */
export function searchEmoji(query: string, limit = 90): Emoji[] {
  const q = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (q.length === 0) return [];
  return EMOJIS.filter((x) => q.every((w) => x.words.includes(w) || x.e === w)).slice(0, limit);
}

// ---- Slack-style shortcodes ----------------------------------------------------------------

/** The common Slack names, then each bundled emoji's first search word. */
const ALIASES: Record<string, string> = {
  "+1": "👍",
  thumbsup: "👍",
  "-1": "👎",
  thumbsdown: "👎",
  joy: "😂",
  sad: "😢",
  cry: "😢",
  sob: "😭",
  fire: "🔥",
  rocket: "🚀",
  heart: "❤️",
  tada: "🎉",
  eyes: "👀",
  pray: "🙏",
  ok_hand: "👌",
  wave: "👋",
  clap: "👏",
  smile: "😄",
  grinning: "😀",
  laughing: "😆",
  satisfied: "😆",
  wink: "😉",
  thinking: "🤔",
  thinking_face: "🤔",
  "100": "💯",
  white_check_mark: "✅",
  heavy_check_mark: "✔️",
  x: "❌",
  warning: "⚠️",
  sweat_smile: "😅",
  rofl: "🤣",
  sunglasses: "😎",
  partying_face: "🥳",
  raised_hands: "🙌",
  muscle: "💪",
  star: "⭐",
  sparkles: "✨",
  bug: "🐛",
  coffee: "☕",
  beer: "🍺",
  pizza: "🍕",
  skull: "💀",
  robot_face: "🤖",
  angry: "😡",
  rage: "😡",
  scream: "😱",
  facepalm: "🤦",
  shrug: "🤷",
  see_no_evil: "🙈",
  heart_eyes: "😍",
  blush: "😊",
  kissing_heart: "😘",
  slightly_smiling_face: "🙂",
  upside_down_face: "🙃",
  zzz: "💤",
  boom: "💥",
  bulb: "💡",
  rainbow: "🌈",
  sunny: "☀️",
  crescent_moon: "🌙",
  "flag-eg": "🇪🇬",
  "flag-sa": "🇸🇦",
  broken_heart: "💔",
  ok: "🆗",
  hugging_face: "🤗",
  innocent: "😇",
  neutral_face: "😐",
  grimacing: "😬",
  confused: "😕",
  disappointed: "😞",
  pensive: "😔",
  sleeping: "😴",
  mask: "😷",
  exploding_head: "🤯",
  pleading_face: "🥺",
  salute: "🫡",
};

const SHORTCODE_RE = /^[a-z0-9_+-]{1,32}$/;

export const SHORTCODES: ReadonlyMap<string, string> = (() => {
  const m = new Map<string, string>(Object.entries(ALIASES));
  for (const x of EMOJIS) {
    const first = x.words.split(" ")[0] ?? "";
    if (SHORTCODE_RE.test(first) && !m.has(first)) m.set(first, x.e);
  }
  return m;
})();

/** Shortcodes starting with `prefix` (lowercase), the Slack names first. */
export function searchShortcodes(prefix: string, limit = 8): { code: string; emoji: string }[] {
  const p = prefix.toLowerCase();
  const out: { code: string; emoji: string }[] = [];
  for (const [code, emoji] of SHORTCODES) {
    if (code.startsWith(p)) out.push({ code, emoji });
    if (out.length >= limit) break;
  }
  return out;
}

const SHORTCODE_IN_TEXT = /:([a-z0-9_+-]{1,32}):/g;

/** Known `:shortcode:`s in `text` become their emoji, outside `code` and ``` blocks. */
export function replaceShortcodes(text: string): string {
  return text
    .split(/(```[\s\S]*?```|`[^`\n]*`)/)
    .map((part, i) =>
      i % 2 === 1
        ? part
        : part.replace(SHORTCODE_IN_TEXT, (all, code: string) => SHORTCODES.get(code) ?? all),
    )
    .join("");
}
