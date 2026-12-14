export type GitHubApiErrorKind =
  | "bad-credentials"
  | "not-found"
  | "forbidden"
  | "rate-limited"
  | "server-error"
  | "network"
  | "unexpected-response"
  /** 422 on creating a PR: an open PR already joins the same head and base. */
  | "pull-request-exists"
  /** 422 on creating a PR: the head has no commits the base lacks. */
  | "no-commits"
  /** 405 on merging a PR: protection, checks, reviews, a conflict or a draft block it. */
  | "not-mergeable"
  /** 409 on merging a PR: its head is no longer the SHA the merge was pinned to. */
  | "head-moved"
  /** 422 on merging or retargeting a PR: GitHub refused the input, such as the method or base. */
  | "validation-failed";

/** Why GitHub refused a merge with 405, from its message; `other` when no known reason matched. */
export type GitHubMergeRefusalReason =
  | "draft"
  | "method-not-allowed"
  | "checks"
  | "reviews"
  | "behind"
  | "conflict"
  | "other";

export interface GitHubApiErrorDetails {
  /** HTTP status, when a response arrived. */
  status?: number | undefined;
  /** `network` only: the request hit the client timeout rather than a connection failure. */
  timedOut?: boolean | undefined;
  /** `rate-limited` only: when the limit resets, from `x-ratelimit-reset`. */
  resetAt?: Date | undefined;
  /** `rate-limited` only: seconds to wait, from `retry-after`. */
  retryAfterSeconds?: number | undefined;
  /** `forbidden` only: the organization enforces SAML SSO and the token isn't authorized for it. */
  ssoRequired?: boolean | undefined;
  /** Writes only: the write may have happened anyway (no answer, a 5xx, or an unreadable 2xx). */
  outcomeUnknown?: boolean | undefined;
  /** `not-mergeable` only: GitHub's reason, reduced to a fixed set; its text is never kept. */
  refusalReason?: GitHubMergeRefusalReason | undefined;
}

/** A GitHub API call failed. Messages and properties never carry the token or request headers. */
export class GitHubApiError extends Error {
  readonly kind: GitHubApiErrorKind;
  readonly status: number | undefined;
  readonly timedOut: boolean;
  readonly resetAt: Date | undefined;
  readonly retryAfterSeconds: number | undefined;
  readonly ssoRequired: boolean;
  readonly outcomeUnknown: boolean;
  readonly refusalReason: GitHubMergeRefusalReason | undefined;

  constructor(kind: GitHubApiErrorKind, message: string, details: GitHubApiErrorDetails = {}) {
    super(message);
    this.name = "GitHubApiError";
    this.kind = kind;
    this.status = details.status;
    this.timedOut = details.timedOut ?? false;
    this.resetAt = details.resetAt;
    this.retryAfterSeconds = details.retryAfterSeconds;
    this.ssoRequired = details.ssoRequired ?? false;
    this.outcomeUnknown = details.outcomeUnknown ?? false;
    this.refusalReason = details.refusalReason;
  }
}

/** How many bytes of an error body are worth reading to classify it. */
export const ERROR_BODY_LIMIT_BYTES = 4096;

const isDigits = (value: string | null): value is string =>
  value !== null && /^\d+$/.test(value.trim());

const parseNonNegativeInteger = (value: string | null): number | undefined => {
  if (!isDigits(value)) {
    return undefined;
  }
  const number = Number(value.trim());
  return Number.isSafeInteger(number) ? number : undefined;
};

export interface GitHubRateLimit {
  remaining: number;
  resetAt: Date;
}

// A too-large value parses as a number but makes an Invalid Date, whose toISOString() throws.
const resetAtFromHeaders = (headers: Headers): Date | undefined => {
  const resetSeconds = parseNonNegativeInteger(headers.get("x-ratelimit-reset"));
  if (resetSeconds === undefined) {
    return undefined;
  }
  const resetAt = new Date(resetSeconds * 1000);
  return Number.isNaN(resetAt.getTime()) ? undefined : resetAt;
};

/** The `x-ratelimit-*` headers, or undefined when either is missing or malformed. */
export const rateLimitFromHeaders = (headers: Headers): GitHubRateLimit | undefined => {
  const remaining = parseNonNegativeInteger(headers.get("x-ratelimit-remaining"));
  const resetAt = resetAtFromHeaders(headers);
  return remaining === undefined || resetAt === undefined ? undefined : { remaining, resetAt };
};

/** True when the status and headers alone mark a rate limit, so the body needn't be read. */
export const isRateLimitedByHeaders = (status: number, headers: Headers): boolean =>
  status === 429 ||
  (status === 403 &&
    // Digits are enough: a retry-after too large to use still marks the 403 as a rate limit.
    (headers.get("x-ratelimit-remaining")?.trim() === "0" || isDigits(headers.get("retry-after"))));

// Some secondary rate limits arrive as a plain 403 whose only sign is the JSON `message`.
const bodySaysRateLimited = (body: string | undefined): boolean => {
  if (body === undefined) {
    return false;
  }
  try {
    const json: unknown = JSON.parse(body);
    return (
      typeof json === "object" &&
      json !== null &&
      "message" in json &&
      typeof json.message === "string" &&
      /rate limit/i.test(json.message)
    );
  } catch {
    return false;
  }
};

// GitHub names a 422's reason only in the text of `message` or `errors[].message`.
const validationMessages = (body: string | undefined): string[] => {
  if (body === undefined) {
    return [];
  }
  try {
    const json: unknown = JSON.parse(body);
    if (typeof json !== "object" || json === null) {
      return [];
    }
    const top = "message" in json && typeof json.message === "string" ? [json.message] : [];
    const nested =
      "errors" in json && Array.isArray(json.errors)
        ? json.errors.flatMap((entry: unknown) =>
            typeof entry === "object" &&
            entry !== null &&
            "message" in entry &&
            typeof entry.message === "string"
              ? [entry.message]
              : [],
          )
        : [];
    return [...top, ...nested];
  } catch {
    return [];
  }
};

// First match wins: GitHub's 405 messages name one blocker each (draft, method, status checks, …).
const mergeRefusalPatterns: ReadonlyArray<readonly [GitHubMergeRefusalReason, RegExp]> = [
  ["draft", /\bdraft\b/i],
  ["method-not-allowed", /\bnot allowed\b/i],
  ["behind", /not up to date|\bbehind\b/i],
  ["checks", /status check|\bchecks?\b/i],
  ["reviews", /\breviews?\b|changes requested/i],
  ["conflict", /conflict/i],
];

/** Reduces a merge's 405 body to a fixed reason; GitHub's text itself is dropped. */
export const mergeRefusalReason = (body: string | undefined): GitHubMergeRefusalReason => {
  const messages = validationMessages(body);
  for (const [reason, pattern] of mergeRefusalPatterns) {
    if (messages.some((message) => pattern.test(message))) {
      return reason;
    }
  }
  return "other";
};

/**
 * Classifies a non-2xx response. `request` is e.g. `GET /user`: method and path only, never
 * headers. `body` (at most ERROR_BODY_LIMIT_BYTES, read for 403 and for a write's 405 and 422) only steers the kind;
 * its text is never kept.
 */
export const errorFromResponse = (
  request: string,
  status: number,
  headers: Headers,
  body?: string,
): GitHubApiError => {
  const retryAfterSeconds = parseNonNegativeInteger(headers.get("retry-after"));
  // GitHub signals primary and secondary rate limits with either 403 or 429 (docs: "rate limits for the REST API").
  const rateLimited =
    isRateLimitedByHeaders(status, headers) || (status === 403 && bodySaysRateLimited(body));
  if (rateLimited) {
    const resetAt = resetAtFromHeaders(headers);
    const wait =
      retryAfterSeconds !== undefined
        ? ` Retry after ${retryAfterSeconds} seconds.`
        : resetAt !== undefined
          ? ` Resets at ${resetAt.toISOString()}.`
          : "";
    return new GitHubApiError("rate-limited", `${request}: GitHub rate limit reached.${wait}`, {
      status,
      resetAt,
      retryAfterSeconds,
    });
  }
  if (status === 401) {
    return new GitHubApiError(
      "bad-credentials",
      `${request}: GitHub rejected the token (bad or expired credentials).`,
      { status },
    );
  }
  // The header's value carries an authorization URL; only its presence is used.
  if (status === 403 && headers.has("x-github-sso")) {
    return new GitHubApiError(
      "forbidden",
      `${request}: GitHub refused access (403): the organization uses SAML single sign-on. Authorize the token for SSO in the GitHub token settings.`,
      { status, ssoRequired: true },
    );
  }
  if (status === 403) {
    return new GitHubApiError("forbidden", `${request}: GitHub refused access (403).`, { status });
  }
  // GitHub answers 404 for private repositories the token can't see, so this can't tell the two apart.
  if (status === 404) {
    return new GitHubApiError("not-found", `${request}: not found or no access.`, { status });
  }
  if (status === 422) {
    const messages = validationMessages(body);
    if (messages.some((message) => /pull request already exists/i.test(message))) {
      return new GitHubApiError(
        "pull-request-exists",
        `${request}: a pull request for this head and base already exists.`,
        { status },
      );
    }
    if (messages.some((message) => /no commits between/i.test(message))) {
      return new GitHubApiError(
        "no-commits",
        `${request}: no commits between the base and the head branch.`,
        { status },
      );
    }
  }
  if (status >= 500) {
    return new GitHubApiError("server-error", `${request}: GitHub server error (${status}).`, {
      status,
    });
  }
  return new GitHubApiError("unexpected-response", `${request}: unexpected status ${status}.`, {
    status,
  });
};

const errorCode = (error: unknown): string | undefined => {
  if (!(error instanceof Error)) {
    return undefined;
  }
  const source: unknown = "cause" in error && error.cause instanceof Error ? error.cause : error;
  if (
    source instanceof Error &&
    "code" in source &&
    typeof source.code === "string" &&
    /^[A-Z0-9_]{1,40}$/.test(source.code)
  ) {
    return source.code;
  }
  return undefined;
};

/** Classifies an error thrown by fetch. Its message is dropped: undici can quote header values in it. */
export const errorFromFetchFailure = (request: string, error: unknown): GitHubApiError => {
  if (error instanceof Error && error.name === "TimeoutError") {
    return new GitHubApiError("network", `${request}: GitHub did not answer in time.`, {
      timedOut: true,
    });
  }
  const code = errorCode(error);
  const reason = code === undefined ? "" : ` (${code})`;
  return new GitHubApiError("network", `${request}: could not reach GitHub${reason}.`);
};
