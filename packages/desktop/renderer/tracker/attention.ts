// The Needs attention screen (P3 T4; catalog §4.6): PT views/attention/attention-view.vue with its
// store (stores/attention/attention-store.ts: the list half; the top bar's count is the view's)
// and components/attention/{attention-group,attention-item}.vue. The suggestion rows and their
// writes are suggestion-actions.ts, shared with Unassigned.
//
// Items keep core's order, grouped by rank in first-appearance order. Each item has one jump: its
// feature, else Unassigned with the branch highlighted, else Cleanup. Every item is text and a
// jump only: PT drew no write buttons on this screen besides a suggestion's Accept and Dismiss,
// so there is nothing for P4 here. Only the latest load writes, and only while the workspace it
// was asked in is still open; a background reload keeps every unchanged node and focus. No
// innerHTML: core's details, branch names and PR titles come from git and GitHub.
import type { NeedsAttentionItem, TrackerError } from "@jarvis/core/tracker";
import { MESSAGES } from "../../src/messages.js";
import type { TrackerViewApi } from "../tracker-view.js";
import { el, ltr } from "./dom.js";
import { call, sameError } from "./ipc.js";
import { type Keyed, placeChildren, syncKeyed } from "./feature-parts.js";
import { createEmptyState, createErrorState } from "./feedback.js";
import { icon } from "./icons.js";
import {
  type AttentionGroup,
  describeAttentionFacts,
  groupByRank,
  itemSuggestions,
} from "./lib/attention/attention-display.js";
import type { ScreenFactory, TrackerScreen } from "./screens.js";
import { createSuggestionController, suggestionRow } from "./suggestion-actions.js";

/** The bridge calls this screen makes; the settings come from the view (context.settings()). */
export type AttentionApi = Pick<
  TrackerViewApi,
  "trackerListNeedsAttention" | "trackerAcceptSuggestion" | "trackerDismissSuggestion"
>;

const SKELETON_LINES = 4;

export const createAttentionScreen: ScreenFactory = (context): TrackerScreen => {
  const api: AttentionApi = context.api;
  const { language } = context;
  const T = MESSAGES.trackerAttentionScreenUi(language);

  const workspaceNow = (): string | undefined => context.settings()?.openWorkspaceId;
  const repositoryLabel = (id: string): string =>
    context.settings()?.repositories.find((repository) => repository.id === id)?.label ?? id;

  // --- the list (PT attention store + request state) ----------------------------------------
  let items: NeedsAttentionItem[] = [];
  let loading = false;
  let error: TrackerError | undefined;
  let loaded = false;
  let loadSeq = 0;
  let lastLoad: Promise<void> = Promise.resolve();
  let disposed = false;

  async function load(): Promise<void> {
    if (disposed) return;
    const seq = ++loadSeq;
    const workspace = workspaceNow();
    loading = true;
    render();
    const result = await call(() =>
      workspace === undefined
        ? api.trackerListNeedsAttention()
        : api.trackerListNeedsAttention({ workspace }),
    );
    if (disposed || seq !== loadSeq || workspace !== workspaceNow()) return;
    loading = false;
    if (result.ok) {
      items = result.value;
      loaded = true;
      error = undefined;
      suggestions.listChanged();
    } else {
      // The error stays until the next call settles, so a repeated failure doesn't flicker.
      error = result.error;
    }
    render();
  }

  function reload(): Promise<void> {
    lastLoad = load();
    return lastLoad;
  }

  /** The view's reload (settings, the count and every screen, this one), else this list alone. */
  async function reloadAfterWrite(): Promise<void> {
    const mark = loadSeq;
    await context.reloadSettings();
    if (disposed) return;
    if (loadSeq === mark) await reload();
    else await lastLoad;
  }

  const suggestions = createSuggestionController({
    api,
    language,
    shown: () => items.flatMap(itemSuggestions),
    loadedWithoutError: () => error === undefined,
    reloadAfterWrite,
    render: () => render(),
    isDisposed: () => disposed,
  });

  // --- elements -----------------------------------------------------------------------------
  const root = el("section", "tracker-attention");
  const heading = el("h1", "tracker-pane-title tracker-attention-title", T.title);
  heading.tabIndex = -1;
  heading.dataset.testid = "attention-heading";

  // Always present so screen readers announce the text changing; success only, so not shown.
  const announced = el("p", "sr-only");
  announced.dataset.testid = "attention-announcement";
  announced.setAttribute("role", "status");
  // Always present, like the announcement, so errors of removed items are announced too.
  const orphanedRegion = el("div", "tracker-attention-orphaned");
  orphanedRegion.dataset.testid = "attention-orphaned-region";
  orphanedRegion.setAttribute("role", "status");
  const orphanedList = el("ul", "tracker-attention-orphaned-list");
  orphanedList.dataset.testid = "attention-orphaned-errors";
  let orphanedKey = "[]";

  const reloadErrorSlot = el("div");
  const loadErrorSlot = el("div");

  const groupsBox = el("div", "tracker-attention-groups");
  groupsBox.dataset.testid = "attention-groups";
  const loadingBox = el("div", "tracker-attention-loading");
  loadingBox.dataset.testid = "attention-loading";
  loadingBox.append(el("span", "sr-only", T.loading));
  for (let line = 0; line < SKELETON_LINES; line += 1) {
    loadingBox.append(el("div", "tracker-skeleton tracker-attention-skeleton"));
  }
  const emptyBox = createEmptyState({ title: T.emptyTitle, description: T.emptyText });
  emptyBox.dataset.testid = "attention-empty";
  const content = el("div", "tracker-attention-content");

  root.append(heading, announced, orphanedRegion, reloadErrorSlot, loadErrorSlot, content);

  // An error banner is role="alert": the node stays while the same error stands.
  const slots = new Map<HTMLElement, TrackerError | undefined>();
  function showError(
    slot: HTMLElement,
    shown: TrackerError | undefined,
    title: string,
    testid: string,
  ): void {
    if (slots.has(slot) && sameError(slots.get(slot), shown)) return;
    slots.set(slot, shown);
    if (shown === undefined) {
      slot.replaceChildren();
      return;
    }
    const box = createErrorState({
      error: shown,
      title,
      onRetry: () => void reload(),
      language,
    });
    box.dataset.testid = testid;
    slot.replaceChildren(box);
  }

  // --- the groups and items -----------------------------------------------------------------
  type DrawnGroup = { node: HTMLElement; count: HTMLElement; list: HTMLElement };
  const groups = new Map<number, DrawnGroup>();
  /** Drawn items by group rank, keyed as syncKeyed keeps them. */
  const drawnItems = new Map<number, Map<string, Keyed>>();

  function jumpLink(
    label: string | HTMLElement,
    href: string,
    testid: string,
    onOpen: () => void,
    ariaLabel?: string,
  ): HTMLAnchorElement {
    const link = el("a", "tracker-attention-jump");
    link.href = href;
    link.dataset.testid = testid;
    link.dataset.k = "jump";
    link.append(
      typeof label === "string" ? el("span", undefined, label) : label,
      icon("arrow-right", 16, "tracker-attention-jump-icon"),
    );
    if (ariaLabel !== undefined) link.setAttribute("aria-label", ariaLabel);
    link.addEventListener("click", (event) => {
      event.preventDefault();
      onOpen();
    });
    return link;
  }

  function itemJump(item: NeedsAttentionItem): HTMLAnchorElement | undefined {
    const { featureId } = item;
    if (featureId !== null) {
      const link = jumpLink(
        // The id reads left to right; the link and its arrow follow the page's direction.
        ltr("tracker-attention-feature-id", featureId),
        `#tracker/feature/${encodeURIComponent(featureId)}`,
        "attention-feature-link",
        () => context.openFeature(featureId),
      );
      return link;
    }
    if (item.kind === "unassigned") {
      const { repositoryId, name } = item.branch;
      return jumpLink(
        T.unassignedLink,
        "#tracker/unassigned",
        "attention-unassigned-link",
        () => context.navigate("unassigned", { highlight: { repositoryId, branchName: name } }),
        T.showInUnassigned(name),
      );
    }
    if (item.kind === "cleanup") {
      return jumpLink(
        T.cleanupLink,
        "#tracker/cleanup",
        "attention-cleanup-link",
        () => context.navigate("cleanup"),
        T.showCleanup,
      );
    }
    return undefined;
  }

  function drawItem(item: NeedsAttentionItem): Keyed {
    const node = el("li", "tracker-attention-item");
    node.dataset.testid = "attention-item";
    node.dataset.kind = item.kind;
    const top = el("div", "tracker-attention-item-top");
    const detail = el("p", "tracker-attention-detail", item.detail);
    detail.dataset.testid = "attention-detail";
    top.append(detail);
    const jump = itemJump(item);
    if (jump !== undefined) top.append(jump);
    node.append(top);

    if (item.repositoryId !== null || item.environment !== null || item.branchName !== null) {
      const place = el("p", "tracker-attention-place");
      place.dataset.testid = "attention-place";
      if (item.repositoryId !== null) {
        place.append(ltr("tracker-attention-repo", repositoryLabel(item.repositoryId)));
      }
      if (item.environment !== null) place.append(ltr("tracker-attention-env", item.environment));
      if (item.branchName !== null) {
        place.append(ltr("tracker-attention-branch", item.branchName));
      }
      node.append(place);
    }
    const facts = describeAttentionFacts(item, language);
    if (facts !== null) {
      const line = el("p", "tracker-attention-facts", facts);
      line.dataset.testid = "attention-facts";
      node.append(line);
    }
    const rows = itemSuggestions(item).map((suggestion) =>
      suggestionRow(suggestion, suggestions.actions, language, {
        itemDetail: item.detail,
        inline: item.kind === "suggestion",
      }),
    );
    if (rows.length > 0) {
      const box = el("div", "tracker-attention-suggestions");
      box.append(...rows.map((row) => row.node));
      node.append(box);
    }
    return {
      node,
      key: "",
      update() {
        for (const row of rows) row.update();
      },
    };
  }

  /** Core sends no id: an item is known by where it points, the n-th of its like. */
  function itemIds(group: AttentionGroup): string[] {
    const seen = new Map<string, number>();
    return group.items.map((item) => {
      const base = JSON.stringify([
        item.kind,
        item.featureId,
        item.repositoryId,
        item.environment,
        item.branchName,
      ]);
      const n = seen.get(base) ?? 0;
      seen.set(base, n + 1);
      return `${base}#${n}`;
    });
  }

  function drawGroup(group: AttentionGroup): HTMLElement {
    let drawn = groups.get(group.rank);
    if (drawn === undefined) {
      const node = el("section", "tracker-attention-group");
      node.dataset.testid = "attention-group";
      node.dataset.rank = String(group.rank);
      const title = el("h2", "tracker-attention-group-title");
      title.id = `tracker-attention-rank-${group.rank}`;
      node.setAttribute("aria-labelledby", title.id);
      const count = el("span", "tracker-attention-group-count");
      title.append(el("span", undefined, group.heading), document.createTextNode(" "), count);
      const list = el("ul", "tracker-attention-items");
      node.append(title, list);
      drawn = { node, count, list };
      groups.set(group.rank, drawn);
    }
    const countText = T.groupCount(group.items.length);
    if (drawn.count.textContent !== countText) drawn.count.textContent = countText;
    let store = drawnItems.get(group.rank);
    if (store === undefined) {
      store = new Map();
      drawnItems.set(group.rank, store);
    }
    const ids = itemIds(group);
    const entries = group.items.map((item, i) => ({ item, id: ids[i] ?? String(i) }));
    syncKeyed(drawn.list, store, entries, {
      id: (entry) => entry.id,
      // A repo label shows in the place line, so a renamed repo redraws its items.
      key: (entry) =>
        JSON.stringify([
          entry.item,
          entry.item.repositoryId === null ? null : repositoryLabel(entry.item.repositoryId),
        ]),
      make: (entry) => drawItem(entry.item),
    });
    return drawn.node;
  }

  // --- drawing ------------------------------------------------------------------------------
  function renderResults(): void {
    const text = suggestions.announcement();
    if (announced.textContent !== text) announced.textContent = text;
    const orphans = suggestions.orphanedErrors();
    const key = JSON.stringify(orphans);
    if (key !== orphanedKey) {
      orphanedKey = key;
      orphanedList.replaceChildren(...orphans.map((orphan) => el("li", undefined, orphan.message)));
      placeChildren(orphanedRegion, orphans.length > 0 ? [orphanedList] : []);
    }
  }

  function render(): void {
    if (disposed) return;
    // A reload can remove the item that had focus; the heading takes it so it isn't lost.
    const focused = document.activeElement;
    const hadFocus = focused instanceof HTMLElement && root.contains(focused);

    renderResults();
    showError(
      reloadErrorSlot,
      loaded ? error : undefined,
      T.reloadFailed,
      "attention-reload-error",
    );
    showError(loadErrorSlot, loaded ? undefined : error, T.loadFailed, "attention-error");

    const grouped = groupByRank(items, language);
    const blocks: HTMLElement[] = [];
    if (error !== undefined && !loaded) {
      // The error says it; never an empty list.
    } else if (grouped.length > 0) {
      const ranks = new Set(grouped.map(({ rank }) => rank));
      for (const rank of [...groups.keys()]) {
        if (!ranks.has(rank)) {
          groups.delete(rank);
          drawnItems.delete(rank);
        }
      }
      placeChildren(groupsBox, grouped.map(drawGroup));
      blocks.push(groupsBox);
    } else if (loading && !loaded) {
      blocks.push(loadingBox);
    } else if (loaded) {
      blocks.push(emptyBox);
    }
    placeChildren(content, blocks);

    // A rebuilt item puts focus back on its own control (syncKeyed): that one is not lost.
    const active = document.activeElement;
    if (
      hadFocus &&
      !focused.isConnected &&
      !(active instanceof HTMLElement && root.contains(active))
    ) {
      heading.focus();
    }
  }

  void reload();

  return {
    element: root,
    reload,
    dispose() {
      disposed = true;
    },
  };
};
