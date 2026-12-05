"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { Menu } from "@base-ui/react/menu";
import { ArchiveRestore } from "lucide-react";
import {
  columnResizingFeature,
  columnSizingFeature,
  columnVisibilityFeature,
  createColumnHelper,
  createSortedRowModel,
  rowSelectionFeature,
  rowSortingFeature,
  sortFn_basic,
  sortFn_text,
  tableFeatures,
  useTable,
  type Header,
  type SortFn,
} from "@tanstack/react-table";
import { unarchiveContacts } from "@/app/dashboard/contacts/actions";
import { countryName } from "@/lib/address";
import { archiveDoneText, contactsLabel } from "@/lib/archive-copy";
import { sheetInviteAddresses, sheetName, type SheetRow } from "@/lib/contacts-sheet";
import { compareLastName, lastNameKey } from "@/lib/names";
import { ArchiveFailedAlert, runArchive } from "./archive-controls";

export type ArchivedSheetRow = SheetRow & { archivedAtIso: string; archivedAtLabel: string };

const LAST_NAME_COLUMN = "last_name";

const COLUMN_LABELS: Record<string, string> = {
  full_name: "Name",
  email: "Emails",
  city: "City",
  country_code: "Country",
  archived: "Archived",
};

const sortFn_lastName: SortFn<typeof features, ArchivedSheetRow> = (a, b, columnId) =>
  compareLastName(
    a.getValue(columnId) as { first: string; last: string },
    b.getValue(columnId) as { first: string; last: string },
  );

const features = tableFeatures({
  rowSortingFeature,
  sortedRowModel: createSortedRowModel(),
  sortFns: { basic: sortFn_basic, text: sortFn_text },
  rowSelectionFeature,
  columnVisibilityFeature,
  columnSizingFeature,
  columnResizingFeature,
});

const helper = createColumnHelper<typeof features, ArchivedSheetRow>();

const countryLabel = (row: SheetRow) =>
  row.values.country_code ? countryName(row.values.country_code) : (row.legacyCountry ?? "");

const columns = helper.columns([
  helper.display({ id: "select", size: 40, enableSorting: false, enableResizing: false }),
  helper.accessor((row) => sheetName(row.names).line, {
    id: "full_name",
    size: 230,
    minSize: 100,
    sortFn: "text",
  }),
  helper.accessor((row) => sheetInviteAddresses(row.values).primary ?? undefined, {
    id: "email",
    size: 210,
    minSize: 60,
    sortFn: "text",
    sortUndefined: "last",
  }),
  helper.accessor((row) => row.values.city || undefined, {
    id: "city",
    size: 110,
    minSize: 60,
    sortFn: "text",
    sortUndefined: "last",
  }),
  helper.accessor((row) => countryLabel(row) || undefined, {
    id: "country_code",
    size: 130,
    minSize: 60,
    sortFn: "text",
    sortUndefined: "last",
  }),
  helper.accessor((row) => row.archivedAtIso, {
    id: "archived",
    size: 130,
    minSize: 80,
    sortFn: "basic",
    sortDescFirst: true,
    enableResizing: false,
  }),
  helper.accessor((row) => lastNameKey(row.names), {
    id: LAST_NAME_COLUMN,
    sortFn: sortFn_lastName,
    sortUndefined: "last",
    enableResizing: false,
  }),
  helper.display({ id: "actions", size: 120, enableSorting: false, enableResizing: false }),
]);

const buttonClasses =
  "inline-flex h-8 items-center gap-1.5 rounded-lg border border-input bg-card px-3 text-sm font-medium text-foreground transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50";
const primaryButtonClasses =
  "inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/80 disabled:cursor-not-allowed disabled:opacity-50";
const smallButtonClasses =
  "inline-flex h-7 items-center gap-1.5 rounded-md border border-input bg-card px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50";
const cellClasses = "h-9 border-b border-border/60 px-2.5";
const dash = <span className="text-muted-foreground/50">—</span>;

type Done = { text: string } | null;
type Failure = { message: string; ids: string[]; label: string } | null;

export function ArchivedContactsTable({
  rows,
  empty,
}: {
  rows: ArchivedSheetRow[];
  empty: ReactNode;
}) {
  const [restoring, setRestoring] = useState(false);
  const [done, setDone] = useState<Done>(null);
  const [failure, setFailure] = useState<Failure>(null);

  const table = useTable(
    {
      features,
      columns,
      data: rows,
      getRowId: (row) => row.id,
      columnResizeMode: "onEnd",
      state: { columnVisibility: { [LAST_NAME_COLUMN]: false } },
    },
    (state) => ({
      sorting: state.sorting,
      rowSelection: state.rowSelection,
      columnSizing: state.columnSizing,
    }),
  );

  const sortedRows = table.getRowModel().rows;
  // Rows restored elsewhere drop out of `rows`; only count ticks still shown.
  const shown = new Set(rows.map((row) => row.id));
  const selectedIds = table
    .getSelectedRowModel()
    .rows.map((row) => row.id)
    .filter((id) => shown.has(id));
  const selectedCount = selectedIds.length;
  const sorting = table.state.sorting;
  const sortByLast = sorting[0]?.id === LAST_NAME_COLUMN;

  function restore(ids: string[], label: string) {
    if (restoring) return;
    setRestoring(true);
    setDone(null);
    setFailure(null);
    void (async () => {
      const run = await runArchive(unarchiveContacts, ids, { verb: "restore", label });
      setRestoring(false);
      if (!run.ok) {
        setFailure({ message: run.message, ids: run.remaining, label: run.label });
        return;
      }
      table.resetRowSelection(true);
      setDone({ text: archiveDoneText({ verb: "restore", label }) });
    })();
  }

  const restoreRow = (row: ArchivedSheetRow) => restore([row.id], row.names.fullName);

  const doneBanner = done ? (
    <p
      role="status"
      className="mt-4 rounded-lg border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-800 dark:border-green-900 dark:bg-green-950 dark:text-green-200"
    >
      {done.text}
    </p>
  ) : null;

  if (rows.length === 0) {
    return (
      <div>
        {doneBanner}
        {empty}
      </div>
    );
  }

  return (
    <div>
      {doneBanner}

      <div
        role="toolbar"
        aria-label="Archived contact actions"
        className={`mt-4 flex flex-wrap items-center gap-2 rounded-xl px-2 py-1.5 transition-colors ${
          selectedCount > 0 ? "bg-primary/10" : ""
        }`}
      >
        {selectedCount > 0 ? (
          <span className="px-1 text-sm font-medium text-foreground">{selectedCount} selected</span>
        ) : null}
        <button
          type="button"
          disabled={selectedCount === 0 || restoring}
          onClick={() => restore(selectedIds, contactsLabel(selectedCount))}
          className={selectedCount > 0 ? primaryButtonClasses : buttonClasses}
        >
          <ArchiveRestore aria-hidden="true" className="size-4" />
          Restore{selectedCount > 0 ? ` (${selectedCount})` : ""}
        </button>
        {selectedCount > 0 ? (
          <button
            type="button"
            onClick={() => table.resetRowSelection(true)}
            className={buttonClasses}
          >
            Clear selection
          </button>
        ) : null}
        <span className="flex-1" />
        <Menu.Root>
          <Menu.Trigger className={buttonClasses}>{sortByLast ? "Sort: Last name" : "Sort"}</Menu.Trigger>
          <Menu.Portal>
            <Menu.Positioner sideOffset={6} align="end" className="z-50 outline-none">
              <Menu.Popup className="min-w-44 rounded-lg border border-border bg-card p-1 text-sm text-foreground shadow-md outline-none">
                <Menu.RadioGroup
                  value={sortByLast ? "last_name" : sorting.length === 0 ? "default" : null}
                  onValueChange={(value: string) =>
                    table.setSorting(value === "last_name" ? [{ id: LAST_NAME_COLUMN, desc: false }] : [])
                  }
                >
                  {(
                    [
                      ["default", "First name"],
                      ["last_name", "Last name"],
                    ] as const
                  ).map(([value, label]) => (
                    <Menu.RadioItem
                      key={value}
                      value={value}
                      className="flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 outline-none select-none data-highlighted:bg-muted"
                    >
                      <span aria-hidden="true" className="flex size-4 items-center justify-center">
                        <Menu.RadioItemIndicator className="size-1.5 rounded-full bg-foreground" />
                      </span>
                      {label}
                    </Menu.RadioItem>
                  ))}
                </Menu.RadioGroup>
              </Menu.Popup>
            </Menu.Positioner>
          </Menu.Portal>
        </Menu.Root>
      </div>

      {failure ? (
        <ArchiveFailedAlert
          message={failure.message}
          busy={restoring}
          onRetry={() => restore(failure.ids, failure.label)}
        />
      ) : null}

      <div className="hidden md:block">
        <div className="mt-3 overflow-x-auto rounded-xl border border-border bg-card shadow-sm">
          <table
            aria-label="Archived contacts"
            className="w-full table-fixed border-separate border-spacing-0 text-sm"
            style={{ minWidth: table.getTotalSize() }}
          >
            <thead>
              {table.getHeaderGroups().map((group) => (
                <tr key={group.id}>
                  {group.headers.map((header) => (
                    <HeaderCell
                      key={header.id}
                      header={header}
                      flexible={
                        header.column.id === "full_name" &&
                        table.state.columnSizing.full_name === undefined
                      }
                      allSelected={table.getIsAllRowsSelected()}
                      onToggleAll={() => table.toggleAllRowsSelected()}
                    />
                  ))}
                </tr>
              ))}
            </thead>
            <tbody>
              {sortedRows.map((row) => {
                const original = row.original;
                const name = sheetName(original.names);
                const invites = sheetInviteAddresses(original.values);
                const selected = row.getIsSelected();
                return (
                  <tr
                    key={row.id}
                    className={`text-muted-foreground ${selected ? "[&>td]:bg-primary/5" : "hover:[&>td]:bg-muted/50"}`}
                  >
                    {row.getVisibleCells().map((cell) => {
                      switch (cell.column.id) {
                        case "select":
                          return (
                            <td key={cell.id} className={cellClasses}>
                              <input
                                type="checkbox"
                                aria-label={`Select ${original.names.fullName}`}
                                checked={selected}
                                onChange={() => row.toggleSelected()}
                                className="size-4 align-middle accent-primary"
                              />
                            </td>
                          );
                        case "full_name":
                          return (
                            <td key={cell.id} className={cellClasses}>
                              <span className="flex min-w-0 items-center gap-1.5">
                                <Link
                                  href={`/dashboard/contacts/${row.id}`}
                                  className="truncate font-medium text-foreground underline-offset-2 hover:underline"
                                >
                                  {name.line}
                                </Link>
                                {name.kids ? <span className="shrink-0">· {name.kids}</span> : null}
                              </span>
                            </td>
                          );
                        case "email":
                          return (
                            <td key={cell.id} className={`${cellClasses} py-1`}>
                              <span className="block truncate">{invites.primary ?? dash}</span>
                              {invites.partner ? (
                                <span className="block truncate">{invites.partner}</span>
                              ) : null}
                            </td>
                          );
                        case "city":
                          return (
                            <td key={cell.id} className={`${cellClasses} truncate`}>
                              {original.values.city || dash}
                            </td>
                          );
                        case "country_code":
                          return (
                            <td key={cell.id} className={`${cellClasses} truncate`}>
                              {countryLabel(original) || dash}
                            </td>
                          );
                        case "archived":
                          return (
                            <td key={cell.id} className={`${cellClasses} truncate whitespace-nowrap`}>
                              {original.archivedAtLabel}
                            </td>
                          );
                        default:
                          return (
                            <td key={cell.id} className={`${cellClasses} text-right`}>
                              <button
                                type="button"
                                aria-label={`Restore ${original.names.fullName}`}
                                disabled={restoring}
                                onClick={() => restoreRow(original)}
                                className={smallButtonClasses}
                              >
                                <ArchiveRestore aria-hidden="true" className="size-4" />
                                Restore
                              </button>
                            </td>
                          );
                      }
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      <ul
        aria-label="Archived contacts"
        className="mt-3 divide-y divide-border/60 overflow-hidden rounded-xl border border-border bg-card md:hidden"
      >
        {sortedRows.map((row) => {
          const original = row.original;
          const name = sheetName(original.names);
          const invites = sheetInviteAddresses(original.values);
          const emails = [invites.primary, invites.partner].filter(Boolean).join(" · ");
          return (
            <li key={row.id} className={`px-4 py-2 ${row.getIsSelected() ? "bg-primary/5" : ""}`}>
              <div className="flex min-h-14 items-center gap-3">
                <input
                  type="checkbox"
                  aria-label={`Select ${original.names.fullName}`}
                  checked={row.getIsSelected()}
                  onChange={() => row.toggleSelected()}
                  className="size-5 shrink-0 accent-primary"
                />
                <div className="min-w-0 flex-1">
                  <span className="flex items-start justify-between gap-2">
                    <Link
                      href={`/dashboard/contacts/${row.id}`}
                      className="min-w-0 text-sm font-medium text-foreground"
                    >
                      {name.line}
                      {name.kids ? <span className="font-normal text-muted-foreground"> · {name.kids}</span> : null}
                    </Link>
                    <button
                      type="button"
                      aria-label={`Restore ${original.names.fullName}`}
                      disabled={restoring}
                      onClick={() => restoreRow(original)}
                      className={`${smallButtonClasses} shrink-0`}
                    >
                      <ArchiveRestore aria-hidden="true" className="size-4" />
                      Restore
                    </button>
                  </span>
                  {emails ? (
                    <span className="mt-0.5 block text-xs break-all text-foreground/70">{emails}</span>
                  ) : null}
                  <span className="block truncate text-xs text-muted-foreground">
                    {original.place || "No address yet"}
                  </span>
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function HeaderCell({
  header,
  flexible,
  allSelected,
  onToggleAll,
}: {
  header: Header<typeof features, ArchivedSheetRow, unknown>;
  flexible: boolean;
  allSelected: boolean;
  onToggleAll: () => void;
}) {
  const column = header.column;
  const sorted = column.getIsSorted();
  return (
    <th
      scope="col"
      aria-sort={sorted === "asc" ? "ascending" : sorted === "desc" ? "descending" : undefined}
      style={{ width: flexible ? undefined : header.getSize() }}
      className="relative h-8 border-b border-border bg-secondary/40 px-2.5 text-left text-xs font-semibold tracking-wide text-muted-foreground uppercase"
    >
      {column.id === "select" ? (
        <input
          type="checkbox"
          aria-label="Select all archived contacts"
          checked={allSelected}
          onChange={onToggleAll}
          className="size-4 align-middle accent-primary"
        />
      ) : column.id === "actions" ? (
        <span className="sr-only">Actions</span>
      ) : (
        <button
          type="button"
          onClick={column.getToggleSortingHandler()}
          className="inline-flex max-w-full items-center gap-1 truncate uppercase hover:text-foreground"
        >
          {COLUMN_LABELS[column.id]}
          <span aria-hidden="true" className="text-[10px]">
            {sorted === "asc" ? "▲" : sorted === "desc" ? "▼" : ""}
          </span>
        </button>
      )}
      {column.getCanResize() ? (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={`Resize ${COLUMN_LABELS[column.id]}`}
          onMouseDown={header.getResizeHandler()}
          onTouchStart={header.getResizeHandler()}
          onDoubleClick={() => column.resetSize()}
          className="absolute top-1.5 right-0 bottom-1.5 w-1 cursor-col-resize touch-none rounded bg-border select-none hover:bg-primary/60"
        />
      ) : null}
    </th>
  );
}
