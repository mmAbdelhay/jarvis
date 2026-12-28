// The phone's databases and mail catcher. They are children of `jarvis-phone run`, never of the
// one-shot command that asks for them: the app ends everything a one-shot command started.
import { join } from "node:path";
import { rootTakes, secure } from "./db-auth.mjs";

const HOST = "127.0.0.1";

/** `bin` present means installed. `init` creates the data folder once, into a temporary name. */
export const SERVICES = [
  {
    name: "mysql",
    bin: "/opt/mysql/bin/mysqld",
    port: 3306,
    auth: { client: "/opt/mysql/bin/mysql", socket: "/tmp/mysql.sock" },
    readyMs: 180_000,
    init: (dir) => ["--no-defaults", "--initialize-insecure", "--user=root", `--datadir=${dir}`],
    args: (dir) => [
      "--no-defaults",
      "--user=root",
      `--datadir=${dir}`,
      `--bind-address=${HOST}`,
      "--port=3306",
      "--mysqlx=OFF",
      "--skip-name-resolve",
      "--socket=/tmp/mysql.sock",
      `--pid-file=${dir}/mysqld.pid`,
      // proot does not carry Linux's async I/O.
      "--innodb-use-native-aio=0",
      // Phone memory: the defaults take over 500 MB for a development database.
      "--innodb-buffer-pool-size=128M",
      "--performance-schema=OFF",
    ],
    locks: (dir) => ["/tmp/mysql.sock", "/tmp/mysql.sock.lock", `${dir}/mysqld.pid`],
  },
  {
    name: "mariadb",
    bin: "/usr/sbin/mariadbd",
    // Not 3306: the php and go packs can both be installed.
    port: 3307,
    // Its installer makes root@127.0.0.1 without a password, so it gets one before the port opens.
    auth: { client: "/usr/bin/mariadb", socket: "/tmp/mariadb.sock", offline: "--skip-networking" },
    readyMs: 180_000,
    initBin: "/usr/bin/mariadb-install-db",
    init: (dir) => [
      "--no-defaults",
      "--user=root",
      `--datadir=${dir}`,
      "--auth-root-authentication-method=normal",
      "--skip-test-db",
    ],
    args: (dir) => [
      "--no-defaults",
      "--user=root",
      `--datadir=${dir}`,
      `--bind-address=${HOST}`,
      "--port=3307",
      "--socket=/tmp/mariadb.sock",
      "--skip-name-resolve",
      `--pid-file=${dir}/mariadbd.pid`,
      "--innodb-use-native-aio=0",
      "--innodb-buffer-pool-size=128M",
    ],
    locks: (dir) => ["/tmp/mariadb.sock", `${dir}/mariadbd.pid`],
  },
  {
    name: "redis",
    bin: "/usr/bin/redis-server",
    port: 6379,
    // Saving to disk is refused on the phone's kernel, and it warns about a bug it does not hit.
    args: (dir) => [
      "--bind",
      HOST,
      "--port",
      "6379",
      "--dir",
      dir,
      "--save",
      "",
      "--appendonly",
      "no",
      "--daemonize",
      "no",
      "--ignore-warnings",
      "ARM64-COW-BUG",
    ],
  },
  {
    name: "meilisearch",
    bin: "/usr/local/bin/meilisearch",
    port: 7700,
    args: (dir) => [
      "--http-addr",
      `${HOST}:7700`,
      "--db-path",
      join(dir, "data.ms"),
      "--no-analytics",
    ],
  },
  {
    name: "mailpit",
    bin: "/usr/local/bin/mailpit",
    port: 8025,
    args: (dir) => [
      "--listen",
      `${HOST}:8025`,
      "--smtp",
      `${HOST}:1025`,
      "--database",
      join(dir, "mail.db"),
      "--disable-version-check",
    ],
  },
  {
    name: "postgres",
    bin: "/usr/lib/postgresql/17/bin/postgres",
    port: 5432,
    initBin: "/usr/lib/postgresql/17/bin/initdb",
    init: (dir) => ["-D", dir, "-U", "postgres", "--auth=trust"],
    args: (dir) => ["-D", dir, "-h", HOST, "-p", "5432", "-k", "/tmp"],
    // Postgres refuses to run as root, and the guest has nothing else that can own /root's files.
    refuseRoot: true,
    locks: (dir) => [`${dir}/postmaster.pid`],
  },
];

export const STOP_MS = 30_000;

export class ServiceError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/**
 * stateDir must survive an image update. deps: count(), exists, mkdir, rm, rename, readFile, writeFile, spawn(bin, args, logPath) →
 * { pid, exited: Promise }, run(bin, args, logPath) → Promise<code>, portOpen(port),
 * kill(pid, signal), startTime(pid), treeKb(pid), tail(path), sleep(ms), now(), uid.
 */
export function createServices(stateDir, deps, definitions = SERVICES) {
  const queues = new Map();
  const dataDir = (name) => join(stateDir, "data", name);
  const record = (name) => join(stateDir, "run", `${name}.json`);
  const logPath = (name) => join(stateDir, "log", `${name}.log`);
  /** Present once root has a password over TCP, so that a stopped server still shows its login. */
  const secured = (name) => join(stateDir, "run", `${name}.secured`);

  function find(name) {
    const service = definitions.find((s) => s.name === name);
    if (!service) throw new ServiceError("unknown-service", `No service called ${name}`);
    if (!deps.exists(service.bin)) {
      throw new ServiceError("not-installed", `${name} is not installed; add its pack`);
    }
    return service;
  }

  /** The recorded process, only if it is still the same one. Survives a crash of `run`. */
  function running(name) {
    try {
      const { pid, started } = JSON.parse(deps.readFile(record(name)));
      return deps.startTime(pid) === started ? pid : undefined;
    } catch {
      return undefined;
    }
  }

  function state(service) {
    const pid = running(service.name);
    return {
      name: service.name,
      running: pid !== undefined,
      port: service.port,
      ...(service.auth && deps.exists(secured(service.name))
        ? { login: { user: "root", password: deps.password() } }
        : {}),
      ...(pid === undefined ? {} : { pid, memoryKb: deps.treeKb(pid) }),
    };
  }

  /** Starts the server and waits until it is `ready`. */
  async function launch(service, args, ready) {
    const { name } = service;
    const log = logPath(name);
    const child = deps.spawn(service.bin, args, log);
    let exited = false;
    child.exited.then(() => {
      exited = true;
    });
    const started = deps.startTime(child.pid);
    deps.writeFile(record(name), JSON.stringify({ pid: child.pid, started }));
    const deadline = deps.now() + (service.readyMs ?? 60_000);
    while (!(await ready())) {
      if (exited) throw new ServiceError("start-failed", `${name}: ${deps.tail(log)}`);
      if (deps.now() >= deadline) {
        await stop(name);
        throw new ServiceError("start-timeout", `${name} did not answer: ${deps.tail(log)}`);
      }
      await deps.sleep(200);
    }
  }

  async function start(name) {
    const service = find(name);
    if (running(name) !== undefined) return state(service);
    if (service.refuseRoot && deps.uid === 0) {
      throw new ServiceError("unsupported", `${name} does not run as root`);
    }
    // Something else on the port would pass the ready check in this server's place.
    if (await deps.portOpen(service.port)) {
      throw new ServiceError("port-in-use", `Port ${service.port} is already taken`);
    }
    for (const dir of ["run", "log", "data"]) deps.mkdir(join(stateDir, dir));
    const dir = dataDir(name);
    const log = logPath(name);
    // Safe only because no process of ours is alive: these are what a killed server leaves.
    for (const lock of service.locks?.(dir) ?? []) deps.rm(lock);
    if (service.init && !deps.exists(dir)) {
      // Built under another name, so a first start cut short is redone rather than half used.
      const fresh = `${dir}.new`;
      deps.rm(fresh);
      deps.mkdir(fresh);
      const code = await deps.run(service.initBin ?? service.bin, service.init(fresh), log);
      if (code !== 0) throw new ServiceError("init-failed", `${name}: ${deps.tail(log)}`);
      deps.rename(fresh, dir);
    }
    deps.mkdir(dir);
    const { auth } = service;
    if (auth?.offline && !deps.exists(secured(name))) {
      await launch(service, [...service.args(dir), auth.offline], () => deps.exists(auth.socket));
      await secure(auth, deps.password(), deps.query);
      await stop(name);
      for (const lock of service.locks?.(dir) ?? []) deps.rm(lock);
    }
    await launch(service, service.args(dir), () => deps.portOpen(service.port));
    if (auth) {
      const password = deps.password();
      const login = { ...auth, port: service.port };
      await secure(auth, password, deps.query);
      if (await rootTakes(login, password, deps.query)) deps.writeFile(secured(name), "");
      else {
        // A password of the person's own is fine; none at all is not.
        deps.rm(secured(name));
        if (await rootTakes(login, "", deps.query)) {
          await stop(name);
          throw new ServiceError("start-failed", `${name}: root could not be given a password`);
        }
      }
    }
    return state(service);
  }

  /** SIGTERM, which every server here treats as a clean shutdown; SIGKILL after the limit. */
  async function stop(name, limitMs = STOP_MS) {
    const service = find(name);
    const pid = running(name);
    let forced = false;
    if (pid !== undefined) {
      deps.kill(pid, "SIGTERM");
      const deadline = deps.now() + limitMs;
      while (running(name) !== undefined) {
        if (deps.now() >= deadline) {
          forced = true;
          deps.kill(pid, "SIGKILL");
          break;
        }
        await deps.sleep(100);
      }
    }
    deps.rm(record(name));
    return { ...state(service), forced };
  }

  /** One at a time per service: two starts must never open one data folder. */
  function queued(name, work) {
    const next = (queues.get(name) ?? Promise.resolve()).then(work, work);
    queues.set(
      name,
      next.catch(() => {}),
    );
    return next;
  }

  const installed = () => definitions.filter((s) => deps.exists(s.bin));

  return {
    list: () => installed().map(state),
    processes: () => deps.count(),
    start: (name) => queued(name, () => start(name)),
    stop: (name, limitMs) => queued(name, () => stop(name, limitMs)),
    stopAll: (limitMs) =>
      Promise.allSettled(
        installed()
          .filter((s) => running(s.name) !== undefined || queues.has(s.name))
          .map((s) => queued(s.name, () => stop(s.name, limitMs))),
      ),
  };
}
