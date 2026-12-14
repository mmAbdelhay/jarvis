import type { AccountProfile } from "@jarvis/core/tracker";

import { TokenUnavailableError } from "@jarvis/core/tracker";
import type { CommandRunner } from "../process/run-command.js";

import { ghToken } from "./gh.js";
import type { GhOptions } from "./gh.js";
import { profileTokenKey } from "./secret-store.js";
import type { SecretStore } from "./secret-store.js";

export interface ResolveProfileTokenOptions extends GhOptions {
  runner?: CommandRunner;
  /** Absent where pasted tokens can't be read, e.g. the CLI. */
  secretStore?: SecretStore;
}

/** The GitHub token for a profile, from gh or the secret store depending on `tokenSource`. */
export const resolveProfileToken = async (
  profile: Pick<AccountProfile, "id" | "githubLogin" | "tokenSource">,
  options: ResolveProfileTokenOptions = {},
): Promise<string> => {
  if (profile.tokenSource === "gh") {
    return ghToken(profile.githubLogin, options.runner, options);
  }

  if (options.secretStore === undefined) {
    throw new TokenUnavailableError(
      "no-secret-store",
      profile.id,
      "This profile's token is only available in the app.",
    );
  }
  let token: string | undefined;
  try {
    token = await options.secretStore.get(profileTokenKey(profile.id));
  } catch {
    // The store's own error is dropped: it could quote the secret it failed to decrypt.
    throw new TokenUnavailableError(
      "unreadable",
      profile.id,
      "The stored token couldn't be read. Paste it again in the profile settings.",
    );
  }
  if (token === undefined || token === "") {
    throw new TokenUnavailableError(
      "no-token",
      profile.id,
      "No token is stored for this profile. Paste one in the profile settings.",
    );
  }
  return token;
};
