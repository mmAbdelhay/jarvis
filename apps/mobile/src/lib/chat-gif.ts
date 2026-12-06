// A GIF chat message is one line, "[GIF <w>x<h>] https://media.giphy.com/…" — the same rule
// as @jarvis/core's chat-ops.ts and the desktop's chat-markup.ts (chat-gif.test.ts keeps them
// equal; the phone has @jarvis/core for types only). Anything else is shown as text.

export type GifRef = { url: string; width: number; height: number };
const GIF_LINE_RE = /^\[GIF (\d{1,4})x(\d{1,4})\] (https:\/\/\S{1,500})$/;
const GIF_HOST_RE = /^media[0-9]?\.giphy\.com$/;

export function parseGifLine(text: string): GifRef | undefined {
  const m = GIF_LINE_RE.exec(text);
  if (m === null) return undefined;
  const width = Number(m[1]);
  const height = Number(m[2]);
  let u: URL;
  try {
    u = new URL(m[3] as string);
  } catch {
    return undefined;
  }
  if (
    width < 1 ||
    height < 1 ||
    u.protocol !== "https:" ||
    u.port !== "" ||
    u.username !== "" ||
    u.password !== "" ||
    !GIF_HOST_RE.test(u.hostname)
  ) {
    return undefined;
  }
  return { url: m[3] as string, width, height };
}

/** The size a GIF is drawn at: its own aspect, at most `maxWidth` wide and 240 tall. */
export function gifSize(g: GifRef, maxWidth: number): { width: number; height: number } {
  const scale = Math.min(1, maxWidth / g.width, 240 / g.height);
  return { width: Math.round(g.width * scale), height: Math.round(g.height * scale) };
}
