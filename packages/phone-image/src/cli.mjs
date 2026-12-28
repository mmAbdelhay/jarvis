// `jarvis-phone`. The app reads the last line of output, so every command answers with exactly one
// JSON line: { ok: true, … } or { ok: false, error, message }.

export const USAGE = `jarvis-phone setup [--password-file <path under /root> | --generate-password]
  (or the password in JARVIS_PHONE_PASSWORD)
jarvis-phone run
jarvis-phone pair <device name>
jarvis-phone service list | start <name> | stop <name>
jarvis-phone project add <name> <path> | remove <name>
jarvis-phone project clone [--account <login>] <owner/repo or https://github.com/… address> [name]
jarvis-phone packs
jarvis-phone secrets-wipe <laptop id>`;

const usage = () => Object.assign(new Error(USAGE), { code: "usage" });

/** Never takes the password itself: arguments are visible to every process on the phone. */
export function parseArgs(argv) {
  const [command, ...rest] = argv;
  const count = (n) => {
    if (rest.length !== n) throw usage();
  };
  switch (command) {
    case "setup": {
      const [flag, value] = rest;
      if (flag === undefined) return { command };
      if (flag === "--generate-password") count(1);
      else if (flag === "--password-file") count(2);
      else throw usage();
      return { command, password: flag.slice(2), ...(value ? { file: value } : {}) };
    }
    case "run":
    case "packs":
      count(0);
      return { command };
    case "secrets-wipe":
      count(1);
      if (!rest[0]) throw usage();
      return { command, source: rest[0] };
    case "pair":
      count(1);
      if (!rest[0]) throw usage();
      return { command, name: rest[0] };
    case "service": {
      const [action, name] = rest;
      if (action === "list") count(1);
      else if (action === "start" || action === "stop") count(2);
      else throw usage();
      return { command, action, ...(name ? { name } : {}) };
    }
    case "project": {
      const [action, ...words] = rest;
      let account;
      if (action === "clone" && words[0] === "--account") {
        account = words[1];
        if (account === undefined) throw usage();
        words.splice(0, 2);
      }
      const [first, second] = words;
      const wanted = { add: [2], remove: [1], clone: [1, 2] }[action];
      if (!wanted?.includes(words.length)) throw usage();
      if (action !== "clone") {
        return { command, action, name: first, ...(second ? { path: second } : {}) };
      }
      return {
        command,
        action,
        repo: first,
        ...(second === undefined ? {} : { name: second }),
        ...(account === undefined ? {} : { account }),
      };
    }
    default:
      throw usage();
  }
}

const refuse = (code, message) => Object.assign(new Error(message), { code });

/**
 * The app has no standard input to give, and an argument is visible to every process, so the
 * password comes from JARVIS_PHONE_PASSWORD (deps.env) or a 0600 file under /root. The file is
 * deleted once read, whether or not the password is then used.
 */
export function readPassword(args, deps) {
  if (args.password === "generate-password") return "generate";
  let text = deps.env;
  if (args.password === "password-file") {
    const path = deps.realPath(args.file);
    if (!path.startsWith(`${deps.home}/`)) {
      throw refuse("insecure", `The password file must be under ${deps.home}`);
    }
    if ((deps.fileMode(path) & 0o077) !== 0) {
      throw refuse("insecure", "The password file must be mode 0600");
    }
    text = deps.readFile(path);
    deps.rm(path);
  }
  if (text === undefined) return undefined;
  const line = text.split("\n")[0].replace(/\r$/, "");
  if (!line) throw refuse("no-password", "The password is empty");
  return line;
}

/** handlers: one async function per command, each returning the fields of the answer. */
export async function main(argv, handlers, out) {
  try {
    const args = parseArgs(argv);
    const result = await handlers[args.command](args);
    if (result !== undefined) out(JSON.stringify({ ok: true, ...result }));
    return 0;
  } catch (error) {
    const code = error.code ?? "failed";
    out(JSON.stringify({ ok: false, error: code, message: error.message }));
    return code === "usage" ? 2 : 1;
  }
}
