import { CellChange, CellContent, EditableColumn } from "@elements/ui/data-grid";
import {
  Account,
  AccountKind,
  EquationColumn,
  EquationSide,
  GridRow,
  JournalLine,
  Sides,
  accountLabel,
  effectCents,
  equationColumn,
  equationSide,
  kindOf,
  sidesOfEffect,
  toCents,
  toDisplay,
  toDollars,
  toLine,
} from "./models";

export function sideOf(accounts: Account[], line: JournalLine): EquationSide {
  return equationSide(kindOf(accounts, line.accountId));
}

/**
 * The account a new line starts on. The first line of a transaction is an
 * asset, since a transaction starts from what changed in what you have. A
 * later line is income, since most transactions earn.
 */
export function defaultAccount(accounts: Account[], lines: JournalLine[]): Account | undefined {
  if (lines.length === 0) {
    return accounts.find((account) => account.kind === AccountKind.Asset);
  }

  return accounts.find((account) => account.kind === AccountKind.Income);
}

/** What a line does to its side of the equation, in cents. */
export function lineEffectCents(accounts: Account[], line: JournalLine): number {
  const sides = { debitCents: line.debitCents, creditCents: line.creditCents };

  return effectCents(kindOf(accounts, line.accountId), sides);
}

export function linesOn(accounts: Account[], lines: JournalLine[], side: EquationSide): JournalLine[] {
  const onSide = lines.filter((line) => sideOf(accounts, line) === side);

  return onSide.sort((a, b) => +a.createdAt - +b.createdAt);
}

export function totalCents(accounts: Account[], lines: JournalLine[], side: EquationSide): number {
  const onSide = linesOn(accounts, lines, side);

  return onSide.reduce((sum, line) => sum + lineEffectCents(accounts, line), 0);
}

/** How much of the change in assets has no line explaining it yet, in cents. */
export function unexplainedCents(accounts: Account[], lines: JournalLine[]): number {
  return totalCents(accounts, lines, "assets") - totalCents(accounts, lines, "claims");
}

/**
 * The three usual ways to write one entry. equation puts each amount under
 * Assets, Liabilities or Equity. debitCredit is the bookkeeper's form, a
 * debit column and a credit column. signed is one column where a debit is
 * positive and a credit negative, so the entry adds up to zero.
 */
export type ViewMode = "equation" | "debitCredit" | "signed";

/* The ids of the two rows of the grid that are not lines of the
   transaction: the row that adds an entry, and the totals row under it. */
export const ADD = "add";

export const TOTAL = "total";

const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

/* Accounting notation: a negative amount is written in parentheses. */
const accountingDollars = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  currencySign: "accounting",
});

export function isTotal(row: GridRow): boolean {
  return row.id === TOTAL;
}

export function isAdd(row: GridRow): boolean {
  return row.id === ADD;
}

export function isLine(row: GridRow): boolean {
  return !isTotal(row) && !isAdd(row);
}

/** The line as it is with a debit or a credit, in whole cents. */
export function withSides(line: JournalLine, sides: Sides): JournalLine {
  return {
    ...line,
    debitCents: sides.debitCents,
    creditCents: sides.creditCents,
  };
}

/** The line as it is with an effect, in cents, on its column of the equation. */
export function withEffect(accounts: Account[], line: JournalLine, cents: number): JournalLine {
  const kind = kindOf(accounts, line.accountId);

  return withSides(line, sidesOfEffect(kind, cents));
}

/* A new account keeps what the view shows. In the equation view that is the
   amount, so $30.00 moved to an account in another column is $30.00 there.
   In the other views it is the debit or the credit. */
function withAccount(
  accounts: Account[],
  line: JournalLine,
  change: CellChange<GridRow>,
  mode: ViewMode,
): JournalLine {
  const moved = { ...line, accountId: String(change.value) };

  if (mode !== "equation") {
    return moved;
  }

  const before = { ...line, accountId: String(change.previous) };

  return withEffect(accounts, moved, lineEffectCents(accounts, before));
}

/* A typed debit clears the credit, and a typed credit the debit. Clearing
   one leaves the other as it was. */
function withTypedSide(line: JournalLine, key: string, cents: number): JournalLine {
  if (key === "debit") {
    const creditCents = cents > 0 ? 0 : line.creditCents;

    return withSides(line, { debitCents: cents, creditCents });
  }

  const debitCents = cents > 0 ? 0 : line.debitCents;

  return withSides(line, { debitCents, creditCents: cents });
}

/**
 * The journal line a committed cell edit asks for, in any of the three
 * views. The grid shows and edits dollars, and the typed amount becomes
 * whole cents here.
 */
export function editedLine(accounts: Account[], change: CellChange<GridRow>, mode: ViewMode): JournalLine {
  const line = toLine(change.row);

  if (change.key === "accountId") {
    return withAccount(accounts, line, change, mode);
  }

  const cents = toCents(Number(change.value ?? 0));

  if (change.key === "debit" || change.key === "credit") {
    return withTypedSide(line, change.key, Math.abs(cents));
  }

  if (change.key === "net") {
    return withSides(line, { debitCents: Math.max(cents, 0), creditCents: Math.max(-cents, 0) });
  }

  return withEffect(accounts, line, cents);
}

/* The total of one column, added up in cents and written as dollars for
   its cell. */
function columnTotal(
  accounts: Account[],
  lines: JournalLine[],
  column: EquationColumn,
): number {
  let cents = 0;

  for (const line of lines) {
    if (equationColumn(kindOf(accounts, line.accountId)) === column) {
      cents += lineEffectCents(accounts, line);
    }
  }

  return toDollars(cents);
}

function totalRow(accounts: Account[], lines: JournalLine[]): GridRow {
  const debitCents = lines.reduce((sum, line) => sum + line.debitCents, 0);
  const creditCents = lines.reduce((sum, line) => sum + line.creditCents, 0);

  return {
    id: TOTAL,
    assets: columnTotal(accounts, lines, "assets"),
    liabilities: columnTotal(accounts, lines, "liabilities"),
    equity: columnTotal(accounts, lines, "equity"),
    debit: toDollars(debitCents),
    credit: toDollars(creditCents),
    net: toDollars(debitCents - creditCents),
    offByCents: unexplainedCents(accounts, lines),
  };
}

/* A bookkeeper lists the debits of an entry before its credits. */
function debitsFirst(lines: JournalLine[]): JournalLine[] {
  const debits = lines.filter((line) => line.debitCents > 0);
  const others = lines.filter((line) => !(line.debitCents > 0));

  return [...debits, ...others];
}

/**
 * The rows of the grid: the lines of the transaction with their amounts in
 * dollars, a row that adds an entry, then one row with the total of each
 * column. locked is true for a posted transaction, which cannot be changed.
 */
export function sheetRows(
  accounts: Account[],
  lines: JournalLine[],
  mode: ViewMode,
  locked: boolean = false,
): GridRow[] {
  const add = { id: ADD };

  if (lines.length === 0) {
    return locked ? [] : [add];
  }

  let ordered = lines;

  if (mode !== "equation") {
    ordered = debitsFirst(lines);
  }

  const shown = ordered.map((line) => toDisplay(accounts, line));

  // A posted transaction takes no more entries, so it has no row to add one.
  if (locked) {
    return [...shown, totalRow(accounts, lines)];
  }

  return [...shown, add, totalRow(accounts, lines)];
}

function balanceMark(total: GridRow): CellContent {
  if (total.offByCents === 0) {
    return { text: "Balanced", icon: "check" };
  }

  return { text: `Off by ${dollars.format(Math.abs(total.offByCents) / 100)}`, icon: "alert-circle" };
}

function accountCell(accounts: Account[], row: GridRow): CellContent {
  if (isAdd(row)) {
    return { text: "Add entry", icon: "plus", muted: true };
  }

  /* The totals row has no label: the double rule above it says what it is.
     Its first cell says whether the totals balance. */
  if (isTotal(row)) {
    return balanceMark(row);
  }

  const account = accounts.find((each) => each.id === row.accountId);

  if (!account) {
    return { text: "" };
  }

  return { text: accountLabel(account) };
}

/* An amount in accounting notation. A cell with no amount is blank, and so
   is a zero debit or credit, since a line is one or the other. */
function amountCell(row: GridRow, key: string): string {
  const value = row[key];

  if (value === null || value === undefined) {
    return "";
  }

  const isSide = key === "debit" || key === "credit";

  if (isSide && value === 0 && isLine(row)) {
    return "";
  }

  return accountingDollars.format(value);
}

function amountColumn(
  key: string,
  header: string,
  editable: (row: GridRow) => boolean,
): EditableColumn<GridRow> {
  return {
    key,
    header,
    type: "currency",
    align: "center",
    size: 160,
    cell: (row: GridRow) => amountCell(row, key),
    editable: (row: GridRow) => isLine(row) && editable(row),
  };
}

/* A narrow column holding one sign. The header row and the totals row both
   show it, so each reads as an equation. */
function signColumn(id: string, sign: string): EditableColumn<GridRow> {
  return {
    id,
    header: sign,
    align: "center",
    size: 48,
    cellSelection: false,
    value: (row: GridRow) => (isTotal(row) ? sign : ""),
  };
}

function equationAmount(
  accounts: Account[],
  column: EquationColumn,
  header: string,
  locked: boolean,
): EditableColumn<GridRow> {
  return amountColumn(column, header, (row) => {
    return !locked && equationColumn(kindOf(accounts, row.accountId)) === column;
  });
}

function amountColumns(accounts: Account[], mode: ViewMode, locked: boolean): EditableColumn<GridRow>[] {
  if (mode === "debitCredit") {
    return [
      amountColumn("debit", "Debit", () => !locked),
      signColumn("equals", "="),
      amountColumn("credit", "Credit", () => !locked),
    ];
  }

  if (mode === "signed") {
    return [amountColumn("net", "Debit +  Credit −", () => !locked)];
  }

  return [
    equationAmount(accounts, "assets", "Assets", locked),
    signColumn("equals", "="),
    equationAmount(accounts, "liabilities", "Liabilities", locked),
    signColumn("plus", "+"),
    equationAmount(accounts, "equity", "Equity", locked),
  ];
}

export function sheetColumns(
  accounts: Account[],
  mode: ViewMode,
  locked: boolean = false,
): EditableColumn<GridRow>[] {
  const accountOptions = accounts.map((account) => ({
    value: account.id,
    label: accountLabel(account),
  }));

  const account: EditableColumn<GridRow> = {
    key: "accountId",
    header: "Account",
    size: 260,
    options: accountOptions,
    cell: (row: GridRow) => accountCell(accounts, row),
    editable: (row: GridRow) => !locked && isLine(row),
    editor: "select",
    rowHeader: true,
  };

  return [account, ...amountColumns(accounts, mode, locked)];
}
