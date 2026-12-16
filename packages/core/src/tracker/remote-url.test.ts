import { describe, expect, it } from "vitest";

import { parseSshRemote } from "./remote-url.js";

describe("parseSshRemote", () => {
  it.each([
    [
      "git@github.com:acme/backend.git",
      { host: "github.com", user: "git", path: "acme/backend.git" },
    ],
    [
      "git@github-work:acme/backend.git",
      { host: "github-work", user: "git", path: "acme/backend.git" },
    ],
    ["github-work:acme/backend.git", { host: "github-work", path: "acme/backend.git" }],
    ["ssh://user@host:2222/path", { host: "host", user: "user", port: 2222, path: "/path" }],
    ["ssh://github.com/acme/backend.git", { host: "github.com", path: "/acme/backend.git" }],
  ])("parses %s", (url, expected) => {
    expect(parseSshRemote(url)).toEqual(expected);
  });

  it.each([
    "https://github.com/acme/backend.git",
    "https://token@github.com/acme/backend.git",
    "file:///srv/git/backend.git",
    "/srv/git/backend.git",
    "./backend.git",
    "git://github.com/acme/backend.git",
    "ssh://host:70000/path",
    "ssh://host",
    "git@-oProxyCommand=x:path",
    "-oProxyCommand=x:path",
    "git@host:",
    "git@host: acme/backend",
    "",
  ])("rejects %s", (url) => {
    expect(parseSshRemote(url)).toBeUndefined();
  });
});
