import type { DatabaseSync } from "node:sqlite";

import type { ChangeSet, ChangeSetCommit } from "@jarvis/core/tracker";

import { ChangeSetUnavailableError } from "@jarvis/core/tracker";
import {
  computePatchIds,
  findMissingCommits,
  type GraphCommit,
  type PatchIdResult,
  readCommitGraph,
  readCommits,
  readMergeResolutions,
} from "../mirror/commit-reads.js";
import { listMirrorBranches } from "../mirror/mirror-git.js";
import {
  getCommitPatchIds,
  patchIdScheme,
  setCommitPatchIds,
} from "../settings/commit-patch-ids.js";

/**
 * Commits the head or the environment tips reach and the fork point doesn't. Nothing outside it
 * can matter: a commit the fork point reaches is reached by every merge's first parent too.
 */
export interface CommitGraph {
  parents: ReadonlyMap<string, readonly string[]>;
  /** Position in `rev-list --topo-order`: children before parents. */
  order: ReadonlyMap<string, number>;
}

export const commitGraphOf = (commits: readonly GraphCommit[]): CommitGraph => ({
  parents: new Map(commits.map(({ sha, parents }) => [sha, parents])),
  order: new Map(commits.map(({ sha }, i) => [sha, i])),
});

/** `merge`: two parents, kept only if its resolution turns out non-empty. */
export interface ChangeSetEntry {
  sha: string;
  kind: "commit" | "merge";
}

/** Head down to, not including, the fork point; undefined when the walk leaves without it. */
const firstParentLineTo = (
  graph: CommitGraph,
  head: string,
  forkPoint: string,
): string[] | undefined => {
  const line: string[] = [];
  let current: string | undefined = head;
  while (current !== forkPoint) {
    const parents: readonly string[] | undefined =
      current === undefined ? undefined : graph.parents.get(current);
    if (current === undefined || parents === undefined) {
      return undefined;
    }
    line.push(current);
    current = parents[0];
  }
  return line;
};

const childrenOf = (graph: CommitGraph): Map<string, string[]> => {
  const children = new Map<string, string[]>();
  for (const [sha, parents] of graph.parents) {
    for (const parent of parents) {
      const known = children.get(parent);
      if (known === undefined) {
        children.set(parent, [sha]);
      } else {
        known.push(sha);
      }
    }
  }
  return children;
};

/**
 * For each commit, the index (oldest first) of the newest line commit it reaches or is: a commit
 * holds `oldestFirst[i]` exactly when its label is `i` or more. Labelled from the newest line
 * commit down, each walk stopping where a newer one already labelled, so each commit once.
 */
const newestLineCommitHeld = (
  graph: CommitGraph,
  oldestFirst: readonly string[],
): Map<string, number> => {
  const children = childrenOf(graph);
  const labels = new Map<string, number>();
  for (let i = oldestFirst.length - 1; i >= 0; i--) {
    const pending = [oldestFirst[i] ?? ""];
    for (let sha = pending.pop(); sha !== undefined; sha = pending.pop()) {
      if (!labels.has(sha)) {
        labels.set(sha, i);
        pending.push(...(children.get(sha) ?? []));
      }
    }
  }
  return labels;
};

// An environment's first-parent line within the graph, tip first, and where its base now stands.
interface EnvironmentWalk {
  line: string[];
  base: number;
}

const environmentWalks = (graph: CommitGraph, tips: readonly string[]): EnvironmentWalk[] =>
  tips.flatMap((tip) => {
    const line: string[] = [];
    for (let sha: string | undefined = tip; sha !== undefined && graph.parents.has(sha); ) {
      line.push(sha);
      sha = graph.parents.get(sha)?.[0];
    }
    return line.length === 0 ? [] : [{ line, base: line.length }];
  });

/**
 * Rule 3 (specs/005 notes) on plain data, newest first along the first-parent line, each merge
 * followed by what it brought in (children first). A merge's other side is what its other parents
 * reach and its first parent doesn't, minus what each environment held before the merge reached
 * it: its tip if it doesn't hold the merge, else the first parent of the oldest commit on its
 * first-parent line that holds it. Two-parent merges come back as `merge` entries for their
 * resolution; an octopus has none (rule 4, by parent count). Undefined when the fork point isn't
 * on the head's first-parent line.
 *
 * Linear in the graph: the line is walked oldest first with one set of what is held so far. Both
 * parts only grow along the line: a newer merge's first parent reaches all an older one's did, and
 * fewer environment commits hold a newer merge, so each base only moves towards its tip.
 */
export const selectChangeSet = (
  graph: CommitGraph,
  head: string,
  forkPoint: string,
  environmentTips: readonly string[],
): ChangeSetEntry[] | undefined => {
  const line = firstParentLineTo(graph, head, forkPoint);
  if (line === undefined) {
    return undefined;
  }
  const oldestFirst = line.toReversed();
  const walks = environmentWalks(graph, environmentTips);
  let labels: Map<string, number> | undefined;
  const labelOf = (sha: string) => {
    labels ??= newestLineCommitHeld(graph, oldestFirst);
    return labels.get(sha);
  };

  // Always closed under parents, so a walk can stop at anything already in it.
  const held = new Set<string>();
  const hold = (start: string): string[] => {
    const added: string[] = [];
    const pending = [start];
    for (let sha = pending.pop(); sha !== undefined; sha = pending.pop()) {
      if (!held.has(sha) && graph.parents.has(sha)) {
        held.add(sha);
        added.push(sha);
        pending.push(...(graph.parents.get(sha) ?? []));
      }
    }
    return added;
  };

  const position = (sha: string) => graph.order.get(sha) ?? Number.MAX_SAFE_INTEGER;
  const broughtBy = new Map<string, string[]>();
  oldestFirst.forEach((sha, i) => {
    const otherParents = graph.parents.get(sha)?.slice(1) ?? [];
    if (otherParents.length > 0) {
      for (const walk of walks) {
        while (walk.base > 0 && (labelOf(walk.line[walk.base - 1] ?? "") ?? -1) < i) {
          walk.base -= 1;
        }
        const base = walk.line[walk.base];
        if (base !== undefined) {
          hold(base);
        }
      }
      const brought = otherParents.flatMap(hold).toSorted((a, b) => position(a) - position(b));
      broughtBy.set(sha, brought);
    }
    held.add(sha);
  });

  const entryOf = (sha: string): ChangeSetEntry[] => {
    const parentCount = graph.parents.get(sha)?.length ?? 0;
    if (parentCount < 2) {
      return [{ sha, kind: "commit" }];
    }
    return parentCount === 2 ? [{ sha, kind: "merge" }] : [];
  };
  return line.flatMap((sha) => [...entryOf(sha), ...(broughtBy.get(sha) ?? []).flatMap(entryOf)]);
};

/** What `computeChangeSet` reads from and writes its patch-id cache to. */
export interface ChangeSetRequest {
  database: DatabaseSync;
  mirrorPath: string;
  repositoryId: string;
  branch: string;
  headSha: string;
  forkPointSha: string | null;
  /** The repo's environment branch names; compared in memory, never passed to git. */
  environmentBranches: readonly string[];
  /** Picks the patch-id cache scheme. */
  gitVersion: string;
  at: Date;
  /** Jarvis: the host OS, from the entry point, for every timed git read (see `CommitReadOptions`). */
  platform?: NodeJS.Platform | undefined;
}

const unavailable = (
  request: ChangeSetRequest,
  reason: ConstructorParameters<typeof ChangeSetUnavailableError>[0],
  cause?: unknown,
) => new ChangeSetUnavailableError(reason, request.repositoryId, request.branch, { cause });

// Cached ones first; the rest in one batch, then cached. Never per commit.
export const readPatchIds = async (
  request: ChangeSetRequest,
  shas: readonly string[],
): Promise<Map<string, string | null>> => {
  const scheme = patchIdScheme(request.gitVersion);
  const cached = getCommitPatchIds(request.database, request.repositoryId, scheme, shas);
  const uncached = shas.filter((sha) => !cached.has(sha));
  const computed =
    uncached.length === 0
      ? new Map<string, PatchIdResult>()
      : await computePatchIds(request.mirrorPath, uncached, { platform: request.platform });
  setCommitPatchIds(request.database, request.repositoryId, scheme, computed, request.at);
  return new Map(
    shas.map((sha) => {
      const result = cached.get(sha) ?? computed.get(sha);
      return [sha, result?.kind === "patch" ? result.patchId : null];
    }),
  );
};

const environmentTipsOf = async (request: ChangeSetRequest): Promise<string[]> => {
  const environments = new Set(request.environmentBranches);
  return (await listMirrorBranches(request.mirrorPath))
    .filter(({ name }) => environments.has(name))
    .map(({ sha }) => sha);
};

// The environments' graph is read only when a merge needs it: most branches have none.
const readGraph = async (request: ChangeSetRequest, forkPoint: string) => {
  const { mirrorPath, headSha, platform } = request;
  const own = await readCommitGraph(mirrorPath, [headSha], [forkPoint], { platform });
  const ownGraph = commitGraphOf(own);
  const line = firstParentLineTo(ownGraph, headSha, forkPoint);
  if (line === undefined) {
    throw unavailable(request, "boundary-off-line");
  }
  if (!line.some((sha) => (ownGraph.parents.get(sha)?.length ?? 0) > 1)) {
    return { graph: ownGraph, environmentTips: [] };
  }
  const environmentTips = await environmentTipsOf(request);
  const rest = await readCommitGraph(mirrorPath, environmentTips, [forkPoint, headSha], {
    platform,
  });
  return { graph: commitGraphOf([...own, ...rest]), environmentTips };
};

/**
 * A branch's change set from its recorded fork point (rule 3), newest first: see
 * `selectChangeSet`. A fixed number of git processes whatever the number of commits or merges.
 * Throws `ChangeSetUnavailableError` rather than return a short or whole-history answer.
 */
export const computeChangeSet = async (request: ChangeSetRequest): Promise<ChangeSet> => {
  const { mirrorPath, headSha, forkPointSha, platform } = request;
  if (forkPointSha === null) {
    throw unavailable(request, "no-boundary");
  }
  const missing = await findMissingCommits(mirrorPath, [headSha, forkPointSha], { platform });
  if (missing.includes(headSha)) {
    throw unavailable(request, "head-missing");
  }
  if (missing.includes(forkPointSha)) {
    throw unavailable(request, "boundary-off-line");
  }
  const { graph, environmentTips } = await readGraph(request, forkPointSha);
  const entries = selectChangeSet(graph, headSha, forkPointSha, environmentTips);
  if (entries === undefined) {
    throw unavailable(request, "boundary-off-line");
  }
  const merges = entries.filter(({ kind }) => kind === "merge").map(({ sha }) => sha);
  const resolutions = await readMergeResolutions(mirrorPath, merges, { platform });
  const resolutionIds = new Map<string, string>();
  for (const sha of merges) {
    const answer = resolutions.get(sha);
    if (answer?.kind === "resolved") {
      resolutionIds.set(sha, answer.patchId);
    } else if (answer?.kind !== "empty") {
      // Dropping it would make the change set short, and a short one can read as `all`.
      throw unavailable(
        request,
        "resolution-failed",
        answer?.kind === "failed" ? answer.error : undefined,
      );
    }
  }
  const kept = entries.filter(({ sha, kind }) => kind === "commit" || resolutionIds.has(sha));
  const { commits: records } = await readCommits(
    mirrorPath,
    kept.map(({ sha }) => sha),
    { platform },
  );
  const patchIds = await readPatchIds(
    request,
    kept.flatMap(({ sha, kind }) => (kind === "commit" ? [sha] : [])),
  );
  const commits = kept.map(({ sha, kind }): ChangeSetCommit => {
    const record = records.get(sha);
    return {
      sha,
      subject: record?.subject ?? "",
      patchId: kind === "commit" ? (patchIds.get(sha) ?? null) : (resolutionIds.get(sha) ?? null),
      cherryPickedFrom: record?.cherryPickedFrom ?? [],
      origin: kind === "commit" ? "commit" : "merge-resolution",
      authoredAt: record?.authoredAt ?? null,
    };
  });
  return {
    repositoryId: request.repositoryId,
    branch: request.branch,
    headSha,
    forkPointSha,
    commits,
  };
};
