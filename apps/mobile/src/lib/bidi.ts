// Arabic reorders a Latin value set into it ("GB 1.2", a version split at its hyphen) unless the
// value is isolated: left-to-right for what is always Latin, by its first letter for the rest.

export const ltr = (value: string): string => `\u2066${value}\u2069`;
