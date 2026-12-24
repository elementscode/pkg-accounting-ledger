import { journalQuery } from "./filter";
import { Account, AccountKind, Back, FIRST_BOOK_DAY, JournalLine, LAST_BOOK_DAY, toDollars } from "./models";
import { accountingDollars } from "./money";
import {
  AccountSums,
  BalanceSheet,
  CashFlow,
  CashOnDay,
  DateRange,
  IncomeStatement,
  MonthOfEquity,
  MonthOfIncome,
  MonthOfSums,
  StatementAmount,
  addSums,
  balanceSheetFrom,
  balanceSheetOf,
  cashByDay,
  cashFlowFrom,
  cashFlowOf,
  cashHeld,
  cashHeldFrom,
  equityByMonth,
  equityByMonthFrom,
  incomeByMonth,
  incomeByMonthFrom,
  incomeStatementFrom,
  incomeStatementOf,
  linesBefore,
  linesThrough,
  linesWithin,
  period,
} from "./statements";

/**
 * One row of a statement as it is printed. A heading names a group, a line
 * is one account, a subtotal closes a group, and a total closes the
 * statement.
 */
export interface StatementRow {
  id: string;
  label: string;
  amount: string;

  /** The amount in cents, for a page that formats it another way. A heading has 0. */
  cents: number;
  level: "heading" | "line" | "subtotal" | "total";

  /**
   * The journal query of the entries behind the row, such as
   * "?account=4000&from=2026-01-01", or "" for a row with none. A link is
   * the journal page's address followed by it.
   */
  query: string;
}

/**
 * One month of the income chart: what was earned beside what it cost. range
 * is the days of the month, which a click on its bars opens in the journal.
 */
export interface IncomeMonth {
  month: string;
  revenue: number;
  costs: number;
  range: DateRange;
}

/**
 * One month of the equity chart: what was invested and what was earned.
 * lastDay is the day the bar is the position on.
 */
export interface EquityMonth {
  month: string;
  invested: number;
  retained: number;
  lastDay: string;
}

/** One day of the cash chart. date is the calendar day, "2026-04-03". */
export interface CashPoint {
  day: string;
  cash: number;
  date: string;
}

const SHORT_DAY: Intl.DateTimeFormatOptions = { month: "short", day: "numeric", timeZone: "UTC" };

const SHORT_MONTH: Intl.DateTimeFormatOptions = { month: "short", timeZone: "UTC" };

const LONG_DAY: Intl.DateTimeFormatOptions = { dateStyle: "long", timeZone: "UTC" };

function money(cents: number): string {
  return accountingDollars(cents);
}

/* The days a statement's lines link to. An income statement or a cash flow
   line covers the period. A balance sheet line is a balance on the last
   day, so it covers every entry up to then. */
interface Days {
  from?: string;
  to?: string;

  /** The page of the statement, which the journal offers as its way back. */
  back?: Back;
}

/* The journal query of some accounts or kinds over the days of a statement. */
function entriesQuery(subject: { account?: string; kinds?: string[] }, days: Days): string {
  return journalQuery({
    ...subject,
    from: days.from,
    to: days.to,
    back: days.back?.href,
    backText: days.back?.text,
  });
}

const ALL_INCOME = [AccountKind.Income, AccountKind.Cogs, AccountKind.Expense];

function heading(label: string): StatementRow {
  return {
    id: `heading ${label}`,
    label,
    amount: "",
    cents: 0,
    level: "heading",
    query: "",
  };
}

function lines(group: string, amounts: StatementAmount[], days: Days): StatementRow[] {
  return amounts.map((amount) => ({
    id: `${group} ${amount.label}`,
    label: amount.label,
    amount: money(amount.cents),
    cents: amount.cents,
    level: "line",
    query: amount.code ? entriesQuery({ account: amount.code }, days) : "",
  }));
}

/* A line that is not one account, such as net income, links to the kinds of
   account it is made of. */
function madeOf(group: string, label: string, cents: number, kinds: string[], days: Days): StatementRow {
  return {
    id: `${group} ${label}`,
    label,
    amount: money(cents),
    cents,
    level: "line",
    query: entriesQuery({ kinds }, days),
  };
}

function subtotal(label: string, cents: number, kinds: string[], days: Days): StatementRow {
  return {
    id: `subtotal ${label}`,
    label,
    amount: money(cents),
    cents,
    level: "subtotal",
    query: kinds.length > 0 ? entriesQuery({ kinds }, days) : "",
  };
}

function total(label: string, cents: number, kinds: string[], days: Days): StatementRow {
  return {
    id: `total ${label}`,
    label,
    amount: money(cents),
    cents,
    level: "total",
    query: kinds.length > 0 ? entriesQuery({ kinds }, days) : "",
  };
}

/**
 * The rows of an income statement. back is the page the journal offers as
 * its way back from a row's entries: the address of the page that shows the
 * statement and the words of the link.
 */
export function incomeRows(income: IncomeStatement, range: DateRange | undefined, back?: Back): StatementRow[] {
  const days: Days = { ...range, back };

  return [
    heading("Revenue"),
    ...lines("revenue", income.revenue, days),
    subtotal("Total revenue", income.totalRevenueCents, [AccountKind.Income], days),
    heading("Cost of sales"),
    ...lines("cost of sales", income.costOfSales, days),
    subtotal("Gross profit", income.grossProfitCents, [AccountKind.Income, AccountKind.Cogs], days),
    heading("Operating costs"),
    ...lines("operating", income.operating, days),
    subtotal("Total operating costs", income.totalOperatingCents, [AccountKind.Expense], days),
    total("Net income", income.netIncomeCents, ALL_INCOME, days),
  ];
}

export function balanceRows(sheet: BalanceSheet, range: DateRange | undefined, back?: Back): StatementRow[] {
  const days: Days = { to: range?.to, back };

  const equity = sheet.equity.map((amount) => {
    if (amount.code) {
      return lines("equity", [amount], days)[0];
    }

    // Net income to date is every month's income less its costs, up to this day.
    return madeOf("equity", amount.label, amount.cents, ALL_INCOME, days);
  });

  return [
    heading("Assets"),
    ...lines("assets", sheet.assets, days),
    subtotal("Total assets", sheet.totalAssetsCents, [AccountKind.Asset], days),
    heading("Liabilities"),
    ...lines("liabilities", sheet.liabilities, days),
    subtotal("Total liabilities", sheet.totalLiabilitiesCents, [AccountKind.Liability], days),
    heading("Equity"),
    ...equity,
    subtotal("Total equity", sheet.totalEquityCents, [AccountKind.Equity, ...ALL_INCOME], days),
    total(
      "Total liabilities and equity",
      sheet.totalLiabilitiesCents + sheet.totalEquityCents,
      [AccountKind.Liability, AccountKind.Equity, ...ALL_INCOME],
      days,
    ),
  ];
}

export function cashRows(flow: CashFlow, range: DateRange | undefined, back?: Back): StatementRow[] {
  const days: Days = { ...range, back };
  const before: Days = range ? { to: dayBefore(range.from), back } : { back };

  return [
    heading("Operating"),
    madeOf("operating", "Net income", flow.netIncomeCents, ALL_INCOME, days),
    ...lines("operating", flow.adjustments, days),
    subtotal("Cash from operating", flow.operatingCents, [], days),
    heading("Investing"),
    ...lines("investing", flow.investing, days),
    subtotal("Cash from investing", flow.investingCents, [], days),
    heading("Financing"),
    ...lines("financing", flow.financing, days),
    subtotal("Cash from financing", flow.financingCents, [], days),
    total("Net change in cash", flow.netChangeCents, ["cash"], days),
    subtotal("Cash at the start of the period", flow.openingCashCents, range ? ["cash"] : [], before),
    subtotal("Cash at the end of the period", flow.closingCashCents, ["cash"], { to: range?.to, back }),
  ];
}

function dayBefore(day: string): string {
  const date = new Date(day);

  date.setUTCDate(date.getUTCDate() - 1);

  return date.toISOString().slice(0, 10);
}

export function incomeMonths(accounts: Account[], journal: JournalLine[], range?: DateRange): IncomeMonth[] {
  const during = range ? linesWithin(journal, range) : journal;

  return incomeByMonth(accounts, during).map(incomeMonth);
}

function incomeMonth(month: MonthOfIncome): IncomeMonth {
  return {
    month: new Date(`${month.month}-01`).toLocaleDateString("en-US", SHORT_MONTH),
    revenue: toDollars(month.revenueCents),
    costs: toDollars(month.costCents),
    range: monthRange(month.month),
  };
}

/**
 * The income chart of a period, from the change of each account over each
 * month. A period starts on the first day of a month, so a month is in the
 * period or out of it.
 */
export function incomeMonthsFrom(accounts: Account[], months: MonthOfSums[], range?: DateRange): IncomeMonth[] {
  const during = months.filter((each) => {
    return !range || (each.month >= range.from.slice(0, 7) && each.month <= range.to.slice(0, 7));
  });

  return incomeByMonthFrom(accounts, during).map(incomeMonth);
}

/* Equity at each month end up to the end of the period. A balance sheet is
   a position on one day, so the chart shows how that position was reached. */
export function equityMonths(accounts: Account[], journal: JournalLine[], range?: DateRange): EquityMonth[] {
  const through = range ? linesThrough(journal, range.to) : journal;

  return equityByMonth(accounts, through).map(equityMonth);
}

function equityMonth(month: MonthOfEquity): EquityMonth {
  return {
    month: new Date(`${month.month}-01`).toLocaleDateString("en-US", SHORT_MONTH),
    invested: toDollars(month.investedCents),
    retained: toDollars(month.retainedCents),
    lastDay: monthRange(month.month).to,
  };
}

/**
 * The equity chart up to the end of a period, from the change of each
 * account over each month since the first entry.
 */
export function equityMonthsFrom(accounts: Account[], months: MonthOfSums[], range?: DateRange): EquityMonth[] {
  const through = months.filter((each) => !range || each.month <= range.to.slice(0, 7));

  return equityByMonthFrom(accounts, through).map(equityMonth);
}

/* The cash chart of a period. The balance runs from the first entry of the
   journal, so a day in the period shows all the cash held on it. */
export function cashPoints(accounts: Account[], journal: JournalLine[], range?: DateRange): CashPoint[] {
  let days = cashByDay(accounts, journal);

  if (range) {
    days = days.filter((point) => point.day >= range.from && point.day <= range.to);
  }

  return cashPointsFrom(days);
}

/** The cash chart of the days given, each with the cash held at its end. */
export function cashPointsFrom(days: CashOnDay[]): CashPoint[] {
  return days.map((point) => ({
    day: new Date(point.day).toLocaleDateString("en-US", SHORT_DAY),
    cash: toDollars(point.cents),
    date: point.day,
  }));
}

/**
 * How long a period the statements cover: the year so far, one quarter or
 * one month.
 */
export type Span = "ytd" | "quarter" | "month";

/** A period the statements can be drawn for, such as the third quarter. */
export interface PeriodChoice {
  id: string;
  label: string;
  range: DateRange;
}

/* The first and last day of a month written "2026-04". */
function monthRange(month: string): DateRange {
  const year = Number(month.slice(0, 4));

  return { from: `${month}-01`, to: lastDayOf(year, Number(month.slice(5, 7))) };
}

/** The journal query of what a month of the income chart is made of. */
export function incomeMonthQuery(month: IncomeMonth, back?: Back): string {
  return journalQuery({ kinds: ALL_INCOME, ...month.range, back: back?.href, backText: back?.text });
}

/** The journal query of what a bar of the equity chart is made of. */
export function equityMonthQuery(month: EquityMonth, back?: Back): string {
  return journalQuery({
    kinds: [AccountKind.Equity, ...ALL_INCOME],
    to: month.lastDay,
    back: back?.href,
    backText: back?.text,
  });
}

/** The journal query of the cash entries of one day of the cash chart. */
export function cashDayQuery(point: CashPoint, back?: Back): string {
  return journalQuery({
    kinds: ["cash"],
    from: point.date,
    to: point.date,
    back: back?.href,
    backText: back?.text,
  });
}

function twoDigits(value: number): string {
  return String(value).padStart(2, "0");
}

function lastDayOf(year: number, month: number): string {
  const day = new Date(Date.UTC(year, month, 0)).getUTCDate();

  return `${year}-${twoDigits(month)}-${twoDigits(day)}`;
}

function quarterChoice(year: number, quarter: number, withYear: boolean): PeriodChoice {
  const firstMonth = (quarter - 1) * 3 + 1;
  const label = withYear ? `Q${quarter} ${year}` : `Q${quarter}`;

  return {
    id: `${year}-Q${quarter}`,
    label,
    range: {
      from: `${year}-${twoDigits(firstMonth)}-01`,
      to: lastDayOf(year, firstMonth + 2),
    },
  };
}

function monthChoice(year: number, month: number, withYear: boolean): PeriodChoice {
  const from = `${year}-${twoDigits(month)}-01`;
  const name = new Date(from).toLocaleDateString("en-US", SHORT_MONTH);
  const label = withYear ? `${name} ${year}` : name;

  return {
    id: `${year}-${twoDigits(month)}`,
    label,
    range: { from, to: lastDayOf(year, month) },
  };
}

/* The year so far: from January 1 of the year of the last entry to the day
   of that entry. */
function yearToDate(lastDay: string): PeriodChoice {
  return {
    id: "ytd",
    label: "Year to date",
    range: { from: `${lastDay.slice(0, 4)}-01-01`, to: lastDay },
  };
}

/**
 * The periods of one span to choose from, oldest first: the year to date,
 * or the quarters or months that have entries. In a journal that spans more
 * than one year a quarter or a month carries its year.
 */
export function periodChoices(journal: JournalLine[], span: Span): PeriodChoice[] {
  return periodChoicesWithin(period(journal), span);
}

/**
 * The periods of one span between the first and the last day with an entry.
 * whole is those two days, or null for an empty journal.
 */
export function periodChoicesWithin(whole: DateRange | null, span: Span): PeriodChoice[] {
  if (!whole) {
    return [];
  }

  if (span === "ytd") {
    return [yearToDate(whole.to)];
  }

  // The years are those the books can hold (see isBookDay), so the list
  // has an end whatever two days it is given.
  const firstYear = Math.max(Number(whole.from.slice(0, 4)), Number(FIRST_BOOK_DAY.slice(0, 4)));
  const lastYear = Math.min(Number(whole.to.slice(0, 4)), Number(LAST_BOOK_DAY.slice(0, 4)));
  const severalYears = lastYear > firstYear;
  const perYear = span === "quarter" ? 4 : 12;
  const choices: PeriodChoice[] = [];

  for (let year = firstYear; year <= lastYear; year++) {
    for (let part = 1; part <= perYear; part++) {
      const choice = span === "quarter"
        ? quarterChoice(year, part, severalYears)
        : monthChoice(year, part, severalYears);

      if (choice.range.from <= whole.to && choice.range.to >= whole.from) {
        choices.push(choice);
      }
    }
  }

  return choices;
}

/** The span a statements url asks for, or the year to date. */
export function parseSpan(value: unknown): Span {
  if (value === "quarter" || value === "month") {
    return value;
  }

  return "ytd";
}

/**
 * The query of the statements page for a span and a period, which a reload
 * or a link opens again: "?span=quarter&period=2026-Q4", and "?" for the
 * year to date, which is the page with no query. It is a link by itself on
 * the statements page, which the browser reads against the address it is on.
 */
export function statementsQuery(span: Span, period: string): string {
  if (span === "ytd") {
    return "?";
  }

  return `?span=${span}&period=${period}`;
}

/** The chosen period of a span, or its latest one when the id names none. */
export function chosenPeriod(journal: JournalLine[], span: Span, id: string): PeriodChoice | undefined {
  return chosenPeriodWithin(period(journal), span, id);
}

/**
 * The chosen period of a span between the first and the last day with an
 * entry, or the latest period when the id names none.
 */
export function chosenPeriodWithin(whole: DateRange | null, span: Span, id: string): PeriodChoice | undefined {
  const choices = periodChoicesWithin(whole, span);

  return choices.find((choice) => choice.id === id) ?? choices.at(-1);
}

/** "July 1, 2026 to September 30, 2026", or a line for an empty journal. */
export function rangeLabel(range: DateRange | undefined): string {
  if (!range) {
    return "No entries yet.";
  }

  const from = new Date(range.from).toLocaleDateString("en-US", LONG_DAY);
  const to = new Date(range.to).toLocaleDateString("en-US", LONG_DAY);

  if (from === to) {
    return from;
  }

  return `${from} to ${to}`;
}

/** The whole journal, from its first entry to its last. */
export function periodLabel(journal: JournalLine[]): string {
  return rangeLabel(period(journal) ?? undefined);
}

/** The three statements of a period, worked out once for a page. */
export interface Statements {
  income: IncomeStatement;
  sheet: BalanceSheet;
  flow: CashFlow;
}

/**
 * The statements of a period, or of the whole journal when no period is
 * given. The income statement and the cash flow cover the period. The
 * balance sheet is the position on its last day, so it counts every entry
 * up to then, and the cash flow starts from the cash held the day before
 * the period began.
 */
export function statementsOf(accounts: Account[], journal: JournalLine[], range?: DateRange): Statements {
  if (!range) {
    return {
      income: incomeStatementOf(accounts, journal),
      sheet: balanceSheetOf(accounts, journal),
      flow: cashFlowOf(accounts, journal),
    };
  }

  const during = linesWithin(journal, range);
  const openingCashCents = cashHeld(accounts, linesBefore(journal, range.from));

  return {
    income: incomeStatementOf(accounts, during),
    sheet: balanceSheetOf(accounts, linesThrough(journal, range.to)),
    flow: cashFlowOf(accounts, during, openingCashCents),
  };
}

/**
 * The statements of a period from the sums of two sets of entries: before is
 * the balance of each account at the end of the day before the period, and
 * during is the change of each account over the period.
 */
export function statementsFrom(accounts: Account[], before: AccountSums, during: AccountSums): Statements {
  return {
    income: incomeStatementFrom(accounts, during),
    sheet: balanceSheetFrom(accounts, addSums(before, during)),
    flow: cashFlowFrom(accounts, during, cashHeldFrom(accounts, before)),
  };
}
