import type { LiveView } from "@elements/app";

/** What a person can do in the ledger. The app's authorize hook is given one. */
export enum AccountingLedgerAction {
  /** Open the ledger's pages and read the accounts, the journal, the statements, the imports and the rules. */
  Read,

  /** Start a draft, change it, post it or delete it, and reverse a posted transaction. */
  Post,

  /** Add an account, change an account's code, name and kind, and save a chart of accounts. */
  ManageAccounts,

  /** Approve imported transactions, which posts their journal entries. */
  Approve,

  /** Add, change and delete the rules that match an imported transaction to an account. */
  ManageRules,

  /** Open the books check page and run the check of the books. */
  Verify,

  /** Close the books through a day, and reopen them. */
  Close,
}

/**
 * What kind of account it is. The values are the labels of the Postgres type
 * accountingLedger.accountKind. Cogs is the cost of delivering the product, kept apart
 * from operating expenses so gross margin can be read from the ledger.
 */
export enum AccountKind {
  Asset = "asset",
  Liability = "liability",
  Equity = "equity",
  Income = "income",
  Cogs = "cogs",
  Expense = "expense",
}

/* The one name of each kind of account, in the words the statements use. */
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

/* The one name of the accounts of each kind together. */
const KIND_GROUP_NAMES: Record<AccountKind, string> = {
  [AccountKind.Asset]: "Assets",
  [AccountKind.Liability]: "Liabilities",
  [AccountKind.Equity]: "Equity",
  [AccountKind.Income]: "Revenue",
  [AccountKind.Cogs]: "Cost of sales",
  [AccountKind.Expense]: "Operating costs",
};

/** The accounts of a kind as a reader names them together: "Assets", "Operating costs". */
export function kindGroupName(kind: AccountKind): string {
  return KIND_GROUP_NAMES[kind];
}

/** Every kind of account, in the order of the chart of accounts. */
export const ACCOUNT_KINDS: AccountKind[] = [
  AccountKind.Asset,
  AccountKind.Liability,
  AccountKind.Equity,
  AccountKind.Income,
  AccountKind.Cogs,
  AccountKind.Expense,
];

/**
 * Where a transaction stands. The values are the labels of the Postgres type
 * accountingLedger.transactionStatus. A draft is a transaction a person is still
 * writing, one line at a time: its entries may be out of balance, it can be
 * changed and deleted, and no balance or statement counts it. A posted
 * transaction has entries that balance, and the database refuses every
 * change to it. It is corrected by a second transaction that reverses it.
 */
export enum TransactionStatus {
  Draft = "draft",
  Posted = "posted",
}

/**
 * How a rule compares its pattern with a description. The values are the
 * labels of the Postgres type accountingLedger.ruleKind. Contains matches the pattern
 * anywhere in a description. Exact matches a description that is the
 * pattern.
 */
export enum RuleKind {
  Contains = "contains",
  Exact = "exact",
}

/**
 * Where an imported transaction stands. The values are the labels of the
 * Postgres type accountingLedger.importStatus. Pending is stored and not yet
 * classified. Review waits for a person. Posted has a ledger transaction.
 * Withdrawn is an import its source took back: the row stays, and nothing
 * of it is in the books.
 */
export enum ImportStatus {
  Pending = "pending",
  Review = "review",
  Posted = "posted",
  Withdrawn = "withdrawn",
}

/** An import as it stands: what findImport, correctImport and withdrawImport return. */
export interface ImportState {
  id: string;
  source: string;
  sourceId: string;
  status: ImportStatus;

  /** The calendar day, description and signed amount the import has now. */
  postedOn: string;
  description: string;
  amountCents: number;

  /** The account it is suggested for or posted to, or null. */
  accountId: string | null;

  /** Its posted transaction, or null while it has none. */
  transactionId: string | null;
}

/** What a source changed about a transaction it reported before. A field left out stays as it is. */
export interface ImportChange {
  postedOn?: string;
  description?: string;
  amountCents?: number;
}

/**
 * What importing one transaction did. Duplicate means its source and
 * sourceId were imported before.
 */
export enum ImportOutcome {
  Posted = "posted",
  Review = "review",
  Duplicate = "duplicate",
}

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
 * sourceId name the record it came from in another system, such as "processor"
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

/**
 * The accounts a posting of a payment, refund, payout, receipt or invoice
 * uses, each by its code or its id. A member left out is the account with
 * the code of POSTING_ACCOUNTS. shipping has no such code, and refunds left
 * out is the account the payment credited.
 */
export interface PostingAccounts {
  /** The bank account a payout or a receipt arrives in. An asset. */
  bank?: string;

  /** What the payment processor holds for the business. An asset. */
  processor?: string;

  /** What customers owe on invoices. An asset. */
  receivable?: string;

  /** Sales tax collected and owed to the state. A liability. */
  salesTax?: string;

  /** Money taken for something not delivered yet. A liability. */
  deferredRevenue?: string;

  /** What the business earns from its sales. Revenue. */
  revenue?: string;

  /** What customers pay for shipping. Revenue. */
  shipping?: string;

  /** Sales handed back, when they are kept apart from sales. Revenue. */
  refunds?: string;

  /** What the processor charges. A cost of sales or an operating cost. */
  fees?: string;
}

/**
 * The code of the account each posting uses when the call names none. A
 * chart that has these accounts under these codes needs no `accounts`.
 */
export const POSTING_ACCOUNTS = {
  bank: "1010",
  processor: "1050",
  receivable: "1100",
  salesTax: "2200",
  deferredRevenue: "2300",
  revenue: "4000",
  fees: "5100",
} as const;

/**
 * The chart of accounts a small company starts with, which addStandardChart
 * adds. It has the account of every code in POSTING_ACCOUNTS, so postPayment
 * and the four functions beside it post to it with no `accounts`.
 */
export const STANDARD_CHART: NewAccount[] = [
  { code: "1010", name: "Checking", kind: AccountKind.Asset },
  { code: "1020", name: "Savings", kind: AccountKind.Asset },
  { code: "1050", name: "Payment Processor Balance", kind: AccountKind.Asset },
  { code: "1100", name: "Accounts Receivable", kind: AccountKind.Asset },
  { code: "1200", name: "Prepaid Expenses", kind: AccountKind.Asset },
  { code: "1500", name: "Equipment", kind: AccountKind.Asset },
  { code: "2000", name: "Accounts Payable", kind: AccountKind.Liability },
  { code: "2010", name: "Business Credit Card", kind: AccountKind.Liability },
  { code: "2100", name: "Payroll Liabilities", kind: AccountKind.Liability },
  { code: "2200", name: "Sales Tax Payable", kind: AccountKind.Liability },
  { code: "2300", name: "Deferred Revenue", kind: AccountKind.Liability },
  { code: "3000", name: "Owner's Capital", kind: AccountKind.Equity },
  { code: "3100", name: "Owner's Draws", kind: AccountKind.Equity },
  { code: "3900", name: "Retained Earnings", kind: AccountKind.Equity },
  { code: "4000", name: "Sales", kind: AccountKind.Income },
  { code: "4900", name: "Interest Income", kind: AccountKind.Income },
  { code: "5100", name: "Payment Processing Fees", kind: AccountKind.Cogs },
  { code: "6000", name: "Salaries and Wages", kind: AccountKind.Expense },
  { code: "6010", name: "Payroll Taxes", kind: AccountKind.Expense },
  { code: "6100", name: "Software Subscriptions", kind: AccountKind.Expense },
  { code: "6200", name: "Contractors", kind: AccountKind.Expense },
  { code: "6300", name: "Legal and Accounting", kind: AccountKind.Expense },
  { code: "6400", name: "Advertising and Marketing", kind: AccountKind.Expense },
  { code: "6500", name: "Office Expenses", kind: AccountKind.Expense },
  { code: "6510", name: "Rent", kind: AccountKind.Expense },
  { code: "6700", name: "Insurance", kind: AccountKind.Expense },
  { code: "6800", name: "Bank Fees", kind: AccountKind.Expense },
  { code: "6950", name: "Interest Expense", kind: AccountKind.Expense },
  { code: "6990", name: "Uncategorized Expense", kind: AccountKind.Expense },
];

/** What a customer's payment is for, which decides the account it credits. */
export enum PaymentFor {
  /** A sale earned now: the revenue account. */
  Revenue = "revenue",

  /** Something delivered later: the deferred revenue account. */
  DeferredRevenue = "deferredRevenue",

  /** An invoice posted before: the receivable account. */
  Receivable = "receivable",
}

/**
 * What every posting of a money event has. source and sourceId name the
 * app's record, and the same two post once. postedOn is a calendar day,
 * "2026-12-14".
 */
export interface MoneyPosting {
  source: string;
  sourceId: string;
  postedOn: string;
  memo: string;
  accounts?: PostingAccounts;
}

/** A customer's payment through a processor, in whole cents. */
export interface PaymentPosting extends MoneyPosting {
  /** What the customer paid, with tax and shipping. */
  grossCents: number;

  /** What the processor kept. */
  feeCents?: number;

  /** The part of the gross that is sales tax. */
  taxCents?: number;

  /** The part of the gross that is the shipping charge. */
  shippingCents?: number;
  for?: PaymentFor;
}

/** A refund of a payment made through a processor, in whole cents. */
export interface RefundPosting extends MoneyPosting {
  /** What went back to the customer, with tax and shipping. */
  amountCents: number;

  /** The part of its fee the processor returned. */
  feeRefundedCents?: number;

  /** The part of the amount that is sales tax handed back. */
  taxCents?: number;

  /** The part of the amount that is the shipping charge handed back. */
  shippingCents?: number;

  /** What the refunded payment was for. */
  for?: PaymentFor;
}

/** A payout from the processor's balance to the bank, in whole cents. */
export interface PayoutPosting extends MoneyPosting {
  /** What arrives at the bank. */
  amountCents: number;

  /** What the processor charged for the payout, on top of the amount. */
  feeCents?: number;
}

/** Money a customer paid straight to the bank against a receivable, in whole cents. */
export interface ReceiptPosting extends MoneyPosting {
  amountCents: number;
}

/** An invoice a customer now owes, in whole cents. */
export interface InvoicePosting extends MoneyPosting {
  /** The invoice's total, with tax. */
  amountCents: number;

  /** The part of the total that is sales tax. */
  taxCents?: number;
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
  return kind === AccountKind.Asset || kind === AccountKind.Cogs || kind === AccountKind.Expense;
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

  /** Where the line's transaction stands. Only a line of a draft can be changed. */
  status: TransactionStatus;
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
  if (kind === AccountKind.Asset) {
    return "assets";
  }

  return "claims";
}

/** The column of the equation an account is in. */
export type EquationColumn = "assets" | "liabilities" | "equity";

export function equationColumn(kind: AccountKind): EquationColumn {
  if (kind === AccountKind.Asset) {
    return "assets";
  }

  if (kind === AccountKind.Liability) {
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
  status: TransactionStatus;

  /** The reference of the transaction this one reverses, or null. */
  reverses: string | null;

  /** The reference of the posted transaction that reverses this one, or null. */
  reversedBy: string | null;
}

/** The first calendar day a transaction or an import can be dated. */
export const FIRST_BOOK_DAY = "1900-01-01";

/** The last calendar day a transaction or an import can be dated. */
export const LAST_BOOK_DAY = "2199-12-31";

const BOOK_DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Whether a value is a calendar day the books can hold: a text written
 * "2026-12-14", a day the calendar has, from FIRST_BOOK_DAY to
 * LAST_BOOK_DAY. The check constraints transactionsPostedOnRange and
 * importsPostedOnRange hold the same two days in the database.
 */
export function isBookDay(value: unknown): value is string {
  // The length is checked before the expression reads the text.
  if (typeof value !== "string" || value.length !== 10 || !BOOK_DAY.test(value)) {
    return false;
  }

  if (value < FIRST_BOOK_DAY || value > LAST_BOOK_DAY) {
    return false;
  }

  const date = new Date(`${value}T00:00:00Z`);

  // The 31st of February is read as a day of March, which is another text.
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** The calendar day of a postedOn value, as "2026-12-01". */
export function toDay(postedOn: string | Date): string {
  if (postedOn instanceof Date) {
    return postedOn.toISOString().slice(0, 10);
  }

  return postedOn.slice(0, 10);
}

/**
 * Today as "2026-12-01", on the clock of the machine that runs this code:
 * its local calendar day, not the UTC day. At 5pm in Los Angeles on
 * December 23 it is "2026-12-23", while the UTC day is already the 24th.
 */
export function localToday(): string {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");

  return `${now.getFullYear()}-${month}-${day}`;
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

/**
 * The lines of the posted transactions among journal lines: those of each
 * transaction whose debits and credits are equal and more than zero. This is
 * the rule the ledger keeps a transaction's status by, so a page that holds
 * every line of the journal counts the same lines the server's balances and
 * statements count. The lines must hold every line of each transaction.
 */
export function postedLines(lines: JournalLine[]): JournalLine[] {
  const debits = new Map<string, number>();
  const off = imbalances(lines);

  for (const line of lines) {
    debits.set(line.transactionId, (debits.get(line.transactionId) ?? 0) + line.debitCents);
  }

  return lines.filter((line) => {
    return off.get(line.transactionId) === 0 && (debits.get(line.transactionId) ?? 0) > 0;
  });
}

export function kindOf(accounts: Account[], accountId: string): AccountKind {
  const account = accounts.find((each) => each.id === accountId);

  if (!account) {
    return AccountKind.Asset;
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
    status: row.status,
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
 * The way back from a page a link opens: the address of the page that drew
 * the link, and the words of the link back to it, such as "Statements". The
 * journal and the page of one transaction read it from the query and show
 * it above their heading. An app that links to them from its own page
 * passes its own address.
 */
export interface Back {
  /** A path of this app, such as "/ledger/statements?span=month". */
  href: string;

  /** The words of the link back, or "" for "Back". */
  text: string;
}

/**
 * The addresses `<EquationEffect>` links to, which whoever places the
 * template passes as `links`.
 */
export interface EquationEffectLinks {
  /** The page of one transaction, by its reference, such as "TX-0002". */
  transaction: (reference: string) => string;

  /**
   * The equation page. Null in an app that does not route it: a panel then
   * has no "Open in the equation" link.
   */
  equation: string | null;
}

/**
 * Which entries of the journal to show: those of one account by its code,
 * or of some kinds of account, dated in a period. An empty field does not
 * narrow the journal. The kind "cash" is the accounts that hold cash. search
 * keeps the entries whose memo, reference or account name has the text. back
 * does not narrow anything: it is where the reader came from.
 */
export interface JournalFilter {
  account: string;
  kinds: string[];
  from: string;
  to: string;

  /** Words looked for in the memo, the reference and the account name, or "" for none. */
  search: string;

  /** The page that linked to the journal, to go back to, or "" for none. */
  back: string;

  /** The words of the link back, such as "Statements", or "" for "Back". */
  backText: string;

  /**
   * True to show what each entry did to the accounting equation, in columns
   * for assets, liabilities and equity. It narrows nothing.
   */
  effect?: boolean;
}

/** The span the statements show, and which quarter or month of it by id. */
export interface StatementsChoice {
  span: "ytd" | "quarter" | "month";
  period: string;
}

/** How long each column of a comparison covers. */
export interface CompareChoice {
  span: "month" | "quarter";
}

/**
 * A transaction from a bank or from a payment processor. amountCents is
 * signed: negative is money leaving the cash account, positive is money
 * arriving. The cash account is named by cashAccountId or by
 * cashAccountCode. With both, cashAccountId is used. With neither, or with
 * one no account has, the import is refused.
 */
export interface ImportedTransaction {
  /** The system it came from, such as "bank" or "processor". */
  source: string;

  /** Its stable id in that system. */
  sourceId: string;

  /** The calendar day it posted, "2026-12-14". */
  postedOn: string;
  description: string;
  amountCents: number;

  /** The id of the ledger account of the bank account. */
  cashAccountId?: string;

  /** The code of the ledger account of the bank account, such as "1010". */
  cashAccountCode?: string;
}

/**
 * An imported transaction as the ledger stored it. cashAccountId is the
 * stored account, and cashAccountCode is the code that account has now.
 */
export interface StoredImport extends ImportedTransaction {
  cashAccountId: string;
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
 * What importing one transaction did. Posted has the id of the ledger
 * transaction. Review has the id of the import waiting for a person.
 * Duplicate means its source and sourceId were imported before.
 */
export interface ImportResult {
  status: ImportOutcome;
  transactionId?: string;
  importId?: string;
}

/** A saved rule: a description pattern and the account it maps to. */
export interface Rule {
  id: string;

  /** The text looked for in a description, compared without regard to case. */
  pattern: string;

  kind: RuleKind;
  accountId: string;
}

/** A rule to save. With an id it changes that rule. */
export interface SavedRule {
  id?: string;
  pattern: string;
  kind?: RuleKind;
  accountId: string;
}

/**
 * An imported transaction that is not posted yet. accountId, confidence and
 * reason are the suggestion of the classify hook, and are null when
 * there is none. newAccount is an account the hook proposed.
 */
export interface PendingImport extends StoredImport {
  id: string;
  status: ImportStatus.Pending | ImportStatus.Review;
  accountId: string | null;
  confidence: number | null;
  reason: string | null;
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

  /** The reference of the ledger transaction, such as "TX-0042", which its page and its row of the equation are opened by. */
  reference: string;
  rule?: Rule;
}

/** The most entries one page of the journal holds, and how many it holds unless a reader chooses fewer. */
export const JOURNAL_PAGE = 50;

/** How many entries a reader can choose to have on one page of the journal. */
export const JOURNAL_PAGE_SIZES = [10, 20, 25, 30, 40, JOURNAL_PAGE];

/**
 * Where a reader is in the journal: the page, counted from 0, the newest
 * entries, and how many entries one page holds.
 */
export interface JournalPlace {
  page: number;
  size: number;
}

/** What the posted lines of a filter add up to, over every page of them. */
export interface JournalTotals {
  entries: number;
  transactions: number;
  debitCents: number;
  creditCents: number;
}
