import { describe, expect, it } from "vitest";
import { setupName } from "./setup-names";

describe("setupName", () => {
  it("says what a file is, not where it sits", () => {
    expect(setupName(".config/claude-accounts/work/skills/a/SKILL.md")).toEqual({
      key: "setup.file",
      params: { name: "work: skills/a/SKILL.md" },
    });
    expect(setupName(".claude/CLAUDE.md").params?.name).toBe("claude: CLAUDE.md");
    expect(setupName(".config/jarvis/terminal-setup/shell.sh").key).toBe("setup.shell");
    expect(setupName(".config/jarvis/terminal-setup/gitconfig").key).toBe("setup.git");
    expect(setupName(".config/jarvis/terminal-setup/agents/work.json")).toEqual({
      key: "setup.account",
      params: { name: "work" },
    });
    expect(setupName(".config/jarvis/terminal-setup/plugins/work.sh").key).toBe("setup.plugins");
  });
});
