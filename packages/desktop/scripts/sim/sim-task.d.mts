export function parseTask(args: string[]): {
  sub: string | undefined;
  words: string[];
  flags: Record<string, string | undefined>;
};
export function makeTask(deps: {
  g: (channel: string, ...args: unknown[]) => Promise<unknown>;
  needConv: () => Promise<string>;
  you: string;
  gaber: string;
  sleep: (ms: number) => Promise<void>;
}): (args: string[]) => Promise<Record<string, unknown>>;
