// The same day as ../scenes, pressed on the real app. Labels are the app's English ones
// (apps/mobile/src/lib/i18n*.ts). A part that would send or change something runs only when the
// command line names where: --contact, --project, --project2, --pr-url.
const word = (label) => new RegExp(`^${label}(,.*)?$`);
const HOME = word("Home");
const PEOPLE = word("People");
const WORKSPACE = word("Workspace");
const TRACKER = word("Tracker");
const COMPOSE = /^(Type a command( or reply)?|Reply to Claude|Type text; use ⏎ to submit)$/;
const SEND = /^(Send and press Enter|Send text|Send)$/;
const exact = (name) =>
  new RegExp(`(^|\\s)${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\s|,|$)`, "i");

export async function home(d) {
  await d.openApp();
  // A screen left open from before is closed until the bottom bar shows.
  for (let i = 0; i < 4; i += 1) {
    if (await d.seek(HOME, { optional: true, timeout: i === 0 ? 8000 : 2000 })) break;
    await d.key("BACK");
  }
  await d.tap(HOME);
  await d.top();
}

export async function say(d, text) {
  await d.tap(COMPOSE, { main: true });
  await d.type(text);
  await d.tap(SEND);
}

async function terminal(d, project) {
  await d.tap(WORKSPACE);
  await d.tap(/^New terminal$/, { main: true });
  await d.tap(exact(project), { optional: true, timeout: 4000 });
  await d.seek(COMPOSE, { timeout: 30_000 });
}

/** A terminal of the machine the app shows; with several projects it asks which one. */
export async function newTerminal(d, project) {
  await home(d);
  await d.tap(/^New terminal$/, { main: true });
  if (await d.seek(/^Open a terminal in a project$/, { optional: true, timeout: 4000 })) {
    await d.tap(new RegExp(`^${project}$`));
  }
  await d.seek(COMPOSE, { timeout: 60_000 });
}

/** Every main screen, and something only that screen shows. */
export const SCREENS = [
  ["people", (d) => d.tap(PEOPLE).then(() => d.seek(/^(Chats|Calls|Groups)(,.*)?$/))],
  ["tracker", (d) => d.tap(TRACKER).then(() => d.seek(/Set up|Needs attention/i))],
  [
    "workspace",
    (d) => d.tap(WORKSPACE).then(() => d.seek(/^(FILES|No open tabs\.|Projects on this phone)$/i)),
  ],
  [
    "settings",
    async (d) => {
      await home(d);
      await d.tap(/^Settings$/);
      await d.seek(/^(Language|This device)$/);
    },
  ],
];

async function conversation(d, contact) {
  await d.tap(PEOPLE);
  await d.tap(exact(contact), { main: true });
  await d.seek(/^Message( @.*)?$/);
}

export const SCENES = [
  [
    "01-morning",
    async (d, options, skip) => {
      await home(d);
      await d.seek(/^(NEEDS YOU|Nothing needs you right now.*)$|needs? you/i, {
        optional: true,
        timeout: 5000,
      });
      if (!options.contact) return skip("reading a colleague's messages needs --contact");
      await conversation(d, options.contact);
    },
  ],
  [
    "02-two-companies",
    async (d, options, skip) => {
      await home(d);
      if (!options.project) return skip("terminals need --project (use a throwaway one)");
      await terminal(d, options.project);
      await say(d, "git status");
      await say(d, "claude");
      await d.seek(/^Reply to Claude$|^Chat$/, { timeout: 30_000 });
      if (!options.project2) return skip("the second company needs --project2");
      await home(d);
      await terminal(d, options.project2);
      await say(d, "git status");
    },
  ],
  [
    "03-pr-thread",
    async (d, options, skip) => {
      await home(d);
      if (!options.contact || !options.prUrl) return skip("needs --contact and --pr-url");
      await conversation(d, options.contact);
      await d.tap(/^Message( @.*)?$/, { main: true });
      await d.type(options.prUrl);
      await d.tap(/^Send$/);
      await d.tap(/^(Track|Track as PR review)$/, { optional: true, timeout: 6000 });
      await d.seek(/Your turn|Waiting on them|Tracking PR review|Round \d/);
    },
  ],
  [
    "04-todo-and-call",
    async (d, _options, skip) => {
      await home(d);
      await d.tap(/^(New todo|Quick add|Todos.*)$/, { optional: true, timeout: 5000 });
      await d.seek(/^(New todo.*|What needs doing\?)$/);
      skip(
        "sharing a todo with a colleague and answering a call need a second person: run the simulated peer",
      );
    },
  ],
  [
    "05-globex",
    async (d, options, skip) => {
      await home(d);
      if (!options.project2) return skip("needs --project2");
      await terminal(d, options.project2);
      await say(d, "git log --oneline -3");
    },
  ],
  [
    "06-tracker",
    async (d) => {
      await home(d);
      await d.tap(TRACKER);
      await d.seek(/Tracker|Set up|Needs attention/i);
    },
  ],
  [
    "07-laptop-off",
    async (d, options, skip) => {
      await home(d);
      if (!options.laptopOff)
        return skip("someone has to shut the laptop first, then pass --laptop-off");
      await d.tap(/This phone|machine/i, { optional: true, timeout: 8000 });
      await d.tap(/^(Use on this phone|This phone.*)$/, { optional: true, timeout: 8000 });
      await d.seek(/This phone/i, { timeout: 90_000 });
      await d.tap(PEOPLE);
    },
  ],
  [
    "08-bad-moments",
    async (d, options, skip) => {
      await home(d);
      await d.tap(PEOPLE);
      await d.key("HOME");
      await d.sleep(30_000);
      await d.openApp();
      await d.seek(PEOPLE);
      if (!options.toggleNetwork)
        return skip("the 30 s network drop needs --toggle-network (USB cable only)");
      try {
        await d.network(false);
        await d.sleep(30_000);
        await d.seek(/offline|reconnect|connect/i, { optional: true, timeout: 5000 });
      } finally {
        await d.network(true);
      }
      await d.seek(PEOPLE, { timeout: 30_000 });
    },
  ],
  [
    "09-terminal-setup",
    async (d) => {
      await home(d);
      await d.tap(/^Settings$/, { main: true });
      await d.seek(/Terminal setup|Accounts|This phone/i);
    },
  ],
];
