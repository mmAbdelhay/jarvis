import { describe, expect, it } from "vitest";
import { claudeLine, lastCommand, quickCommands, runsAtOnce } from "./quick-commands";

describe("the terminal's quick commands", () => {
  it("offers at most five, recent ones first, then git status and git pull", () => {
    expect(quickCommands([])).toEqual(["git status", "git pull"]);
    expect(quickCommands(["a", "b", "c", "d", "e", "f"])).toEqual([
      "a",
      "b",
      "c",
      "git status",
      "git pull",
    ]);
  });

  it("keeps the project's test command when the history has one", () => {
    expect(quickCommands(["a", "b", "c", "d", "php artisan test"])).toEqual([
      "a",
      "b",
      "git status",
      "git pull",
      "php artisan test",
    ]);
  });

  it("drops what is not a short single line", () => {
    expect(quickCommands([1, "", "x\ny", "y".repeat(41)])).toEqual(["git status", "git pull"]);
    expect(quickCommands("nonsense")).toEqual(["git status", "git pull"]);
  });

  it("never shows Jarvis's own functions, moving about, sign-ins or secrets", () => {
    const hidden = [
      "__jarvis_precmd",
      "clear",
      "cd projects",
      "ls -la",
      "exit",
      "gh auth login",
      "claude auth login",
      "docker login",
      "GH_TOKEN=abc gh pr list",
      "export API_KEY=1",
      "mysql --password=x",
      "curl -H 'Authorization: Bearer x' u",
      "git clone https://u:p@host/r",
      "echo ghp_abcdefghij",
    ];
    for (const command of hidden) {
      expect(quickCommands([command])).toEqual(["git status", "git pull"]);
      expect(lastCommand([command])).toBeUndefined();
    }
  });

  it("runs only commands that read", () => {
    for (const command of ["git status", "git diff --stat", "git log", "ls -la", "pwd"]) {
      expect(runsAtOnce(command)).toBe(true);
    }
    for (const command of [
      "rm -rf .",
      "git push",
      "git branch -D main x",
      "git status; rm a",
      "ls && reboot",
    ]) {
      expect(runsAtOnce(command)).toBe(false);
    }
  });

  it("quotes a prompt for the shell", () => {
    expect(claudeLine("it's; $(x)")).toBe("claude 'it'\\''s; $(x)'");
    expect(lastCommand(["git push\nmore"])).toBe("git push");
    expect(lastCommand(["__jarvis_precmd", "make"])).toBe("make");
    expect(lastCommand([])).toBeUndefined();
  });
});
