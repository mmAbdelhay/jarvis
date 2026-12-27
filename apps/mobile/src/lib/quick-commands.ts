// The phone terminal's one-tap chips: what the shell ran last, then the
// project's usual commands.

export const QUICK_DEFAULTS: readonly string[] = ["git status", "git pull"];
export const MAX_QUICK = 5;
const MAX_CHIP_CHARS = 40;

// Jarvis's own shell functions, moving about, and signing in are never chips.
const NOISE = /^\s*(__|(clear|cd|ls|exit|logout|history)(\s|$))|\b(auth|login|logout|signin)\b/i;
// A secret typed once must not sit on the screen as a button.
const SECRET =
  /(token|passw(or)?d|secret|bearer|api[_-]?key)|\w*key\w*=|gh[opsur]_\w|github_pat_|\bsk-\w|:\/\/[^\s/]*:[^\s/]*@/i;
const TEST_COMMAND = /\b(test|tests|phpunit|pest|pytest|vitest|jest)\b/;

function offered(history: unknown): string[] {
  return (Array.isArray(history) ? history : []).filter(
    (command): command is string =>
      typeof command === "string" &&
      command.trim() !== "" &&
      !NOISE.test(command) &&
      !SECRET.test(command),
  );
}

// Commands that only read. Anything else is put in the text box, so one stray
// tap on an old command from the history never changes or deletes something.
const READ_ONLY =
  /^(git (status|diff|log|branch|show|stash list)( --?[\w][\w=-]*)*|ls( -\w+)*|pwd|whoami|date)$/;

export function runsAtOnce(command: string): boolean {
  return READ_ONLY.test(command);
}

/** At most five: what the history holds (newest first), then the defaults and
 *  the newest test command it has seen. */
export function quickCommands(history: unknown): string[] {
  const recent = offered(history).filter(
    (command) => command.length <= MAX_CHIP_CHARS && !/[\r\n]/.test(command),
  );
  const test = recent.find((command) => TEST_COMMAND.test(command));
  const usual = test === undefined ? QUICK_DEFAULTS : [...QUICK_DEFAULTS, test];
  const others = recent.filter((command) => !usual.includes(command));
  return [...new Set([...others.slice(0, MAX_QUICK - usual.length), ...usual])];
}

/** The newest command of the user's own, whatever its length. */
export function lastCommand(history: unknown): string | undefined {
  return offered(history)[0]?.split(/[\r\n]/)[0];
}

/** A shell line that asks Claude, quoted so the text stays one argument. */
export function claudeLine(prompt: string): string {
  return `claude '${prompt.replaceAll("'", `'\\''`)}'`;
}
