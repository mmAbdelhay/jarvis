// GitHub response shapes the rollups read; ported from PR Tracker's github/client.ts so core has no
// dependency on the client, which lands in platform.

export interface GitHubPullRequestReview {
  userLogin: string | null;
  state: string;
  /** Null for reviews not submitted yet. */
  submittedAt: string | null;
}

export interface GitHubIssueComment {
  id: number;
  body: string | null;
  authorLogin: string | null;
}

export interface GitHubCheckRun {
  name: string;
  status: string;
  conclusion: string | null;
}

export interface GitHubCommitStatus {
  context: string;
  state: string;
}

export interface GitHubCombinedStatus {
  state: string;
  statuses: GitHubCommitStatus[];
}
