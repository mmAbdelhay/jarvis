import { describe, expect, it } from "vitest";
// @ts-expect-error the phone image's scripts are plain ESM
import { rootTakes, secure, securingSql } from "./db-auth.mjs";

const server = { client: "/bin/mysql", socket: "/tmp/s", port: 3306 };

describe("securingSql", () => {
  it("adds root over TCP to a server that only has the socket account", () => {
    expect(securingSql("root\tlocalhost\t1\n", "pw")).toBe(
      "CREATE USER 'root'@'127.0.0.1' IDENTIFIED BY 'pw';\n" +
        "GRANT ALL PRIVILEGES ON *.* TO 'root'@'127.0.0.1' WITH GRANT OPTION;",
    );
  });

  it("locks passwordless TCP accounts, drops anonymous ones, never touches localhost", () => {
    const sql = securingSql(
      "root\tlocalhost\t1\nroot\t1eaba838f000\t1\nroot\t127.0.0.1\t1\nroot\t::1\t1\n\t%\t1\n\tlocalhost\t1\n",
      "pw",
    );
    expect(sql.split("\n")).toEqual([
      "ALTER USER 'root'@'127.0.0.1' IDENTIFIED BY 'pw';",
      "ALTER USER 'root'@'::1' IDENTIFIED BY 'pw';",
      "DROP USER ''@'%';",
    ]);
  });

  it("keeps a password the user chose, and ignores a host that is not a name", () => {
    expect(securingSql("root\t127.0.0.1\t0\nroot\tx'; DROP\t1\n", "pw")).toBe("");
  });
});

describe("secure", () => {
  it("keeps the password out of the arguments", async () => {
    const calls: unknown[][] = [];
    const query = async (...call: unknown[]) => {
      calls.push(call);
      return { code: 0, stdout: "root\tlocalhost\t1\n" };
    };
    const ok = await secure(server, "s3cret", query);
    expect(ok).toBe(true);
    expect(JSON.stringify(calls.map((call) => call[1]))).not.toContain("s3cret");
    expect(await rootTakes(server, "s3cret", query)).toBe(true);
    expect(JSON.stringify(calls.at(-1)?.[1])).not.toContain("s3cret");
    expect(calls.at(-1)?.[3]).toEqual({ MYSQL_PWD: "s3cret" });
  });

  it("changes nothing when the socket account has its own password", async () => {
    let calls = 0;
    const ok = await secure(server, "pw", async () => {
      calls++;
      return { code: 1, stdout: "" };
    });
    expect([ok, calls]).toEqual([false, 1]);
  });
});
