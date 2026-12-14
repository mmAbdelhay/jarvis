// The rest of this file (the account check itself) comes with the accounts task.
import type { RepositoryAccessCheck } from "@jarvis/core/tracker";

export type AccessCheckResult = Omit<RepositoryAccessCheck, "repositoryId" | "checkedAt"> & {
  userId?: number;
};
