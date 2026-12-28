// The line under the Workspace's tabs: this project runs here, and what runs on the phone.
import { isPersonalProject } from "../src/personal.js";
import { openMoveWorkFor } from "./move-work.js";
import {
  machineName,
  machineTag,
  movedAway,
  phone,
  phoneFresh,
  phoneSessions,
  whereUi,
} from "./where.js";

function line(text: string): HTMLElement {
  const node = document.createElement("span");
  node.className = "where-strip-text";
  node.dir = "auto";
  node.textContent = text;
  return node;
}

/** `resized`: the hosted page below moves when the strip comes or goes. */
export function drawWhereStrip(host: HTMLElement, project: string, resized: () => void): void {
  const was = host.hidden;
  const ui = whereUi();
  // The personal browser is not a project, and stays on this computer.
  if (project === "" || isPersonalProject(project) || phone() === undefined) {
    host.hidden = true;
    host.replaceChildren();
  } else {
    host.hidden = false;
    const away = phoneSessions().filter((session) => session.project === project);
    const [first] = away;
    const gone = movedAway(project);
    const parts: HTMLElement[] = [];
    if (!gone) parts.push(machineTag("laptop"), line(ui.runsHere(project)));
    if (gone || first !== undefined) {
      const side = document.createElement("span");
      side.className = "where-strip-there";
      const move = document.createElement("button");
      move.type = "button";
      move.className = "where-strip-move";
      move.textContent = ui.moveHere;
      move.addEventListener("click", () => openMoveWorkFor(project));
      const says =
        first === undefined
          ? ui.movedThere(project, machineName("phone"))
          : !phoneFresh()
            ? ui.ranThere(first.summary)
            : away.length === 1
              ? ui.runsThere(first.summary)
              : ui.manyThere(away.length);
      side.append(machineTag("phone"), line(says), move);
      parts.push(side);
    }
    host.replaceChildren(...parts);
  }
  if (was !== host.hidden) resized();
}
