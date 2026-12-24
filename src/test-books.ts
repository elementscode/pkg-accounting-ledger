import { db } from "@elements/app";
import { configure } from "./test-configure";
import { AccountKind, NewAccount, TransactionStatus } from "./models";
import { addAccounts } from "./services";

/**
 * Helpers for the tests of the ledger's guarantees. A test body runs in one
 * database transaction that rolls back, and a `db.tx()` inside it joins that
 * transaction. So a test stands in for a commit and a rollback itself, with
 * the functions here.
 */

/* The key of the advisory lock the tests that close the books take. */
const CLOSERS_LOCK = 20261223;

/**
 * Lets one test at a time close or reopen the books: takes a lock that is
 * given back when the test's transaction rolls back. A test that closes or
 * reopens the books calls it as its first statement. Closing writes the one
 * row of accountingLedger.books that every posting reads under a share
 * lock, so two tests that each post and then close beside each other would
 * each wait on the other. One after the other, neither waits.
 *
 * @server
 */
export function lockBooks(): void {
  db.query`select pg_advisory_xact_lock(${CLOSERS_LOCK}::bigint)`;
}

/**
 * Runs the checks Postgres holds until the commit now, as a commit would.
 *
 * @server
 */
export function commitChecks(): void {
  db.query`set constraints all immediate`;
  db.query`set constraints all deferred`;
}

/**
 * Runs a change as its own database transaction would run it: when it
 * returns, the commit checks have passed. When it throws, or a commit check
 * fails, everything it wrote is rolled back and the error is thrown on.
 *
 * @server
 */
export async function atomic<T>(change: () => T | Promise<T>): Promise<T> {
  await db.queryAsync`savepoint ledgerAtomic`;

  try {
    const result = await change();

    await db.queryAsync`set constraints all immediate`;
    await db.queryAsync`set constraints all deferred`;
    await db.queryAsync`release savepoint ledgerAtomic`;

    return result;
  } catch (error) {
    await db.queryAsync`rollback to savepoint ledgerAtomic`;
    await db.queryAsync`release savepoint ledgerAtomic`;

    throw error;
  }
}

/**
 * Runs a change that should be refused, as its own database transaction.
 * Returns the error, or null when the change went through.
 *
 * @server
 */
export async function refusal(change: () => unknown): Promise<Error | null> {
  try {
    await atomic(change);
  } catch (error) {
    return error as Error;
  }

  return null;
}

/** The debits and credits of one account, and how many posted entries it has. */
export interface StoredSums {
  code: string;
  entries: number;
  debitCents: number;
  creditCents: number;
}

/**
 * The posted debits and credits of every account whose code starts with a
 * prefix, from the days from..to, read with SQL that shares nothing with
 * the ledger's own balance and statement code.
 *
 * @server
 */
export function storedSums(prefix: string, from: string = "0001-01-01", to: string = "9999-12-31"): StoredSums[] {
  return db.query<StoredSums>`
    select
      a.code,
      count(t.id)::int as entries,
      coalesce(sum(e.debitCents) filter (where t.id is not null), 0)::float8 as debitCents,
      coalesce(sum(e.creditCents) filter (where t.id is not null), 0)::float8 as creditCents
    from accountingLedger.accounts a
    left join accountingLedger.entries e on e.accountId = a.id
    left join accountingLedger.transactions t on t.id = e.transactionId
      and t.status = 'posted'
      and t.postedOn >= ${from}::date
      and t.postedOn <= ${to}::date
    where a.code like ${prefix} || '%'
    group by a.code
    order by a.code
  `.all();
}

/**
 * Configures the ledger with a hook that allows every action, and adds
 * accounts.
 *
 * @server
 */
export function openLedger(accounts: NewAccount[]): void {
  configure({}, { authorize: () => true });
  addAccounts(accounts);
}

/** A small chart for the tests of the guarantees: one account of each kind, and a second cash account. */
export const BOOKS: NewAccount[] = [
  { code: "1010", name: "Checking", kind: AccountKind.Asset },
  { code: "1020", name: "Savings", kind: AccountKind.Asset },
  { code: "1200", name: "Receivables", kind: AccountKind.Asset },
  { code: "2000", name: "Payables", kind: AccountKind.Liability },
  { code: "3000", name: "Owner's Equity", kind: AccountKind.Equity },
  { code: "4000", name: "Sales", kind: AccountKind.Income },
  { code: "5000", name: "Cost of Sales", kind: AccountKind.Cogs },
  { code: "6000", name: "Rent", kind: AccountKind.Expense },
];

/** The id of the account with a code. @server */
export function idOf(code: string): string {
  return db.query<{ id: string }>`
    select id
    from accountingLedger.accounts
    where code = ${code}
  `.firstOrThrow().id;
}

/**
 * Writes a draft with entries by plain SQL, the way a person in a database
 * shell would, and returns its id. Each entry is [code, debitCents,
 * creditCents].
 *
 * @server
 */
export function rawDraft(postedOn: string, entries: [string, number, number][]): string {
  const draft = db.query<{ id: string }>`
    insert into accountingLedger.transactions (
      postedOn,
      memo,
      status
    ) values (
      ${postedOn}::date,
      'written by hand',
      ${TransactionStatus.Draft}::accountingLedger.transactionStatus
    )
    returning id
  `.firstOrThrow();

  for (const [code, debitCents, creditCents] of entries) {
    db.query`
      insert into accountingLedger.entries (
        transactionId,
        accountId,
        debitCents,
        creditCents
      ) values (
        ${draft.id},
        ${idOf(code)},
        ${debitCents},
        ${creditCents}
      )
    `;
  }

  return draft.id;
}
