// The range `workspace.treeScale` accepts, in one node-free module so that the
// renderer (Settings, workspace-column.ts) goes by the same numbers config.ts
// loads it with.

/** Percentages of the vertical layout's normal size. */
export const TREE_SCALE_MIN = 80;
export const TREE_SCALE_MAX = 200;
export const TREE_SCALE_DEFAULT = 100;
/** Between the sizes Settings offers. Any whole number between is accepted. */
export const TREE_SCALE_STEP = 10;

export function isTreeScale(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= TREE_SCALE_MIN &&
    value <= TREE_SCALE_MAX
  );
}
