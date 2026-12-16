import { afterEach, describe, expect, it } from "vitest";

import { type FakeHttpServer, startFakeHttpServer } from "./github-fake.js";

describe("startFakeHttpServer", () => {
  let server: FakeHttpServer | undefined;

  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  it("answers registered routes and records requests", async () => {
    server = await startFakeHttpServer();
    server.respond("GET", "/user", {
      status: 201,
      body: { login: "octocat" },
      headers: { "x-custom": "yes" },
    });

    const response = await fetch(`${server.url}/user`, {
      headers: { Authorization: "Bearer abc" },
    });
    expect(response.status).toBe(201);
    expect(response.headers.get("x-custom")).toBe("yes");
    expect(await response.json()).toEqual({ login: "octocat" });

    await fetch(`${server.url}/things?page=2`, { method: "POST", body: "hello" });

    expect(server.requests).toHaveLength(2);
    expect(server.requests[0]).toMatchObject({ method: "GET", path: "/user", body: "" });
    expect(server.requests[0]?.headers.authorization).toBe("Bearer abc");
    expect(server.requests[1]).toMatchObject({
      method: "POST",
      path: "/things?page=2",
      body: "hello",
    });
  });

  it("matches a path with its query first, then without", async () => {
    server = await startFakeHttpServer();
    server.respond("GET", "/items", { body: ["any"] });
    server.respond("GET", "/items?page=2", { body: ["second"] });

    expect(await (await fetch(`${server.url}/items?page=2`)).json()).toEqual(["second"]);
    expect(await (await fetch(`${server.url}/items?page=3`)).json()).toEqual(["any"]);
  });

  it("sends raw bodies as-is", async () => {
    server = await startFakeHttpServer();
    server.respond("GET", "/broken", { rawBody: "{not json" });

    expect(await (await fetch(`${server.url}/broken`)).text()).toBe("{not json");
  });

  it("answers unknown routes with a JSON 404", async () => {
    server = await startFakeHttpServer();

    const response = await fetch(`${server.url}/nowhere`);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ message: "Not Found" });
  });

  it("stops listening on close, even with a delayed answer pending", async () => {
    server = await startFakeHttpServer();
    server.respond("GET", "/slow", { delayMilliseconds: 10_000 });
    const pending = fetch(`${server.url}/slow`).catch((error: unknown) => error);
    await expect.poll(() => server?.requests.length).toBe(1);

    const { url } = server;
    await server.close();
    server = undefined;

    expect(await pending).toBeInstanceOf(Error);
    await expect(fetch(`${url}/user`)).rejects.toThrow();
  });

  it("computes an answer per request", async () => {
    server = await startFakeHttpServer();
    let calls = 0;
    server.respond("GET", "/counter", () => {
      calls += 1;
      return { body: { calls } };
    });

    expect(await (await fetch(`${server.url}/counter`)).json()).toEqual({ calls: 1 });
    expect(await (await fetch(`${server.url}/counter`)).json()).toEqual({ calls: 2 });
  });

  it("lets a handler answer 304 when if-none-match matches", async () => {
    server = await startFakeHttpServer();
    server.respond("GET", "/user", (request) =>
      Promise.resolve(
        request.headers["if-none-match"] === '"v1"'
          ? { status: 304 }
          : { body: { login: "octocat" }, headers: { etag: '"v1"' } },
      ),
    );

    const first = await fetch(`${server.url}/user`);
    expect(first.status).toBe(200);
    expect(first.headers.get("etag")).toBe('"v1"');
    await first.text();

    const second = await fetch(`${server.url}/user`, { headers: { "If-None-Match": '"v1"' } });
    expect(second.status).toBe(304);
    expect(await second.text()).toBe("");
  });

  it("sends headers and half the body, then stalls before the rest", async () => {
    server = await startFakeHttpServer();
    server.respond("GET", "/stall", { rawBody: "abcdef", stallAfterHeadersMilliseconds: 200 });

    const response = await fetch(`${server.url}/stall`);
    expect(response.status).toBe(200);
    const reader = response.body!.getReader();
    const first = await reader.read();
    expect(Buffer.from(first.value as Uint8Array).toString("utf8")).toBe("abc");
    const started = Date.now();
    const second = await reader.read();
    expect(Buffer.from(second.value as Uint8Array).toString("utf8")).toBe("def");
    expect(Date.now() - started).toBeGreaterThanOrEqual(150);
    expect((await reader.read()).done).toBe(true);
  });

  it("drops the connection instead of leaving an unhandled rejection when a handler throws", async () => {
    server = await startFakeHttpServer();
    server.respond("GET", "/boom", () => {
      throw new Error("handler failed");
    });

    await expect(fetch(`${server.url}/boom`)).rejects.toThrow();
    expect(server.requests).toHaveLength(1);
  });
});
