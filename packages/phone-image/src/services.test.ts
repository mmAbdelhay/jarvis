import { describe, expect, it } from "vitest";
import { createServices, SERVICES } from "./services.mjs";

/** Processes, ports and files in memory. */
function fake({ stubborn = false, dies = false, uid = 0 } = {}) {
  const files = new Map<string, string>();
  const alive = new Map<number, { port: number; started: string }>();
  const spawned: string[][] = [];
  const signals: string[] = [];
  const ran: string[][] = [];
  const ports = new Map([
    ["/opt/mysql/bin/mysqld", 3306],
    ["/usr/bin/redis-server", 6379],
    ["/usr/sbin/mariadbd", 3307],
    ["/usr/lib/postgresql/17/bin/postgres", 5432],
  ]);
  for (const bin of ports.keys()) files.set(bin, "");
  let next = 100;
  let now = 0;
  const deps = {
    uid,
    exists: (p: string) => files.has(p),
    mkdir: (p: string) => void files.set(p, ""),
    rm: (p: string) => void files.delete(p),
    rename: (a: string, b: string) => {
      files.delete(a);
      files.set(b, "");
    },
    readFile: (p: string) => {
      const text = files.get(p);
      if (text === undefined) throw new Error("ENOENT");
      return text;
    },
    writeFile: (p: string, t: string) => void files.set(p, t),
    spawn: (bin: string, args: string[]) => {
      const pid = next++;
      spawned.push([bin, ...args]);
      const offline = args.includes("--skip-networking");
      if (offline) files.set("/tmp/mariadb.sock", "");
      const port = offline ? 0 : (ports.get(bin) as number);
      if (!dies) alive.set(pid, { port, started: `s${pid}` });
      return { pid, exited: dies ? Promise.resolve(1) : new Promise(() => {}) };
    },
    run: async (bin: string, args: string[]) => {
      ran.push([bin, ...args]);
      return 0;
    },
    portOpen: async (port: number) => [...alive.values()].some((p) => p.port === port),
    kill: (pid: number, signal: string) => {
      signals.push(signal);
      if (!stubborn || signal === "SIGKILL") alive.delete(pid);
    },
    startTime: (pid: number) => alive.get(pid)?.started,
    treeKb: () => 2048,
    count: () => 7,
    password: () => "pw",
    query: async (
      _bin: string,
      _args: string[],
      _sql?: string,
      env?: { MYSQL_PWD?: string },
    ): Promise<{ code: number; stdout: string }> =>
      env?.MYSQL_PWD === "" ? { code: 1, stdout: "" } : { code: 0, stdout: "root\tlocalhost\t1\n" },
    tail: () => "last line",
    sleep: async (ms: number) => {
      now += ms;
    },
    now: () => now,
  };
  return { deps, files, alive, spawned, signals, ran };
}

const data = "/var/lib/jarvis/services";

describe("services", () => {
  it("lists only what is installed, with state, memory and the process count", async () => {
    const { deps } = fake();
    const services = createServices(data, deps);
    expect(services.list().map((s) => s.name)).toEqual(["mysql", "mariadb", "redis", "postgres"]);
    expect(await services.start("redis")).toEqual({
      name: "redis",
      running: true,
      port: 6379,
      pid: 100,
      memoryKb: 2048,
    });
    expect(services.processes()).toBe(7);
  });

  it("starts each server on 127.0.0.1 only, Redis without saving to disk", async () => {
    const { deps, spawned } = fake();
    await createServices(data, deps).start("redis");
    expect(spawned[0]?.join(" ")).toContain("--bind 127.0.0.1");
    expect(spawned[0]).toEqual(expect.arrayContaining(["--save", "", "ARM64-COW-BUG"]));
    for (const service of SERVICES) {
      expect(service.args("/d").join(" ")).toContain("127.0.0.1");
    }
  });

  it("creates the MySQL data folder once, and keeps one server on it", async () => {
    const { deps, ran, spawned, files } = fake();
    const services = createServices(data, deps);
    await Promise.all([services.start("mysql"), services.start("mysql")]);
    await services.stop("mysql");
    await services.start("mysql");
    expect(ran).toHaveLength(1);
    expect(ran[0]).toContain(`--datadir=${data}/data/mysql.new`);
    expect(files.has(`${data}/data/mysql`)).toBe(true);
    expect(spawned).toHaveLength(2);
  });

  it("gives MariaDB's root a password before its port opens, once", async () => {
    const { deps, spawned, alive } = fake();
    const seen: boolean[] = [];
    const query = deps.query;
    deps.query = async (bin, args, sql, env) => {
      if (sql?.includes("CREATE USER")) seen.push(await deps.portOpen(3307));
      return query(bin, args, sql, env);
    };
    const services = createServices(data, deps);
    await services.start("mariadb");
    expect(seen[0]).toBe(false);
    expect(spawned.map((s) => s.includes("--skip-networking"))).toEqual([true, false]);
    expect(alive.size).toBe(1);
    await services.stop("mariadb");
    await services.start("mariadb");
    expect(spawned).toHaveLength(3);
  });

  it("does not leave a database running that root can enter without a password", async () => {
    const { deps, alive } = fake();
    deps.query = async (_bin, args, _sql, env) => ({
      code: args.includes("--protocol=tcp") && env?.MYSQL_PWD === "" ? 0 : 1,
      stdout: "",
    });
    await expect(createServices(data, deps).start("mariadb")).rejects.toMatchObject({
      code: "start-failed",
    });
    expect(alive.size).toBe(0);
    // Root has a password of the person's own: no login shown, and it runs.
    deps.query = async () => ({ code: 1, stdout: "" });
    const own = await createServices(data, deps).start("mariadb");
    expect(own).toMatchObject({ running: true });
    expect(own).not.toHaveProperty("login");
  });

  it("finds a server a crashed run left, but not a reused pid", async () => {
    const { deps, alive, spawned } = fake();
    await createServices(data, deps).start("redis");
    const again = createServices(data, deps);
    expect(await again.start("redis")).toMatchObject({ running: true, pid: 100 });
    alive.set(100, { port: 1, started: "after-reboot" });
    expect(again.list().find((s) => s.name === "redis")).toMatchObject({ running: false });
    await again.start("redis");
    expect(spawned).toHaveLength(2);
  });

  it("stops gracefully, then by force after the limit", async () => {
    const polite = fake();
    const a = createServices(data, polite.deps);
    await a.start("redis");
    expect(await a.stop("redis")).toMatchObject({ running: false, forced: false });
    expect(polite.signals).toEqual(["SIGTERM"]);

    const stubborn = fake({ stubborn: true });
    const b = createServices(data, stubborn.deps);
    await b.start("redis");
    expect(await b.stop("redis", 1000)).toMatchObject({ running: false, forced: true });
    expect(stubborn.signals).toEqual(["SIGTERM", "SIGKILL"]);
  });

  it("stops everything running at shutdown", async () => {
    const { deps, alive } = fake();
    const services = createServices(data, deps);
    await services.start("redis");
    await services.start("mysql");
    await services.stopAll(1000);
    expect(alive.size).toBe(0);
  });

  it.each([
    ["nothing", {}, "unknown-service"],
    ["mailpit", {}, "not-installed"],
    ["redis", { dies: true }, "start-failed"],
    ["postgres", { uid: 0 }, "unsupported"],
  ])("refuses to start %s", async (name, options, code) => {
    await expect(createServices(data, fake(options).deps).start(name)).rejects.toMatchObject({
      code,
    });
  });

  it("refuses a port something else holds", async () => {
    const { deps, alive } = fake();
    alive.set(1, { port: 6379, started: "x" });
    await expect(createServices(data, deps).start("redis")).rejects.toMatchObject({
      code: "port-in-use",
    });
  });
});

describe("database logins", () => {
  it("shows root's password once it is set, also after the server stopped", async () => {
    const { deps } = fake();
    const services = createServices(data, deps);
    expect(services.list()[0]).not.toHaveProperty("login");
    const login = { user: "root", password: "pw" };
    expect(await services.start("mysql")).toMatchObject({ login });
    await services.stop("mysql");
    expect(services.list()[0]).toMatchObject({ running: false, login });
  });

  it("shows none when the password could not be set", async () => {
    const { deps } = fake();
    deps.query = async () => ({ code: 1, stdout: "" });
    const services = createServices(data, deps);
    expect(await services.start("mysql")).not.toHaveProperty("login");
  });
});
