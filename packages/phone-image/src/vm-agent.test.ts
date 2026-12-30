import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import {
  answer,
  baseEnv,
  join,
  lines,
  listening,
  packStatus,
  portWatch,
  restarts,
  supervisor,
  tail,
} from "../vm/agent.mjs";

describe("what the app reads from Linux", () => {
  it("keeps the end of a long output", () => {
    const output = tail(4);
    output.add(Buffer.from("ab"));
    expect([output.text, output.truncated]).toEqual(["ab", false]);
    output.add(Buffer.from("cdef"));
    expect([output.text, output.truncated]).toEqual(["cdef", true]);
  });

  it("reads whole lines only, however they arrive", () => {
    const seen: string[] = [];
    const take = lines((line: string) => seen.push(line));
    take('{"a"');
    take(":1}\n\n{");
    expect(seen).toEqual(['{"a":1}']);
    take("}\n");
    expect(seen).toEqual(['{"a":1}', "{}"]);
  });

  it("finds the ports something listens on, and no open connection", () => {
    const head = "  sl  local_address rem_address   st\n";
    const four = `${head}   0: 0100007F:1E2F 00000000:0000 0A 0\n   1: 0100007F:0BB8 0100007F:9C40 01 0\n`;
    const six = `${head}   0: 00000000000000000000000000000000:0050 0:0000 0A 0\n`;
    expect(listening(four, six, "")).toEqual([80, 7727]);
  });

  it("tells of the ports when they change, and again to an app that has just come back", () => {
    let open = [7727];
    const told: number[][] = [];
    const ports = portWatch(
      () => open,
      (event: { ports: number[] }) => told.push(event.ports),
    );
    ports.look();
    ports.look();
    open = [3000, 7727];
    ports.look();
    ports.forget();
    ports.look();
    ports.look();
    expect(told).toEqual([[7727], [3000, 7727], [3000, 7727]]);
  });

  it("calls a pack installed only when it was merged and is made for this image", () => {
    const pack = '{"version": "2", "baseId": "b1"}';
    expect(packStatus(pack, "2", '{"baseId":"b1"}')).toBe("installed");
    expect(packStatus(pack, "1", '{"baseId":"b1"}')).toBe("broken");
    expect(packStatus(pack, "2", '{"baseId":"b2"}')).toBe("broken");
    expect(packStatus(pack, "2", undefined)).toBe("broken");
    expect(packStatus("{}", undefined, "{}")).toBe("broken");
  });
});

describe("the one long-lived program", () => {
  function world(codes: number[], ranMs = 0) {
    let time = 0;
    const events: unknown[] = [];
    const waits: number[] = [];
    const running: { end: () => Promise<void> }[] = [];
    const program = supervisor({
      tell: (event: unknown) => events.push(event),
      log: () => {},
      now: () => time,
      sleep: (ms: number) => {
        // The "it has been up for two seconds" look never comes in these runs.
        if (ms === 2_000) return new Promise(() => {});
        waits.push(ms);
        return Promise.resolve();
      },
      launch: () => {
        const code = codes.shift();
        let end = () => {};
        const exited =
          code === undefined
            ? new Promise<number>((resolve) => {
                end = () => resolve(143);
              })
            : Promise.resolve(code);
        time += ranMs;
        const child = {
          exited,
          onOutput: (each: (chunk: Buffer) => void) => each(Buffer.from("line one\nit broke\n")),
          end: vi.fn(async () => end()),
        };
        running.push(child);
        return child;
      },
    });
    return { program, events, waits, running };
  }

  it("is started again after a crash, later each time, and given up after four", async () => {
    const w = world([1, 1, 1, 1]);
    w.program.start(["jarvisd"], {});
    await vi.waitFor(() => expect(w.program.busy).toBe(false));
    expect(w.waits).toEqual([1_000, 4_000, 15_000]);
    expect(w.events.at(-1)).toEqual({
      ev: "program",
      run: "idle",
      failure: { code: "crashed", reason: "it broke" },
    });
  });

  it("starts counting again after a run that lasted", () => {
    const next = restarts([1, 2], 60_000);
    expect([next(0), next(0), next(60_000), next(0), next(0)]).toEqual([1, 2, 1, 2, undefined]);
  });

  it("stops when asked and says nothing went wrong", async () => {
    const w = world([]);
    w.program.start(["jarvisd"], {});
    expect(() => w.program.start(["jarvisd"], {})).toThrow("already running");
    await w.program.stop();
    expect(w.running[0]?.end).toHaveBeenCalled();
    expect(w.program.busy).toBe(false);
    expect(w.events.at(-1)).toEqual({ ev: "program", run: "idle" });
    await w.program.stop();
  });
});

describe("what every program starts with", () => {
  it("tells OpenSSL what the processor can do, so that it does not try", () => {
    expect(baseEnv(undefined)).toMatchObject({ HOME: "/root", OPENSSL_armcap: "0x3d" });
    expect(baseEnv(undefined)).not.toHaveProperty("TZ");
    expect(baseEnv("Africa/Cairo").TZ).toBe("Africa/Cairo");
  });
});

describe("what the app may ask", () => {
  const deps = (over = {}) => ({
    program: { busy: true, start: vi.fn(), stop: vi.fn(async () => {}) },
    setClock: vi.fn(),
    open: vi.fn(),
    ...over,
  });

  it("answers with the request's own number", async () => {
    const d = deps();
    const hello = JSON.stringify({ id: 3, op: "hello", now: 5, zone: "Asia/Riyadh" });
    expect(await answer(hello, d)).toEqual({ id: 3, ok: true, busy: true });
    expect(d.setClock).toHaveBeenCalledWith(5, "Asia/Riyadh");
  });

  it("answers every failure, also what it cannot read", async () => {
    const run = async () => {
      throw new Error("x".repeat(900));
    };
    const failed = await answer('{"id":4,"op":"run"}', deps({ run }));
    expect(failed).toMatchObject({ id: 4, ok: false });
    expect(failed.message).toHaveLength(300);
    expect(await answer('{"id":5,"op":"format"}', deps())).toMatchObject({
      id: 5,
      ok: false,
      message: "unknown request",
    });
    expect(await answer("{", deps())).toMatchObject({ id: null, ok: false });
  });

  it("answers before it saves, since nothing can be said during that", async () => {
    vi.useFakeTimers();
    try {
      const sleep = vi.fn();
      const said = await answer('{"id":6,"op":"sleep"}', deps({ sleep }));
      expect(said).toEqual({ id: 6, ok: true });
      expect(sleep).not.toHaveBeenCalled();
      vi.runAllTimers();
      expect(sleep).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("joining a server here to the app", () => {
  function socket() {
    return Object.assign(new EventEmitter(), {
      write: vi.fn(),
      destroy: vi.fn(),
      pipe: vi.fn((next: unknown) => next),
    });
  }

  it("says its key first and tries the other address when the first refuses", () => {
    const dialled: string[] = [];
    const sockets: ReturnType<typeof socket>[] = [];
    join(8080, 50_000, "key", (port: number, host: string) => {
      dialled.push(`${host}:${port}`);
      const next = socket();
      sockets.push(next);
      return next;
    });
    const app = sockets[0]!;
    app.emit("connect");
    expect(app.write).toHaveBeenCalledWith("key\n");
    sockets[1]?.emit("error");
    expect(dialled).toEqual(["10.0.2.2:50000", "127.0.0.1:8080", "::1:8080"]);
    sockets[2]?.emit("connect");
    expect(app.pipe).toHaveBeenCalledWith(sockets[2]);
    app.emit("close");
    expect(sockets[2]?.destroy).toHaveBeenCalled();
  });

  it("closes the app's side when nothing answers here", () => {
    const sockets: ReturnType<typeof socket>[] = [];
    join(8080, 50_000, "key", () => {
      const next = socket();
      sockets.push(next);
      return next;
    });
    sockets[0]?.emit("connect");
    sockets[1]?.emit("error");
    sockets[2]?.emit("error");
    expect(sockets[0]?.destroy).toHaveBeenCalled();
  });
});
