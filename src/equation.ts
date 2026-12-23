import { Sql, ValidationError, db, sql } from "@elements/app";
import { ACCOUNT_KINDS, AccountKind, TransactionStatus, risesWithDebit, signedCents } from "./models";

/*
 * The accounting equation worksheet: every posted transaction as one row,
 * laid out across
 *
 *   Assets = Liabilities + Equity
 *
 * and, expanded, with equity in its parts:
 *
 *   Assets = Liabilities + Capital + Revenue - Expenses
 *
 * Postgres adds up what each transaction changes and runs the balance of
 * each part after it. Money is whole cents in bigint there, and a sum is
 * read as a number, which is exact up to 2^53 cents.
 */

/**
 * A part of the expanded accounting equation. Capital is what the equity
 * accounts hold. Revenue and expenses are temporary equity accounts: revenue
 * adds to equity and an expense takes away from it.
 */
export type EquationPart = "assets" | "liabilities" | "capital" | "revenue" | "expenses";

/**
 * The part of the equation each kind of account is in. Cost of sales and
 * operating costs are both expenses.
 */
export const EQUATION_PARTS: Record<AccountKind, EquationPart> = {
  [AccountKind.Asset]: "assets",
  [AccountKind.Liability]: "liabilities",
  [AccountKind.Equity]: "capital",
  [AccountKind.Income]: "revenue",
  [AccountKind.Cogs]: "expenses",
  [AccountKind.Expense]: "expenses",
};

/** The kinds of account in a part of the equation, in the order of the chart. */
export function kindsOfPart(part: EquationPart): AccountKind[] {
  return ACCOUNT_KINDS.filter((kind) => EQUATION_PARTS[kind] === part);
}

/**
 * An amount for each part of the equation, in whole cents. Each is positive
 * in the direction its accounts go up: assets and expenses with a debit,
 * liabilities, capital and revenue with a credit.
 */
export interface EquationAmounts {
  assetsCents: number;
  liabilitiesCents: number;
  capitalCents: number;
  revenueCents: number;
  expensesCents: number;
}

/** Equity in cents: capital and revenue less expenses. */
export function equityCents(amounts: EquationAmounts): number {
  return amounts.capitalCents + amounts.revenueCents - amounts.expensesCents;
}

/**
 * How far the equation is from holding, in cents: assets less liabilities
 * less equity. It is 0 when the books balance.
 */
export function equationDifferenceCents(amounts: EquationAmounts): number {
  return amounts.assetsCents - amounts.liabilitiesCents - equityCents(amounts);
}

/** One account a transaction changed, and by how much in the direction the account goes up. */
export interface EquationEntry {
  code: string;
  name: string;
  part: EquationPart;
  cents: number;
}

/**
 * One posted transaction on the worksheet: what it changed each part of the
 * equation by, the balance of each part after it, and the accounts it
 * changed. postedOn is a calendar day, "2026-12-14".
 */
export interface EquationRow {
  id: string;
  reference: string;
  postedOn: string;
  memo: string;
  change: EquationAmounts;
  balance: EquationAmounts;
  entries: EquationEntry[];
}

/**
 * Which transactions the worksheet shows. from and to are calendar days, and
 * "" for from starts at the first entry and "" for to ends at the last.
 * account is the code of an account, to show only the transactions that
 * changed it. search keeps the transactions whose reference or memo has the
 * text. page counts from 1.
 */
export interface EquationQuery {
  from?: string;
  to?: string;
  account?: string;
  search?: string;
  page?: number;
}

/**
 * One page of the worksheet, oldest transaction first. opening is the
 * balance of each part before the first row of the page: on the first page
 * the balance at the end of the day before the period, and on a later page
 * the balance after the last row of the page before. closing is the balance
 * at the end of the period. total is how many transactions every page holds
 * together, and pages how many pages there are, at least 1.
 */
export interface EquationWindow {
  rows: EquationRow[];
  opening: EquationAmounts;
  closing: EquationAmounts;
  total: number;
  page: number;
  pages: number;
}

/** How many transactions one page of the worksheet holds. */
export const EQUATION_PAGE = 50;

const DAY = /^\d{4}-\d{2}-\d{2}$/;

const FIRST_DAY = "0001-01-01";

const LAST_DAY = "9999-12-31";

/* A calendar day written "2026-12-14", or a refusal. */
function checkedDay(day: string): string {
  if (!DAY.test(day)) {
    throw new ValidationError("A date is written as a calendar day, such as 2026-12-14.");
  }

  return day;
}

/** The calendar day before a day: "2025-12-31" for "2026-01-01". */
export function dayBefore(day: string): string {
  const date = new Date(day);

  date.setUTCDate(date.getUTCDate() - 1);

  return date.toISOString().slice(0, 10);
}

/* The text of a search as a pattern for "ilike", with the characters that
   mean something in a pattern taken as themselves. */
function containing(text: string): string {
  return `%${text.replace(/[\\%_]/g, (found) => `\\${found}`)}%`;
}

/* What the entries of a group add to one part of the equation, over e and
   a: debits less credits for a part that goes up with a debit, and credits
   less debits for the others. */
function partSum(part: EquationPart): Sql {
  const kinds = kindsOfPart(part);

  if (risesWithDebit(kinds[0])) {
    return sql`coalesce(sum(e.debitCents - e.creditCents) filter (where a.kind::text = any(${kinds}::text[])), 0)`;
  }

  return sql`coalesce(sum(e.creditCents - e.debitCents) filter (where a.kind::text = any(${kinds}::text[])), 0)`;
}

/**
 * The balance of each part of the equation at the end of a day, from every
 * posted entry dated on or before it. With no day, from every posted entry.
 * Assets equal liabilities plus equityCents() of the result.
 *
 * @server
 */
export function equationTotals(asOf: string = LAST_DAY): EquationAmounts {
  return db.query<EquationAmounts>`
    select
      ${partSum("assets")}::float8 as assetsCents,
      ${partSum("liabilities")}::float8 as liabilitiesCents,
      ${partSum("capital")}::float8 as capitalCents,
      ${partSum("revenue")}::float8 as revenueCents,
      ${partSum("expenses")}::float8 as expensesCents
    from accountingLedger.entries e
    join accountingLedger.transactions t on t.id = e.transactionId
    join accountingLedger.accounts a on a.id = e.accountId
    where t.status = ${TransactionStatus.Posted}::accountingLedger.transactionStatus
      and t.postedOn <= ${checkedDay(asOf)}::date
  `.firstOrThrow();
}

interface WorksheetRow {
  id: string;
  reference: string;
  postedOn: string;
  memo: string;
  assetsCents: number;
  liabilitiesCents: number;
  capitalCents: number;
  revenueCents: number;
  expensesCents: number;
  assetsRun: number;
  liabilitiesRun: number;
  capitalRun: number;
  revenueRun: number;
  expensesRun: number;
}

interface EntryRow {
  transactionId: string;
  code: string;
  name: string;
  kind: AccountKind;
  netCents: number;
}

function added(first: EquationAmounts, second: EquationAmounts): EquationAmounts {
  return {
    assetsCents: first.assetsCents + second.assetsCents,
    liabilitiesCents: first.liabilitiesCents + second.liabilitiesCents,
    capitalCents: first.capitalCents + second.capitalCents,
    revenueCents: first.revenueCents + second.revenueCents,
    expensesCents: first.expensesCents + second.expensesCents,
  };
}

/* The accounts each of some transactions changed, by transaction id, in the
   order of the chart. An account a transaction debits and credits by the
   same amount is not changed by it. */
function entriesOf(transactionIds: string[]): Map<string, EquationEntry[]> {
  const rows = db.query<EntryRow>`
    select
      e.transactionId,
      a.code,
      a.name,
      a.kind,
      sum(e.debitCents - e.creditCents)::float8 as netCents
    from accountingLedger.entries e
    join accountingLedger.accounts a on a.id = e.accountId
    where e.transactionId = any(${transactionIds}::uuid[])
    group by
      e.transactionId,
      a.id
    having sum(e.debitCents - e.creditCents) <> 0
    order by
      e.transactionId,
      a.code,
      a.id
  `.all();

  const byTransaction = new Map<string, EquationEntry[]>();

  for (const row of rows) {
    const entries = byTransaction.get(row.transactionId) ?? [];

    entries.push({
      code: row.code,
      name: row.name,
      part: EQUATION_PARTS[row.kind],
      cents: signedCents(row.kind, { debitCents: row.netCents, creditCents: 0 }),
    });

    byTransaction.set(row.transactionId, entries);
  }

  return byTransaction;
}

/**
 * One page of the accounting equation worksheet: the posted transactions of
 * a period, oldest first by day, then reference, then id, each with what it
 * changed every part of the equation by and the balance of every part after
 * it. A draft is never counted. The balances run over every posted
 * transaction, so with an account or a search the rows shown are fewer and
 * each still has the balance of the books after it. A page past the last is
 * the last.
 *
 * @server
 */
export function equationRows(query: EquationQuery = {}): EquationWindow {
  const from = query.from ? checkedDay(query.from) : FIRST_DAY;
  const to = query.to ? checkedDay(query.to) : LAST_DAY;
  const account = query.account ?? "";
  const pattern = containing(query.search ?? "");

  const before = query.from ? equationTotals(dayBefore(from)) : { ...NOTHING };
  const closing = equationTotals(to);

  const total = db.query<{ total: number }>`
    select count(*)::int as total
    from accountingLedger.transactions t
    where t.status = ${TransactionStatus.Posted}::accountingLedger.transactionStatus
      and t.postedOn >= ${from}::date
      and t.postedOn <= ${to}::date
      and (t.reference ilike ${pattern} or t.memo ilike ${pattern})
      and (
        ${account} = ''
        or exists (
          select 1
          from accountingLedger.entries e
          join accountingLedger.accounts a on a.id = e.accountId
          where e.transactionId = t.id
            and a.code = ${account}
        )
      )
  `.firstOrThrow().total;

  const pages = Math.max(1, Math.ceil(total / EQUATION_PAGE));
  const asked = query.page ?? 1;
  const page = Number.isInteger(asked) ? Math.min(Math.max(asked, 1), pages) : 1;

  // A page after the first also reads the last row of the page before it:
  // the balance after that row is what this page opens with.
  const carried = page > 1 ? 1 : 0;

  const found = db.query<WorksheetRow>`
    with moved as (
      select
        t.id,
        t.postedOn,
        t.reference,
        t.memo,
        ${partSum("assets")} as assetsCents,
        ${partSum("liabilities")} as liabilitiesCents,
        ${partSum("capital")} as capitalCents,
        ${partSum("revenue")} as revenueCents,
        ${partSum("expenses")} as expensesCents,
        bool_or(${account} = '' or a.code = ${account}) as touches
      from accountingLedger.entries e
      join accountingLedger.transactions t on t.id = e.transactionId
      join accountingLedger.accounts a on a.id = e.accountId
      where t.status = ${TransactionStatus.Posted}::accountingLedger.transactionStatus
        and t.postedOn >= ${from}::date
        and t.postedOn <= ${to}::date
      group by t.id
    ),
    ran as (
      select
        moved.*,
        sum(moved.assetsCents) over (order by moved.postedOn, moved.reference, moved.id) as assetsRun,
        sum(moved.liabilitiesCents) over (order by moved.postedOn, moved.reference, moved.id) as liabilitiesRun,
        sum(moved.capitalCents) over (order by moved.postedOn, moved.reference, moved.id) as capitalRun,
        sum(moved.revenueCents) over (order by moved.postedOn, moved.reference, moved.id) as revenueRun,
        sum(moved.expensesCents) over (order by moved.postedOn, moved.reference, moved.id) as expensesRun
      from moved
    )
    select
      ran.id,
      ran.reference,
      ran.postedOn::text as postedOn,
      ran.memo,
      ran.assetsCents::float8 as assetsCents,
      ran.liabilitiesCents::float8 as liabilitiesCents,
      ran.capitalCents::float8 as capitalCents,
      ran.revenueCents::float8 as revenueCents,
      ran.expensesCents::float8 as expensesCents,
      ran.assetsRun::float8 as assetsRun,
      ran.liabilitiesRun::float8 as liabilitiesRun,
      ran.capitalRun::float8 as capitalRun,
      ran.revenueRun::float8 as revenueRun,
      ran.expensesRun::float8 as expensesRun
    from ran
    where ran.touches
      and (ran.reference ilike ${pattern} or ran.memo ilike ${pattern})
    order by
      ran.postedOn,
      ran.reference,
      ran.id
    limit ${EQUATION_PAGE + carried}
    offset ${(page - 1) * EQUATION_PAGE - carried}
  `.all();

  const all = found.map((row) => ({
    id: row.id,
    reference: row.reference,
    postedOn: row.postedOn,
    memo: row.memo,
    change: {
      assetsCents: row.assetsCents,
      liabilitiesCents: row.liabilitiesCents,
      capitalCents: row.capitalCents,
      revenueCents: row.revenueCents,
      expensesCents: row.expensesCents,
    },
    balance: added(before, {
      assetsCents: row.assetsRun,
      liabilitiesCents: row.liabilitiesRun,
      capitalCents: row.capitalRun,
      revenueCents: row.revenueRun,
      expensesCents: row.expensesRun,
    }),
  }));

  const shown = all.slice(carried);
  const entries = entriesOf(shown.map((row) => row.id));

  return {
    rows: shown.map((row) => ({ ...row, entries: entries.get(row.id) ?? [] })),
    opening: carried === 1 && all.length > 0 ? all[0].balance : before,
    closing,
    total,
    page,
    pages,
  };
}

const NOTHING: EquationAmounts = {
  assetsCents: 0,
  liabilitiesCents: 0,
  capitalCents: 0,
  revenueCents: 0,
  expensesCents: 0,
};

/** The form the worksheet shows the equation in: equity as one column, or in its parts. */
export type EquationView = "basic" | "expanded";

/** What the equation page shows: a query with every field set, and the form of the equation. */
export interface EquationFilter {
  /** The first day of the period, or "" to start at the first entry. */
  from: string;

  /** The last day of the period. */
  to: string;

  /** The code of the account whose transactions are shown, or "" for every account. */
  account: string;

  /** Words looked for in the reference and the memo, or "" for none. */
  search: string;
  view: EquationView;
  page: number;
}

function dayOrNone(value: unknown): string {
  const text = String(value ?? "");

  return DAY.test(text) ? text : "";
}

/**
 * The filter an equation url asks for. lastDay is the day the period ends
 * on when the url names none: the day of the last posted transaction. With
 * no from in the url the period starts on January 1 of the year it ends in,
 * and with an empty from it starts at the first entry. A value the filter
 * does not know is left out.
 */
export function parseEquationFilter(query: Record<string, unknown>, lastDay: string): EquationFilter {
  const to = dayOrNone(query.to) || lastDay;
  const page = Number(query.page ?? 1);

  return {
    from: query.from === undefined ? `${to.slice(0, 4)}-01-01` : dayOrNone(query.from),
    to,
    account: /^\d{4}$/.test(String(query.account ?? "")) ? String(query.account) : "",
    search: String(query.q ?? "").trim().slice(0, 100),
    view: query.view === "expanded" ? "expanded" : "basic",
    page: Number.isInteger(page) && page > 0 ? page : 1,
  };
}

/**
 * The equation url that shows a filter, which a reload or a link opens
 * again. path is where the app routes the ledger's pages.
 */
export function equationUrl(filter: EquationFilter, path: string): string {
  const parts = [`from=${filter.from}`, `to=${filter.to}`];

  if (filter.account) {
    parts.push(`account=${filter.account}`);
  }

  if (filter.search) {
    parts.push(`q=${encodeURIComponent(filter.search)}`);
  }

  if (filter.view === "expanded") {
    parts.push("view=expanded");
  }

  if (filter.page > 1) {
    parts.push(`page=${filter.page}`);
  }

  return `${path}/equation?${parts.join("&")}`;
}
