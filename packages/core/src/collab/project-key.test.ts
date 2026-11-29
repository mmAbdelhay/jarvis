import { describe, expect, it } from "vitest";
import { projectKeyFromRemote } from "./project-key.js";

describe("projectKeyFromRemote", () => {
  it.each([
    ["https://github.com/Owner/Repo.git", "github.com/Owner/Repo"],
    ["https://GitHub.com/owner/repo", "github.com/owner/repo"],
    ["https://user:secret@github.com/owner/repo.git", "github.com/owner/repo"],
    ["https://github.com/owner/repo/", "github.com/owner/repo"],
    ["http://github.com:8080/owner/repo.git", "github.com/owner/repo"],
    ["git@GitHub.com:owner/repo.git", "github.com/owner/repo"],
    ["git@github.com:owner/repo", "github.com/owner/repo"],
    ["ssh://git@github.com/owner/repo.git", "github.com/owner/repo"],
    ["ssh://git@github.com:22/owner/repo.git", "github.com/owner/repo"],
    ["  https://gitlab.com/group/sub/repo.git\n", "gitlab.com/group/sub/repo"],
  ])("%s -> %s", (url, key) => {
    expect(projectKeyFromRemote(url)).toBe(key);
  });

  it.each([
    "",
    "   ",
    "not a url",
    "/local/path/repo.git",
    "file:///tmp/repo.git",
    "https://github.com/",
    "https://github.com/owner",
    "git@github.com:",
  ])("rejects %j", (url) => {
    expect(projectKeyFromRemote(url)).toBeUndefined();
  });
});
