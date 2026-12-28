import {
  type AuthorAssociation,
  GhAuthError,
  type PrGhPort,
  GhRateLimitError,
  type PrRef,
  type PrReview,
  type PrChecks,
  type PullRequest,
  type ReviewComment,
  type ReviewsGh,
  type ReviewsGhStatus,
  validPrRef,
} from "@jarvis/core";
import {
  parsePrSearch,
  parseReviewThreads,
  prSearchArgs,
  resolveThreadArgs,
  reviewThreadsArgs,
} from "./gh-pr-query.js";
import type { GhRunner } from "./git.js";

type GhComment = {
  id: number;
  user: { login: string; type: string };
  author_association?: string;
  body: string | null;
  created_at?: string;
  submitted_at?: string;
  path?: string;
  line?: number | null;
  original_line?: number | null;
  diff_hunk?: string;
  in_reply_to_id?: number;
};
type PageCursor = { etag?: string; next?: string };

function validatePathPart(value: string, pattern: RegExp, label: string): void {
  if (typeof value !== "string" || pattern.exec(value)?.[0] !== value) {
    throw new Error(`Invalid ${label}`);
  }
}

function validatePr(pr: PullRequest): void {
  validatePathPart(pr.repo, /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, "repository");
  validatePathPart(String(pr.number), /^\d+$/, "PR number");
}

const ASSOCIATIONS: ReadonlySet<string> = new Set([
  "OWNER",
  "MEMBER",
  "COLLABORATOR",
  "CONTRIBUTOR",
  "FIRST_TIME_CONTRIBUTOR",
  "FIRST_TIMER",
  "MANNEQUIN",
  "NONE",
]);

function comment(value: GhComment, kind: ReviewComment["kind"]): ReviewComment {
  return {
    id: String(value.id),
    kind,
    author: value.user.login,
    isBot: value.user.type === "Bot",
    ...(value.author_association !== undefined && ASSOCIATIONS.has(value.author_association)
      ? { association: value.author_association as AuthorAssociation }
      : {}),
    body: value.body ?? "",
    createdAt: Date.parse((kind === "review-body" ? value.submitted_at : value.created_at) ?? ""),
    ...(kind === "review-inline"
      ? {
          path: value.path,
          line: value.line ?? value.original_line ?? undefined,
          diffHunk: value.diff_hunk,
          inReplyTo: value.in_reply_to_id === undefined ? undefined : String(value.in_reply_to_id),
        }
      : {}),
  };
}

/** A pagination URL gh may fetch: https://api.github.com or a relative repos/ path. */
function safeNext(url: string | undefined): string | undefined {
  if (url === undefined) return undefined;
  if (url.startsWith("repos/")) return url;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && parsed.host === "api.github.com" ? url : undefined;
  } catch {
    return undefined;
  }
}

const LOGGED_OUT = /HTTP 401|Bad credentials|gh auth login|not logged in|authentication required/i;
const RATE_LIMITED = /rate limit|HTTP 429|secondary rate/i;
const RATE_LIMIT_TEXT = /rate limit|secondary/i;
const NETWORK =
  /HTTP 5\d\d|could not resolve|dial tcp|timed? ?out|connection (refused|reset)|network is unreachable|no such host|EAI_AGAIN|ENOTFOUND/i;

/** What a failed `gh api user` means, from its stderr (or a thrown message), in the order
 *  that matters: a signed-out gh also mentions `gh auth login`, an offline one never does. */
function classifyFailure(text: string): ReviewsGhStatus {
  if (LOGGED_OUT.test(text)) return { kind: "logged-out" };
  if (RATE_LIMITED.test(text)) return { kind: "unreachable", reason: "rate-limited" };
  if (NETWORK.test(text)) return { kind: "unreachable", reason: "network" };
  return { kind: "unreachable", reason: "api" };
}

function checked(result: Awaited<ReturnType<GhRunner>>): string {
  if (result.code !== 0) throw new Error(result.stderr || `gh exited with code ${result.code}`);
  return result.stdout;
}

function parseResponse(stdout: string) {
  const separator = /\r?\n\r?\n/.exec(stdout);
  if (!separator) throw new Error("Missing gh API response headers");
  const lines = stdout.slice(0, separator.index).split(/\r?\n/);
  const status = Number(lines.shift()?.match(/^HTTP\/\S+\s+(\d+)/)?.[1]);
  const headers = new Map<string, string>();
  for (const line of lines) {
    const colon = line.indexOf(":");
    if (colon !== -1) headers.set(line.slice(0, colon).toLowerCase(), line.slice(colon + 1).trim());
  }
  return { status, headers, body: stdout.slice(separator.index + separator[0].length) };
}

export function createGhReviews({
  gh,
  stdinGh,
}: {
  gh: GhRunner;
  stdinGh: (args: string[], cwd: string, input: string) => ReturnType<GhRunner>;
}): ReviewsGh {
  const cwd = process.cwd();
  const costLoggedAt = new Map<string, number>();
  async function post(endpoint: string, body: string, kind: ReviewComment["kind"]) {
    const result = await stdinGh(
      ["api", endpoint, "--method", "POST", "--input", "-"],
      cwd,
      JSON.stringify({ body }),
    );
    return comment(JSON.parse(checked(result)), kind);
  }
  return {
    async status() {
      try {
        const user = await gh(["api", "user"], cwd);
        if (user.code === 0) {
          try {
            const login = (JSON.parse(user.stdout) as { login?: unknown }).login;
            if (typeof login === "string" && login !== "") return { kind: "ok", login };
          } catch {
            // Falls through to the unexpected-answer case.
          }
          return { kind: "unreachable", reason: "api" };
        }
        return classifyFailure(user.stderr);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return { kind: "no-gh" };
        return classifyFailure(error instanceof Error ? error.message : String(error));
      }
    },
    async repoOf(path) {
      const result = await gh(["repo", "view", "--json", "nameWithOwner"], path);
      return result.code === 0
        ? (JSON.parse(result.stdout) as { nameWithOwner: string }).nameWithOwner
        : undefined;
    },
    async listPrs(repo, login) {
      // One graphql spawn per repo: both roles in one call (the args are validated first).
      const args = prSearchArgs(repo, login);
      const result = await gh(args, cwd);
      // gh exits non-zero for GraphQL errors but still prints the answer: read that first.
      let parsed: ReturnType<typeof parsePrSearch> | undefined;
      if (result.stdout.trim().startsWith("{")) {
        try {
          parsed = parsePrSearch(result.stdout, repo, login);
        } catch (error) {
          if (error instanceof GhRateLimitError) throw error;
          if (result.code === 0) throw error;
        }
      }
      if (result.code !== 0) {
        if (RATE_LIMIT_TEXT.test(result.stderr)) {
          throw new GhRateLimitError(parsed?.resetAt ?? Date.now() + 60_000);
        }
        if (LOGGED_OUT.test(result.stderr)) throw new GhAuthError();
        throw new Error(result.stderr || `gh exited with code ${result.code}`);
      }
      if (parsed === undefined) throw new Error("gh returned an unreadable PR listing");
      const now = Date.now();
      if ((parsed.cost ?? 0) > 10) {
        const key = repo.toLowerCase();
        if (now - (costLoggedAt.get(key) ?? -Infinity) >= 3_600_000) {
          costLoggedAt.set(key, now);
          console.error(`reviews: graphql cost ${parsed.cost} for ${repo}`);
        }
      }
      return {
        prs: parsed.prs,
        truncated: parsed.truncated,
        ...(parsed.remaining !== undefined && parsed.limit !== undefined && parsed.limit > 0
          ? { remainingRatio: parsed.remaining / parsed.limit }
          : {}),
      };
    },
    async listComments(pr, cursor) {
      validatePr(pr);
      let previous: Record<string, PageCursor> = {};
      // The port has one opaque cursor; each REST page has its own validator.
      if (cursor.etag?.startsWith("{")) {
        try {
          previous = JSON.parse(cursor.etag);
        } catch {
          previous = {};
        }
      }
      const validators: Record<string, PageCursor> = {};
      const comments: ReviewComment[] = [];
      let changed = false;
      let remainingRatio: number | undefined;
      const endpoints = [
        [`issues/${pr.number}/comments`, "issue"],
        [`pulls/${pr.number}/comments`, "review-inline"],
        [`pulls/${pr.number}/reviews`, "review-body"],
      ] as const;
      for (const [path, kind] of endpoints) {
        const since =
          cursor.since !== undefined && kind !== "review-body"
            ? `&since=${encodeURIComponent(new Date(cursor.since).toISOString())}`
            : "";
        let endpoint: string | undefined = `repos/${pr.repo}/${path}?per_page=100${since}`;
        const visited = new Set<string>();
        while (endpoint && !visited.has(endpoint)) {
          visited.add(endpoint);
          const saved: PageCursor | undefined = previous[endpoint];
          const etag = saved?.etag ?? (cursor.etag?.startsWith("{") ? undefined : cursor.etag);
          const args = ["api", "-i", endpoint];
          if (etag) args.push("-H", `If-None-Match: ${etag}`);
          const result = await gh(args, cwd);
          const response = parseResponse(result.stdout);
          const { status, headers } = response;
          if (
            status === 429 ||
            (status === 403 &&
              (headers.has("retry-after") ||
                headers.get("x-ratelimit-remaining") === "0" ||
                /rate limit/i.test(response.body)))
          ) {
            const retry = headers.get("retry-after");
            const reset = headers.get("x-ratelimit-reset");
            const retryAt =
              retry !== undefined
                ? /^\d+$/.test(retry)
                  ? Date.now() + Number(retry) * 1000
                  : Date.parse(retry)
                : reset !== undefined
                  ? Number(reset) * 1000
                  : Date.now() + 60_000;
            return {
              kind: "rate-limited",
              retryAt: Number.isFinite(retryAt) ? retryAt : Date.now() + 60_000,
            };
          }
          if (status !== 304 && (status < 200 || status >= 300 || !Number.isFinite(status))) {
            throw new Error(`gh API HTTP ${status}: ${result.stderr || response.body}`);
          }
          const remaining = headers.get("x-ratelimit-remaining");
          const limit = headers.get("x-ratelimit-limit");
          if (remaining !== undefined && Number(limit) > 0) {
            const ratio = Number(remaining) / Number(limit);
            remainingRatio = Math.min(remainingRatio ?? 1, ratio);
          }
          const next: string | undefined = safeNext(
            headers.get("link")?.match(/<([^>]+)>;\s*rel="next"/)?.[1] ??
              (status === 304 ? saved?.next : undefined),
          );
          validators[endpoint] = {
            etag: headers.get("etag") ?? (status === 304 ? etag : undefined),
            next,
          };
          if (status !== 304) {
            checked(result);
            changed = true;
            for (const value of JSON.parse(response.body) as GhComment[]) {
              if (kind === "review-body" && !value.body?.trim()) continue;
              const mapped = comment(value, kind);
              // A pending review has no submitted_at: no time, no place in the cursor.
              if (!Number.isFinite(mapped.createdAt)) continue;
              if (
                kind === "review-body" &&
                cursor.since !== undefined &&
                mapped.createdAt < cursor.since
              )
                continue;
              comments.push(mapped);
            }
          }
          endpoint = next;
        }
      }
      return changed
        ? { kind: "ok", comments, etag: JSON.stringify(validators), remainingRatio }
        : { kind: "unchanged" };
    },
    postComment(pr, body) {
      validatePr(pr);
      return post(`repos/${pr.repo}/issues/${pr.number}/comments`, body, "issue");
    },
    replyToReviewComment(pr, commentId, body) {
      validatePr(pr);
      validatePathPart(commentId, /^\d+$/, "comment ID");
      return post(
        `repos/${pr.repo}/pulls/${pr.number}/comments/${commentId}/replies`,
        body,
        "review-inline",
      );
    },
    async submitReview(pr, kind, body) {
      validatePr(pr);
      // The body goes on stdin (--body-file -), never argv: a body starting with `--` is text.
      checked(
        await stdinGh(
          [
            "pr",
            "review",
            String(pr.number),
            "--repo",
            pr.repo,
            kind === "approve" ? "--approve" : "--request-changes",
            "--body-file",
            "-",
          ],
          cwd,
          body,
        ),
      );
    },
    async reviewThreads(pr) {
      validatePr(pr);
      return parseReviewThreads(checked(await gh(reviewThreadsArgs(pr.repo, pr.number), cwd)));
    },
    async resolveThread(pr, threadId, resolved) {
      validatePr(pr);
      const result = await gh(resolveThreadArgs(threadId, resolved), cwd);
      const out = checked(result);
      let errors: { message?: string }[] | undefined;
      try {
        errors = (JSON.parse(out) as { errors?: { message?: string }[] }).errors;
      } catch {
        throw new Error("gh returned an unreadable answer");
      }
      if (errors !== undefined && errors.length > 0) {
        throw new Error(errors[0]?.message ?? "GitHub returned an error");
      }
    },
  };
}

type GhPrView = {
  state: string;
  isDraft?: boolean;
  title?: string;
  author?: { login?: string };
  headRefName?: string;
  headRefOid?: string;
  isCrossRepository?: boolean;
  headRepositoryOwner?: { login?: string };
  headRepository?: { name?: string };
  reviewDecision?: string;
  reviews?: { author?: { login?: string }; state?: string; submittedAt?: string }[];
  reviewRequests?: { login?: string }[];
  statusCheckRollup?:
    | {
        name?: string;
        workflowName?: string;
        startedAt?: string;
        status?: string;
        conclusion?: string;
        state?: string;
      }[]
    | null;
  commits?: { committedDate?: string; authoredDate?: string }[];
  mergedAt?: string | null;
  closedAt?: string | null;
};

/** A GitHub owner or repository name: the pieces of the URL Jarvis pushes to. */
const isRepoPart = (v: unknown): v is string =>
  typeof v === "string" && /^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/.test(v);

const PR_VIEW_FIELDS =
  "state,reviewDecision,reviews,reviewRequests,author,mergedAt,closedAt,isDraft,commits,title,headRefName,headRefOid,isCrossRepository,headRepositoryOwner,headRepository,statusCheckRollup";
const REVIEW_STATES = new Set([
  "APPROVED",
  "CHANGES_REQUESTED",
  "COMMENTED",
  "DISMISSED",
  "PENDING",
]);

/** Check runs carry status and conclusion, commit statuses a state. One failure fails it all;
 *  else anything unfinished is still running. */
function checksOf(rollup: GhPrView["statusCheckRollup"]): PrChecks | undefined {
  if (!rollup?.length) return undefined;
  let running = false;
  for (const check of rollup) {
    // GitHub still lists a run that a newer push of the same workflow cancelled.
    const replaced =
      check.conclusion === "CANCELLED" &&
      rollup.some(
        (other) =>
          other.name === check.name &&
          other.workflowName === check.workflowName &&
          (ms(other.startedAt) ?? 0) > (ms(check.startedAt) ?? Number.POSITIVE_INFINITY),
      );
    if (replaced) continue;
    const result = (check.state || check.conclusion || "").toUpperCase();
    if (/FAILURE|ERROR|CANCELLED|TIMED_OUT|ACTION_REQUIRED|STARTUP_FAILURE/.test(result)) {
      return "failing";
    }
    if (check.state ? result !== "SUCCESS" : check.status !== "COMPLETED") running = true;
  }
  return running ? "running" : "passing";
}

function ms(value: string | null | undefined): number | undefined {
  const t = Date.parse(value ?? "");
  return Number.isNaN(t) ? undefined : t;
}

/** `gh pr view` for the PR threads feature: the state of one PR, and posting a review. Like the
 *  Reviews feature it uses the local `gh` sign-in; a repository it cannot read is "unavailable". */
export function createGhPrState({ gh }: { gh: GhRunner }): PrGhPort {
  const cwd = process.cwd();
  const check = (ref: PrRef): void => {
    if (!validPrRef(ref)) throw new Error("Invalid pull request");
  };
  return {
    async prState(ref) {
      check(ref);
      let result: Awaited<ReturnType<GhRunner>>;
      try {
        result = await gh(
          ["pr", "view", String(ref.number), "--repo", ref.repo, "--json", PR_VIEW_FIELDS],
          cwd,
        );
      } catch {
        return { kind: "unavailable" };
      }
      if (result.code !== 0) {
        return /rate limit|abuse|secondary/i.test(result.stderr)
          ? { kind: "rate-limited" }
          : { kind: "unavailable" };
      }
      let view: GhPrView;
      try {
        view = JSON.parse(result.stdout) as GhPrView;
      } catch {
        return { kind: "unavailable" };
      }
      if (typeof view.state !== "string") return { kind: "unavailable" };
      const state = view.state === "MERGED" || view.state === "CLOSED" ? view.state : "OPEN";
      const mergedAt = ms(view.mergedAt);
      const closedAt = ms(view.closedAt);
      const checks = checksOf(view.statusCheckRollup);
      return {
        kind: "ok",
        snapshot: {
          state,
          isDraft: view.isDraft === true,
          title: typeof view.title === "string" ? view.title.slice(0, 300) : "",
          author: view.author?.login || "",
          ...(typeof view.headRefName === "string" && view.headRefName !== ""
            ? { headRefName: view.headRefName.slice(0, 250) }
            : {}),
          ...(typeof view.headRefOid === "string" && /^[0-9a-f]{40}$/i.test(view.headRefOid)
            ? { headRefOid: view.headRefOid.toLowerCase() }
            : {}),
          ...(typeof view.isCrossRepository === "boolean"
            ? { isCrossRepository: view.isCrossRepository }
            : {}),
          ...(isRepoPart(view.headRepositoryOwner?.login)
            ? { headRepoOwner: view.headRepositoryOwner?.login as string }
            : {}),
          ...(isRepoPart(view.headRepository?.name)
            ? { headRepoName: view.headRepository?.name as string }
            : {}),
          ...(view.reviewDecision ? { reviewDecision: view.reviewDecision } : {}),
          ...(checks === undefined ? {} : { checks }),
          reviews: (view.reviews ?? []).flatMap((r) => {
            const at = ms(r.submittedAt);
            if (at === undefined || !r.state || !REVIEW_STATES.has(r.state)) return [];
            return [
              {
                author: r.author?.login ?? "",
                state: r.state as PrReview["state"],
                at,
              },
            ];
          }),
          reviewRequests: (view.reviewRequests ?? []).flatMap((r) =>
            r.login === undefined ? [] : [r.login],
          ),
          commits: (view.commits ?? []).flatMap((c) => {
            const at = ms(c.committedDate ?? c.authoredDate);
            return at === undefined ? [] : [{ at }];
          }),
          ...(mergedAt === undefined ? {} : { mergedAt }),
          ...(closedAt === undefined ? {} : { closedAt }),
        },
      };
    },
    async submitReview(ref, kind, body) {
      check(ref);
      try {
        const result = await gh(
          [
            "pr",
            "review",
            String(ref.number),
            "--repo",
            ref.repo,
            kind === "approve" ? "--approve" : "--request-changes",
            "--body",
            body,
          ],
          cwd,
        );
        return result.code === 0
          ? { ok: true }
          : { ok: false, error: result.stderr.trim().slice(0, 300) || "gh failed" };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : "gh failed" };
      }
    },
  };
}
