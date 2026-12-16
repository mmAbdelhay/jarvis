import type {
  EnvironmentStatus,
  FeatureKind,
  FeatureState,
  MatrixFilter,
  MatrixRow,
  Repository,
} from "@jarvis/core/tracker";

/** What the matrix filter bar holds. Null means any. */
export interface MatrixFilterForm {
  repositoryIds: string[];
  kind: FeatureKind | null;
  /** Null shows active and done; archived only when asked for. */
  state: FeatureState | null;
  status: EnvironmentStatus | null;
  text: string;
  attentionOnly: boolean;
}

export const emptyMatrixFilterForm = (): MatrixFilterForm => ({
  repositoryIds: [],
  kind: null,
  state: null,
  status: null,
  text: "",
  attentionOnly: false,
});

export const isMatrixFilterActive = (form: MatrixFilterForm): boolean =>
  form.repositoryIds.length > 0 ||
  form.kind !== null ||
  form.state !== null ||
  form.status !== null ||
  form.text.trim() !== "" ||
  form.attentionOnly;

/**
 * What `getMatrix` can filter on. The service takes one repo, so several selected repos are
 * filtered in the view instead.
 */
export const toServiceFilter = (
  form: MatrixFilterForm,
  repositoriesById: ReadonlyMap<string, Repository>,
): MatrixFilter => {
  const filter: MatrixFilter = {};
  if (form.kind !== null) {
    filter.kind = form.kind;
  }
  if (form.state !== null) {
    filter.state = form.state;
  }
  if (form.status !== null) {
    filter.status = form.status;
  }
  const text = form.text.trim();
  if (text !== "") {
    filter.text = text;
  }
  const [onlyRepositoryId] = form.repositoryIds;
  const onlyRepository =
    form.repositoryIds.length === 1 && onlyRepositoryId !== undefined
      ? repositoriesById.get(onlyRepositoryId)
      : undefined;
  if (onlyRepository !== undefined) {
    filter.repo = `${onlyRepository.owner}/${onlyRepository.name}`;
  }
  return filter;
};

/** The filters the service can't apply: several repos, and "needs attention only". */
export const filterRowsInView = (
  rows: readonly MatrixRow[],
  form: MatrixFilterForm,
  attentionFeatureIds: ReadonlySet<string>,
): MatrixRow[] =>
  rows.filter((row) => {
    if (
      form.repositoryIds.length > 1 &&
      !row.feature.repositoryIds.some((id) => form.repositoryIds.includes(id))
    ) {
      return false;
    }
    return !form.attentionOnly || attentionFeatureIds.has(row.feature.id);
  });
