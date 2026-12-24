// What the window may send to Fill with AI (tracker:aiFillDraft / aiFillRevise / aiFillCancel).
// Strict: an unknown key is refused. Bounds keep a hostile or buggy renderer from handing the
// model an unbounded prompt.
import { z } from "zod";
import { environmentNameSchema } from "../schemas.js";
import type { Grouping, TrackerDraft } from "./draft.js";

const MAX_PROJECTS = 50;
const MAX_TEXT = 2000;

const text = (max: number) => z.string().max(max);
// An existing tracker's environment names come from the store, which allows more than a new
// name may use (a leading "_", for one), so the window can always send them back.
const environmentName = environmentNameSchema;

const reasonCodeSchema = z.strictObject({
  code: z.string().min(1).max(40),
  params: z.record(z.string().max(30), z.string().max(255)).exactOptional(),
});

export const groupingSchema = z.union([
  z.strictObject({ mode: z.enum(["together", "each"]) }),
  z.strictObject({
    mode: z.literal("mix"),
    groups: z.record(z.string().min(1).max(200), z.enum(["A", "B", "C"])),
  }),
]) satisfies z.ZodType<Grouping>;

export const aiFillDraftInputSchema = z.strictObject({
  flowId: z.string().min(1).max(100),
  projects: z.array(z.string().min(1).max(200)).max(MAX_PROJECTS),
  grouping: groupingSchema,
  note: text(MAX_TEXT),
});

const draftCellSchema = z.strictObject({
  branch: text(255).nullable(),
  confidence: z.enum(["sure", "guess", "none"]),
  reason: text(500),
  reasonCode: reasonCodeSchema.exactOptional(),
  locked: z.boolean().exactOptional(),
});

const draftRepoSchema = z.strictObject({
  projectName: text(200),
  owner: text(200),
  name: text(200),
  profileId: text(200).nullable(),
  existing: z.boolean(),
  cells: z.record(environmentName, draftCellSchema),
  truncated: z.boolean(),
});

const draftSuggestionSchema = z.strictObject({
  kind: z.enum(["branch", "environment-name", "profile"]),
  target: text(500),
  from: text(500),
  to: text(500),
  reason: text(500),
  reasonCode: reasonCodeSchema.exactOptional(),
  accepted: z.boolean(),
});

/** A TrackerDraft as the window holds it, sent back for a revision. */
export const trackerDraftSchema = z.strictObject({
  group: text(200),
  name: text(200),
  linkProject: text(200),
  workspaceId: text(200).nullable(),
  environments: z.array(environmentName).max(50),
  existingEnvironments: z.array(z.string().min(1).max(50)).max(50),
  repos: z.array(draftRepoSchema).max(200),
  suggestions: z.array(draftSuggestionSchema).max(500),
  drafted: z.enum(["ai", "heuristic"]),
}) satisfies z.ZodType<TrackerDraft>;

export const aiFillReviseInputSchema = z.strictObject({
  flowId: z.string().min(1).max(100),
  drafts: z.array(trackerDraftSchema).max(MAX_PROJECTS),
  request: text(MAX_TEXT),
});

export const aiFillFlowIdSchema = z.string().min(1).max(100);
