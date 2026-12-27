// What the compose box holds when text is put in from outside (a chip, a
// saved prompt): whatever the person typed is never lost.

export type Insert = {
  text: string;
  /** A command: it stands alone, so what was typed waits beside it. */
  alone?: boolean;
};

export type Draft = {
  value: string;
  /** Typed messages set aside for a command, the newest last. */
  kept: readonly string[];
  /** The command as it was put in: still untouched while it equals `value`. */
  chip?: string;
};

export const EMPTY_DRAFT: Draft = { value: "", kept: [] };

/** Nothing of the person's own is in the field. */
const free = (draft: Draft): boolean => draft.value.trim() === "" || draft.value === draft.chip;

const joined = (before: string, after: string): string =>
  /\s$/.test(before) ? `${before}${after}` : `${before} ${after}`;

export function edit(draft: Draft, value: string): Draft {
  return { ...draft, value };
}

export function insertInto(draft: Draft, insert: Insert): Draft {
  if (insert.alone === true) {
    const kept = free(draft) ? draft.kept : [...draft.kept, draft.value];
    return { value: insert.text, kept, chip: insert.text };
  }
  return {
    value: free(draft) ? insert.text : joined(draft.value, insert.text),
    kept: draft.kept,
  };
}

/** The newest message set aside goes back in the field, before anything typed since. */
export function putBack(draft: Draft): Draft {
  const last = draft.kept.at(-1);
  if (last === undefined) return draft;
  return {
    value: free(draft) ? last : joined(last, draft.value),
    kept: draft.kept.slice(0, -1),
  };
}

/** `sent` went out: the field empties, and a message set aside comes back. */
export function sentDraft(draft: Draft, sent: string): Draft {
  if (draft.value === sent) return putBack({ value: "", kept: draft.kept });
  return draft.kept.at(-1) === sent ? { ...draft, kept: draft.kept.slice(0, -1) } : draft;
}
