import { Account, Back, JournalLine } from "./models";
import { accountingDollars, wholeAccountingDollars } from "./money";
import {
  StatementRow,
  Statements,
  balanceRows,
  cashRows,
  incomeRows,
  periodChoicesWithin,
  statementsFrom,
} from "./statement-rows";
import { AccountSums, DateRange, MonthOfSums, addSums, period, sumsByMonth } from "./statements";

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

  /** The journal query of the entries behind the amount, or "" for none. */
  query: string;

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

/** The span a comparison url asks for, or months. */
export function parseCompareSpan(value: unknown): CompareSpan {
  if (value === "quarter") {
    return "quarter";
  }

  return "month";
}

/**
 * The query of the comparison page for a span, which a reload or a link
 * opens again: "?span=quarter", and "?" for months, which is the page with
 * no query. It is a link by itself on the comparison page, which the
 * browser reads against the address it is on.
 */
export function compareQuery(span: CompareSpan): string {
  if (span === "month") {
    return "?";
  }

  return `?span=${span}`;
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
    return { id, amount: "", query: "", total };
  }

  // A column holds many periods side by side, so an amount is rounded to
  // whole dollars. An account with no amount in the period reads as zero.
  if (!found) {
    return { id, amount: wholeAccountingDollars(0), query: "", total };
  }

  return {
    id,
    amount: wholeAccountingDollars(found.cents),
    query: found.query,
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

/** One period of a comparison, or all of them together, with its statements. */
export interface ComparedPeriod extends ComparisonColumn {
  range: DateRange;
  statements: Statements;
}

/** The statements of each period of a span, and of all the periods together. */
export interface ComparedPeriods {
  periods: ComparedPeriod[];

  /** Every period together, or null for an empty journal. */
  total: ComparedPeriod | null;
}

/**
 * The statements of each month or quarter between the first and the last
 * day with an entry. months is the change of each account over each month,
 * oldest first, and whole is the first and the last day with an entry, or
 * null for an empty journal. The balance of an account at the end of a
 * period is the sum of its changes up to then, so every period is worked
 * out in one pass over the months.
 */
export function comparedPeriods(
  accounts: Account[],
  months: MonthOfSums[],
  whole: DateRange | null,
  span: CompareSpan,
): ComparedPeriods {
  const choices = periodChoicesWithin(whole, span);
  const periods: ComparedPeriod[] = [];
  let before: AccountSums = new Map();
  let next = 0;

  for (const choice of choices) {
    let during: AccountSums = new Map();

    while (next < months.length && months[next].month <= choice.range.to.slice(0, 7)) {
      during = addSums(during, months[next].sums);
      next += 1;
    }

    periods.push({
      id: choice.id,
      label: choice.label,
      range: choice.range,
      statements: statementsFrom(accounts, before, during),
    });

    before = addSums(before, during);
  }

  const first = choices.at(0);
  const last = choices.at(-1);

  if (!first || !last) {
    return { periods, total: null };
  }

  const total = {
    id: TOTAL,
    label: "Total",
    range: { from: first.range.from, to: last.range.to },
    statements: statementsFrom(accounts, new Map(), before),
  };

  return { periods, total };
}

/* The periods of a journal the caller holds the lines of. */
function comparedLines(accounts: Account[], journal: JournalLine[], span: CompareSpan): ComparedPeriods {
  return comparedPeriods(accounts, sumsByMonth(accounts, journal), period(journal), span);
}

/* The columns of a statement that covers a period, such as the income
   statement: one for each period, then one for all of them together. */
function periodColumns(
  compared: ComparedPeriods,
  rowsOf: (statements: Statements, range: DateRange) => StatementRow[],
): StatementColumn[] {
  const columns = compared.total ? [...compared.periods, compared.total] : compared.periods;

  return columns.map((column) => ({
    id: column.id,
    label: column.label,
    rows: rowsOf(column.statements, column.range),
  }));
}

/**
 * The income statement of each month or quarter, with a total. back is the
 * page of the comparison, which the journal offers as its way back.
 */
export function incomeComparison(
  accounts: Account[],
  journal: JournalLine[],
  span: CompareSpan,
  back?: Back,
): Comparison {
  return incomeComparisonOf(comparedLines(accounts, journal, span), back);
}

/** The income statement of each period of comparedPeriods, with a total. */
export function incomeComparisonOf(compared: ComparedPeriods, back?: Back): Comparison {
  return lineUp(periodColumns(compared, (statements, range) => {
    return incomeRows(statements.income, range, back);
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
  back?: Back,
): Comparison {
  return balanceComparisonOf(comparedLines(accounts, journal, span), back);
}

/** The balance sheet on the last day of each period of comparedPeriods. */
export function balanceComparisonOf(compared: ComparedPeriods, back?: Back): Comparison {
  const columns = compared.periods.map((column) => ({
    id: column.id,
    label: column.label,
    rows: balanceRows(column.statements.sheet, column.range, back),
  }));

  return lineUp(columns);
}

/** The cash flow statement of each month or quarter, with a total. */
export function cashComparison(
  accounts: Account[],
  journal: JournalLine[],
  span: CompareSpan,
  back?: Back,
): Comparison {
  return cashComparisonOf(comparedLines(accounts, journal, span), back);
}

/** The cash flow statement of each period of comparedPeriods, with a total. */
export function cashComparisonOf(compared: ComparedPeriods, back?: Back): Comparison {
  const columns = periodColumns(compared, (statements, range) => {
    return cashRows(statements.flow, range, back);
  });

  return lineUp(withLinesAdded(columns));
}

/* The total column of a cash flow comparison, with each line the sum of
   that line across the periods. A line is captioned by its direction in a
   period: owners who paid in during one month and were paid in another
   have a line for each. The statement of all the periods together nets the
   two into one, so its lines are replaced by the sums, and every row of
   the table adds up across. The subtotals are the same either way. */
function withLinesAdded(columns: StatementColumn[]): StatementColumn[] {
  const total = columns.at(-1);

  if (!total || total.id !== TOTAL) {
    return columns;
  }

  const periods = columns.slice(0, -1);
  const sums = new Map<string, StatementRow>();

  for (const row of periods.flatMap((column) => column.rows)) {
    if (row.level !== "line") {
      continue;
    }

    const whole = total.rows.find((each) => each.id === row.id);
    const soFar = sums.get(row.id) ?? { ...row, cents: 0, query: whole?.query ?? "" };

    soFar.cents += row.cents;
    soFar.amount = accountingDollars(soFar.cents);
    sums.set(row.id, soFar);
  }

  const kept = total.rows.filter((row) => row.level !== "line");

  return [...periods, { ...total, rows: [...kept, ...sums.values()] }];
}
