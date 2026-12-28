// `project add|remove`. Through the daemon when it runs, so it sees the change at once; otherwise
// the file itself, edited in place so comments and every other key stay.

/** The app keeps /root and /var/lib/jarvis across an image update; projects belong in the first. */
export const PROJECT_ROOTS = ["/root"];

export function checkProject(name, path, roots = PROJECT_ROOTS) {
  if (!name.trim() || name === "__proto__") throw failure("invalid-name", "Not a project name");
  if (path === undefined) return;
  const parts = path.split("/");
  const inside = roots.some((root) => path === root || path.startsWith(`${root}/`));
  if (!inside || parts.includes("..")) {
    throw failure("invalid-path", `A project must be under ${roots.join(" or ")}`);
  }
}

/** The projects map after the change, or undefined when there is nothing to change. */
function changed(projects, name, path) {
  const has = Object.hasOwn(projects, name);
  if (path === undefined) {
    if (!has) return undefined;
    const { [name]: _gone, ...rest } = projects;
    return rest;
  }
  if (!has) return { ...projects, [name]: path };
  if (projects[name] === path) return undefined;
  throw failure("exists", `A project called ${name} already points to ${projects[name]}`);
}

/**
 * `path` undefined removes. deps: connect() → control client, readConfigText, writeConfig,
 * parseDocument (yaml), validate(object) (throws what jarvisd would refuse), isDirectory.
 */
export async function editProject(name, path, deps, roots = PROJECT_ROOTS) {
  checkProject(name, path, roots);
  if (path !== undefined && !deps.isDirectory(path)) {
    throw failure("invalid-path", `${path} is not a folder`);
  }
  const client = await deps.connect().catch((error) => {
    // Only "nothing is listening" may fall back to the file: a running daemon that refuses us
    // would overwrite the file edit with its next save.
    if (error?.code === "ENOENT" || error?.code === "ECONNREFUSED") return undefined;
    throw error;
  });
  if (client !== undefined) {
    try {
      const config = await client.invoke("settings:read", []);
      const projects = changed(config.projects, name, path);
      if (projects === undefined) return { changed: false, through: "daemon" };
      const saved = await client.invoke("settings:save", [{ ...config, projects }]);
      if (!saved.ok) throw failure("save-failed", `${saved.text} ${saved.detail}`.trim());
      return { changed: true, through: "daemon" };
    } finally {
      client.close();
    }
  }
  const text = deps.readConfigText();
  if (text === undefined) throw failure("no-config", "Run `jarvis-phone setup` first");
  const document = deps.parseDocument(text);
  if (document.errors.length > 0) {
    throw failure("bad-config", `jarvis.yaml does not parse: ${document.errors[0].message}`);
  }
  if (changed(document.toJS()?.projects ?? {}, name, path) === undefined) {
    return { changed: false, through: "file" };
  }
  if (path === undefined) {
    document.deleteIn(["projects", name]);
    // An `access:` entry for a project that is gone makes the config fail to load.
    if (document.hasIn(["access", name])) document.deleteIn(["access", name]);
  } else {
    // `projects:` may be absent or written empty, which setIn cannot descend into.
    if (document.toJS()?.projects == null) document.set("projects", document.createNode({}));
    document.setIn(["projects", name], path);
  }
  deps.validate(document.toJS());
  deps.writeConfig(document.toString());
  return { changed: true, through: "file" };
}

function failure(code, message) {
  return Object.assign(new Error(message), { code });
}
