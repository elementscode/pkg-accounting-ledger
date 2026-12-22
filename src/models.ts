import type { LiveView } from "@elements/app";

/** What a person can do in the ledger. The app's authorize hook is given one. */
export enum LedgerAction {
  /** Open the ledger's pages and read the accounts, the journal, the statements, the imports and the rules. */
  Read,

  /** Start a transaction, change its date and memo, and add, change or delete a journal line. */
  Post,

  /** Add an account, change an account's code, name and kind, and save a chart of accounts. */
  ManageAccounts,

  /** Approve imported transactions, which posts their journal entries. */
  Approve,

  /** Add, change and delete the rules that match an imported transaction to an account. */
  ManageRules,
}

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

/**
 * One line of the journal: a ledger entry with the date, reference and memo
 * of its transaction. It is a debit or a credit, in whole cents. postedOn is
 * a calendar day, "2026-12-01", and a Date after the grid's date editor has
 * written it.
 */
export interface JournalLine {
  id: string;
  transactionId: string;
  reference: string;
  postedOn: string | Date;
  memo: string;
  accountId: string;
  debitCents: number;
  creditCents: number;
  createdAt: Date;
}

/**
 * A journal line as a grid shows it. A grid cell formats and edits a number
 * of dollars, so these fields are the line's cents written as dollars, for
 * display and for typing only. Nothing is added up from them.
 *
 * amount is the entry as a reader thinks of it: positive when the account
 * went up, negative when it went down. assets, liabilities and equity are
 * the entry in its column of the accounting equation, with null in the other
 * two. Income and costs are equity, and a cost is negative. net is the entry
 * as one signed number: a debit is positive, a credit negative.
 */
export interface DisplayLine extends JournalLine {
  amount: number;
  assets: number | null;
  liabilities: number | null;
  equity: number | null;
  net: number;
  debit: number;
  credit: number;
}

export interface Sides {
  debitCents: number;
  creditCents: number;
}

/** The signed change to an account, in cents, that a debit or credit makes. */
export function signedCents(kind: AccountKind, sides: Sides): number {
  const net = sides.debitCents - sides.creditCents;

  if (risesWithDebit(kind)) {
    return net;
  }

  return -net;
}

/** The debit or credit that makes a signed change to an account. */
export function sidesOf(kind: AccountKind, cents: number): Sides {
  const isDebit = risesWithDebit(kind) === cents > 0;

  if (isDebit) {
    return { debitCents: Math.abs(cents), creditCents: 0 };
  }

  return { debitCents: 0, creditCents: Math.abs(cents) };
}

/**
 * The accounting equation is assets = liabilities + equity. An asset is on
 * the left of it. Every other account is on the right: a liability, equity,
 * and income and costs, which add to and take away from equity.
 */
export type EquationSide = "assets" | "claims";

export function equationSide(kind: AccountKind): EquationSide {
  if (kind === "asset") {
    return "assets";
  }

  return "claims";
}

/** The column of the equation an account is in. */
export type EquationColumn = "assets" | "liabilities" | "equity";

export function equationColumn(kind: AccountKind): EquationColumn {
  if (kind === "asset") {
    return "assets";
  }

  if (kind === "liability") {
    return "liabilities";
  }

  return "equity";
}

/**
 * What an entry does to its side of the equation, in cents. A debit adds to
 * the assets side. A credit adds to the liabilities + equity side, so a cost,
 * which is a debit, takes away from it.
 */
export function effectCents(kind: AccountKind, sides: Sides): number {
  const net = sides.debitCents - sides.creditCents;

  if (equationSide(kind) === "assets") {
    return net;
  }

  return -net;
}

/** The debit or credit that has an effect on its side of the equation. */
export function sidesOfEffect(kind: AccountKind, cents: number): Sides {
  const isDebit = (equationSide(kind) === "assets") === cents > 0;

  if (isDebit) {
    return { debitCents: Math.abs(cents), creditCents: 0 };
  }

  return { debitCents: 0, creditCents: Math.abs(cents) };
}

/** A transaction without its lines. postedOn is a calendar day, "2026-12-14". */
export interface Transaction {
  id: string;
  reference: string;
  postedOn: string;
  memo: string;
}

/** The calendar day of a postedOn value, as "2026-12-01". */
export function toDay(postedOn: string | Date): string {
  if (postedOn instanceof Date) {
    return postedOn.toISOString().slice(0, 10);
  }

  return postedOn.slice(0, 10);
}

/** How far each transaction is from balancing, in cents, by transaction id. */
export function imbalances(lines: JournalLine[]): Map<string, number> {
  const byTransaction = new Map<string, number>();

  for (const line of lines) {
    const soFar = byTransaction.get(line.transactionId) ?? 0;

    byTransaction.set(line.transactionId, soFar + line.debitCents - line.creditCents);
  }

  return byTransaction;
}

export function kindOf(accounts: Account[], accountId: string): AccountKind {
  const account = accounts.find((each) => each.id === accountId);

  if (!account) {
    return "asset";
  }

  return account.kind;
}

/** The line with the dollar fields a grid shows, worked out from its cents. */
export function toDisplay(accounts: Account[], line: JournalLine): DisplayLine {
  const kind = kindOf(accounts, line.accountId);
  const sides = { debitCents: line.debitCents, creditCents: line.creditCents };
  const shown = { assets: null, liabilities: null, equity: null } as Record<EquationColumn, number | null>;

  shown[equationColumn(kind)] = toDollars(effectCents(kind, sides));

  return {
    ...line,
    ...shown,
    amount: toDollars(signedCents(kind, sides)),
    net: toDollars(line.debitCents - line.creditCents),
    debit: toDollars(line.debitCents),
    credit: toDollars(line.creditCents),
  };
}

/**
 * A row as a grid is given it. A grid of the ledger holds journal lines with
 * their dollar fields, and on the transaction page two rows that are not
 * lines, so its rows have no one type.
 */
export type GridRow = Record<string, any>;

/** The journal line under a row a grid showed, without its dollar fields. */
export function toLine(row: GridRow): JournalLine {
  return {
    id: row.id,
    transactionId: row.transactionId,
    reference: row.reference,
    postedOn: row.postedOn,
    memo: row.memo,
    accountId: row.accountId,
    debitCents: row.debitCents,
    creditCents: row.creditCents,
    createdAt: row.createdAt,
  };
}

/**
 * An account is shown by its name. Its code, such as 4000, only orders the
 * chart of accounts: beside an amount it reads as a quantity.
 */
export function accountLabel(account: Account): string {
  return account.name;
}

/**
 * Which entries of the journal to show: those of one account by its code,
 * or of some kinds of account, dated in a period. An empty field does not
 * narrow the journal. The kind "cash" is the accounts that hold cash. back
 * does not narrow anything: it is where the reader came from.
 */
export interface JournalFilter {
  account: string;
  kinds: string[];
  from: string;
  to: string;

  /** The page that linked to the journal, to go back to, or "" for none. */
  back: string;
}

/**
 * The attributes of each View template, as its page function returns them.
 * path is where the app mounted the ledger's router. Every link in a View
 * starts with it.
 */
export interface OverviewViewData {
  path: string;
  accounts: Account[];
  journal: LiveView<JournalLine>;
}

export interface JournalViewData {
  path: string;
  accounts: Account[];
  journal: LiveView<JournalLine>;
  filter: JournalFilter;
}

export interface TransactionViewData {
  path: string;
  transaction: Transaction;
  accounts: Account[];
  lines: LiveView<JournalLine>;

  /** The page the transaction was opened from. */
  back: string;
}

export interface AccountsViewData {
  path: string;
  accounts: Account[];
  journal: LiveView<JournalLine>;
}

export interface AccountViewData {
  path: string;
  account: Account;
  journal: LiveView<JournalLine>;
}

/** The span the statements show, and which quarter or month of it by id. */
export interface StatementsChoice {
  span: "ytd" | "quarter" | "month";
  period: string;
}

export interface StatementsViewData {
  path: string;
  accounts: Account[];
  journal: LiveView<JournalLine>;
  view: StatementsChoice;
}

/** How long each column of a comparison covers. */
export interface CompareChoice {
  span: "month" | "quarter";
}

export interface CompareViewData {
  path: string;
  accounts: Account[];
  journal: LiveView<JournalLine>;
  view: CompareChoice;
}

/**
 * A transaction from a bank or from a payment processor. amountCents is
 * signed: negative is money leaving cashAccountCode, positive is money
 * arriving.
 */
export interface ImportedTransaction {
  /** The system it came from, such as "bank" or "stripe". */
  source: string;

  /** Its stable id in that system. */
  sourceId: string;

  /** The calendar day it posted, "2026-12-14". */
  postedOn: string;
  description: string;
  amountCents: number;

  /** The code of the ledger account of the bank account, such as "1010". */
  cashAccountCode: string;
}

/** The account an imported transaction belongs to, as the classify hook suggests it. */
export interface Classification {
  /** An id from the accounts passed to classify. */
  accountId: string;

  /** From 0 to 1. */
  confidence: number;
  reason: string;

  /** An account to add to the chart. It is created only when a person approves it. */
  newAccount?: NewAccount;
}

/**
 * What importing one transaction did. posted has the id of the ledger
 * transaction. review has the id of the import waiting for a person.
 * duplicate means its source and sourceId were imported before.
 */
export interface ImportResult {
  status: "posted" | "review" | "duplicate";
  transactionId?: string;
  importId?: string;
}

/** A saved rule: a description pattern and the account it maps to. */
export interface Rule {
  id: string;

  /** The text looked for in a description, compared without regard to case. */
  pattern: string;

  /** contains matches the pattern anywhere in a description. exact matches all of it. */
  kind: "contains" | "exact";
  accountId: string;
}

/** A rule to save. With an id it changes that rule. */
export interface SavedRule {
  id?: string;
  pattern: string;
  kind?: "contains" | "exact";
  accountId: string;
}

/**
 * An imported transaction that is not posted yet. accountId, confidence and
 * reason are the suggestion of the classify hook, and are null and "" when
 * there is none. newAccount is an account the hook proposed.
 */
export interface PendingImport extends ImportedTransaction {
  id: string;
  status: "pending" | "review";
  accountId: string | null;
  confidence: number | null;
  reason: string;
  newAccount: NewAccount | null;
}

/**
 * How a person approves an import. With nothing set, the suggestion is
 * approved as it is. accountId picks another account. createNewAccount
 * creates the proposed account and posts to it. pattern is the rule to save
 * when the account differs from the suggestion: left out, it is derived
 * from the description, and "" saves no rule.
 */
export interface Approval {
  accountId?: string;
  createNewAccount?: boolean;
  pattern?: string;
}

/** What approving an import did: the ledger transaction, and the rule it saved if any. */
export interface Approved {
  importId: string;
  transactionId: string;
  rule?: Rule;
}

export interface ReviewViewData {
  path: string;
  accounts: Account[];
  imports: PendingImport[];
}

export interface RulesViewData {
  path: string;
  accounts: Account[];
  rules: Rule[];
}
