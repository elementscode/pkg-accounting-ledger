import { Account, JournalLine, toDollars } from "./models";
import {
  PeriodChoice,
  StatementRow,
  Statements,
  balanceRows,
  cashRows,
  incomeRows,
  periodChoices,
  statementsOf,
} from "./statement-rows";
import { DateRange } from "./statements";

/** How long each column of a comparison covers: a month or a quarter. */
export type CompareSpan = "month" | "quarter";

/** The id of the column that totals the periods. */
export const TOTAL = "total";

/** One column of a comparison: a period, or the total of every period. */
export interface ComparisonColumn {
  id: string;
  label: string;
}

/** One amount of a comparison: a row of a statement in one period. */
export interface ComparisonCell {
  id: string;
  amount: string;

  /** The journal url of the entries behind the amount, or "" for none. */
  href: string;

  /** Whether the cell is in the column that totals the periods. */
  total: boolean;
}

/** One row of a statement with its amount in each column. */
export interface ComparisonRow {
  id: string;
  label: string;
  level: StatementRow["level"];
  cells: ComparisonCell[];
}

/** One statement drawn with a column for each period, to read across. */
export interface Comparison {
  columns: ComparisonColumn[];
  rows: ComparisonRow[];
}

/* One period's statement, before the periods are lined up row by row. */
interface StatementColumn extends ComparisonColumn {
  rows: StatementRow[];
}

/* A column holds twelve months side by side, so an amount is rounded to
   whole dollars. A negative amount is written in parentheses. */
const wholeDollars = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  currencySign: "accounting",
  maximumFractionDigits: 0,
});

/** The span a comparison url asks for, or months. */
export function parseCompareSpan(value: unknown): CompareSpan {
  if (value === "quarter") {
    return "quarter";
  }

  return "month";
}

/** The comparison url of a span, which a reload or a link opens again. */
export function compareUrl(span: CompareSpan, path: string = "/ledger"): string {
  if (span === "month") {
    return `${path}/statements/compare`;
  }

  return `${path}/statements/compare?span=${span}`;
}

/**
 * The rows of every column in the order a statement lists them, each row
 * once. A period leaves out an account with no amount in it, so a row that
 * only a later period has is placed after the row it follows there.
 */
function rowOrder(columns: StatementColumn[]): StatementRow[] {
  const order: StatementRow[] = [];

  for (const column of columns) {
    let after = -1;

    for (const row of column.rows) {
      const at = order.findIndex((placed) => placed.id === row.id);

      if (at === -1) {
        after += 1;
        order.splice(after, 0, row);
      } else {
        after = at;
      }
    }
  }

  return order;
}

function cell(column: StatementColumn, row: StatementRow): ComparisonCell {
  const found = column.rows.find((each) => each.id === row.id);
  const id = `${column.id} ${row.id}`;
  const total = column.id === TOTAL;

  if (row.level === "heading") {
    return { id, amount: "", href: "", total };
  }

  // An account with no amount in the period reads as zero.
  if (!found) {
    return { id, amount: wholeDollars.format(0), href: "", total };
  }

  return {
    id,
    amount: wholeDollars.format(toDollars(found.cents)),
    href: found.href,
    total,
  };
}

function lineUp(columns: StatementColumn[]): Comparison {
  const rows = rowOrder(columns).map((row) => ({
    id: row.id,
    label: row.label,
    level: row.level,
    cells: columns.map((column) => cell(column, row)),
  }));

  return {
    columns: columns.map((column) => ({ id: column.id, label: column.label })),
    rows,
  };
}

/* The days from the first period to the last, which the total column covers. */
function allOf(choices: PeriodChoice[]): DateRange | undefined {
  const first = choices.at(0);
  const last = choices.at(-1);

  if (!first || !last) {
    return undefined;
  }

  return { from: first.range.from, to: last.range.to };
}

/* The columns of a statement that covers a period, such as the income
   statement: one for each period, then one for all of them together. */
function periodColumns(
  accounts: Account[],
  journal: JournalLine[],
  span: CompareSpan,
  rowsOf: (statements: Statements, range: DateRange) => StatementRow[],
): StatementColumn[] {
  const choices = periodChoices(journal, span);

  const columns = choices.map((choice) => ({
    id: choice.id,
    label: choice.label,
    rows: rowsOf(statementsOf(accounts, journal, choice.range), choice.range),
  }));

  const whole = allOf(choices);

  if (whole) {
    columns.push({
      id: TOTAL,
      label: "Total",
      rows: rowsOf(statementsOf(accounts, journal, whole), whole),
    });
  }

  return columns;
}

/**
 * The income statement of each month or quarter, with a total. back is the
 * address of the comparison, which the journal offers as its way back.
 */
export function incomeComparison(
  accounts: Account[],
  journal: JournalLine[],
  span: CompareSpan,
  back: string = "",
  path: string = "/ledger",
): Comparison {
  return lineUp(periodColumns(accounts, journal, span, (statements, range) => {
    return incomeRows(statements.income, range, back, path);
  }));
}

/**
 * The balance sheet on the last day of each month or quarter. A balance
 * sheet is a position on one day, so its columns have no total.
 */
export function balanceComparison(
  accounts: Account[],
  journal: JournalLine[],
  span: CompareSpan,
  back: string = "",
  path: string = "/ledger",
): Comparison {
  const columns = periodChoices(journal, span).map((choice) => ({
    id: choice.id,
    label: choice.label,
    rows: balanceRows(statementsOf(accounts, journal, choice.range).sheet, choice.range, back, path),
  }));

  return lineUp(columns);
}

/** The cash flow statement of each month or quarter, with a total. */
export function cashComparison(
  accounts: Account[],
  journal: JournalLine[],
  span: CompareSpan,
  back: string = "",
  path: string = "/ledger",
): Comparison {
  return lineUp(periodColumns(accounts, journal, span, (statements, range) => {
    return cashRows(statements.flow, range, back, path);
  }));
}
