import { execFile } from "node:child_process";

// Mirrors the isolation of runGit in packages/platform/src/tracker/git/run.ts; fixtures must not depend on it.
export const runFixtureGit = (
  args: readonly string[],
  options: { cwd: string; globalConfig: string; baseEnvironment: NodeJS.ProcessEnv },
): Promise<string> => {
  const environment: NodeJS.ProcessEnv = {
    ...options.baseEnvironment,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: options.globalConfig,
    GIT_TERMINAL_PROMPT: "0",
    LC_ALL: "C",
  };
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      args,
      { cwd: options.cwd, env: environment, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error(`git ${args.join(" ")} failed: ${stderr.trim() || error.message}`));
          return;
        }
        resolve(stdout.trimEnd());
      },
    );
  });
};
