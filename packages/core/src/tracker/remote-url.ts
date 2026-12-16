export interface SshRemote {
  host: string;
  user?: string;
  port?: number;
  path: string;
}

// Hosts and users that ssh can't read as an option; IPv6 literals aren't supported.
const HOST = "[A-Za-z0-9_][A-Za-z0-9._-]*";
const USER = "[A-Za-z0-9_][A-Za-z0-9._-]*";

// `ssh://[user@]host[:port]/path`.
const SSH_URL_PATTERN = new RegExp(`^ssh://(?:(${USER})@)?(${HOST})(?::(\\d{1,5}))?(/\\S+)$`, "u");

// scp-like `[user@]host:path`; git reads it as SSH only when no "/" comes before the ":".
const SCP_PATTERN = new RegExp(`^(?:(${USER})@)?(${HOST}):(\\S+)$`, "u");

/** The parts of an SSH remote URL, or undefined for anything else (https, file://, local paths). */
export const parseSshRemote = (url: string): SshRemote | undefined => {
  const sshUrl = SSH_URL_PATTERN.exec(url);
  if (sshUrl !== null) {
    const [, user, host, port, path] = sshUrl;
    const portNumber = port === undefined ? undefined : Number(port);
    if (
      host === undefined ||
      path === undefined ||
      (portNumber !== undefined && (portNumber < 1 || portNumber > 65_535))
    ) {
      return undefined;
    }
    return {
      host,
      path,
      ...(user === undefined ? {} : { user }),
      ...(portNumber === undefined ? {} : { port: portNumber }),
    };
  }
  if (url.includes("://")) {
    return undefined;
  }
  const scp = SCP_PATTERN.exec(url);
  if (scp === null) {
    return undefined;
  }
  const [, user, host, path] = scp;
  if (host === undefined || path === undefined) {
    return undefined;
  }
  return { host, path, ...(user === undefined ? {} : { user }) };
};
