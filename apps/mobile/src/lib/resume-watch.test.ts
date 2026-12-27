import { describe, expect, it, vi } from "vitest";
import { AGAIN_MS, createResumeWatch } from "./resume-watch";
import type { QueuedJob } from "./transfer-queue";

const job: QueuedJob = {
  kind: "project",
  project: "acme-shop",
  from: "laptop",
  laptopId: "laptop-1",
  deviceName: "Laptop",
};

function setup(paused = true) {
  const world = { paused, queued: [job], at: 0 };
  const reach = vi.fn(async (_id: string) => {});
  const resume = vi.fn(async () => {
    world.paused = false;
  });
  const watch = createResumeWatch({ state: () => world, reach, resume, now: () => world.at });
  return { world, reach, resume, watch };
}

describe("a copy that lost its connection", () => {
  it("goes on once the laptop answers", async () => {
    const { reach, resume, watch } = setup();
    await watch.tick();
    expect(reach).toHaveBeenCalledWith("laptop-1");
    expect(resume).toHaveBeenCalledTimes(1);
  });

  it("asks nothing when no copy is paused", async () => {
    const { reach, watch } = setup(false);
    await watch.tick();
    expect(reach).not.toHaveBeenCalled();
  });

  it("stays paused while the laptop is off, and looks again later", async () => {
    const { world, reach, resume, watch } = setup();
    reach.mockRejectedValueOnce(new Error("off"));
    await watch.tick();
    await watch.tick();
    expect(reach).toHaveBeenCalledTimes(1);
    expect(resume).not.toHaveBeenCalled();
    world.at = AGAIN_MS;
    await watch.tick();
    expect(resume).toHaveBeenCalledTimes(1);
  });

  it("leaves a copy alone that was cancelled while it looked", async () => {
    const { world, reach, resume, watch } = setup();
    reach.mockImplementationOnce(async () => {
      world.paused = false;
    });
    await watch.tick();
    expect(resume).not.toHaveBeenCalled();
  });

  it("looks once at a time", async () => {
    const { reach, watch } = setup();
    let answer = () => {};
    reach.mockImplementationOnce(() => new Promise<void>((resolve) => (answer = resolve)));
    const first = watch.tick();
    await watch.tick();
    answer();
    await first;
    expect(reach).toHaveBeenCalledTimes(1);
  });
});
