// What a program in the phone's Linux asks of the app: open a web page, or copy a text. Linux has
// no browser and no clipboard of its own, so jarvisd passes it on and the app asks the person.

export type PhoneOpenRequest = { kind: "link" | "text"; value: string };

const MAX_CHARS = 4096;

/** Reads `{op:"open",url}` or `{op:"copy",text}`; anything else, and any non-https link, is none. */
export function phoneOpenRequest(request: {
  op?: unknown;
  url?: unknown;
  text?: unknown;
}): PhoneOpenRequest | undefined {
  if (request.op === "open") {
    const { url } = request;
    if (typeof url !== "string" || url.length > MAX_CHARS) return undefined;
    // No spaces or control characters: what is shown is what is opened.
    return /^https:\/\/[^\s\p{C}]+$/u.test(url) ? { kind: "link", value: url } : undefined;
  }
  if (request.op === "copy") {
    const { text } = request;
    if (typeof text !== "string" || text === "" || text.length > MAX_CHARS) return undefined;
    return { kind: "text", value: text };
  }
  return undefined;
}
