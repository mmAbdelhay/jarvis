import { describe, expect, it } from "vitest";
import { accountState, readPhoneAccounts } from "./phone-accounts";

describe("phone accounts", () => {
  it("reads each account and says what it needs", () => {
    const base = { cli: "claude", installed: true, signInCommand: "claude auth login" };
    const reply = readPhoneAccounts({
      ok: true,
      accounts: [
        { ...base, id: "work", signedIn: true },
        { ...base, id: "home", signedIn: false },
        { ...base, id: "copilot", cli: "copilot", signedIn: null },
        { ...base, id: "codex", cli: "codex", installed: false },
        { id: "bad" },
      ],
    });
    expect(reply.ok && reply.accounts.map((a) => [a.id, accountState(a)])).toEqual([
      ["work", "accounts.in"],
      ["home", "accounts.out"],
      ["copilot", "accounts.unknown"],
      ["codex", "accounts.missing"],
    ]);
  });

  it("is a failure when the core says no", () => {
    expect(readPhoneAccounts({ ok: false, reason: "failed" }).ok).toBe(false);
  });
});
