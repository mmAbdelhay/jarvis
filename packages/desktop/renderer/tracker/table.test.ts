// @vitest-environment jsdom
//
// The Tracker's table builder: the parts of TanStack Table PR Tracker's matrix, unassigned and
// cleanup tables used (sorting with aria-sort, expandable sub-rows) plus the empty and error rows,
// built with createElement. Rows are keyed, so a background reload keeps unchanged rows' nodes.
import { afterEach, describe, expect, it, vi } from "vitest";
import { compareAlphanumeric, compareText, createTable, type TableColumn } from "./table.js";

type Row = { id: string; title: string; score?: number; repos: string[] };

const COLUMNS: TableColumn<Row, string>[] = [
  {
    id: "expand",
    header: "Expand",
    headerHidden: true,
    expander: { label: (row, open) => `${open ? "Hide" : "Show"} ${row.id}` },
  },
  {
    id: "id",
    header: "ID",
    cell: (row) => row.id,
    sort: { value: (row) => row.id, compare: compareAlphanumeric },
  },
  {
    id: "title",
    header: "Title",
    cell: (row) => row.title,
    subCell: (repo) => repo,
    sort: { value: (row) => row.title, compare: compareText },
  },
  { id: "repos", header: "Repos", cell: (row) => row.repos.join(",") },
  {
    id: "score",
    header: "Score",
    cell: (row) => (row.score === undefined ? "" : String(row.score)),
    sort: { value: (row) => row.score, descFirst: true },
  },
];

const ROWS: Row[] = [
  { id: "F-10", title: "beta", score: 1, repos: ["a"] },
  { id: "F-2", title: "Alpha", repos: [] },
  { id: "F-1", title: "gamma", score: 5, repos: ["a", "b"] },
];

function mount(over: Partial<Parameters<typeof createTable<Row, string>>[0]> = {}) {
  const table = createTable<Row, string>({
    columns: COLUMNS,
    rowId: (row) => row.id,
    subRows: (row) => row.repos,
    empty: () => "Nothing here",
    ...over,
  });
  document.body.append(table.element);
  return table;
}

const header = (id: string): HTMLTableCellElement => {
  const th = document.querySelector<HTMLTableCellElement>(`th[data-column="${id}"]`);
  if (th === null) throw new Error(`no header ${id}`);
  return th;
};
const sortButton = (id: string): HTMLButtonElement =>
  header(id).querySelector("button") as HTMLButtonElement;
const ids = (): string[] =>
  [...document.querySelectorAll<HTMLTableRowElement>("tbody tr.tracker-table-row")].map(
    (tr) => tr.dataset.rowId ?? "",
  );
const rowNode = (id: string): HTMLTableRowElement =>
  document.querySelector(`tr.tracker-table-row[data-row-id="${id}"]`) as HTMLTableRowElement;
const expandButton = (id: string): HTMLButtonElement | null =>
  rowNode(id).querySelector("button.tracker-table-expand");

afterEach(() => {
  document.body.replaceChildren();
});

describe("the table's headers", () => {
  it("labels each column, keeping a hidden header for screen readers", () => {
    mount().setRows(ROWS);

    const labels = [...document.querySelectorAll("thead th")].map((th) => th.textContent);
    expect(labels).toEqual(["Expand", "ID", "Title", "Repos", "Score"]);
    expect(header("expand").querySelector(".sr-only")?.textContent).toBe("Expand");
    expect(header("id").getAttribute("scope")).toBe("col");
  });

  it("gives sortable columns a button, and no column aria-sort while unsorted", () => {
    mount().setRows(ROWS);

    expect(header("id").hasAttribute("aria-sort")).toBe(false);
    expect(sortButton("id").type).toBe("button");
    expect(header("repos").hasAttribute("aria-sort")).toBe(false);
    expect(header("repos").querySelector("button")).toBeNull();
  });

  it("takes a node as a header, in a sort button too", () => {
    const name = (text: string): HTMLElement => {
      const node = document.createElement("bdi");
      node.dir = "ltr";
      node.textContent = text;
      return node;
    };
    mount({
      columns: [
        { id: "plain", header: name("plain"), cell: (row) => row.id },
        { id: "hidden", header: name("hidden"), headerHidden: true, cell: (row) => row.id },
        {
          id: "sorted",
          header: name("sorted"),
          cell: (row) => row.id,
          sort: { value: (row) => row.id },
        },
      ],
    }).setRows(ROWS);

    expect(header("plain").querySelector('bdi[dir="ltr"]')?.textContent).toBe("plain");
    expect(header("hidden").querySelector('.sr-only bdi[dir="ltr"]')?.textContent).toBe("hidden");
    expect(sortButton("sorted").querySelector('bdi[dir="ltr"]')?.textContent).toBe("sorted");
  });
});

describe("focus across tables", () => {
  it("says where focus is, by row and column id, and puts it there in another table", () => {
    const first = mount();
    first.setRows(ROWS);
    expandButton("F-1")?.click();
    const link = (row: Row): HTMLElement => {
      const a = document.createElement("a");
      a.href = "#";
      a.textContent = row.title;
      return a;
    };
    const columns: TableColumn<Row, string>[] = [
      { id: "title", header: "Title", cell: link },
      { id: "id", header: "ID", cell: (row) => row.id },
    ];
    expect(first.focusSpot()).toBeNull();

    // A cell control: its row and column, whatever the column's place.
    const titleCell = rowNode("F-10").querySelectorAll("td")[2] as HTMLElement;
    const focusable = document.createElement("button");
    titleCell.append(focusable);
    focusable.focus();
    const spot = first.focusSpot();
    expect(spot).toMatchObject({ row: "F-10", column: "title" });

    first.element.remove();
    const second = mount({ columns });
    second.setRows(ROWS);
    expect(second.restoreFocus(spot)).toBe(true);
    expect(document.activeElement?.textContent).toBe("beta");
    expect(second.restoreFocus({ row: "F-404", column: "title", index: 0 })).toBe(false);
    expect(second.restoreFocus(null)).toBe(false);
  });

  it("says a focused sort button by its column", () => {
    const table = mount();
    table.setRows(ROWS);
    sortButton("title").focus();
    const spot = table.focusSpot();
    expect(spot).toMatchObject({ column: "title" });
    expect(spot).not.toHaveProperty("row");

    table.element.remove();
    const other = mount();
    expect(other.restoreFocus(spot)).toBe(true);
    expect(document.activeElement).toBe(sortButton("title"));
  });
});

describe("sorting", () => {
  it("sorts ascending, then descending, then not at all, saying so in aria-sort", () => {
    const onSortingChange = vi.fn();
    const table = mount({ onSortingChange });
    table.setRows(ROWS);
    expect(ids()).toEqual(["F-10", "F-2", "F-1"]);

    sortButton("id").click();
    expect(ids()).toEqual(["F-1", "F-2", "F-10"]);
    expect(header("id").getAttribute("aria-sort")).toBe("ascending");
    expect(onSortingChange).toHaveBeenLastCalledWith([{ id: "id", desc: false }]);

    sortButton("id").click();
    expect(ids()).toEqual(["F-10", "F-2", "F-1"]);
    expect(header("id").getAttribute("aria-sort")).toBe("descending");

    sortButton("id").click();
    expect(ids()).toEqual(["F-10", "F-2", "F-1"]);
    expect(header("id").hasAttribute("aria-sort")).toBe(false);
    expect(table.sorting()).toEqual([]);
  });

  it("sorts text without regard to case", () => {
    mount().setRows(ROWS);
    sortButton("title").click();
    expect(ids()).toEqual(["F-2", "F-10", "F-1"]);
  });

  it("starts a descending-first column descending, with missing values last both ways", () => {
    mount().setRows(ROWS);

    sortButton("score").click();
    expect(header("score").getAttribute("aria-sort")).toBe("descending");
    expect(ids()).toEqual(["F-1", "F-10", "F-2"]);

    sortButton("score").click();
    expect(ids()).toEqual(["F-10", "F-1", "F-2"]);
  });

  it("sorts by one column on a click, and adds a column on a shift-click", () => {
    const table = mount();
    table.setRows([
      { id: "F-3", title: "same", score: 1, repos: [] },
      { id: "F-1", title: "same", score: 2, repos: [] },
      { id: "F-2", title: "other", score: 1, repos: [] },
    ]);

    sortButton("title").click();
    sortButton("id").dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }));
    expect(table.sorting()).toEqual([
      { id: "title", desc: false },
      { id: "id", desc: false },
    ]);
    expect(ids()).toEqual(["F-2", "F-1", "F-3"]);

    sortButton("score").click();
    expect(table.sorting()).toEqual([{ id: "score", desc: true }]);
  });

  it("puts aria-sort on the primary column only, and a priority number on the others", () => {
    const table = mount({
      sorting: [
        { id: "title", desc: false },
        { id: "id", desc: true },
        { id: "score", desc: true },
      ],
    });
    table.setRows(ROWS);

    expect(header("title").getAttribute("aria-sort")).toBe("ascending");
    expect(header("id").hasAttribute("aria-sort")).toBe(false);
    expect(header("score").hasAttribute("aria-sort")).toBe(false);
    const priority = (id: string): string | null | undefined =>
      header(id).querySelector(".tracker-table-sort-priority")?.textContent;
    expect(priority("title")).toBeUndefined();
    expect(priority("id")).toBe("2");
    expect(priority("score")).toBe("3");
    expect(header("id").querySelector(".tracker-table-sort-priority")?.classList).toContain(
      "sr-only",
    );

    table.setSorting([{ id: "id", desc: true }]);
    expect(header("id").getAttribute("aria-sort")).toBe("descending");
    expect(priority("id")).toBeUndefined();
    expect(header("title").hasAttribute("aria-sort")).toBe(false);
  });

  it("starts from the sorting the caller kept, and takes a new one", () => {
    const table = mount({ sorting: [{ id: "id", desc: true }] });
    table.setRows(ROWS);
    expect(ids()).toEqual(["F-10", "F-2", "F-1"]);
    expect(header("id").getAttribute("aria-sort")).toBe("descending");

    table.setSorting([{ id: "title", desc: false }]);
    expect(ids()).toEqual(["F-2", "F-10", "F-1"]);
    expect(header("id").hasAttribute("aria-sort")).toBe(false);
  });

  it("keeps the header button, and focus on it, across a sort", () => {
    mount().setRows(ROWS);
    const button = sortButton("id");
    button.focus();

    button.click();

    expect(sortButton("id")).toBe(button);
    expect(document.activeElement).toBe(button);
  });

  it("keeps each row's node when it only moves", () => {
    mount().setRows(ROWS);
    const before = rowNode("F-1");
    sortButton("id").click();
    expect(rowNode("F-1")).toBe(before);
  });
});

describe("rows across reloads", () => {
  it("keeps an unchanged row's node and rebuilds a changed one", () => {
    const table = mount();
    table.setRows(ROWS);
    const kept = rowNode("F-10");
    const changed = rowNode("F-2");

    table.setRows([ROWS[0] as Row, { ...(ROWS[1] as Row), title: "Alpha 2" }, ROWS[2] as Row]);

    expect(rowNode("F-10")).toBe(kept);
    expect(rowNode("F-2")).not.toBe(changed);
    expect(rowNode("F-2").textContent).toContain("Alpha 2");
  });

  it("keys rows by the caller's rowKey when given", () => {
    const table = mount({ rowKey: (row) => row.id });
    table.setRows(ROWS);
    const kept = rowNode("F-2");
    table.setRows([ROWS[0] as Row, { ...(ROWS[1] as Row), title: "changed" }, ROWS[2] as Row]);
    expect(rowNode("F-2")).toBe(kept);
  });

  it("keeps focus inside a row that stays", () => {
    const table = createTable<Row, string>({
      columns: [
        {
          id: "title",
          header: "Title",
          cell: (row) => {
            const link = document.createElement("a");
            link.href = "#";
            link.textContent = row.title;
            return link;
          },
        },
      ],
      rowId: (row) => row.id,
    });
    document.body.append(table.element);
    table.setRows(ROWS);
    const link = rowNode("F-1").querySelector("a") as HTMLAnchorElement;
    link.focus();

    table.setRows([ROWS[2] as Row, ROWS[0] as Row]);

    expect(document.activeElement).toBe(link);
  });

  it("puts focus back on the same control when the row holding it is rebuilt", () => {
    const table = createTable<Row, string>({
      columns: [
        { id: "id", header: "ID", cell: (row) => row.id },
        {
          id: "actions",
          header: "Actions",
          cell: (row) => {
            const box = document.createElement("span");
            for (const name of ["open", "copy"]) {
              const button = document.createElement("button");
              button.type = "button";
              button.textContent = `${name} ${row.title}`;
              box.append(button);
            }
            return box;
          },
        },
        {
          id: "link",
          header: "Link",
          cell: (row) => {
            const box = document.createElement("span");
            // The rebuilt row gains a control before the link: its index no longer finds it.
            if (row.title === "gamma 2") box.append(document.createElement("button"));
            const link = document.createElement("a");
            link.href = "#";
            link.dataset.focusKey = "feature-link";
            link.textContent = row.title;
            box.append(link);
            return box;
          },
        },
      ],
      rowId: (row) => row.id,
    });
    document.body.append(table.element);
    table.setRows(ROWS);
    const copy = rowNode("F-2").querySelectorAll("button")[1] as HTMLButtonElement;
    copy.focus();

    table.setRows([ROWS[0] as Row, { ...(ROWS[1] as Row), title: "Alpha 2" }, ROWS[2] as Row]);

    expect(copy.isConnected).toBe(false);
    expect(document.activeElement?.textContent).toBe("copy Alpha 2");
    expect(rowNode("F-2").contains(document.activeElement)).toBe(true);

    // A data-focus-key finds its element even when the cell's controls moved.
    (rowNode("F-1").querySelector("a") as HTMLAnchorElement).focus();
    table.setRows([ROWS[0] as Row, ROWS[1] as Row, { ...(ROWS[2] as Row), title: "gamma 2" }]);
    expect(document.activeElement?.textContent).toBe("gamma 2");
    expect((document.activeElement as HTMLElement).dataset.focusKey).toBe("feature-link");
  });

  it("puts hostile text in as text", () => {
    mount().setRows([{ id: "F-9", title: "<img src=x onerror=alert(1)>", repos: [] }]);
    expect(document.querySelector("tbody img")).toBeNull();
    expect(rowNode("F-9").textContent).toContain("<img src=x onerror=alert(1)>");
  });

  it("marks the body busy while it updates", () => {
    const table = mount();
    table.setBusy(true);
    expect(document.querySelector("tbody")?.getAttribute("aria-busy")).toBe("true");
    table.setBusy(false);
    expect(document.querySelector("tbody")?.hasAttribute("aria-busy")).toBe(false);
  });
});

describe("sub-rows", () => {
  it("offers the toggle only on rows that have sub-rows", () => {
    mount().setRows(ROWS);

    expect(expandButton("F-2")).toBeNull();
    const button = expandButton("F-1") as HTMLButtonElement;
    expect(button.type).toBe("button");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(button.getAttribute("aria-label")).toBe("Show F-1");
    expect(button.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
  });

  it("opens and closes a row's sub-rows, keeping focus on the toggle", () => {
    const onExpandedChange = vi.fn();
    mount({ onExpandedChange }).setRows(ROWS);
    const button = expandButton("F-1") as HTMLButtonElement;
    button.focus();

    button.click();

    const subs = [...document.querySelectorAll<HTMLTableRowElement>("tr.tracker-table-subrow")];
    expect(subs.map((tr) => tr.dataset.parentId)).toEqual(["F-1", "F-1"]);
    expect(subs.map((tr) => tr.cells[2]?.textContent)).toEqual(["a", "b"]);
    // Columns without a sub-row cell are blank, and every row has a cell per column.
    expect(subs[0]?.cells[1]?.textContent).toBe("");
    expect(subs[0]?.cells.length).toBe(COLUMNS.length);
    expect(rowNode("F-1").nextElementSibling).toBe(subs[0]);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(button.getAttribute("aria-label")).toBe("Hide F-1");
    expect(document.activeElement).toBe(button);
    const changed = onExpandedChange.mock.lastCall?.[0] as Set<string> | undefined;
    expect([...(changed ?? [])]).toEqual(["F-1"]);

    button.click();
    expect(document.querySelectorAll("tr.tracker-table-subrow")).toHaveLength(0);
    expect(button.getAttribute("aria-expanded")).toBe("false");
  });

  it("keeps open rows open across a reload and a sort, sub-rows under their row", () => {
    const table = mount({ expanded: ["F-10"] });
    table.setRows(ROWS);
    expect(document.querySelectorAll("tr.tracker-table-subrow")).toHaveLength(1);

    table.setRows([...ROWS]);
    sortButton("id").click();

    const sub = document.querySelector("tr.tracker-table-subrow");
    expect(rowNode("F-10").nextElementSibling).toBe(sub);
    expect(table.expanded().has("F-10")).toBe(true);
  });

  it("decorates each new sub-row with its sub and row", () => {
    mount({
      expanded: ["F-1"],
      decorateSubRow: (tr, repo, row) => {
        tr.dataset.repo = `${row.id}:${repo}`;
      },
    }).setRows(ROWS);

    expect(
      [...document.querySelectorAll<HTMLElement>("tr.tracker-table-subrow")].map(
        (tr) => tr.dataset.repo,
      ),
    ).toEqual(["F-1:a", "F-1:b"]);
  });
});

describe("letting go of rows", () => {
  it("reports each row and sub-row node it drops for good, and none it keeps", () => {
    const onDrop = vi.fn();
    const table = mount({ expanded: ["F-1"], onDrop });
    table.setRows(ROWS);
    const kept = rowNode("F-10");
    const changed = rowNode("F-1");
    const subs = [...document.querySelectorAll("tr.tracker-table-subrow")];

    table.setRows([ROWS[0] as Row, { ...(ROWS[2] as Row), title: "Gamma" }]);
    // F-1 rebuilt (with its open sub-rows), F-2 gone; F-10 untouched.
    expect(onDrop.mock.calls.map(([tr]) => tr)).toEqual([changed, ...subs, expect.anything()]);
    expect(onDrop.mock.calls.map(([tr]) => tr)).not.toContain(kept);
    onDrop.mockClear();

    (expandButton("F-1") as HTMLButtonElement).click();
    expect(onDrop).toHaveBeenCalledTimes(2);
    expect(onDrop.mock.calls.every(([tr]) => tr.classList.contains("tracker-table-subrow"))).toBe(
      true,
    );
  });
});

describe("empty and error rows", () => {
  it("shows one empty row across every column with no rows", () => {
    const table = mount();
    table.setRows([]);

    const empty = document.querySelector("tr.tracker-table-empty td") as HTMLTableCellElement;
    expect(empty.colSpan).toBe(COLUMNS.length);
    expect(empty.textContent).toBe("Nothing here");

    table.setRows(ROWS);
    expect(document.querySelector("tr.tracker-table-empty")).toBeNull();
  });

  it("shows an error row above the rows it keeps, and takes it away", () => {
    const table = mount();
    table.setRows(ROWS);
    const error = document.createElement("div");
    error.textContent = "Couldn't load";

    table.setError(error);
    const row = document.querySelector("tbody tr") as HTMLTableRowElement;
    expect(row.classList.contains("tracker-table-error")).toBe(true);
    expect(row.cells[0]?.colSpan).toBe(COLUMNS.length);
    expect(row.textContent).toBe("Couldn't load");
    expect(ids()).toEqual(["F-10", "F-2", "F-1"]);

    table.setError(null);
    expect(document.querySelector("tr.tracker-table-error")).toBeNull();
  });

  it("rebuilds the empty row when what it says changes, and keeps it when it does not", () => {
    let message = "Nothing here";
    const table = mount({ empty: () => message });
    table.setRows([]);
    const first = document.querySelector("tr.tracker-table-empty");

    table.setRows([]);
    expect(document.querySelector("tr.tracker-table-empty")).toBe(first);

    message = "No feature matches the filter";
    table.setRows([]);
    expect(document.querySelector("tr.tracker-table-empty td")?.textContent).toBe(
      "No feature matches the filter",
    );
  });

  it("shows the error row instead of the empty row", () => {
    const table = mount();
    table.setRows([]);
    table.setError(document.createTextNode("boom"));
    expect(document.querySelector("tr.tracker-table-empty")).toBeNull();
    expect(document.querySelector("tr.tracker-table-error")?.textContent).toBe("boom");
  });
});

// TanStack Table v9.3.1's sortFn_text and sortFn_alphanumeric (table-core
// dist/features/row-sorting/sortFns.js), which PT's tables used: lower-case, then UTF-16 code
// units — no locale, so accents sort after z and punctuation by its code point. Every expected
// value below is what TanStack 9.3.1's own functions return for the same pair.
describe("TanStack's text and alphanumeric comparators", () => {
  it("compares text lower-cased, by code unit", () => {
    expect(compareText("a", "A")).toBe(0);
    expect(compareText("B", "a")).toBe(1);
    expect(compareText("é", "f")).toBe(1);
    expect(compareText("a-b", "a_b")).toBe(-1);
    expect(compareText("Zeta", "alpha")).toBe(1);
    expect(compareText(10, 9)).toBe(-1);
    expect(compareText(Number.NaN, "")).toBe(0);
  });

  it("compares alphanumerically in chunks: numbers by value, after text", () => {
    expect(compareAlphanumeric("F-2", "F-10")).toBe(-1);
    expect(compareAlphanumeric("f-2", "F-2")).toBe(0);
    expect(compareAlphanumeric("a1", "a01")).toBe(0);
    expect(compareAlphanumeric("10", "a")).toBe(1);
    expect(compareAlphanumeric("é1", "e1")).toBe(1);
    expect(compareAlphanumeric("a", "a1")).toBe(-1);
    expect(compareAlphanumeric("a.b", "a-b")).toBe(1);
    expect(compareAlphanumeric(10, 9)).toBe(1);
    // Past 15 digits TanStack falls back to parseInt, so numbers beyond 2^53 tie as there.
    expect(compareAlphanumeric("x1234567890123456", "x1234567890123457")).toBe(-1);
    expect(compareAlphanumeric("x12345678901234567", "x12345678901234568")).toBe(0);
  });
});
