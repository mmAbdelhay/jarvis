// "Terminal setup": what looks like a token, key or password. It is read on the laptop and what
// matches is never sent; only its name is shown, to be added in Secrets on phone. A false match
// costs one line; a miss costs a leaked credential, so this leans to matching.

const KNOWN = [
  /gh[pousr]_[A-Za-z0-9]{16,}/,
  /github_pat_[A-Za-z0-9_]{20,}/,
  /\bsk-[A-Za-z0-9_-]{16,}/,
  /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{10,}/,
  /\bxox[abprseo]-[A-Za-z0-9-]{8,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bASIA[0-9A-Z]{16}\b/,
  /\bAIza[0-9A-Za-z_-]{30,}/,
  /\bglpat-[A-Za-z0-9_-]{16,}/,
  /\bnpm_[A-Za-z0-9]{30,}/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b[a-z][a-z0-9+.-]*:\/\/[^/\s:@'"$<{]+:[^/\s@'"$<{]+@/i,
  /\bhooks\.slack\.com\/services\/[A-Za-z0-9/]+/,
];

const NAMED =
  /(?:token|secret|passwd|password|passphrase|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret|authorization|credential|_pwd|_pat)["']?\s*(?:[=:]|\s(?=bearer))\s*["']?(?:(?:bearer|basic|token)\s+)?([^\s"',;)]{6,})/gi;
const BEARER = /\b(?:bearer|basic)\s+([A-Za-z0-9._~+/=-]{16,})/gi;
const FLAGS =
  /(?:--(?:password|token|secret|api-key)[= ]|\bmysql(?:dump)?\b[^\n]*\s-p(?=\S)|\bcurl\b[^\n]*\s(?:-u|--user)\s+[^\s:'"]+:)["']?([^\s"']{4,})/gi;

/** A stand-in, not a value: a variable, a template, or words that say "put yours here". */
const PLACEHOLDER =
  /^(?:[$<{%[`]|\*|\.\.\.|x{4,}|your|my-|example|changeme|redacted|none$|null$|true$|false$|undefined$)/i;

/** A long mixed run that is no path and no word. */
function looksRandom(word: string): boolean {
  if (word.length < 32 || word.includes("/")) return false;
  if (!/[a-z]/.test(word) || !/[A-Z]/.test(word) || !/[0-9]/.test(word)) return false;
  const changes = word.match(/[a-z](?=[A-Z0-9])|[A-Z](?=[0-9])|[0-9](?=[A-Za-z])/g);
  return (changes?.length ?? 0) >= word.length / 5;
}

export function looksSecret(text: string): boolean {
  if (KNOWN.some((pattern) => pattern.test(text))) return true;
  for (const pattern of [NAMED, BEARER, FLAGS]) {
    for (const match of text.matchAll(pattern)) {
      if (!PLACEHOLDER.test(match[1] as string)) return true;
    }
  }
  return (text.match(/[A-Za-z0-9_+=-]{32,}/g) ?? []).some(looksRandom);
}

/** A key whose value is a credential whatever it looks like. */
export const isSecretKey = (name: string): boolean =>
  /(token|secret|password|passwd|passphrase|api_?-?key|access_?-?key|private_?-?key|credential|authorization|cookie)/i.test(
    name,
  );
