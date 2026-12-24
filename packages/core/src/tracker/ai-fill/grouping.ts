import type { ExistingTracker, Grouping } from "./draft.js";

export interface ProjectGroup {
  group: string;
  projects: string[];
  workspaceId: string | null;
}

export function groupProjects(
  picked: { projectName: string; key: string }[],
  grouping: Grouping,
  existing: ExistingTracker[],
): ProjectGroup[] {
  const groups: ProjectGroup[] = [];
  const byGroup = new Map<string, ProjectGroup>();
  const groupOfKey = new Map<string, string>();

  for (const project of picked) {
    const key = project.key.toLowerCase();
    let id: string = groupOfKey.get(key) ?? "";
    let workspaceId: string | null = null;
    if (id === "") {
      const tracker = existing.find(
        (t) => t.projectKey !== null && t.projectKey.toLowerCase() === key,
      );
      if (tracker) {
        id = `existing:${tracker.workspaceId}`;
        workspaceId = tracker.workspaceId;
      } else if (grouping.mode === "together") {
        id = "A";
      } else if (grouping.mode === "each") {
        id = project.projectName;
      } else {
        id = ("groups" in grouping ? grouping.groups[project.projectName] : undefined) ?? "A";
      }
      groupOfKey.set(key, id);
    }
    const found = byGroup.get(id);
    const group: ProjectGroup = found ?? { group: id, projects: [], workspaceId };
    if (!found) {
      byGroup.set(id, group);
      groups.push(group);
    }
    if (!group.projects.includes(project.projectName)) group.projects.push(project.projectName);
  }
  return groups;
}
