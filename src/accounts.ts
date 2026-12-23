import { Account, AccountBalance, AccountKind, JournalLine, signedCents, toDay } from "./models";

/** The accounts of one kind, such as every asset, and what they add up to. */
export interface AccountGroup {
  id: AccountKind;
  label: string;
  accounts: AccountBalance[];
  totalCents: number;
}

const GROUPS: [AccountKind, string][] = [
  [AccountKind.Asset, "Assets"],
  [AccountKind.Liability, "Liabilities"],
  [AccountKind.Equity, "Equity"],
  [AccountKind.Income, "Revenue"],
  [AccountKind.Cogs, "Cost of sales"],
  [AccountKind.Expense, "Operating costs"],
];

const KIND_NAMES: Record<AccountKind, string> = {
  [AccountKind.Asset]: "Asset",
  [AccountKind.Liability]: "Liability",
  [AccountKind.Equity]: "Equity",
  [AccountKind.Income]: "Revenue",
  [AccountKind.Cogs]: "Cost of sales",
  [AccountKind.Expense]: "Operating cost",
};

/** The kind of an account as a reader names it: "Asset", "Operating cost". */
export function kindName(kind: AccountKind): string {
  return KIND_NAMES[kind];
}

/**
 * The page of one account: its entries with a running balance. path is
 * where the app routes the ledger's pages.
 */
export function accountUrl(code: string, path: string = "/ledger"): string {
  return `${path}/accounts/${code}`;
}

/** The page of one transaction, by its reference, such as "TX-0002". */
export function transactionUrl(reference: string, path: string = "/ledger", back: string = ""): string {
  if (back === "") {
    return `${path}/transactions/${reference}`;
  }

  return `${path}/transactions/${reference}?back=${encodeURIComponent(back)}`;
}

function balanceOf(account: Account, lines: JournalLine[]): AccountBalance {
  const own = lines.filter((line) => line.accountId === account.id);

  const cents = own.reduce((sum, line) => {
    return sum + signedCents(account.kind, line);
  }, 0);

  return { account, cents, entries: own.length };
}

/**
 * The chart of accounts: every account, grouped by kind in the order the
 * statements read them, each with its balance. An account with no entries is
 * listed too, with a balance of zero. A balance is positive when the account
 * holds what its kind normally holds: cash in an asset, a debt in a
 * liability, sales in revenue, spending in a cost.
 */
export function chartOfAccounts(accounts: Account[], lines: JournalLine[]): AccountGroup[] {
  return GROUPS.map(([kind, label]) => {
    const ofKind = accounts.filter((account) => account.kind === kind);
    const balances = ofKind.map((account) => balanceOf(account, lines));
    const totalCents = balances.reduce((sum, balance) => sum + balance.cents, 0);

    return { id: kind, label, accounts: balances, totalCents };
  });
}

/**
 * One entry of an account's register: the journal line, what it changed the
 * account by, and the balance of the account after it. Both are in cents.
 */
export interface RegisterRow {
  id: string;
  line: JournalLine;
  changeCents: number;
  balanceCents: number;
}

/* The order a register is read in: by day, then by transaction, then in the
   order the entries were written. */
function inPostedOrder(first: JournalLine, second: JournalLine): number {
  const byDay = toDay(first.postedOn).localeCompare(toDay(second.postedOn));

  if (byDay !== 0) {
    return byDay;
  }

  const byReference = first.reference.localeCompare(second.reference);

  if (byReference !== 0) {
    return byReference;
  }

  return new Date(first.createdAt).getTime() - new Date(second.createdAt).getTime();
}

/**
 * The register of one account: its entries, oldest first, each with the
 * balance of the account after it. The last row's balance is the balance of
 * the account.
 */
export function register(account: Account, lines: JournalLine[]): RegisterRow[] {
  const own = lines.filter((line) => line.accountId === account.id).sort(inPostedOrder);
  const rows: RegisterRow[] = [];
  let balanceCents = 0;

  for (const line of own) {
    const changeCents = signedCents(account.kind, line);

    balanceCents += changeCents;
    rows.push({ id: line.id, line, changeCents, balanceCents });
  }

  return rows;
}

/** The balance of an account at the end of one day that has an entry. */
export interface BalanceOnDay {
  day: string;
  cents: number;
}

/** The balance of an account at the end of each day it has an entry, oldest first. */
export function balanceByDay(rows: RegisterRow[]): BalanceOnDay[] {
  const days: BalanceOnDay[] = [];

  for (const row of rows) {
    const day = toDay(row.line.postedOn);
    const last = days.at(-1);

    if (last && last.day === day) {
      last.cents = row.balanceCents;
    } else {
      days.push({ day, cents: row.balanceCents });
    }
  }

  return days;
}
