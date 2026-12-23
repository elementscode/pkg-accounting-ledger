import { ValidationError, db } from "@elements/app";
import { BalanceOnDay, RegisterEntry, RegisterWindow } from "./accounts";
import { SourcesAndUses, sourcesAndUsesFrom } from "./cash-sources";
import { Account, AccountKind, TransactionStatus, signedCents } from "./models";
import { TransactionSize } from "./overview";
import { listAccounts } from "./services";
import { Statements, statementsFrom } from "./statement-rows";
import {
  AccountSums,
  BalanceSheet,
  CashFlow,
  CashOnDay,
  DateRange,
  IncomeStatement,
  MonthOfSums,
  balanceSheetFrom,
  cashFlowFrom,
  cashHeldFrom,
  incomeStatementFrom,
  isCash,
} from "./statements";

/* Every report counts the entries of posted transactions only, and adds
   them up in Postgres. Money is whole cents in bigint there, and a sum is
   read as a number, which is exact up to 2^53 cents. */

const DAY = /^\d{4}-\d{2}-\d{2}$/;

const FIRST_DAY = "0001-01-01";

const LAST_DAY = "9999-12-31";

/** How many entries one page of an account's register holds. */
export const REGISTER_PAGE = 100;

/* A calendar day written "2026-12-14", or a refusal. */
function checkedDay(day: string): string {
  if (!DAY.test(day)) {
    throw new ValidationError("A date is written as a calendar day, such as 2026-12-14.");
  }

  return day;
}

/* The days of a period with both ends set. With no from, the period starts
   at the first entry. With no to, it ends at the last. */
function wholeRange(range: Partial<DateRange>): DateRange {
  return {
    from: range.from ? checkedDay(range.from) : FIRST_DAY,
    to: range.to ? checkedDay(range.to) : LAST_DAY,
  };
}

/* The balance an account of a kind has when its debits less its credits are
   net cents. The rule is signedCents, the one every balance of the ledger
   is signed by. */
function signed(kind: AccountKind, netCents: number): number {
  if (netCents === 0) {
    return 0;
  }

  return signedCents(kind, { debitCents: netCents, creditCents: 0 });
}

/* The ids of the accounts that hold cash. The rule is isCash, so a report
   and a statement built from lines agree on which accounts they are. */
function cashAccountIds(accounts: Account[]): string[] {
  return accounts.filter(isCash).map((account) => account.id);
}

interface AroundRow {
  id: string;
  kind: AccountKind;
  beforeCents: number;
  duringCents: number;
}

/* The balance of each account at the end of the day before a period, and
   the change of each account over the period, in one grouped query. */
function sumsAround(range: DateRange): { before: AccountSums; during: AccountSums } {
  const rows = db.query<AroundRow>`
    select
      a.id,
      a.kind,
      coalesce(sum(e.debitCents - e.creditCents) filter (where t.postedOn < ${range.from}::date), 0)::float8 as beforeCents,
      coalesce(sum(e.debitCents - e.creditCents) filter (where t.postedOn >= ${range.from}::date), 0)::float8 as duringCents
    from accountingLedger.entries e
    join accountingLedger.transactions t on t.id = e.transactionId
    join accountingLedger.accounts a on a.id = e.accountId
    where t.status = ${TransactionStatus.Posted}::accountingLedger.transactionStatus
      and t.postedOn <= ${range.to}::date
    group by a.id
    order by
      a.code,
      a.id
  `.all();

  const before: AccountSums = new Map();
  const during: AccountSums = new Map();

  for (const row of rows) {
    before.set(row.id, signed(row.kind, row.beforeCents));
    during.set(row.id, signed(row.kind, row.duringCents));
  }

  return { before, during };
}

interface SumRow {
  id: string;
  kind: AccountKind;
  netCents: number;
}

/**
 * The change of each account over a period, in cents, by account id, from
 * the posted transactions. With no from, the period starts at the first
 * entry. With no to, it ends at the last, so accountSums() is the balance
 * of each account. An asset or a cost is positive when its debits are
 * larger, and a liability, equity or income account when its credits are.
 * An account with no entry in the period is left out. The statement
 * builders that end in From, such as incomeStatementFrom, read these.
 *
 * @server
 */
export function accountSums(range: Partial<DateRange> = {}): AccountSums {
  const days = wholeRange(range);

  const rows = db.query<SumRow>`
    select
      a.id,
      a.kind,
      sum(e.debitCents - e.creditCents)::float8 as netCents
    from accountingLedger.entries e
    join accountingLedger.transactions t on t.id = e.transactionId
    join accountingLedger.accounts a on a.id = e.accountId
    where t.status = ${TransactionStatus.Posted}::accountingLedger.transactionStatus
      and t.postedOn >= ${days.from}::date
      and t.postedOn <= ${days.to}::date
    group by a.id
    order by
      a.code,
      a.id
  `.all();

  return new Map(rows.map((row) => [row.id, signed(row.kind, row.netCents)]));
}

interface MonthRow extends SumRow {
  month: string;
}

/**
 * The change of each account over each calendar month of a period that has
 * a posted entry, oldest month first. A month is written "2026-03".
 *
 * @server
 */
export function accountSumsByMonth(range: Partial<DateRange> = {}): MonthOfSums[] {
  const days = wholeRange(range);

  const rows = db.query<MonthRow>`
    select
      to_char(t.postedOn, 'YYYY-MM') as month,
      a.id,
      a.kind,
      sum(e.debitCents - e.creditCents)::float8 as netCents
    from accountingLedger.entries e
    join accountingLedger.transactions t on t.id = e.transactionId
    join accountingLedger.accounts a on a.id = e.accountId
    where t.status = ${TransactionStatus.Posted}::accountingLedger.transactionStatus
      and t.postedOn >= ${days.from}::date
      and t.postedOn <= ${days.to}::date
    group by
      to_char(t.postedOn, 'YYYY-MM'),
      a.id
    order by
      to_char(t.postedOn, 'YYYY-MM'),
      a.code,
      a.id
  `.all();

  const months: MonthOfSums[] = [];

  for (const row of rows) {
    let last = months.at(-1);

    if (!last || last.month !== row.month) {
      last = { month: row.month, sums: new Map() };
      months.push(last);
    }

    last.sums.set(row.id, signed(row.kind, row.netCents));
  }

  return months;
}

/**
 * The income statement of a period: what was earned, what it cost and the
 * result, from the entries dated from range.from to range.to.
 *
 * @server
 */
export function incomeStatement(range: DateRange): IncomeStatement {
  return incomeStatementFrom(listAccounts(), accountSums(range));
}

/**
 * The balance sheet at the end of a day: what the company has and who has a
 * claim on it, from every entry dated on or before the day.
 *
 * @server
 */
export function balanceSheet(asOf: string): BalanceSheet {
  return balanceSheetFrom(listAccounts(), accountSums({ to: asOf }));
}

/**
 * The cash flow statement of a period. It starts from the cash held at the
 * end of the day before range.from.
 *
 * @server
 */
export function cashFlow(range: DateRange): CashFlow {
  const accounts = listAccounts();
  const sums = sumsAround(wholeRange(range));

  return cashFlowFrom(accounts, sums.during, cashHeldFrom(accounts, sums.before));
}

/**
 * The three statements of a period, from one query. The income statement
 * and the cash flow cover the period. The balance sheet is the position on
 * its last day. With no period, they cover every posted entry.
 *
 * @server
 */
export function statements(range?: DateRange): Statements {
  const sums = sumsAround(wholeRange(range ?? {}));

  return statementsFrom(listAccounts(), sums.before, sums.during);
}

/** The first and the last day with a posted transaction, and how many there are. */
export interface PostedSpan {
  /** The two days, or null while nothing is posted. */
  period: DateRange | null;
  transactions: number;
}

/**
 * The first and the last day with a posted transaction, and the number of
 * posted transactions. periodChoicesWithin lists the months and quarters
 * between the two days.
 *
 * @server
 */
export function postedSpan(): PostedSpan {
  const found = db.query<{ firstDay: string | null; lastDay: string | null; transactions: number }>`
    select
      min(postedOn)::text as firstDay,
      max(postedOn)::text as lastDay,
      count(*)::int as transactions
    from accountingLedger.transactions
    where status = ${TransactionStatus.Posted}::accountingLedger.transactionStatus
  `.firstOrThrow();

  if (found.firstDay === null || found.lastDay === null) {
    return { period: null, transactions: 0 };
  }

  return { period: { from: found.firstDay, to: found.lastDay }, transactions: found.transactions };
}

/* What some accounts held at the end of the day before a day: their debits
   less their credits, in cents. */
function netBefore(accountIds: string[], day: string): number {
  return db.query<{ netCents: number }>`
    select coalesce(sum(e.debitCents - e.creditCents), 0)::float8 as netCents
    from accountingLedger.entries e
    join accountingLedger.transactions t on t.id = e.transactionId
    where t.status = ${TransactionStatus.Posted}::accountingLedger.transactionStatus
      and t.postedOn < ${day}::date
      and e.accountId = any(${accountIds}::uuid[])
  `.firstOrThrow().netCents;
}

interface DayRow {
  day: string;
  netCents: number;
}

/* The running total of the days, starting from what was held before them. */
function runningTotal(rows: DayRow[], openingCents: number): CashOnDay[] {
  const held: CashOnDay[] = [];
  let cents = openingCents;

  for (const row of rows) {
    cents += row.netCents;
    held.push({ day: row.day, cents });
  }

  return held;
}

/**
 * The cash held at the end of each day of a period that has a posted entry,
 * oldest first. The balance runs from the first entry of the journal, so a
 * day shows all the cash held on it. cashPointsFrom turns the days into the
 * points of a chart.
 *
 * @server
 */
export function cashOnDays(range: Partial<DateRange> = {}): CashOnDay[] {
  const days = wholeRange(range);
  const cash = cashAccountIds(listAccounts());

  const rows = db.query<DayRow>`
    select
      t.postedOn::text as day,
      coalesce(sum(e.debitCents - e.creditCents) filter (where e.accountId = any(${cash}::uuid[])), 0)::float8 as netCents
    from accountingLedger.entries e
    join accountingLedger.transactions t on t.id = e.transactionId
    where t.status = ${TransactionStatus.Posted}::accountingLedger.transactionStatus
      and t.postedOn >= ${days.from}::date
      and t.postedOn <= ${days.to}::date
    group by t.postedOn
    order by t.postedOn
  `.all();

  return runningTotal(rows, netBefore(cash, days.from));
}

interface MovedRow {
  accountId: string;
  sourceCents: number;
  useCents: number;
}

/**
 * Where cash came from and where it went over a period, or over every
 * posted entry with no period. See sourcesAndUses for what counts. back is
 * the address the journal offers as its way back, and path is where the app
 * routes the ledger's pages.
 *
 * @server
 */
export function cashSources(range: DateRange | undefined, back: string, path: string): SourcesAndUses {
  const days = wholeRange(range ?? {});
  const accounts = listAccounts();
  const cash = cashAccountIds(accounts);

  // An entry on another account, in a transaction that has an entry on a
  // cash account, says why cash moved. A credit there is cash that came in.
  const rows = db.query<MovedRow>`
    select
      e.accountId,
      coalesce(sum(e.creditCents - e.debitCents) filter (where e.creditCents > e.debitCents), 0)::float8 as sourceCents,
      coalesce(sum(e.debitCents - e.creditCents) filter (where e.debitCents > e.creditCents), 0)::float8 as useCents
    from accountingLedger.entries e
    join accountingLedger.transactions t on t.id = e.transactionId
    where t.status = ${TransactionStatus.Posted}::accountingLedger.transactionStatus
      and t.postedOn >= ${days.from}::date
      and t.postedOn <= ${days.to}::date
      and e.accountId <> all(${cash}::uuid[])
      and exists (
        select 1
        from accountingLedger.entries c
        where c.transactionId = e.transactionId
          and c.accountId = any(${cash}::uuid[])
      )
    group by e.accountId
    order by e.accountId
  `.all();

  const cameFrom: AccountSums = new Map();
  const wentTo: AccountSums = new Map();

  for (const row of rows) {
    if (row.sourceCents > 0) {
      cameFrom.set(row.accountId, row.sourceCents);
    }

    if (row.useCents > 0) {
      wentTo.set(row.accountId, row.useCents);
    }
  }

  const openingCashCents = range ? netBefore(cash, days.from) : 0;

  return sourcesAndUsesFrom(accounts, cameFrom, wentTo, openingCashCents, range, back, path);
}

/**
 * The newest posted transactions, newest day first and then the one written
 * last, each with the total of its debits. recentRows turns them into the
 * rows the overview lists.
 *
 * @server
 */
export function latestTransactions(count: number): TransactionSize[] {
  return db.query<TransactionSize>`
    select
      t.id,
      t.reference,
      t.memo,
      t.postedOn::text as postedOn,
      sum(e.debitCents)::float8 as cents
    from accountingLedger.transactions t
    join accountingLedger.entries e on e.transactionId = t.id
    where t.status = ${TransactionStatus.Posted}::accountingLedger.transactionStatus
    group by t.id
    order by
      t.postedOn desc,
      t.id desc
    limit ${count}
  `.all();
}

interface RegisterRow {
  id: string;
  transactionId: string;
  reference: string;
  postedOn: string;
  memo: string;
  netCents: number;
  runningCents: number;
}

/**
 * One page of the register of an account: its posted entries, newest day
 * first, then by transaction, then by entry, so the order is the same on
 * every call. A page holds REGISTER_PAGE entries, and page counts from 1. A
 * page past the last is the last. Each entry has the balance of the account
 * after it, which Postgres runs over every entry of the account, so the
 * balance is right on every page. entries, balanceCents and lastDay are of
 * the whole account.
 *
 * @server
 */
export function accountRegister(account: Account, page: number = 1): RegisterWindow {
  const totals = db.query<{ entries: number; netCents: number; lastDay: string | null }>`
    select
      count(*)::int as entries,
      coalesce(sum(e.debitCents - e.creditCents), 0)::float8 as netCents,
      max(t.postedOn)::text as lastDay
    from accountingLedger.entries e
    join accountingLedger.transactions t on t.id = e.transactionId
    where e.accountId = ${account.id}
      and t.status = ${TransactionStatus.Posted}::accountingLedger.transactionStatus
  `.firstOrThrow();

  const pages = Math.max(1, Math.ceil(totals.entries / REGISTER_PAGE));
  const shown = Number.isInteger(page) ? Math.min(Math.max(page, 1), pages) : 1;

  const rows = db.query<RegisterRow>`
    select
      e.id,
      e.transactionId,
      t.reference,
      t.postedOn::text as postedOn,
      t.memo,
      (e.debitCents - e.creditCents)::float8 as netCents,
      (sum(e.debitCents - e.creditCents) over (
        order by
          t.postedOn,
          e.transactionId,
          e.id
      ))::float8 as runningCents
    from accountingLedger.entries e
    join accountingLedger.transactions t on t.id = e.transactionId
    where e.accountId = ${account.id}
      and t.status = ${TransactionStatus.Posted}::accountingLedger.transactionStatus
    order by
      t.postedOn desc,
      e.transactionId desc,
      e.id desc
    limit ${REGISTER_PAGE}
    offset ${(shown - 1) * REGISTER_PAGE}
  `.all();

  const entries: RegisterEntry[] = rows.map((row) => ({
    id: row.id,
    transactionId: row.transactionId,
    reference: row.reference,
    postedOn: row.postedOn,
    memo: row.memo,
    changeCents: signed(account.kind, row.netCents),
    balanceCents: signed(account.kind, row.runningCents),
  }));

  return {
    entries: totals.entries,
    balanceCents: signed(account.kind, totals.netCents),
    lastDay: totals.lastDay,
    page: shown,
    pages,
    rows: entries,
  };
}

/**
 * The balance of an account at the end of each day of a period on which it
 * has a posted entry, oldest first. The balance runs from the account's
 * first entry.
 *
 * @server
 */
export function accountBalanceOnDays(account: Account, range: Partial<DateRange> = {}): BalanceOnDay[] {
  const days = wholeRange(range);

  const rows = db.query<DayRow>`
    select
      t.postedOn::text as day,
      sum(e.debitCents - e.creditCents)::float8 as netCents
    from accountingLedger.entries e
    join accountingLedger.transactions t on t.id = e.transactionId
    where e.accountId = ${account.id}
      and t.status = ${TransactionStatus.Posted}::accountingLedger.transactionStatus
      and t.postedOn >= ${days.from}::date
      and t.postedOn <= ${days.to}::date
    group by t.postedOn
    order by t.postedOn
  `.all();

  return runningTotal(rows, netBefore([account.id], days.from)).map((point) => ({
    day: point.day,
    cents: signed(account.kind, point.cents),
  }));
}

/**
 * The day of the first posted transaction, "2026-01-02", or null for books
 * with none. One row is read, not the journal.
 *
 * @server
 */
export function firstEntryOn(): string | null {
  return db.query<{ day: string | null }>`
    select min(postedOn)::text as day
    from accountingLedger.transactions
    where status = ${TransactionStatus.Posted}::accountingLedger.transactionStatus
  `.firstOrThrow().day;
}

/*
 * The ledger's one definition of cash. Cash is what the asset accounts with
 * a code below 1100 hold in posted entries: bank accounts, and a payment
 * processor's balance on its way to one. Nothing else is cash. A credit
 * card is a liability, and what it owes is not taken off. An import that
 * waits for review is not posted, so it is not counted:
 * unpostedImportCents() gives that amount as a figure of its own. isCash in
 * statements.ts is the same rule for an account already read.
 */

/**
 * The accounts that hold cash, in the order of the chart.
 *
 * @server
 */
export function cashAccounts(): Account[] {
  return listAccounts().filter(isCash);
}

/**
 * The cash held at the end of a day, in cents: what the balance sheet's
 * cash accounts hold and the cash flow statement ends with on that day.
 *
 * @server
 */
export function cashOn(day: string): number {
  return db.query<{ cents: number }>`
    select coalesce(sum(e.debitCents - e.creditCents), 0)::float8 as cents
    from accountingLedger.entries e
    join accountingLedger.transactions t on t.id = e.transactionId
    join accountingLedger.accounts a on a.id = e.accountId
    where t.status = ${TransactionStatus.Posted}::accountingLedger.transactionStatus
      and t.postedOn <= ${checkedDay(day)}::date
      and a.kind = ${AccountKind.Asset}::accountingLedger.accountKind
      and a.code < '1100'
  `.firstOrThrow().cents;
}

/** The cash of one calendar month, "2026-03": what came in, what went out, and what was held at its end. */
export interface MonthOfCash {
  month: string;
  inCents: number;
  outCents: number;
  closingCents: number;
}

/**
 * Cash in, cash out and the cash held at the end of each month of a period
 * that has a posted transaction which moves cash, oldest first. A
 * transaction counts by what it changes cash by: one that adds to cash is
 * cash in, one that takes from it is cash out, and a transfer between two
 * cash accounts is neither. closingCents of the last month is cashOn(to).
 *
 * @server
 */
export function cashByMonth(range: Partial<DateRange> = {}): MonthOfCash[] {
  const days = wholeRange(range);

  const opening = db.query<{ cents: number }>`
    select coalesce(sum(e.debitCents - e.creditCents), 0)::float8 as cents
    from accountingLedger.entries e
    join accountingLedger.transactions t on t.id = e.transactionId
    join accountingLedger.accounts a on a.id = e.accountId
    where t.status = ${TransactionStatus.Posted}::accountingLedger.transactionStatus
      and t.postedOn < ${days.from}::date
      and a.kind = ${AccountKind.Asset}::accountingLedger.accountKind
      and a.code < '1100'
  `.firstOrThrow().cents;

  const months = db.query<{ month: string; inCents: number; outCents: number }>`
    select
      to_char(moved.postedOn, 'YYYY-MM') as month,
      coalesce(sum(moved.netCents) filter (where moved.netCents > 0), 0)::float8 as inCents,
      coalesce(-sum(moved.netCents) filter (where moved.netCents < 0), 0)::float8 as outCents
    from (
      select
        t.id,
        t.postedOn,
        sum(e.debitCents - e.creditCents) as netCents
      from accountingLedger.entries e
      join accountingLedger.transactions t on t.id = e.transactionId
      join accountingLedger.accounts a on a.id = e.accountId
      where t.status = ${TransactionStatus.Posted}::accountingLedger.transactionStatus
        and t.postedOn >= ${days.from}::date
        and t.postedOn <= ${days.to}::date
        and a.kind = ${AccountKind.Asset}::accountingLedger.accountKind
        and a.code < '1100'
      group by t.id
    ) moved
    group by to_char(moved.postedOn, 'YYYY-MM')
    order by to_char(moved.postedOn, 'YYYY-MM')
  `.all();

  let closingCents = opening;

  return months.map((month) => {
    closingCents += month.inCents - month.outCents;

    return { ...month, closingCents };
  });
}
