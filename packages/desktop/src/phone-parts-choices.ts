// "Build your phone" on the laptop: what can be looked at, what was found, and what was chosen. Its
// window alone may use it; the phone gets the outcome through "Terminal setup" (phone-setup-source.ts).
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import {
  type GuideLine,
  isOwnPackage,
  type PartsAsked,
  type PartsChoices,
  type PartsFound,
  type PartsList,
  type PartsView,
  PHONE_PACKS,
  type PhoneGuide,
  type PhonePart,
  type PhoneTalked,
} from "@jarvis/wire";
import type { Origin } from "./dispatch.js";
import { draftGuide, guideText, mergeGuide } from "./phone-guide.js";
import { type AskModel, askAccounts } from "./phone-parts-ask.js";
import { findParts } from "./phone-parts.js";
import { talkToAccount } from "./phone-parts-talk.js";
import { readWork } from "./phone-parts-source.js";
import { looksSecret } from "./phone-setup-screen.js";
import { accountFolders, type SetupDeps } from "./phone-setup-source.js";

const MAX_LINE = 2_000;
const MAX_LINES = 500;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const texts = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((v): v is string => typeof v === "string").slice(0, 1_000)
    : [];

function asPart(value: unknown): PhonePart | undefined {
  if (!isObject(value) || typeof value["id"] !== "string" || !Array.isArray(value["uses"])) {
    return undefined;
  }
  const part = value as PhonePart;
  if (
    !part.uses.every((use) => isObject(use) && ["string", "undefined"].includes(typeof use.reason))
  )
    return undefined;
  if (part.kind === "ready") return PHONE_PACKS.includes(part.pack) ? part : undefined;
  if (part.kind === "own") return isOwnPackage(part.package) ? part : undefined;
  return part.kind === "replaced" || part.kind === "impossible" ? part : undefined;
}

function asGuide(value: unknown): PhoneGuide {
  const lines = isObject(value) && Array.isArray(value["lines"]) ? value["lines"] : [];
  return {
    lines: lines.slice(0, MAX_LINES).flatMap((line: unknown): GuideLine[] => {
      if (!isObject(line) || typeof line["id"] !== "string" || typeof line["text"] !== "string") {
        return [];
      }
      return [
        {
          id: line["id"],
          ...(typeof line["skill"] === "string" ? { skill: line["skill"] } : {}),
          text: line["text"].slice(0, MAX_LINE),
          ...(line["edited"] === true ? { edited: true as const } : {}),
        },
      ];
    }),
  };
}

/** Whatever the file or the window holds, only what is well formed is kept. */
export function asChoices(value: unknown): PartsChoices | null {
  if (!isObject(value)) return null;
  const parts = (Array.isArray(value["parts"]) ? value["parts"] : [])
    .map(asPart)
    .filter((part) => part !== undefined);
  const can = new Set(
    parts.filter((part) => part.kind === "ready" || part.kind === "own").map((part) => part.id),
  );
  const guides = isObject(value["guides"]) ? value["guides"] : {};
  return {
    accounts: texts(value["accounts"]),
    projects: texts(value["projects"]),
    parts,
    ticked: texts(value["ticked"]).filter((id) => can.has(id)),
    guides: Object.fromEntries(Object.entries(guides).map(([id, guide]) => [id, asGuide(guide)])),
  };
}

/** Came from an account's AI, not from reading files. */
const suggested = (part: PhonePart) => part.uses.every((use) => use.reason !== undefined);
const accountsOf = (part: PhonePart) =>
  part.uses.flatMap((use) => (use.by === "project" ? [] : [use.account]));

export function listOf(choices: PartsChoices): PartsList {
  const list: PartsList = { packs: [], own: [] };
  for (const part of choices.parts) {
    if (!choices.ticked.includes(part.id)) continue;
    if (part.kind === "ready") list.packs.push(part.pack);
    if (part.kind === "own") list.own.push(part.package);
  }
  return list;
}

export type PartsChoicesStore = ReturnType<typeof createPartsChoices>;

export function createPartsChoices(deps: {
  isPhone: boolean;
  path: string;
  setup(): SetupDeps;
  /** Every project, also those a phone may not hold. */
  projects(): string[];
  /** Asks a Claude account one question; without it nothing can be asked. */
  ask?: AskModel;
  /** The one the assistant writes in. */
  language?: string;
}) {
  let asking: AbortController | undefined;
  const own = (origin: Origin) => {
    if (deps.isPhone || origin.kind === "remote") throw new Error("parts: not allowed");
  };

  async function saved(): Promise<PartsChoices | null> {
    try {
      return asChoices(JSON.parse(await readFile(deps.path, "utf8")));
    } catch {
      return null;
    }
  }

  return {
    async view(origin: Origin): Promise<PartsView> {
      own(origin);
      const held = deps.setup().projects?.() ?? {};
      return {
        accounts: (await accountFolders(deps.setup())).map(({ id, cli }) => ({ id, cli })),
        projects: deps.projects().map((name) => ({ name, held: Object.hasOwn(held, name) })),
        saved: await saved(),
      };
    },

    /** `ticked` undefined: the guides are for the suggestion, everything that can go. */
    async find(origin: Origin, input: unknown): Promise<PartsFound> {
      own(origin);
      const asked = isObject(input) ? input : {};
      const accounts = texts(asked["accounts"]);
      const before = await saved();
      const parts = findParts(
        await readWork(deps.setup(), { accounts, projects: texts(asked["projects"]) }),
      );
      // Suggestions are not found by reading again: those of this window, and the ticked saved ones.
      const extra = [
        ...(Array.isArray(asked["extra"]) ? asked["extra"] : [])
          .map(asPart)
          .filter((part) => part !== undefined),
        ...(before?.parts.filter((part) => before.ticked.includes(part.id)) ?? []),
      ];
      for (const part of extra) {
        if (!suggested(part) || (part.kind !== "ready" && part.kind !== "own")) continue;
        if (!accountsOf(part).some((id) => accounts.includes(id))) continue;
        if (!parts.some((known) => known.id === part.id)) parts.push(part);
      }
      const known = new Set(before?.parts.map((part) => part.id));
      const can = parts.filter((part) => part.kind === "ready" || part.kind === "own");
      const ticked = Array.isArray(asked["ticked"])
        ? texts(asked["ticked"])
        : can
            // Unticked before means no; a new one is suggested, unless an AI named it.
            .filter((part) =>
              before?.ticked.includes(part.id) ? true : !known.has(part.id) && !suggested(part),
            )
            .map((part) => part.id);
      return {
        parts,
        fresh: parts.map((part) => part.id).filter((id) => !known.has(id)),
        guides: Object.fromEntries(
          accounts.map((id) => [id, mergeGuide(before?.guides[id], draftGuide(id, parts, ticked))]),
        ),
      };
    },

    /** Spends the accounts' quota: only ever on a person's press. */
    async ask(origin: Origin, input: unknown): Promise<PartsAsked> {
      own(origin);
      if (deps.ask === undefined) throw new Error("parts: not allowed");
      const asked = isObject(input) ? input : {};
      asking?.abort();
      asking = new AbortController();
      return askAccounts(
        { setup: deps.setup(), ask: deps.ask },
        { accounts: texts(asked["accounts"]), projects: texts(asked["projects"]) },
        asking.signal,
      );
    },

    /** One turn of the assistant, through one account; spends its quota like `ask`. */
    async talk(origin: Origin, input: unknown): Promise<PhoneTalked> {
      own(origin);
      if (deps.ask === undefined) throw new Error("parts: not allowed");
      const asked = isObject(input) ? input : {};
      const list = (Array.isArray(asked["list"]) ? asked["list"] : [])
        .map(asPart)
        .filter((part) => part !== undefined);
      asking?.abort();
      asking = new AbortController();
      return talkToAccount(
        { setup: deps.setup(), ask: deps.ask, language: deps.language ?? "English" },
        { account: String(asked["account"]), list, talk: asked["talk"] },
        asking.signal,
      );
    },

    cancel(origin: Origin): void {
      own(origin);
      asking?.abort();
    },

    async save(
      origin: Origin,
      input: unknown,
    ): Promise<{ ok: true } | { ok: false; reason: string }> {
      own(origin);
      const choices = asChoices(input);
      if (choices === null) return { ok: false, reason: "bad-input" };
      const lines = Object.values(choices.guides).flatMap((guide) => guide.lines);
      if (lines.some((line) => looksSecret(line.text))) return { ok: false, reason: "secret" };
      await mkdir(dirname(deps.path), { recursive: true });
      const next = `${deps.path}.next`;
      await writeFile(next, `${JSON.stringify(choices)}\n`, { mode: 0o600 });
      await rename(next, deps.path);
      return { ok: true };
    },

    /** For the sync: undefined until something was chosen. */
    async outcome(): Promise<SetupDeps["parts"]> {
      const choices = await saved();
      if (choices === null) return undefined;
      return {
        list: listOf(choices),
        guides: Object.fromEntries(
          Object.entries(choices.guides).map(([id, guide]) => [id, guideText(guide)]),
        ),
      };
    },
  };
}
