import { Account, AccountKind, JournalLine, signedCents, toDay } from "./models";

/**
 * One line of a statement: an account or a caption, and its amount in cents.
 * A line that is one account carries the code of that account, so a page can
 * link the line to the entries behind it.
 */
export interface StatementAmount {
  label: string;
  cents: number;
  code?: string;
}

/** What was earned and what it cost over the period, and the result. */
export interface IncomeStatement {
  revenue: StatementAmount[];
  totalRevenueCents: number;
  costOfSales: StatementAmount[];
  totalCostOfSalesCents: number;
  grossProfitCents: number;
  operating: StatementAmount[];
  totalOperatingCents: number;
  netIncomeCents: number;
}

/** What the company has and who has a claim on it, at the end of the period. */
export interface BalanceSheet {
  assets: StatementAmount[];
  totalAssetsCents: number;
  liabilities: StatementAmount[];
  totalLiabilitiesCents: number;
  equity: StatementAmount[];
  totalEquityCents: number;
}

/**
 * Why cash changed over the period, by the indirect method: it starts from
 * net income and adjusts for what was earned or spent without cash moving.
 */
export interface CashFlow {
  netIncomeCents: number;
  adjustments: StatementAmount[];
  operatingCents: number;
  investing: StatementAmount[];
  investingCents: number;
  financing: StatementAmount[];
  financingCents: number;
  netChangeCents: number;
  openingCashCents: number;
  closingCashCents: number;
}

/** A period of days, both ends included, as calendar days: "2026-07-01". */
export interface DateRange {
  from: string;
  to: string;
}

/** The lines dated inside a period. */
export function linesWithin(lines: JournalLine[], range: DateRange): JournalLine[] {
  return lines.filter((line) => {
    const day = toDay(line.postedOn);

    return day >= range.from && day <= range.to;
  });
}

/** The lines dated before a day. */
export function linesBefore(lines: JournalLine[], day: string): JournalLine[] {
  return lines.filter((line) => toDay(line.postedOn) < day);
}

/** The lines dated on or before a day. */
export function linesThrough(lines: JournalLine[], day: string): JournalLine[] {
  return lines.filter((line) => toDay(line.postedOn) <= day);
}

/** The cash held after a set of lines, in cents. */
export function cashHeld(accounts: Account[], lines: JournalLine[]): number {
  return total(amounts(accounts, balances(accounts, lines), isCash));
}

export interface CashOnDay {
  day: string;
  cents: number;
}

/**
 * Cash is money that can be spent now: a bank account, and a processor
 * balance on its way there. Their codes are below 1100 in the chart of
 * accounts.
 */
export function isCash(account: Account): boolean {
  return account.kind === AccountKind.Asset && account.code < "1100";
}

/* An asset that is kept and used, such as equipment, has a code from 1500.
   Buying one is investing. The assets between are owed to the company by
   its customers, and are part of operating it. */
function isLongTermAsset(account: Account): boolean {
  return account.kind === AccountKind.Asset && account.code >= "1500";
}

/** The balance of each account, in cents, by account id. */
export function balances(accounts: Account[], lines: JournalLine[]): Map<string, number> {
  const kinds = new Map(accounts.map((account) => [account.id, account.kind]));
  const byAccount = new Map<string, number>();

  for (const line of lines) {
    const kind = kinds.get(line.accountId);

    if (!kind) {
      continue;
    }

    const sides = { debitCents: line.debitCents, creditCents: line.creditCents };
    const soFar = byAccount.get(line.accountId) ?? 0;

    byAccount.set(line.accountId, soFar + signedCents(kind, sides));
  }

  return byAccount;
}

/* The accounts that pass a test and have a balance, in the order of the
   chart of accounts. */
function amounts(
  accounts: Account[],
  byAccount: Map<string, number>,
  wanted: (account: Account) => boolean,
): StatementAmount[] {
  const rows: StatementAmount[] = [];

  for (const account of accounts) {
    const cents = byAccount.get(account.id) ?? 0;

    if (wanted(account) && cents !== 0) {
      rows.push({ label: account.name, cents, code: account.code });
    }
  }

  return rows;
}

function total(rows: StatementAmount[]): number {
  return rows.reduce((sum, row) => sum + row.cents, 0);
}

export function incomeStatementOf(accounts: Account[], lines: JournalLine[]): IncomeStatement {
  const byAccount = balances(accounts, lines);
  const revenue = amounts(accounts, byAccount, (account) => account.kind === AccountKind.Income);
  const costOfSales = amounts(accounts, byAccount, (account) => account.kind === AccountKind.Cogs);
  const operating = amounts(accounts, byAccount, (account) => account.kind === AccountKind.Expense);
  const grossProfitCents = total(revenue) - total(costOfSales);

  return {
    revenue,
    totalRevenueCents: total(revenue),
    costOfSales,
    totalCostOfSalesCents: total(costOfSales),
    grossProfitCents,
    operating,
    totalOperatingCents: total(operating),
    netIncomeCents: grossProfitCents - total(operating),
  };
}

/**
 * Income and costs are not on a balance sheet. Their result, net income, is:
 * it belongs to the owners, so it is a line of equity, retained earnings.
 */
export function balanceSheetOf(accounts: Account[], lines: JournalLine[]): BalanceSheet {
  const byAccount = balances(accounts, lines);
  const assets = amounts(accounts, byAccount, (account) => account.kind === AccountKind.Asset);
  const liabilities = amounts(accounts, byAccount, (account) => account.kind === AccountKind.Liability);
  const equity = amounts(accounts, byAccount, (account) => account.kind === AccountKind.Equity);
  const netIncomeCents = incomeStatementOf(accounts, lines).netIncomeCents;

  if (netIncomeCents !== 0) {
    equity.push({ label: "Retained earnings", cents: netIncomeCents });
  }

  return {
    assets,
    totalAssetsCents: total(assets),
    liabilities,
    totalLiabilitiesCents: total(liabilities),
    equity,
    totalEquityCents: total(equity),
  };
}

/* An asset that grew used cash, so its change counts against cash. */
function asUseOfCash(rows: StatementAmount[], prefix: string): StatementAmount[] {
  return rows.map((row) => ({ ...row, label: `${prefix} ${row.label}`, cents: -row.cents }));
}

function asSourceOfCash(rows: StatementAmount[], prefix: string): StatementAmount[] {
  return rows.map((row) => ({ ...row, label: `${prefix} ${row.label}` }));
}

/**
 * The cash flow of a period, from the lines dated in it. Summed over only
 * those lines, the balance of an account is its change over the period.
 * openingCashCents is the cash held when the period began.
 */
export function cashFlowOf(
  accounts: Account[],
  lines: JournalLine[],
  openingCashCents: number = 0,
): CashFlow {
  const byAccount = balances(accounts, lines);
  const netIncomeCents = incomeStatementOf(accounts, lines).netIncomeCents;

  const owedToUs = amounts(accounts, byAccount, (account) => {
    return account.kind === AccountKind.Asset && !isCash(account) && !isLongTermAsset(account);
  });

  const owedByUs = amounts(accounts, byAccount, (account) => account.kind === AccountKind.Liability);
  const longTerm = amounts(accounts, byAccount, isLongTermAsset);
  const fromOwners = amounts(accounts, byAccount, (account) => account.kind === AccountKind.Equity);

  const adjustments = [
    ...asUseOfCash(owedToUs, "Change in"),
    ...asSourceOfCash(owedByUs, "Change in"),
  ];

  const investing = asUseOfCash(longTerm, "Purchase of");
  const financing = asSourceOfCash(fromOwners, "Invested as");
  const operatingCents = netIncomeCents + total(adjustments);
  const netChangeCents = operatingCents + total(investing) + total(financing);

  return {
    netIncomeCents,
    adjustments,
    operatingCents,
    investing,
    investingCents: total(investing),
    financing,
    financingCents: total(financing),
    netChangeCents,
    openingCashCents,
    closingCashCents: openingCashCents + total(amounts(accounts, byAccount, isCash)),
  };
}

/** The cash held at the end of each day that has an entry, oldest first. */
export function cashByDay(accounts: Account[], lines: JournalLine[]): CashOnDay[] {
  const cash = new Set(accounts.filter(isCash).map((account) => account.id));
  const changeOn = new Map<string, number>();

  for (const line of lines) {
    const day = toDay(line.postedOn);
    const change = cash.has(line.accountId) ? line.debitCents - line.creditCents : 0;

    changeOn.set(day, (changeOn.get(day) ?? 0) + change);
  }

  const days = [...changeOn.keys()].sort();
  const held: CashOnDay[] = [];
  let cents = 0;

  for (const day of days) {
    cents += changeOn.get(day) ?? 0;
    held.push({ day, cents });
  }

  return held;
}

/** What was earned and what it cost in one calendar month, "2026-03". */
export interface MonthOfIncome {
  month: string;
  revenueCents: number;
  costCents: number;
}

/** Revenue and costs for each month that has an entry, oldest first. */
export function incomeByMonth(accounts: Account[], lines: JournalLine[]): MonthOfIncome[] {
  const kinds = new Map(accounts.map((account) => [account.id, account.kind]));
  const byMonth = new Map<string, MonthOfIncome>();

  for (const line of lines) {
    const kind = kinds.get(line.accountId);
    const month = toDay(line.postedOn).slice(0, 7);
    const found = byMonth.get(month) ?? { month, revenueCents: 0, costCents: 0 };

    if (kind === AccountKind.Income) {
      found.revenueCents += line.creditCents - line.debitCents;
    }

    if (kind === AccountKind.Cogs || kind === AccountKind.Expense) {
      found.costCents += line.debitCents - line.creditCents;
    }

    byMonth.set(month, found);
  }

  return [...byMonth.values()].sort((a, b) => a.month.localeCompare(b.month));
}

/**
 * Equity at the end of one calendar month, "2026-03", in its two parts:
 * what owners put in, and what the company has earned since it began.
 */
export interface MonthOfEquity {
  month: string;
  investedCents: number;
  retainedCents: number;
}

/** Equity at the end of each month that has an entry, oldest first. */
export function equityByMonth(accounts: Account[], lines: JournalLine[]): MonthOfEquity[] {
  const kinds = new Map(accounts.map((account) => [account.id, account.kind]));
  const changeIn = new Map<string, { invested: number; earned: number }>();

  for (const line of lines) {
    const kind = kinds.get(line.accountId);
    const month = toDay(line.postedOn).slice(0, 7);
    const found = changeIn.get(month) ?? { invested: 0, earned: 0 };
    const credit = line.creditCents - line.debitCents;

    if (kind === AccountKind.Equity) {
      found.invested += credit;
    }

    // Income is a credit and a cost a debit, so their credits less their
    // debits is what the month earned.
    if (kind === AccountKind.Income || kind === AccountKind.Cogs || kind === AccountKind.Expense) {
      found.earned += credit;
    }

    changeIn.set(month, found);
  }

  const months = [...changeIn.keys()].sort();
  const held: MonthOfEquity[] = [];
  let investedCents = 0;
  let retainedCents = 0;

  for (const month of months) {
    investedCents += changeIn.get(month)?.invested ?? 0;
    retainedCents += changeIn.get(month)?.earned ?? 0;
    held.push({ month, investedCents, retainedCents });
  }

  return held;
}

/** The first and last day with an entry, or null for an empty journal. */
export function period(lines: JournalLine[]): { from: string; to: string } | null {
  const days = lines.map((line) => toDay(line.postedOn)).sort();

  if (days.length === 0) {
    return null;
  }

  return { from: days[0], to: days[days.length - 1] };
}
