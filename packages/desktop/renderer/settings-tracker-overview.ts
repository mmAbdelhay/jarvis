// Settings → Tracker → Overview: the promotion order, how sync stands, which account the repos
// use, and the branch for each environment, with "Re-check with AI". Read-only; every name is
// set through textContent, never innerHTML.
import type * as Tracker from "@jarvis/core/tracker";
import type { MESSAGES } from "../src/messages.js";
import { branchTable } from "./project-trackers.js";
import { renderBranchTable } from "./settings-tracker-picker.js";

export type TrackerUi = ReturnType<typeof MESSAGES.trackerSettingsUi>;

export interface TrackerOverviewData {
  /** The open tracker's id; the branch table lists only its repositories. */
  workspaceId: string | undefined;
  environments: Tracker.Environment[];
  /** The open tracker's repositories. */
  repositories: Tracker.Repository[];
  /** The repositories were read: until then "no repositories" is not yet a fact. */
  repositoriesLoaded: boolean;
  sync: Tracker.RepositorySyncOverview[];
  profiles: Tracker.AccountProfile[];
  /** Formats an ISO time for the reader; the ISO text stays when it is not a date. */
  formatDateTime?: (iso: string) => string;
}

function node<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const made = document.createElement(tag);
  if (className !== undefined) made.className = className;
  if (text !== undefined) made.textContent = text;
  return made;
}

function card(title: string): { box: HTMLElement; body: HTMLElement } {
  const box = node("section", "tkr-card");
  const body = node("div", "tkr-card-body");
  box.append(node("h4", "tkr-card-title", title), body);
  return { box, body };
}

function rows(pairs: ReadonlyArray<[string, string, string?]>): HTMLElement {
  const list = node("dl", "tkr-kv");
  for (const [label, value, tone] of pairs) {
    const dd = node("dd", tone === undefined ? undefined : `tkr-tone-${tone}`, value);
    list.append(node("dt", undefined, label), dd);
  }
  return list;
}

const hasProblem = (s: Tracker.RepositorySyncOverview): boolean =>
  s.accountProblem !== undefined ||
  s.mirrorProblem !== undefined ||
  s.trackingProblem !== undefined ||
  s.groupingProblem !== undefined ||
  s.statusProblem !== undefined ||
  s.status?.lastError !== undefined;

export function renderTrackerOverview(
  host: HTMLElement,
  data: TrackerOverviewData,
  T: TrackerUi,
  actions: {
    recheckWithAi(): void;
    fillWithAi(): void;
    addRepositories(): void;
    addAccount(): void;
  },
): void {
  const format = data.formatDateTime ?? ((iso: string) => iso);
  const ids = new Set(data.repositories.map((r) => r.id));
  const sync = data.sync.filter((s) => ids.has(s.repositoryId));

  const top = node("div", "tkr-overview-top");

  const order = card(T.promotionOrder);
  if (data.environments.length === 0) {
    order.body.append(node("p", "settings-note", T.noEnvironmentsYet));
  } else {
    const pipe = node("ol", "tkr-pipe");
    data.environments.forEach((env, i) => {
      const item = node("li", "tkr-pipe-item");
      if (i > 0) {
        const arrow = node("span", "tkr-arrow", "→");
        arrow.setAttribute("aria-hidden", "true");
        item.append(arrow);
      }
      const chip = node("span", "tkr-env", env.name);
      chip.dir = "ltr";
      item.append(chip);
      pipe.append(item);
    });
    order.body.append(pipe, node("p", "settings-note", T.promotionNote(data.repositories.length)));
  }

  const status = card(T.syncCardTitle);
  const last = sync
    .map((s) => s.status?.lastSuccessAt)
    .filter((t): t is string => t !== undefined)
    .sort()
    .at(-1);
  const problems = sync.filter(hasProblem).length;
  status.body.append(
    rows([
      [T.lastSync, last === undefined ? T.notSynced : format(last)],
      [
        T.syncStatusLabel,
        sync.length === 0 ? T.syncNoRepos : problems > 0 ? T.syncProblems(problems) : T.syncHealthy,
        problems > 0 ? "bad" : sync.length === 0 ? undefined : "good",
      ],
    ]),
  );

  const account = card(T.accountCardTitle);
  const used = new Set(data.repositories.map((r) => r.accountProfileId));
  const names = data.profiles.filter((p) => used.has(p.id)).map((p) => p.label);
  const withProfile = data.repositories.filter((r) =>
    data.profiles.some((p) => p.id === r.accountProfileId),
  ).length;
  account.body.append(
    rows([
      [T.accountProfile, names.length === 0 ? T.accountNone : names.join(", ")],
      [
        T.accountAccess,
        T.accountAccessOf(withProfile, data.repositories.length),
        withProfile === data.repositories.length ? "good" : "bad",
      ],
    ]),
  );

  top.append(order.box, status.box, account.box);

  const branches = card(T.branchesByEnvironment);
  branches.box.dataset["testid"] = "overview-branches";
  const recheck = node("button", "tkr-btn tkr-btn--small", T.recheckWithAi);
  recheck.type = "button";
  recheck.dataset["k"] = "overview:recheck";
  recheck.addEventListener("click", () => actions.recheckWithAi());
  const titleRow = node("div", "tkr-card-head");
  const heading = branches.box.querySelector("h4");
  if (heading !== null) titleRow.append(heading);
  titleRow.append(recheck);
  branches.box.prepend(titleRow);
  if (data.workspaceId !== undefined && data.repositories.length > 0) {
    branches.body.append(
      renderBranchTable(
        branchTable(data.repositories, data.environments, data.workspaceId),
        T,
        node,
      ),
    );
  } else {
    branches.body.append(node("p", "settings-note", T.noRepositories));
  }

  if (data.repositoriesLoaded && data.repositories.length === 0) {
    const empty = node("div", "tkr-empty");
    empty.dataset["testid"] = "overview-empty";
    const buttons = node("div", "settings-tracker-actions");
    const fill = node("button", "settings-add settings-add--primary", T.fillWithAi);
    fill.type = "button";
    fill.dataset["k"] = "overview:fill-ai";
    fill.addEventListener("click", () => actions.fillWithAi());
    const hand = node("button", "settings-add", T.setUpByHand);
    hand.type = "button";
    hand.dataset["k"] = "overview:by-hand";
    hand.addEventListener("click", () => actions.addRepositories());
    const account = node("button", "settings-add", T.emptyAddAccount);
    account.type = "button";
    account.dataset["k"] = "overview:add-account";
    account.addEventListener("click", () => actions.addAccount());
    buttons.append(fill, hand, account);
    empty.append(
      node("h4", "tkr-empty-title", T.noReposTitle),
      node("p", "settings-note", T.noReposBody),
      buttons,
    );
    host.replaceChildren(empty, top, branches.box);
    return;
  }
  host.replaceChildren(top, branches.box);
}
