// The Tracker's table builder (design.md §5): the parts of TanStack Table that PR Tracker's
// matrix, unassigned and cleanup tables used — sortable columns with aria-sort (shift-click adds
// a column, as TanStack's toggle handler did), rows that open into sub-rows — plus an empty row
// and an error row. Rows are keyed by id and content: a background reload leaves an unchanged
// row's node alone and only moves it, so focus inside it stays (P1 Task 11); a changed row is
// rebuilt and focus goes to the same control in the new one (its data-focus-key, else its place
// in the cell). No innerHTML: a cell is a node or a string put in through textContent.
import { el, setText } from "./dom.js";
import { icon } from "./icons.js";

/** TanStack's SortingState, in priority order. */
export type SortingState = Array<{ id: string; desc: boolean }>;

export type SortValue = number | string | undefined;

export type TableColumn<Row, Sub = never> = {
  id: string;
  /** Text, or a node (a name that must read left to right); a table puts it in once. */
  header: string | Node;
  /** The header is for screen readers only (PT's "Expand"). */
  headerHidden?: boolean;
  className?: string;
  /** This column holds the open/close toggle of rows that have sub-rows. */
  expander?: { label(row: Row, open: boolean): string };
  cell?(row: Row): Node | string | null;
  /** A sub-row's cell; blank when not given. */
  subCell?(sub: Sub, row: Row): Node | string | null;
  sort?: {
    value(row: Row): SortValue;
    /** Defaults to `<` on the values. Undefined values go last whichever way it sorts. */
    compare?(left: string | number, right: string | number): number;
    /** The first click sorts descending (PT's last activity). */
    descFirst?: boolean;
  };
};

export type TableOptions<Row, Sub = never> = {
  columns: readonly TableColumn<Row, Sub>[];
  rowId(row: Row): string;
  /** What makes a row unchanged, so its node is kept. Default: the row as JSON. */
  rowKey?(row: Row): string;
  subRows?(row: Row): readonly Sub[];
  className?: string;
  /** Called with each new row node (data attributes, classes). */
  decorateRow?(tr: HTMLTableRowElement, row: Row): void;
  /** Called with each new sub-row node. */
  decorateSubRow?(tr: HTMLTableRowElement, sub: Sub, row: Row): void;
  /**
   * Called with each row or sub-row node the table lets go of for good (a changed row rebuilt, a
   * row gone, sub-rows closed), so what its cells hold (listeners) can be released.
   */
  onDrop?(tr: HTMLTableRowElement): void;
  /** Kept by the caller so it outlives the table; changes come back through the callback. */
  sorting?: SortingState;
  onSortingChange?(sorting: SortingState): void;
  /** Ids of the open rows; they stay open across reloads (PT `autoResetExpanded: false`). */
  expanded?: Iterable<string>;
  onExpandedChange?(expanded: ReadonlySet<string>): void;
  /** The row shown when there are no rows and no error. */
  empty?(): Node | string;
};

/**
 * Where focus is in a table, by ids, so it can be put on the same control in another table
 * built over the same rows (new columns). No `row`: the column's sort button.
 */
export type TableFocus = {
  row?: string;
  /** A sub-row's place under its row; undefined for the row itself. */
  sub?: number;
  column: string;
  key?: string;
  index: number;
};

export type Table<Row> = {
  readonly element: HTMLTableElement;
  /** Where focus is inside the table, or null when it is elsewhere. */
  focusSpot(): TableFocus | null;
  /** Puts focus on that spot's control, if this table has it; true when it did. */
  restoreFocus(spot: TableFocus | null): boolean;
  setRows(rows: readonly Row[]): void;
  /** An error row above the rows, which stay; null takes it away. */
  setError(content: Node | null): void;
  sorting(): SortingState;
  setSorting(sorting: SortingState): void;
  expanded(): ReadonlySet<string>;
  /** aria-busy on the body while the rows update. */
  setBusy(busy: boolean): void;
};

// TanStack Table v9.3.1's sortFn_text and sortFn_alphanumeric (table-core
// dist/features/row-sorting/sortFns.js), ported as they are so the tables sort exactly as PT's
// did: the values lower-cased, then compared by UTF-16 code unit, with no locale.

/** TanStack's toString: a finite number as its digits, a string as it is, anything else "". */
function sortString(value: string | number): string {
  if (typeof value === "number") {
    return Number.isNaN(value) || value === Infinity || value === -Infinity ? "" : String(value);
  }
  return typeof value === "string" ? value : "";
}

const isDigit = (code: number): boolean => code >= 48 && code <= 57;

function chunkEnd(text: string, start: number, numeric: boolean): number {
  let end = start + 1;
  while (end < text.length && isDigit(text.charCodeAt(end)) === numeric) end++;
  return end;
}

function compareStringChunks(
  a: string,
  aStart: number,
  aEnd: number,
  b: string,
  bStart: number,
  bEnd: number,
): number {
  const aLength = aEnd - aStart;
  const bLength = bEnd - bStart;
  const shorter = Math.min(aLength, bLength);
  for (let i = 0; i < shorter; i++) {
    const aCode = a.charCodeAt(aStart + i);
    const bCode = b.charCodeAt(bStart + i);
    if (aCode > bCode) return 1;
    if (bCode > aCode) return -1;
  }
  return aLength > bLength ? 1 : bLength > aLength ? -1 : 0;
}

function parseSmallInt(text: string, start: number, end: number): number {
  let result = 0;
  for (let i = start; i < end; i++) result = result * 10 + text.charCodeAt(i) - 48;
  return result;
}

function compareNumericChunks(
  a: string,
  aStart: number,
  aEnd: number,
  b: string,
  bStart: number,
  bEnd: number,
): number {
  let aSignificant = aStart;
  while (aSignificant < aEnd && a.charCodeAt(aSignificant) === 48) aSignificant++;
  let bSignificant = bStart;
  while (bSignificant < bEnd && b.charCodeAt(bSignificant) === 48) bSignificant++;
  const aLength = aEnd - aSignificant;
  const bLength = bEnd - bSignificant;
  if (aLength === 0 && bLength === 0) return 0;
  const small = aLength <= 15 && bLength <= 15;
  const an = small
    ? parseSmallInt(a, aSignificant, aEnd)
    : Number.parseInt(a.slice(aStart, aEnd), 10);
  const bn = small
    ? parseSmallInt(b, bSignificant, bEnd)
    : Number.parseInt(b.slice(bStart, bEnd), 10);
  return an > bn ? 1 : bn > an ? -1 : 0;
}

function remainingChunks(text: string, start: number): number {
  let count = 0;
  let index = start;
  while (index < text.length) {
    count++;
    index = chunkEnd(text, index, isDigit(text.charCodeAt(index)));
  }
  return count;
}

function alphanumeric(a: string, b: string): number {
  let ai = 0;
  let bi = 0;
  while (ai < a.length && bi < b.length) {
    const aNumeric = isDigit(a.charCodeAt(ai));
    const bNumeric = isDigit(b.charCodeAt(bi));
    const aEnd = chunkEnd(a, ai, aNumeric);
    const bEnd = chunkEnd(b, bi, bNumeric);
    if (!aNumeric && !bNumeric) {
      const order = compareStringChunks(a, ai, aEnd, b, bi, bEnd);
      if (order !== 0) return order;
    } else {
      if (aNumeric !== bNumeric) return aNumeric ? 1 : -1;
      const order = compareNumericChunks(a, ai, aEnd, b, bi, bEnd);
      if (order !== 0) return order;
    }
    ai = aEnd;
    bi = bEnd;
  }
  return remainingChunks(a, ai) - remainingChunks(b, bi);
}

/** PT's `text` sort (TanStack sortFn_text): lower-cased, then by code unit. */
export const compareText = (left: string | number, right: string | number): number =>
  compareBasic(sortString(left).toLowerCase(), sortString(right).toLowerCase());

/** PT's `alphanumeric` sort (TanStack sortFn_alphanumeric): F-2 before F-10. */
export const compareAlphanumeric = (left: string | number, right: string | number): number =>
  alphanumeric(sortString(left).toLowerCase(), sortString(right).toLowerCase());

function compareBasic(left: string | number, right: string | number): number {
  return left === right ? 0 : left > right ? 1 : -1;
}

/** What can hold focus in a cell. */
const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function fill(td: HTMLElement, content: Node | string | null): void {
  if (content === null) return;
  if (typeof content === "string") setText(td, content);
  else td.append(content);
}

function headerNode(header: string | Node, className?: string): HTMLElement {
  const span = el("span", className);
  fill(span, header);
  return span;
}

type Drawn<Row> = { key: string; row: Row; tr: HTMLTableRowElement; subs: HTMLTableRowElement[] };

export function createTable<Row, Sub = never>(options: TableOptions<Row, Sub>): Table<Row> {
  const { columns } = options;
  const rowKey = options.rowKey ?? ((row: Row): string => JSON.stringify(row));
  const subRowsOf = (row: Row): readonly Sub[] => options.subRows?.(row) ?? [];
  let sorting: SortingState = [...(options.sorting ?? [])];
  const open = new Set<string>(options.expanded ?? []);
  let rows: readonly Row[] = [];
  let error: Node | null = null;
  const drawn = new Map<string, Drawn<Row>>();

  const table = el("table", `tracker-table${options.className ? ` ${options.className}` : ""}`);
  const thead = el("thead");
  const tbody = el("tbody");
  table.append(thead, tbody);

  // --- header ---------------------------------------------------------------------------------
  const headerRow = el("tr");
  const sortHeaders = new Map<
    string,
    { th: HTMLTableCellElement; arrow: HTMLElement; priority: HTMLElement }
  >();
  for (const column of columns) {
    const th = el("th", column.className);
    th.scope = "col";
    th.dataset.column = column.id;
    if (column.headerHidden) {
      th.append(headerNode(column.header, "sr-only"));
    } else if (column.sort !== undefined) {
      const button = el("button", "tracker-table-sort");
      button.type = "button";
      const arrow = el("span", "tracker-table-sort-arrow");
      const priority = el("span", "tracker-table-sort-priority sr-only");
      button.append(headerNode(column.header), arrow);
      button.addEventListener("click", (event) => toggleSort(column, event.shiftKey));
      th.append(button);
      sortHeaders.set(column.id, { th, arrow, priority });
    } else {
      fill(th, column.header);
    }
    headerRow.append(th);
  }
  thead.append(headerRow);

  function renderHeaders(): void {
    for (const [id, { th, arrow, priority }] of sortHeaders) {
      const index = sorting.findIndex((each) => each.id === id);
      const entry = sorting[index];
      // ARIA allows aria-sort on one header at a time: the primary sort. A later column says its
      // place in the sort to screen readers instead; its arrow shows the direction.
      if (index === 0 && entry !== undefined) {
        th.setAttribute("aria-sort", entry.desc ? "descending" : "ascending");
      } else {
        th.removeAttribute("aria-sort");
      }
      if (index > 0) {
        priority.textContent = String(index + 1);
        if (priority.parentNode === null) arrow.after(priority);
      } else {
        priority.remove();
      }
      arrow.replaceChildren(
        icon(
          entry === undefined ? "arrow-up-down" : entry.desc ? "arrow-down" : "arrow-up",
          14,
          entry === undefined ? "tracker-table-sort-idle" : undefined,
        ),
      );
    }
  }

  /** TanStack's toggle: first direction, the other, then off; shift keeps the other columns. */
  function toggleSort(column: TableColumn<Row, Sub>, multi: boolean): void {
    const first = column.sort?.descFirst === true;
    const current = sorting.find((each) => each.id === column.id);
    const next: boolean | undefined =
      current === undefined ? first : current.desc === first ? !first : undefined;
    if (multi) {
      const index = sorting.findIndex((each) => each.id === column.id);
      const kept = sorting.filter((each) => each.id !== column.id);
      if (next === undefined) sorting = kept;
      else if (index === -1) sorting = [...sorting, { id: column.id, desc: next }];
      else
        sorting = sorting.map((each) =>
          each.id === column.id ? { id: each.id, desc: next } : each,
        );
    } else {
      sorting = next === undefined ? [] : [{ id: column.id, desc: next }];
    }
    options.onSortingChange?.(sorting.map((each) => ({ ...each })));
    renderHeaders();
    renderBody();
  }

  function sorted(): Row[] {
    const active = sorting.flatMap((entry) => {
      const sort = columns.find((column) => column.id === entry.id)?.sort;
      return sort === undefined ? [] : [{ sort, desc: entry.desc }];
    });
    if (active.length === 0) return [...rows];
    // Array.prototype.sort is stable, so equal rows keep the service's order.
    return [...rows].sort((left, right) => {
      for (const { sort, desc } of active) {
        const a = sort.value(left);
        const b = sort.value(right);
        if (a === undefined || b === undefined) {
          if (a === b) continue;
          return a === undefined ? 1 : -1;
        }
        const order = (sort.compare ?? compareBasic)(a, b);
        if (order !== 0) return desc ? -order : order;
      }
      return 0;
    });
  }

  // --- body -----------------------------------------------------------------------------------
  function expandButton(row: Row, id: string, column: TableColumn<Row, Sub>): HTMLButtonElement {
    const button = el("button", "tracker-table-expand");
    button.type = "button";
    const update = (): void => {
      const isOpen = open.has(id);
      button.setAttribute("aria-expanded", String(isOpen));
      button.setAttribute("aria-label", column.expander?.label(row, isOpen) ?? "");
      button.replaceChildren(icon(isOpen ? "chevron-down" : "chevron-right", 16));
    };
    button.addEventListener("click", () => {
      if (open.has(id)) open.delete(id);
      else open.add(id);
      update();
      options.onExpandedChange?.(new Set(open));
      renderBody();
    });
    update();
    return button;
  }

  function buildRow(row: Row, id: string): HTMLTableRowElement {
    const tr = el("tr", "tracker-table-row");
    tr.dataset.rowId = id;
    const canExpand = subRowsOf(row).length > 0;
    for (const column of columns) {
      const td = el("td", column.className);
      if (column.expander !== undefined) {
        if (canExpand) td.append(expandButton(row, id, column));
      } else {
        fill(td, column.cell?.(row) ?? null);
      }
      tr.append(td);
    }
    options.decorateRow?.(tr, row);
    return tr;
  }

  function buildSubRows(row: Row, id: string): HTMLTableRowElement[] {
    return subRowsOf(row).map((sub) => {
      const tr = el("tr", "tracker-table-subrow");
      tr.dataset.parentId = id;
      for (const column of columns) {
        const td = el("td", column.className);
        if (column.expander === undefined) fill(td, column.subCell?.(sub, row) ?? null);
        tr.append(td);
      }
      options.decorateSubRow?.(tr, sub, row);
      return tr;
    });
  }

  function messageRow(className: string, content: Node | string): HTMLTableRowElement {
    const tr = el("tr", className);
    const td = el("td");
    td.colSpan = columns.length;
    fill(td, content);
    tr.append(td);
    return tr;
  }

  let errorRow: HTMLTableRowElement | undefined;
  let emptyRow: HTMLTableRowElement | undefined;
  /** What the empty row says, so it is rebuilt only when that changes. */
  let emptyKey: string | undefined;

  /** Where focus is inside a row, so the same control can take it when the row is rebuilt. */
  function focusSpot(focused: HTMLElement): TableFocus | null {
    const th = focused.closest("th");
    if (th !== null && thead.contains(th) && th.dataset.column !== undefined) {
      return { column: th.dataset.column, index: 0 };
    }
    const tr = focused.closest("tr");
    const td = focused.closest("td");
    if (tr === null || td === null || !tbody.contains(tr)) return null;
    // Every column draws one cell, in order.
    const column = columns[[...tr.cells].indexOf(td)]?.id;
    if (column === undefined) return null;
    const key = focused.closest<HTMLElement>("[data-focus-key]")?.dataset.focusKey;
    const index = [...td.querySelectorAll(FOCUSABLE)].indexOf(focused);
    if (tr.dataset.rowId !== undefined) {
      return { row: tr.dataset.rowId, column, index, ...(key === undefined ? {} : { key }) };
    }
    const parent = tr.dataset.parentId;
    if (parent === undefined) return null;
    const sub = drawn.get(parent)?.subs.indexOf(tr as HTMLTableRowElement) ?? -1;
    if (sub === -1) return null;
    return { row: parent, sub, column, index, ...(key === undefined ? {} : { key }) };
  }

  function findSpot(spot: TableFocus): HTMLElement | null {
    const place = columns.findIndex((column) => column.id === spot.column);
    if (place === -1) return null;
    if (spot.row === undefined) {
      return sortHeaders.get(spot.column)?.th.querySelector("button") ?? null;
    }
    const entry = drawn.get(spot.row);
    const tr = spot.sub === undefined ? entry?.tr : entry?.subs[spot.sub];
    const td = tr?.cells[place];
    if (td === undefined) return null;
    if (spot.key !== undefined) {
      for (const each of td.querySelectorAll<HTMLElement>("[data-focus-key]")) {
        if (each.dataset.focusKey === spot.key) {
          return each.matches(FOCUSABLE) ? each : each.querySelector<HTMLElement>(FOCUSABLE);
        }
      }
    }
    return td.querySelectorAll<HTMLElement>(FOCUSABLE)[spot.index] ?? null;
  }

  function drop(...nodes: HTMLTableRowElement[]): void {
    if (options.onDrop !== undefined) for (const tr of nodes) options.onDrop(tr);
  }

  function renderBody(): void {
    const focused = document.activeElement;
    const keepFocus = focused instanceof HTMLElement && tbody.contains(focused) ? focused : null;
    const spot = keepFocus === null ? null : focusSpot(keepFocus);

    // Rows first: reuse each unchanged row's nodes, build the rest, drop the gone.
    const wanted: HTMLTableRowElement[] = [];
    const seen = new Set<string>();
    for (const row of sorted()) {
      const id = options.rowId(row);
      seen.add(id);
      const key = rowKey(row);
      let entry = drawn.get(id);
      if (entry === undefined || entry.key !== key) {
        if (entry !== undefined) drop(entry.tr, ...entry.subs);
        entry = { key, row, tr: buildRow(row, id), subs: [] };
        drawn.set(id, entry);
      }
      const isOpen = open.has(id) && subRowsOf(entry.row).length > 0;
      if (isOpen && entry.subs.length === 0) entry.subs = buildSubRows(entry.row, id);
      if (!isOpen) {
        drop(...entry.subs);
        entry.subs = [];
      }
      wanted.push(entry.tr, ...entry.subs);
    }
    for (const [id, entry] of [...drawn]) {
      if (!seen.has(id)) {
        drop(entry.tr, ...entry.subs);
        drawn.delete(id);
      }
    }

    if (error !== null) {
      if (errorRow === undefined) errorRow = messageRow("tracker-table-error", error);
      wanted.unshift(errorRow);
    } else {
      errorRow = undefined;
    }
    if (error === null && rows.length === 0 && options.empty !== undefined) {
      const content = options.empty();
      const key = typeof content === "string" ? `text:${content}` : `node:${content.textContent}`;
      if (emptyRow === undefined || key !== emptyKey) {
        emptyRow = messageRow("tracker-table-empty", content);
        emptyKey = key;
      }
      wanted.push(emptyRow);
    } else {
      emptyRow = undefined;
      emptyKey = undefined;
    }

    // Move only what is out of place, so a row that stays where it is is never re-inserted.
    let cursor: ChildNode | null = tbody.firstChild;
    for (const tr of wanted) {
      if (tr === cursor) {
        cursor = cursor.nextSibling;
      } else {
        tbody.insertBefore(tr, cursor);
      }
    }
    while (cursor !== null) {
      const next: ChildNode | null = cursor.nextSibling;
      cursor.remove();
      cursor = next;
    }
    if (keepFocus === null || document.activeElement === keepFocus) return;
    if (keepFocus.isConnected) {
      keepFocus.focus();
    } else if (spot !== null) {
      // Its row changed and was rebuilt: the same control in the new row takes focus.
      findSpot(spot)?.focus();
    }
  }

  renderHeaders();
  renderBody();

  return {
    element: table,
    focusSpot() {
      const focused = document.activeElement;
      return focused instanceof HTMLElement && table.contains(focused) ? focusSpot(focused) : null;
    },
    restoreFocus(spot) {
      const target = spot === null ? null : findSpot(spot);
      if (target === null) return false;
      target.focus();
      return document.activeElement === target;
    },
    setRows(next) {
      rows = next;
      renderBody();
    },
    setError(content) {
      if (content === error) return;
      error = content;
      errorRow = undefined;
      renderBody();
    },
    sorting: () => sorting.map((each) => ({ ...each })),
    setSorting(next) {
      sorting = next.map((each) => ({ ...each }));
      renderHeaders();
      renderBody();
    },
    expanded: () => new Set(open),
    setBusy(busy) {
      if (busy) tbody.setAttribute("aria-busy", "true");
      else tbody.removeAttribute("aria-busy");
    },
  };
}
