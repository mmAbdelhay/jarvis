interface LabelledRepository {
  id: string;
  label: string;
}

const shorten = (label: string): string => {
  const words = label.split(/[\s\-_/.]+/u).filter((word) => word.length > 0);
  if (label.length <= 3 || words.length === 0) {
    return label.toUpperCase();
  }
  if (words.length === 1) {
    return label.slice(0, 2).toUpperCase();
  }
  return words
    .map((word) => word[0] ?? "")
    .join("")
    .slice(0, 3)
    .toUpperCase();
};

/** Chip text per repo id (`BA`, `PO`); repos whose short forms clash keep their full label. */
export const shortRepositoryLabels = (
  repositories: readonly LabelledRepository[],
): Map<string, string> => {
  const shortForms = repositories.map((repository) => shorten(repository.label));
  return new Map(
    repositories.map((repository, i) => {
      const shortForm = shortForms[i] ?? repository.label;
      const clashes = shortForms.filter((other) => other === shortForm).length > 1;
      return [repository.id, clashes ? repository.label : shortForm];
    }),
  );
};
