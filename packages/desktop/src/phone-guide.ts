// The guide of one account: what its CLI should know when it works on the phone. Written from the
// parts that go and those that cannot, and kept as lines, so a line the person changed stays theirs
// when a skill or a part changes later.
import type { GuideChange, GuideLine, PartUse, PhoneGuide, PhonePart } from "@jarvis/wire";

const PACK_HELP: Record<string, string> = {
  php: "PHP, Composer, MySQL and Redis are installed. Start a database with `jarvis-phone service start mysql` or `redis`.",
  go: "Go and MariaDB are installed. Start the database with `jarvis-phone service start mariadb`.",
  browser: "Chromium and Playwright are installed. Open one page at a time.",
};

const INSTEAD = {
  docker:
    "There is no Docker here. Do not run it. Start what its containers would give with `jarvis-phone service start <name>`, and run the app itself directly.",
  mac: "This needs a Mac. Skip that step and say so.",
  production: "This reaches servers outside the phone. Do not run it here. Stop and say so.",
  missing: "This is not installed on this phone. Do not install it. Say what is missing.",
};

const list = (names: readonly string[]) => [...new Set(names)].sort().join(", ");
const partName = (part: PhonePart) =>
  part.kind === "ready" ? part.pack : part.kind === "own" ? part.package.name : part.id;

/** The lines Jarvis itself would write. `ticked` are the ids of the parts that go. */
export function draftGuide(
  account: string,
  parts: readonly PhonePart[],
  ticked: readonly string[],
): GuideLine[] {
  const here = parts.filter((part) => ticked.includes(part.id));
  const lines: GuideLine[] = [
    {
      id: "machine",
      text: "You are on Linux inside an Android phone. Files and sign-ins here are the phone's own. Keep the number of parallel processes low.",
    },
  ];
  for (const part of here) {
    const help = part.kind === "ready" ? PACK_HELP[part.pack] : undefined;
    if (help !== undefined) lines.push({ id: part.id, text: help });
  }
  const own = here.filter((part) => part.kind === "own").map(partName);
  if (own.length > 0) lines.push({ id: "own", text: `Also installed: ${list(own)}.` });

  const mine = (use: PartUse) =>
    use.by === "skill" && use.account === account ? [{ skill: use.name, sign: use.sign }] : [];
  const bySkill = new Map<string, Map<keyof typeof INSTEAD, string[]>>();
  for (const part of parts) {
    if (ticked.includes(part.id)) continue;
    // An AI suggestion nobody ticked says nothing to the phone.
    if (part.uses.every((use) => use.reason !== undefined)) continue;
    const why =
      part.kind === "replaced" ? "docker" : part.kind === "impossible" ? part.why : "missing";
    for (const { skill, sign } of part.uses.flatMap(mine)) {
      const reasons = bySkill.get(skill) ?? new Map<keyof typeof INSTEAD, string[]>();
      reasons.set(why, [...(reasons.get(why) ?? []), sign]);
      bySkill.set(skill, reasons);
    }
  }
  for (const [skill, reasons] of [...bySkill].sort(([a], [b]) => a.localeCompare(b))) {
    const text = [...reasons].map(([why, signs]) => `${list(signs)}: ${INSTEAD[why]}`).join(" ");
    lines.push({ id: `skill:${skill}`, skill, text });
  }
  lines.push({
    id: "otherwise",
    text: "If a tool is missing and nothing here replaces it, stop and say so. Do not guess.",
  });
  return lines;
}

/** A new draft against the saved guide: lines nobody edited follow it, edited ones stay, and what
 *  differs is told, so that the person can still take it. */
export function mergeGuide(
  saved: PhoneGuide | undefined,
  draft: readonly GuideLine[],
): { guide: PhoneGuide; changes: GuideChange[] } {
  const before = new Map((saved?.lines ?? []).map((line) => [line.id, line]));
  const changes: GuideChange[] = [];
  const lines: GuideLine[] = draft.map((line) => {
    const old = before.get(line.id);
    before.delete(line.id);
    if (old?.edited === true) return old;
    if (saved !== undefined && old?.text !== line.text) {
      changes.push({
        id: line.id,
        ...(line.skill === undefined ? {} : { skill: line.skill }),
        ...(old === undefined ? {} : { from: old.text }),
        to: line.text,
      });
    }
    return line;
  });
  for (const old of before.values()) {
    // The person's own words stay, also when the skill they were for is gone.
    if (old.edited === true) lines.push(old);
    else {
      const skill = old.skill === undefined ? {} : { skill: old.skill };
      changes.push({ id: old.id, ...skill, from: old.text });
    }
  }
  return { guide: { lines }, changes };
}

/** The guide as the CLI reads it. An emptied line is left out. */
export function guideText(guide: PhoneGuide): string {
  const kept = guide.lines.filter((line) => line.text.trim() !== "");
  const general = kept.filter((line) => line.skill === undefined);
  const skills = kept.filter((line) => line.skill !== undefined);
  return [
    "# Working on the phone",
    "",
    ...general.map((line) => `- ${line.text.trim()}`),
    ...(skills.length === 0 ? [] : ["", "## Skills that work differently here", ""]),
    ...skills.map((line) => `- **${line.skill}** — ${line.text.trim()}`),
    "",
  ].join("\n");
}
