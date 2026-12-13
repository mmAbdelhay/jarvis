// `pnpm sim task ...`: Sim Gaber works on shared todos (see docs/develop/sim-peer.md). Kept apart
// from sim-world.mjs so the argument rules and the call sequences can be unit tested with a fake
// daemon: `deps.g(channel, arg)` is a call to Gaber's daemon, `deps.needConv()` his chat with you.
const STATUSES = ["todo", "doing", "blocked", "done"];
const USAGE =
  'usage: task share "<title>" [--assign you|gaber] [--owner gaber|you] [--subs n]\n' +
  "  | task status todo|doing|blocked|done | task sub <n> done\n" +
  "  | task assign you|gaber|none | task owner you|gaber | task unshare | task flood <n>";
const LIST_NAME = "Sim tasks";
const FLOOD_GAP_MS = 1200;

/** Splits `args` into words and `--flag value` pairs. */
export function parseTask(args) {
  const flags = {};
  const words = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith("--")) flags[args[i].slice(2)] = args[++i];
    else words.push(args[i]);
  }
  return { sub: words[0], words: words.slice(1), flags };
}

export function makeTask({ g, needConv, you, gaber, sleep }) {
  const login = (who, allowNone) => {
    if (who === "you") return you;
    if (who === "gaber") return gaber;
    if (allowNone && who === "none") return null;
    throw new Error(`expected ${allowNone ? "you, gaber or none" : "you or gaber"}, got ${who}`);
  };

  // The newest point that is shared and still active, with its sub-tasks, in Gaber's own copy.
  const newest = async () => {
    const snap = await g("todos:snapshot");
    const top = snap.points
      .filter((p) => p.parentId === undefined && snap.shares[p.id]?.state === "active")
      .sort((a, b) => a.createdAt - b.createdAt)
      .at(-1);
    if (!top) throw new Error("no shared task yet: `task share <title>` or share one in the app");
    const subs = snap.points
      .filter((p) => p.parentId === top.id)
      .sort((a, b) => a.createdAt - b.createdAt);
    return { top, subs, share: snap.shares[top.id], snap };
  };

  const share = async (title, flags) => {
    if (!title)
      throw new Error(
        'usage: task share "<title>" [--assign you|gaber] [--owner gaber|you] [--subs n]',
      );
    const ownerWho = flags.owner ?? "gaber";
    if (ownerWho !== "you" && ownerWho !== "gaber") throw new Error("--owner is you or gaber");
    // Handing the point to you at share time means you are the assignee too (the owner is "me"
    // or "the assignee").
    const assignWho = flags.assign ?? (ownerWho === "you" ? "you" : undefined);
    if (assignWho !== undefined && assignWho !== "you" && assignWho !== "gaber")
      throw new Error("--assign is you or gaber");
    if (ownerWho === "you" && assignWho !== "you")
      throw new Error("--owner you needs --assign you (the owner is me or the assignee)");
    const subs = flags.subs === undefined ? 0 : Number(flags.subs);
    if (!Number.isInteger(subs) || subs < 0 || subs > 30) throw new Error("--subs is 0 to 30");
    const conv = await needConv();
    const snap = await g("todos:snapshot");
    const list =
      snap.lists.find((l) => l.name === LIST_NAME) ?? (await g("todos:createList", LIST_NAME));
    const top = await g("todos:addPoint", { listId: list.id, title });
    for (let i = 1; i <= subs; i++)
      await g("todos:addPoint", { listId: list.id, parentId: top.id, title: `Sub-task ${i}` });
    const shared = await g("todos:share", {
      pointId: top.id,
      conv,
      ...(assignWho ? { assignee: login(assignWho) } : {}),
      owner: ownerWho === "you" ? "assignee" : "me",
    });
    return {
      title,
      taskId: shared.taskId,
      root: shared.root,
      assignee: assignWho ?? null,
      owner: ownerWho,
      subs,
    };
  };

  const status = async (to) => {
    if (!STATUSES.includes(to)) throw new Error(`task status ${STATUSES.join("|")}`);
    const { top } = await newest();
    await g("todos:updatePoint", top.id, { status: to });
    return { title: top.title, status: to };
  };

  const subTask = async (n, to) => {
    const index = Number(n);
    if (!Number.isInteger(index) || index < 1 || to !== "done")
      throw new Error("usage: task sub <n> done");
    const { top, subs } = await newest();
    const sub = subs[index - 1];
    if (!sub) throw new Error(`the task has ${subs.length} sub-tasks, not ${index}`);
    await g("todos:updatePoint", sub.id, { status: "done" });
    return { title: top.title, sub: sub.title, status: "done" };
  };

  const assign = async (who) => {
    const assignee = login(who, true);
    const { top } = await newest();
    await g("todos:assign", { pointId: top.id, assignee });
    return { title: top.title, assignee };
  };

  const owner = async (who) => {
    const { top } = await newest();
    await g("todos:makeOwner", { pointId: top.id, login: login(who) });
    return { title: top.title, owner: login(who) };
  };

  const unshare = async () => {
    const { top } = await newest();
    await g("todos:unshare", { pointId: top.id });
    return { title: top.title, unshared: true };
  };

  // Notes edits are quiet (no alert, no unread line), so n of them check the noise rule. They
  // are spaced past the owner's coalescing window so each one travels.
  const flood = async (count) => {
    const n = Number(count);
    if (!Number.isInteger(n) || n < 1 || n > 100) throw new Error("usage: task flood <1 to 100>");
    const { top } = await newest();
    for (let i = 1; i <= n; i++) {
      await g("todos:updatePoint", top.id, { notes: `flood ${i}/${n}` });
      if (i < n) await sleep(FLOOD_GAP_MS);
    }
    return { title: top.title, edits: n };
  };

  return async (args) => {
    const { sub, words, flags } = parseTask(args);
    switch (sub) {
      case "share":
        return share(words.join(" "), flags);
      case "status":
        return status(words[0]);
      case "sub":
        return subTask(words[0], words[1]);
      case "assign":
        return assign(words[0]);
      case "owner":
        return owner(words[0]);
      case "unshare":
        return unshare();
      case "flood":
        return flood(words[0]);
      default:
        throw new Error(USAGE);
    }
  };
}
