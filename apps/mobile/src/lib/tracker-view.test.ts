import { describe, expect, it } from "vitest";
import { STRINGS } from "./i18n";
import { actTracker, askTracker, failureText, readAnswer, sendNow } from "./tracker-client";
import { checksOf, envKey, failingChecks, kindKey, nextEnvironment } from "./tracker-view";

const status = (cells: [string, string, string[]?][]) =>
  ({
    environments: cells.map(([environment, state, flags]) => ({
      environment,
      status: state,
      flags: flags ?? [],
    })),
  }) as never;

describe("tracker view", () => {
  it("sends to the first targeted environment a feature is not in", () => {
    expect(
      nextEnvironment(
        status([
          ["dev", "in"],
          ["uat", "partial"],
          ["master", "missing"],
        ]),
      ),
    ).toBe("uat");
    expect(
      nextEnvironment(
        status([
          ["dev", "not-targeted"],
          ["uat", "held"],
          ["master", "missing"],
        ]),
      ),
    ).toBe("master");
    expect(nextEnvironment(status([["dev", "in"]]))).toBeUndefined();
  });

  it("reads checks from the flags and the pull request", () => {
    expect(failingChecks(status([["dev", "pr-open", ["checks-failing"]]]))).toBe(true);
    expect(failingChecks(null)).toBe(false);
    expect(checksOf({ checksState: "failing" as never })).toBe("failing");
    expect(checksOf({ checksState: "success" as never })).toBe("passing");
    expect(checksOf({ checksState: "unknown" as never })).toBe("none");
  });

  it("has words for every status and kind", () => {
    for (const state of [
      "in",
      "partial",
      "pr-open",
      "blocked-by-stack",
      "missing",
      "held",
      "not-targeted",
      "unknown",
    ] as const) {
      expect(STRINGS[envKey(state)]).toBeDefined();
    }
    expect(kindKey("test-noop")).toBe("tracker.kind.other");
  });
});

describe("tracker calls", () => {
  it("reads a refusal as data and an old laptop as old", async () => {
    expect(readAnswer({ ok: false, error: { message: "no" } })).toMatchObject({
      ok: false,
      message: "no",
    });
    expect(readAnswer(undefined)).toMatchObject({ ok: false });
    const client = {
      call: async () => ({
        ok: false as const,
        error: { kind: "remote", code: "forbidden" } as never,
      }),
    };
    expect(await askTracker(client, "listFeatures")).toMatchObject({ ok: false, kind: "old" });
  });

  it("an action made while not connected is refused at once and never sent", async () => {
    const sent: string[] = [];
    const client = {
      state: () => "reconnecting" as const,
      call: async (channel: string) => {
        sent.push(channel);
        return { ok: true as const, value: { ok: true, value: 1 } };
      },
    };
    const answer = await actTracker(client, "confirmPlan", ["plan-1"]);
    expect(sent).toEqual([]);
    expect(answer.ok ? "" : failureText("en", answer)).toBe("Not connected. Nothing was sent.");
  });

  it("an action cut off on its way never claims that nothing was sent", async () => {
    const options: unknown[] = [];
    const client = {
      state: () => "open" as const,
      call: async (_channel: string, _args: unknown[], how?: unknown) => {
        options.push(how);
        return { ok: false as const, error: { kind: "offline" as const } };
      },
    };
    expect(await sendNow(client, "todos:deleteList", ["list-1"])).toMatchObject({
      ok: false,
      key: "action.unsure",
    });
    expect(options).toEqual([{ whenNotOpen: "reject" }]);
  });
});
