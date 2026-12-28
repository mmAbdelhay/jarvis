import type {
  AccessCheckPart,
  AccessCheckParts,
  AccountProfile,
  Repository,
  RepositoryAccessCheck,
} from "@jarvis/core/tracker";
import { parseSshRemote } from "@jarvis/core/tracker";

import { GitError, runGit } from "../git/run.js";
import { createGitHubClient } from "../github/client.js";
import { GitHubApiError } from "../github/errors.js";
import type { GitHubApiErrorKind } from "../github/errors.js";
import { buildEnvironment, runCommand } from "../process/run-command.js";
import type { CommandRunner } from "../process/run-command.js";

import { outputExcerpt, probeSshLogin } from "./ssh.js";
import type { SshProbeResult } from "./ssh.js";

/** What a check finds, before it's stored. `userId` feeds the noreply identity; it isn't stored. */
export type AccessCheckResult = Omit<RepositoryAccessCheck, "repositoryId" | "checkedAt"> & {
  userId?: number;
};

export interface ApiFailure {
  kind: GitHubApiErrorKind;
  message: string;
  ssoRequired?: boolean;
  timedOut?: boolean;
}

export type ApiUserOutcome =
  | { ok: true; login: string; id: number }
  | { ok: false; error: ApiFailure };

export type ApiRepositoryOutcome =
  | { ok: true; fullName: string; canPush: boolean }
  | { ok: false; error: ApiFailure };

export type RemoteFailureReason = "ls-remote-failed" | "unsupported-remote";

export type RemoteOutcome =
  | { ok: true }
  | { ok: false; reason?: RemoteFailureReason; message: string };

/** No SSH probe ran because the remote isn't an SSH URL. */
export interface SshNotProbed {
  ok: false;
  reason: "unsupported-remote";
  message: string;
}

export interface AccessCheckInput {
  profileLogin: string;
  /** The remote is GitHub over HTTPS, so no SSH key was probed. */
  https?: boolean;
  /** The SSH host of the remote URL, the one probed; named in fix hints. */
  sshHost: string;
  owner: string;
  name: string;
  user: ApiUserOutcome;
  repository: ApiRepositoryOutcome;
  ssh: SshProbeResult | SshNotProbed;
  remote: RemoteOutcome;
}

const sameLogin = (left: string, right: string) => left.toLowerCase() === right.toLowerCase();

const failed = (reason: string, message: string): AccessCheckPart => ({
  passed: false,
  reason,
  message,
});

const apiErrorPart = (error: ApiFailure, subject: string, login: string | undefined) => {
  switch (error.kind) {
    case "bad-credentials":
      return failed(
        "bad-credentials",
        "GitHub rejected the profile's token (401): it's wrong, expired or revoked. Log in again with `gh auth login` or paste a new token.",
      );
    case "not-found":
      return failed(
        "not-found",
        `GitHub can't find ${subject} for ${login ?? "this token"} (404). Check the owner/name, and that the account has access and the token has the \`repo\` scope.`,
      );
    case "forbidden":
      return error.ssoRequired === true
        ? failed(
            "sso-required",
            "The organization uses SAML single sign-on and the token isn't authorized for it. Authorize the token for SSO in the GitHub token settings.",
          )
        : failed(
            "forbidden",
            `GitHub refused access to ${subject} (403). Check the token's scopes and the organization's access policy.`,
          );
    case "rate-limited":
      return failed(
        "rate-limited",
        `GitHub rate limit reached; run the check again later. ${error.message}`,
      );
    case "network":
      return failed(
        "network",
        error.timedOut === true
          ? "GitHub did not answer in time. Check the network connection and run the check again."
          : "Could not reach GitHub. Check the network connection and run the check again.",
      );
    case "server-error":
      return failed("server-error", "GitHub had a server error; run the check again later.");
    // The PR write kinds can't come from the read-only check calls.
    case "unexpected-response":
    case "pull-request-exists":
    case "no-commits":
    case "not-mergeable":
    case "head-moved":
    case "validation-failed":
      return failed("unexpected-response", `GitHub answered unexpectedly: ${error.message}`);
  }
};

const decideApi = (input: AccessCheckInput): AccessCheckPart => {
  const requested = `${input.owner}/${input.name}`;
  if (!input.user.ok) {
    return apiErrorPart(input.user.error, "the token user", undefined);
  }
  const apiLogin = input.user.login;
  if (!sameLogin(apiLogin, input.profileLogin)) {
    // Repo results as the wrong account would only mislead.
    return failed(
      "login-mismatch",
      `The profile's token belongs to ${apiLogin}, not ${input.profileLogin}. Use a token for ${input.profileLogin}.`,
    );
  }
  if (!input.repository.ok) {
    return apiErrorPart(input.repository.error, requested, apiLogin);
  }
  const { fullName, canPush } = input.repository;
  if (!sameLogin(fullName, requested)) {
    return failed(
      "renamed",
      `${requested} was renamed to ${fullName} — update the repo's owner/name.`,
    );
  }
  if (!canPush) {
    return failed(
      "no-push",
      `${apiLogin} can see ${requested} but has no push access. Ask a maintainer for write access.`,
    );
  }
  return { passed: true, message: `API as ${apiLogin} ✓, push ✓` };
};

const decideSsh = (input: AccessCheckInput): AccessCheckPart => {
  if (!input.ssh.ok) {
    return failed(input.ssh.reason, input.ssh.message);
  }
  if (!sameLogin(input.ssh.login, input.profileLogin)) {
    return failed(
      "login-mismatch",
      `SSH to ${input.sshHost} answers as ${input.ssh.login}, not ${input.profileLogin}: the SSH host alias uses another account's key. Point ${input.sshHost} at ${input.profileLogin}'s key (IdentityFile and IdentitiesOnly yes in ~/.ssh/config).`,
    );
  }
  return {
    passed: true,
    message: `${input.https === true ? "HTTPS" : "SSH"} as ${input.ssh.login} ✓`,
  };
};

const decideRemote = (input: AccessCheckInput): AccessCheckPart =>
  input.remote.ok
    ? { passed: true, message: "git ls-remote ✓" }
    : failed(input.remote.reason ?? "ls-remote-failed", input.remote.message);

/** The verdict from the three part outcomes (docs/05 "Account check"). Pure. */
export const decideAccess = (input: AccessCheckInput): AccessCheckResult => {
  const parts: AccessCheckParts = {
    api: decideApi(input),
    ssh: decideSsh(input),
    remote: decideRemote(input),
  };
  const passed = parts.api.passed && parts.ssh.passed && parts.remote.passed;
  const failures = [
    parts.api.passed ? undefined : `API: ${parts.api.message}`,
    parts.ssh.passed ? undefined : `SSH: ${parts.ssh.message}`,
    parts.remote.passed ? undefined : `Remote: ${parts.remote.message}`,
  ].filter((failure) => failure !== undefined);
  const login = input.user.ok ? input.user.login : undefined;
  // Push permission seen through another account's token says nothing about the profile.
  const asProfile = login !== undefined && sameLogin(login, input.profileLogin);
  return {
    passed,
    parts,
    ...(login === undefined ? {} : { apiLogin: login }),
    ...(input.ssh.ok ? { sshLogin: input.ssh.login } : {}),
    ...(input.user.ok ? { userId: input.user.id } : {}),
    ...(asProfile && input.repository.ok ? { canPush: input.repository.canPush } : {}),
    message: passed
      ? `API as ${login ?? input.profileLogin} ✓, ${input.https === true ? "HTTPS" : "SSH"} as ${input.ssh.ok ? input.ssh.login : input.profileLogin} ✓, push ✓`
      : failures.join(" "),
  };
};

/** ssh can't prompt (no agent passphrase, no host key questions) or hang on connect. */
export const LS_REMOTE_SSH_COMMAND = "ssh -o BatchMode=yes -o ConnectTimeout=10";

export const DEFAULT_LS_REMOTE_TIMEOUT_MILLISECONDS = 30_000;

export interface RunAccessCheckOptions {
  profile: Pick<AccountProfile, "githubLogin" | "sshHost">;
  repository: Pick<Repository, "owner" | "name" | "remoteUrl">;
  /** Resolved by the caller (`resolveProfileToken`). */
  token: string;
  /** See `repositoryRemoteUrl`. */
  githubHttps?: boolean | undefined;
  runner?: CommandRunner | undefined;
  fetch?: typeof globalThis.fetch | undefined;
  githubBaseUrl?: string | undefined;
  baseEnvironment?: NodeJS.ProcessEnv;
  lsRemoteTimeoutMilliseconds?: number | undefined;
  /** The host OS, from the entry point; passed on to the ssh probe and ls-remote. */
  platform?: NodeJS.Platform | undefined;
  /** Replaces the real `git ls-remote` (tests). */
  listRemote?: ((remoteUrl: string) => Promise<RemoteOutcome>) | undefined;
}

/**
 * The remote the tracker uses: the repo's override, else SSH through the profile's host. With
 * `githubHttps` (This phone, which has no SSH key on GitHub) a github.com repo goes over HTTPS,
 * signed in by gh as the login in the URL. Other hosts and aliases stay on SSH.
 */
export const repositoryRemoteUrl = (
  profile: Pick<AccountProfile, "sshHost"> & Partial<Pick<AccountProfile, "githubLogin">>,
  repository: Pick<Repository, "owner" | "name" | "remoteUrl">,
  githubHttps = false,
): string =>
  repository.remoteUrl ??
  (githubHttps && profile.sshHost === "github.com" && profile.githubLogin !== undefined
    ? `https://${profile.githubLogin}@github.com/${repository.owner}/${repository.name}.git`
    : `git@${profile.sshHost}:${repository.owner}/${repository.name}.git`);

const isGitHubHttps = (url: string) => /^https:\/\/[A-Za-z0-9_-]+@github\.com\//u.test(url);

// Hides credentials someone put into an https override URL.
const redactUrl = (url: string) => url.replace(/\/\/[^/@\s]*@/u, "//***@");

const toApiFailure = (error: unknown): ApiFailure =>
  error instanceof GitHubApiError
    ? {
        kind: error.kind,
        message: error.message,
        ssoRequired: error.ssoRequired,
        timedOut: error.timedOut,
      }
    : { kind: "unexpected-response", message: "the request failed unexpectedly." };

export interface ListRemoteHeadsOptions {
  baseEnvironment?: NodeJS.ProcessEnv | undefined;
  timeoutMilliseconds?: number | undefined;
  /** The host OS, from the entry point; passed on to runGit. */
  platform?: NodeJS.Platform | undefined;
}

/** `git ls-remote --heads` through an ssh that can't prompt. Never throws. */
export const listRemoteHeads = async (
  remoteUrl: string,
  options: ListRemoteHeadsOptions = {},
): Promise<RemoteOutcome> => {
  const baseEnvironment = options.baseEnvironment ?? process.env;
  const timeoutMilliseconds = options.timeoutMilliseconds ?? DEFAULT_LS_REMOTE_TIMEOUT_MILLISECONDS;
  try {
    // `--` so a URL starting with `-` can't be read as an option.
    await runGit(["ls-remote", "--heads", "--", remoteUrl], {
      baseEnvironment: buildEnvironment(baseEnvironment, {
        GIT_SSH_COMMAND: LS_REMOTE_SSH_COMMAND,
      }),
      timeoutMilliseconds,
      ...(options.platform === undefined ? {} : { platform: options.platform }),
    });
    return { ok: true };
  } catch (error) {
    const shown = redactUrl(remoteUrl);
    if (error instanceof GitError && error.timedOut) {
      return {
        ok: false,
        message: `git ls-remote ${shown} did not finish within ${timeoutMilliseconds} ms. Check the network connection.`,
      };
    }
    const excerpt = error instanceof GitError ? outputExcerpt(error.stderr) : "";
    return {
      ok: false,
      message: `git ls-remote ${shown} failed${excerpt === "" ? "." : `: ${redactUrl(excerpt)}`}`,
    };
  }
};

/** Runs the API, SSH and ls-remote parts in parallel and decides. Never throws for a failed part. */
export const runAccessCheck = async (
  options: RunAccessCheckOptions,
): Promise<AccessCheckResult> => {
  const { profile, repository } = options;
  const baseEnvironment = options.baseEnvironment ?? process.env;
  const client = createGitHubClient({
    token: options.token,
    baseUrl: options.githubBaseUrl,
    fetch: options.fetch,
  });
  const remoteUrl = repositoryRemoteUrl(profile, repository, options.githubHttps);
  const https = options.githubHttps === true && isGitHubHttps(remoteUrl);
  // Probe the host fetch and push will use, so an override can't pass on another account's key.
  const sshRemote = parseSshRemote(remoteUrl);
  const listRemote =
    options.listRemote ??
    ((url: string) =>
      listRemoteHeads(url, {
        baseEnvironment,
        timeoutMilliseconds: options.lsRemoteTimeoutMilliseconds,
        ...(options.platform === undefined ? {} : { platform: options.platform }),
      }));

  const [user, repositoryOutcome, ssh, remote] = await Promise.all([
    client.getAuthenticatedUser().then(
      (found): ApiUserOutcome => ({ ok: true, login: found.login, id: found.id }),
      (error: unknown): ApiUserOutcome => ({ ok: false, error: toApiFailure(error) }),
    ),
    client.getRepository(repository.owner, repository.name).then(
      (found): ApiRepositoryOutcome => ({
        ok: true,
        fullName: found.fullName,
        canPush: found.permissions.push,
      }),
      (error: unknown): ApiRepositoryOutcome => ({ ok: false, error: toApiFailure(error) }),
    ),
    https
      ? // No SSH key is involved: `git ls-remote` below proves the sign-in works.
        Promise.resolve<SshProbeResult>({ ok: true, login: profile.githubLogin })
      : sshRemote === undefined
        ? Promise.resolve<SshNotProbed>({
            ok: false,
            reason: "unsupported-remote",
            message: "Not probed: the remote URL is not an SSH remote.",
          })
        : probeSshLogin(sshRemote.host, {
            runner: options.runner ?? runCommand,
            baseEnvironment,
            // Same port and user as fetch and push, e.g. ssh.github.com:443 behind a firewall.
            ...(sshRemote.port === undefined ? {} : { port: sshRemote.port }),
            ...(sshRemote.user === undefined ? {} : { user: sshRemote.user }),
            ...(options.platform === undefined ? {} : { platform: options.platform }),
          }),
    sshRemote === undefined && !https
      ? Promise.resolve<RemoteOutcome>({
          ok: false,
          reason: "unsupported-remote",
          message: `${redactUrl(remoteUrl)} is not an SSH remote: only SSH remotes are supported (git@host:owner/name.git or ssh://git@host/owner/name.git).`,
        })
      : listRemote(remoteUrl),
  ]);

  return decideAccess({
    ...(https ? { https: true } : {}),
    profileLogin: profile.githubLogin,
    sshHost: sshRemote?.host ?? profile.sshHost,
    owner: repository.owner,
    name: repository.name,
    user,
    repository: repositoryOutcome,
    ssh,
    remote,
  });
};
