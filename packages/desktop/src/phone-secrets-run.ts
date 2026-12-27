// The programs behind "Secrets on phone" (`gh`, the login shell, `ssh-keygen`). A value goes in
// on standard input or comes out on standard output, never in an argument, and nothing they
// print is put in an error or a log.
import { spawn } from "node:child_process";

export type Ran = { code: number; stdout: string };

export type SecretRun = (
  command: string,
  args: string[],
  options: { env: NodeJS.ProcessEnv; input?: string; timeoutMs?: number },
) => Promise<Ran>;

export const runQuietly: SecretRun = (command, args, options) =>
  new Promise((done) => {
    const child = spawn(command, args, {
      env: options.env,
      stdio: [options.input === undefined ? "ignore" : "pipe", "pipe", "ignore"],
    });
    let stdout = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), options.timeoutMs ?? 30_000);
    child.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
      if (stdout.length < 4_000_000) stdout += chunk;
    });
    const end = (code: number) => {
      clearTimeout(timer);
      done({ code, stdout });
    };
    child.on("error", () => end(127));
    child.on("close", (code) => end(code ?? 1));
    child.stdin?.on("error", () => {});
    child.stdin?.end(options.input);
  });

/** A refusal the app can act on. Fixed words only: never a path's content or a tool's output. */
export class SecretRefused extends Error {}

/** `gh` must answer from its own store, not from a token in the environment. */
export function ghEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = { ...env, GH_PROMPT_DISABLED: "1" };
  for (const name of ["GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GH_HOST", "GH_DEBUG"]) {
    delete clean[name];
  }
  return clean;
}
