import { describe, expect, it } from "vitest";
import { FakeKeychain } from "./fake-machines";
import { WIPE_KEY, createSecretsWipe } from "./secrets-wipe";

function world() {
  const store = new FakeKeychain();
  const wiped: string[] = [];
  const answers = { can: true };
  const wipe = createSecretsWipe({
    store,
    async wipe(id) {
      if (!answers.can) return false;
      wiped.push(id);
      return true;
    },
    log() {},
  });
  return { store, wiped, answers, wipe };
}

describe("a removed laptop's things", () => {
  it("are removed once it is possible, and only once", async () => {
    const w = world();
    w.answers.can = false;
    await w.wipe.mark("laptop-a");
    await w.wipe.flush();
    expect(w.store.values.has(WIPE_KEY)).toBe(true);
    w.answers.can = true;
    await w.wipe.flush();
    await w.wipe.flush();
    expect(w.wiped).toEqual(["laptop-a"]);
  });

  it("paired again before they could be removed: what it sends now stays", async () => {
    const w = world();
    w.answers.can = false;
    await w.wipe.mark("laptop-a");
    await w.wipe.mark("laptop-b");
    await w.wipe.flush();
    await w.wipe.settle("laptop-a");
    w.answers.can = true;
    await w.wipe.flush();
    expect(w.wiped).toEqual(["laptop-b"]);
  });

  it("paired again when they can be removed: the old ones go first", async () => {
    const w = world();
    await w.wipe.mark("laptop-a");
    await w.wipe.settle("laptop-a");
    expect(w.wiped).toEqual(["laptop-a"]);
    expect(w.store.values.has(WIPE_KEY)).toBe(false);
  });

  it("a laptop with nothing noted is left alone", async () => {
    const w = world();
    await w.wipe.settle("laptop-a");
    expect(w.wiped).toEqual([]);
  });
});
