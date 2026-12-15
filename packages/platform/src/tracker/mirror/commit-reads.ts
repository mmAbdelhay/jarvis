// P2 T1 holds only the PatchIdResult type, which settings/commit-patch-ids.ts needs. The rest of
// PR Tracker's mirror/commit-reads.ts (the git reads) arrives with change identity (P2 T2).

/**
 * - `patch`: the commit's patch-id.
 * - `empty`: changes nothing, so it has none.
 * - `merge`: two or more parents. Deliberately none: see `readMergeResolutionDiff`.
 * - `missing`: not in the mirror, or not a commit.
 */
export type PatchIdResult =
  | { kind: "patch"; patchId: string }
  | { kind: "empty" }
  | { kind: "merge" }
  | { kind: "missing" };
