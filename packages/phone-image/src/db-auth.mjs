// MySQL and MariaDB listen on 127.0.0.1, where every app on the phone can reach them, so root gets
// a password over TCP. root@localhost, the Unix socket only Linux can open, stays without one: `mysql`
// in a terminal asks for nothing. Only accounts are changed, never the data folder's contents.
// Both servers run with --skip-name-resolve, so a TCP connection is never taken for "localhost".

// An address or a pattern of one. With name resolution off the servers ignore accounts under a host
// name (MariaDB makes one for this machine), and refuse to alter them.
const ADDRESS = /^(?=.*[.:%])[0-9a-fA-F:.%_/]+$/;

/**
 * The statements an existing server still needs. `rows` are "user\thost\tempty" lines of the root
 * and anonymous accounts. A root password someone chose is left as it is.
 */
export function securingSql(rows, password) {
  const accounts = rows
    .split("\n")
    .map((line) => line.split("\t"))
    .filter(([, host]) => host !== undefined && ADDRESS.test(host));
  const sql = [];
  for (const [user, host, empty] of accounts) {
    if (user === "") sql.push(`DROP USER ''@'${host}';`);
    else if (empty === "1") sql.push(`ALTER USER 'root'@'${host}' IDENTIFIED BY '${password}';`);
  }
  if (!accounts.some(([user, host]) => user === "root" && host === "127.0.0.1")) {
    sql.push(
      `CREATE USER 'root'@'127.0.0.1' IDENTIFIED BY '${password}';`,
      "GRANT ALL PRIVILEGES ON *.* TO 'root'@'127.0.0.1' WITH GRANT OPTION;",
    );
  }
  return sql.join("\n");
}

const ACCOUNTS =
  "SELECT user, host, authentication_string = '' FROM mysql.user WHERE user IN ('root', '');";

/**
 * Gives root its password over TCP, through the socket. SQL goes on stdin and passwords in the
 * environment, never in arguments. query(bin, args, input, env) → { code, stdout }.
 */
export async function secure({ client, socket }, password, query) {
  const local = ["--no-defaults", `--socket=${socket}`, "--user=root", "-N", "-B"];
  const accounts = await query(client, local, ACCOUNTS);
  // root@localhost has a password of the user's own: nothing here to do as root.
  if (accounts.code !== 0) return false;
  const sql = securingSql(accounts.stdout, password);
  return !sql || (await query(client, local, sql)).code === 0;
}

/** Whether root gets in over TCP with `password`; "" asks whether it is open to every app. */
export async function rootTakes({ client, port }, password, query) {
  const tcp = ["--no-defaults", "--protocol=tcp", "--host=127.0.0.1", `--port=${port}`];
  const login = await query(client, [...tcp, "--user=root"], "SELECT 1;", { MYSQL_PWD: password });
  return login.code === 0;
}
