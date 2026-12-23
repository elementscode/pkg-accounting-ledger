import {
  ACCOUNT_KINDS,
  Account,
  AccountBalance,
  AccountKind,
  kindGroupName,
  risesWithDebit,
} from "./models";

/** The accounts of one kind, such as every asset, and what they add up to. */
export interface AccountGroup {
  id: AccountKind;
  label: string;
  accounts: AccountBalance[];
  totalCents: number;
}


/**
 * The chart of accounts from the balance of each account, as
 * accountBalances() returns them: every account, grouped by kind in the
 * order the statements read them, with the total of each group. An account
 * with no entries is listed too, with a balance of zero. A balance is
 * positive when the account holds what its kind normally holds: cash in an
 * asset, a debt in a liability, sales in revenue, spending in a cost.
 */
export function chartFromBalances(balances: AccountBalance[]): AccountGroup[] {
  return ACCOUNT_KINDS.map((kind) => {
    const ofKind = balances.filter((balance) => balance.account.kind === kind);
    const totalCents = ofKind.reduce((sum, balance) => sum + balance.cents, 0);

    return { id: kind, label: kindGroupName(kind), accounts: ofKind, totalCents };
  });
}

/**
 * Puts a saved account in a chart: in place of the one it changed, or as a
 * new account with no entries. It keeps its entries and its balance. An
 * account that moved to a kind that goes up on the other side, such as an
 * asset that became a liability, has the same entries, so its balance takes
 * the other sign. The accounts of a group stay in the order of their codes.
 */
export function placeAccount(groups: AccountGroup[], saved: Account): AccountGroup[] {
  const all = groups.flatMap((group) => group.accounts);
  const found = all.find((balance) => balance.account.id === saved.id);
  const placed: AccountBalance = { account: saved, entries: found?.entries ?? 0, cents: found?.cents ?? 0 };

  if (found && risesWithDebit(found.account.kind) !== risesWithDebit(saved.kind)) {
    placed.cents = -found.cents;
  }

  const others = all.filter((balance) => balance.account.id !== saved.id);
  const inOrder = [...others, placed].sort((a, b) => a.account.code.localeCompare(b.account.code));

  return chartFromBalances(inOrder);
}

/**
 * One entry of a page of an account's register: its transaction, what the
 * entry changed the account by, and the balance of the account after it.
 * Both are in cents. postedOn is a calendar day, "2026-12-14".
 */
export interface RegisterEntry {
  id: string;
  transactionId: string;
  reference: string;
  postedOn: string;
  memo: string;
  changeCents: number;
  balanceCents: number;
}

/**
 * One page of an account's register, newest entry first. entries,
 * balanceCents and lastDay are of the whole account, over every page. page counts from
 * 1, and pages is how many there are, at least 1.
 */
export interface RegisterWindow {
  entries: number;
  balanceCents: number;

  /** The last day the account has an entry, or null for an account with none. */
  lastDay: string | null;
  page: number;
  pages: number;
  rows: RegisterEntry[];
}

/**
 * The query of one page of an account's register: "?page=3", and "?" for
 * the first page, which is the page with no query. It is a link by itself
 * on the account's page, which the browser reads against the address it is
 * on.
 */
export function registerQuery(page: number): string {
  if (page <= 1) {
    return "?";
  }

  return `?page=${page}`;
}

/** The balance of an account at the end of one day that has an entry. */
export interface BalanceOnDay {
  day: string;
  cents: number;
}
