// While the app is on screen: This phone's core hears from it, and a laptop that came back and is
// waiting gets synced. One that cannot be reached is asked less and less: each try takes half a
// minute, and whatever the person taps waits behind it.

import type { PeopleController } from "./people-sync";

const FIRST_WAIT_MS = 20_000;
const LONGEST_WAIT_MS = 10 * 60_000;

export type PeopleWatch = ReturnType<typeof createPeopleWatch>;

export function createPeopleWatch(deps: {
  people: {
    get(): Pick<ReturnType<PeopleController["get"]>, "state">;
    glance(): Promise<boolean>;
    sync(laptopId: string): Promise<boolean>;
  };
  running(): boolean;
  /** Something else is using the people queue. */
  busy(): boolean;
  now(): number;
}) {
  const { people } = deps;
  let ticking = false;
  let failures = 0;
  let notBefore = 0;

  function reset(): void {
    failures = 0;
    notBefore = 0;
  }

  return {
    /** The app came back, or the person asked for something: the next tick may try again. */
    reset,
    async tick(): Promise<void> {
      if (ticking || deps.busy() || !deps.running()) return;
      ticking = true;
      try {
        if (!(await people.glance())) return;
        const state = people.get().state;
        if (state?.returning !== true || state.source === undefined) {
          reset();
          return;
        }
        if (deps.now() < notBefore) return;
        // A laptop that answered and is still waiting was not helped either.
        if ((await people.sync(state.source)) && people.get().state?.returning !== true) {
          reset();
          return;
        }
        notBefore = deps.now() + Math.min(LONGEST_WAIT_MS, FIRST_WAIT_MS * 2 ** failures);
        failures += 1;
      } finally {
        ticking = false;
      }
    },
  };
}
