export type AccountKind = "asset" | "liability" | "equity" | "income" | "cogs" | "expense";

export interface Account {
  id: string;
  code: string;
  name: string;
  kind: AccountKind;
}

/** An account to add to the chart of accounts. */
export interface NewAccount {
  code: string;
  name: string;
  kind: AccountKind;
}

/** One line of a transaction to post, on the account with a code. */
export interface PostedLine {
  code: string;
  debitCents: number;
  creditCents: number;
}

/**
 * A transaction to post. postedOn is a calendar day, "2026-12-14". source and
 * sourceId name the record it came from in another system, such as "stripe"
 * and a charge id. Posting the same source and sourceId again changes
 * nothing and returns the id of the first transaction.
 */
export interface Posting {
  postedOn: string;
  memo: string;
  lines: PostedLine[];
  source?: string;
  sourceId?: string;
}

/** An account with the sum of its entries, in whole cents. */
export interface AccountBalance {
  account: Account;
  entries: number;
  cents: number;
}

/**
 * Assets, cost of goods sold and expenses go up with a debit. Liabilities,
 * equity and income go up with a credit.
 */
export function risesWithDebit(kind: AccountKind): boolean {
  return kind === "asset" || kind === "cogs" || kind === "expense";
}

/**
 * Money is whole cents, as an integer, wherever it is stored, sent or added
 * up. Dollars exist only where an amount is drawn on screen or typed in.
 */
export function toCents(dollars: number | null | undefined): number {
  return Math.round((dollars ?? 0) * 100);
}

export function toDollars(cents: number): number {
  return cents / 100;
}
