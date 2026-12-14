import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { FeatureStatus } from "@jarvis/core/tracker";

import { createTestDatabase, type TestDatabase } from "../__fixtures__/test-database.js";

import { readStatusSnapshot, type StatusSnapshot, writeStatusSnapshot } from "./status-snapshot.js";

const status = {
  featureId: "F-0001",
  environments: [{ environment: "dev", status: "in" }],
} as unknown as FeatureStatus;

const first: StatusSnapshot = {
  computedAt: "2026-11-16T09:00:00.000Z",
  statuses: [status],
  lastActivityAt: { "F-0001": "2026-11-15T08:00:00.000Z", "F-0002": null },
};

describe("status snapshot store", () => {
  let store: TestDatabase;

  beforeEach(async () => {
    store = await createTestDatabase();
  });

  afterEach(async () => {
    await store.close();
  });

  it("reads as missing until one is written, then gives back what was written", () => {
    expect(readStatusSnapshot(store.database)).toBeUndefined();

    writeStatusSnapshot(store.database, first);

    expect(readStatusSnapshot(store.database)).toEqual(first);
  });

  it("keeps only the latest", () => {
    writeStatusSnapshot(store.database, first);
    const second = { computedAt: "2026-11-16T10:00:00.000Z", statuses: [], lastActivityAt: {} };

    writeStatusSnapshot(store.database, second);

    expect(readStatusSnapshot(store.database)).toEqual(second);
    expect(store.database.prepare("SELECT count(*) AS count FROM status_snapshot").get()).toEqual({
      count: 1,
    });
  });

  it.each([
    ["another format", `UPDATE status_snapshot SET format = 99`],
    ["statuses of another shape", `UPDATE status_snapshot SET statuses = '[{"id": 1}]'`],
    ["a bad time", `UPDATE status_snapshot SET computed_at = 'yesterday'`],
  ])("reads %s as missing", (_label, change) => {
    writeStatusSnapshot(store.database, first);
    store.database.exec(change);

    expect(readStatusSnapshot(store.database)).toBeUndefined();
  });

  it("refuses a second row and text that is not JSON", () => {
    writeStatusSnapshot(store.database, first);

    expect(() => {
      store.database.exec(
        `INSERT INTO status_snapshot (id, format, computed_at, statuses, last_activity)
          VALUES (2, 1, '2026-11-16T09:00:00.000Z', '[]', '{}')`,
      );
    }).toThrow(/CHECK/u);
    expect(() => {
      store.database.exec(`UPDATE status_snapshot SET statuses = 'nope'`);
    }).toThrow(/CHECK/u);
  });
});
