// A CI log goes into a prompt and onto a screen: control characters and
// anything shaped like a credential come out first.
// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping terminal escapes is the point.
const ESCAPES = /\u001b\[[0-9;?]*[A-Za-z]/gu;
// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping control characters is the point.
const CONTROLS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/gu;
const SECRETS =
  /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16})\b|(?<=(?:authorization|token|password|secret)\s*[:=]\s*(?:bearer |basic )?)[^\s"']{8,}|(?<=:\/\/)[^/@\s:]+:[^/@\s]+(?=@)/giu;

export const redactCredentials = (text: string, token?: string): string => {
  const clean = text.replace(ESCAPES, "").replace(CONTROLS, "");
  const withoutToken =
    token === undefined || token === "" ? clean : clean.split(token).join("[redacted]");
  return withoutToken.replace(SECRETS, "[redacted]");
};
