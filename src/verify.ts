import { Sql, db, sql } from "@elements/app";
import { authorize } from "./configure";
import { Account, AccountKind, AccountingLedgerAction, TransactionStatus, signedCents } from "./models";
import { AccountSums, balanceSheetFrom, cashFlowFrom, incomeStatementFrom } from "./statements";

/** One check of the books: what it checks, whether it passed, and the rows that fail it. */
export interface VerifyCheck {
  /** A short fixed name, such as "balanced". INVARIANTS.md lists them. */
  id: string;

  /** What must be true, in one sentence. */
  title: string;
  ok: boolean;

  /** How many rows fail the check. */
  failures: number;

  /** The ids or references of the first rows that fail, twenty at most. */
  ids: string[];

  /** How long the check took, in milliseconds. */
  milliseconds: number;
}

/** The result of checking the books. ok is true when every check passed. */
export interface VerifyReport {
  ok: boolean;

  /** When the check ran, as an ISO instant. */
  checkedAt: string;

  /** How many posted transactions and entries of them were checked. */
  transactions: number;
  entries: number;

  /** The day the books are closed through, or null. */
  closedThroughOn: string | null;
  checks: VerifyCheck[];
}

/* How many failing rows a report names. The count is of all of them. */
const NAMED = 20;

/* Runs one check. failing is a query that returns a row for each thing that
   breaks the rule, with one text column named id. */
function check(id: string, title: string, failing: Sql): VerifyCheck {
  const started = Date.now();

  const found = db.query<{ failures: number; ids: string[] | null }>`
    select
      count(*)::int as failures,
      (array_agg(failing.id order by failing.id))[1:${NAMED}] as ids
    from (
      ${failing}
    ) failing
  `.firstOrThrow();

  return {
    id,
    title,
    ok: found.failures === 0,
    failures: found.failures,
    ids: found.ids ?? [],
    milliseconds: Date.now() - started,
  };
}

/* The triggers and constraints that hold the books, by the name the
   database stores, which is the name in the migration in snake case. */
const GUARDS = [
  "accounts_guard",
  "books_guard",
  "books_kept",
  "books_not_truncated",
  "transactions_guard",
  "transactions_balanced",
  "transactions_not_truncated",
  "entries_guard",
  "entries_balanced",
  "entries_not_truncated",
  "imports_guard",
];

const CONSTRAINTS = [
  "accounts_code",
  "accounts_code_form",
  "accounts_kind_check",
  "books_one_row",
  "transactions_reference",
  "transactions_source",
  "transactions_source_pair",
  "transactions_not_own_reversal",
  "transactions_status_check",
  "transactions_posted_on_range",
  "rules_kind_check",
  "imports_status_check",
  "imports_new_account_kind_check",
  "imports_posted_on_range",
  "entries_debit",
  "entries_credit",
  "entries_one_side",
  "imports_source",
  "imports_posted",
  "imports_posted_account",
];

const POSTED = sql`${TransactionStatus.Posted}`;

/* Every check that is one query. Each query reads the books at one moment,
   so a check is right even while transactions are being posted. */
function checks(): VerifyCheck[] {
  return [
    check("guards", "Every trigger and constraint that protects the books is in place and switched on.", sql`
      select wanted.name as id
      from unnest(${GUARDS}::text[]) as wanted (name)
      where not exists (
        select 1
        from pg_trigger g
        join pg_class c on c.oid = g.tgrelid
        join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'accounting_ledger'
          and g.tgname = wanted.name
          and g.tgenabled = 'O'
      )
      union all
      select wanted.name as id
      from unnest(${CONSTRAINTS}::text[]) as wanted (name)
      where not exists (
        select 1
        from pg_constraint k
        join pg_namespace n on n.oid = k.connamespace
        where n.nspname = 'accounting_ledger'
          and k.conname = wanted.name
          and k.convalidated
      )
    `),

    check("books", "The books have one row that holds the day they are closed through.", sql`
      select 'accountingLedger.books' as id
      where (select count(*) from accountingLedger.books) <> 1
    `),

    check("balanced", "Every posted transaction has at least two entries, and its debits equal its credits and are more than zero.", sql`
      select t.reference as id
      from accountingLedger.transactions t
      left join accountingLedger.entries e on e.transactionId = t.id
      where t.status = ${POSTED}
      group by t.id
      having count(e.id) < 2
        or coalesce(sum(e.debitCents), 0) <> coalesce(sum(e.creditCents), 0)
        or coalesce(sum(e.debitCents), 0) = 0
    `),

    check("sides", "Every entry of a posted transaction is a debit or a credit, never both, never neither, never negative.", sql`
      select e.id::text as id
      from accountingLedger.entries e
      join accountingLedger.transactions t on t.id = e.transactionId
      where t.status = ${POSTED}
        and not (
          (e.debitCents > 0 and e.creditCents = 0)
          or (e.debitCents = 0 and e.creditCents > 0)
        )
    `),

    check("orphans", "Every entry belongs to a transaction and an account that exist.", sql`
      select e.id::text as id
      from accountingLedger.entries e
      left join accountingLedger.transactions t on t.id = e.transactionId
      left join accountingLedger.accounts a on a.id = e.accountId
      where t.id is null
        or a.id is null
    `),

    check("trial-balance", "The debits of all posted entries equal the credits.", sql`
      select 'all entries' as id
      from accountingLedger.entries e
      join accountingLedger.transactions t on t.id = e.transactionId
      where t.status = ${POSTED}
      having coalesce(sum(e.debitCents), 0) <> coalesce(sum(e.creditCents), 0)
    `),

    check("equation", "Assets equal liabilities plus equity plus what was earned and not yet closed to equity.", sql`
      select 'accounting equation' as id
      from accountingLedger.entries e
      join accountingLedger.transactions t on t.id = e.transactionId
      join accountingLedger.accounts a on a.id = e.accountId
      where t.status = ${POSTED}
      having coalesce(sum(e.debitCents - e.creditCents) filter (where a.kind = ${AccountKind.Asset}), 0)
        <> coalesce(sum(e.creditCents - e.debitCents) filter (where a.kind <> ${AccountKind.Asset}), 0)
    `),

    check("exact", "Every account total is small enough to be added exactly.", sql`
      select a.code as id
      from accountingLedger.entries e
      join accountingLedger.accounts a on a.id = e.accountId
      group by a.id
      having sum(e.debitCents) > 9007199254740991
        or sum(e.creditCents) > 9007199254740991
    `),

    check("references", "Every transaction has its own reference.", sql`
      select t.reference as id
      from accountingLedger.transactions t
      group by t.reference
      having count(*) > 1
    `),

    check("sources", "A record of another system is posted once, and only a posted transaction names one.", sql`
      select t.source || ' ' || t.sourceId as id
      from accountingLedger.transactions t
      where t.source is not null
      group by
        t.source,
        t.sourceId
      having count(*) > 1
      union all
      select t.reference as id
      from accountingLedger.transactions t
      where (t.source is null) <> (t.sourceId is null)
        or (t.source is not null and t.status <> ${POSTED})
    `),

    check("reversals", "A reversal names a posted transaction that is not a reversal, has its entries with each debit and credit swapped, and is its only reversal.", sql`
      select r.reference as id
      from accountingLedger.transactions r
      join accountingLedger.transactions o on o.id = r.reversesId
      where o.status <> ${POSTED}
        or o.reversesId is not null
        or (
          r.status = ${POSTED}
          and (
            select coalesce(array_agg(row(e.accountId, e.debitCents, e.creditCents)::text order by e.accountId, e.debitCents, e.creditCents), '{}')
            from accountingLedger.entries e
            where e.transactionId = r.id
          ) <> (
            select coalesce(array_agg(row(e.accountId, e.creditCents, e.debitCents)::text order by e.accountId, e.creditCents, e.debitCents), '{}')
            from accountingLedger.entries e
            where e.transactionId = o.id
          )
        )
      union all
      select o.reference as id
      from accountingLedger.transactions r
      join accountingLedger.transactions o on o.id = r.reversesId
      group by o.id
      having count(*) > 1
    `),

    check("imports", "An import is posted exactly when it has a posted transaction, and that transaction is of its source or a correction and moves its amount between its cash account and another account.", sql`
      select i.source || ' ' || i.sourceId as id
      from accountingLedger.imports i
      left join accountingLedger.transactions t on t.id = i.transactionId
      where (i.status = 'posted') <> (i.transactionId is not null)
        or (i.status = 'posted' and i.accountId is null)
        or (i.status = 'posted' and i.accountId = i.cashAccountId)
        or (
          i.transactionId is not null
          and (
            t.id is null
            or t.status <> ${POSTED}
            or (t.source is not null and (t.source <> i.source or t.sourceId <> i.sourceId))
            or not exists (
              select 1
              from accountingLedger.entries e
              where e.transactionId = t.id
                and e.accountId = i.cashAccountId
                and e.debitCents = greatest(i.amountCents, 0)
                and e.creditCents = greatest(-i.amountCents, 0)
            )
          )
        )
      union all
      select i.transactionId::text as id
      from accountingLedger.imports i
      where i.transactionId is not null
      group by i.transactionId
      having count(*) > 1
      union all
      select i.source || ' ' || i.sourceId as id
      from accountingLedger.imports i
      group by
        i.source,
        i.sourceId
      having count(*) > 1
    `),

    check("closed", "No transaction dated in the closed period was posted after the books were closed.", sql`
      select t.reference as id
      from accountingLedger.transactions t
      cross join accountingLedger.books b
      where t.status = ${POSTED}
        and t.postedOn <= b.closedThroughOn
        and t.updatedAt > b.closedAt
    `),
  ];
}

/* The posted balances, read by SQL that shares nothing with the statement
   code: net income, assets, liabilities and equity, and cash. */
interface Position {
  transactions: number;
  entries: number;
  firstDay: string | null;
  lastDay: string | null;
  netIncomeCents: number;
  assetsCents: number;
  liabilitiesCents: number;
  equityCents: number;
  cashCents: number;
}

/* An account with what its posted entries add up to: debits less credits. */
interface AccountNet extends Account {
  netCents: number;
}

/* The books at one moment: the position, and every account with the sum of
   its posted entries. */
interface Snapshot {
  position: Position;
  accounts: AccountNet[];
}

/* Reads the position and the sum of each account in one statement. One
   statement reads the database at one moment, so the two agree with each
   other whatever is posted while it runs, and the check that compares them
   is made once. */
function snapshot(): Snapshot {
  return db.query<Snapshot>`
    select
      (
        select json_build_object(
          'transactions', count(distinct t.id)::int,
          'entries', count(e.id)::int,
          'firstDay', min(t.postedOn)::text,
          'lastDay', max(t.postedOn)::text,
          'netIncomeCents', coalesce(sum(e.creditCents - e.debitCents) filter (where a.kind in ('income', 'cogs', 'expense')), 0)::float8,
          'assetsCents', coalesce(sum(e.debitCents - e.creditCents) filter (where a.kind = 'asset'), 0)::float8,
          'liabilitiesCents', coalesce(sum(e.creditCents - e.debitCents) filter (where a.kind = 'liability'), 0)::float8,
          'equityCents', coalesce(sum(e.creditCents - e.debitCents) filter (where a.kind = 'equity'), 0)::float8,
          'cashCents', coalesce(sum(e.debitCents - e.creditCents) filter (where a.kind = 'asset' and a.code < '1100'), 0)::float8
        )
        from accountingLedger.entries e
        join accountingLedger.transactions t on t.id = e.transactionId
        join accountingLedger.accounts a on a.id = e.accountId
        where t.status = ${POSTED}
      ) as position,
      (
        select coalesce(json_agg(json_build_object(
          'id', held.id,
          'code', held.code,
          'name', held.name,
          'kind', held.kind,
          'netCents', held.net
        ) order by held.code, held.id), '[]'::json)
        from (
          select
            a.id,
            a.code,
            a.name,
            a.kind,
            coalesce(sum(e.debitCents - e.creditCents) filter (where t.id is not null), 0)::float8 as net
          from accountingLedger.accounts a
          left join accountingLedger.entries e on e.accountId = a.id
          left join accountingLedger.transactions t on t.id = e.transactionId
            and t.status = ${POSTED}
          group by a.id
        ) held
      ) as accounts
  `.firstOrThrow();
}

/* Compares the three statements, over every posted day, with the position
   read by SQL. The statements are built by the code every page builds them
   with, from the sums of the same moment the position was read at. */
function statementsAgree(): { check: VerifyCheck; position: Position } {
  const title = "The income statement, the balance sheet and the cash flow statement agree with the entries.";
  const started = Date.now();
  const { position: before, accounts } = snapshot();
  const ids: string[] = [];

  if (before.firstDay !== null && before.lastDay !== null) {
    const sums: AccountSums = new Map();

    for (const account of accounts) {
      if (account.netCents !== 0) {
        sums.set(account.id, signedCents(account.kind, { debitCents: account.netCents, creditCents: 0 }));
      }
    }

    const income = incomeStatementFrom(accounts, sums);
    const sheet = balanceSheetFrom(accounts, sums);
    const flow = cashFlowFrom(accounts, sums, 0);

    if (income.netIncomeCents !== before.netIncomeCents) {
      ids.push("income statement: net income");
    }

    if (sheet.totalAssetsCents !== before.assetsCents) {
      ids.push("balance sheet: total assets");
    }

    if (sheet.totalLiabilitiesCents !== before.liabilitiesCents) {
      ids.push("balance sheet: total liabilities");
    }

    if (sheet.totalEquityCents !== before.equityCents + before.netIncomeCents) {
      ids.push("balance sheet: total equity");
    }

    if (sheet.totalAssetsCents !== sheet.totalLiabilitiesCents + sheet.totalEquityCents) {
      ids.push("balance sheet: assets and claims");
    }

    if (flow.netIncomeCents !== before.netIncomeCents) {
      ids.push("cash flow: net income");
    }

    if (flow.closingCashCents !== before.cashCents || flow.openingCashCents + flow.netChangeCents !== flow.closingCashCents) {
      ids.push("cash flow: cash at the end");
    }
  }

  return {
    check: {
      id: "statements",
      title,
      ok: ids.length === 0,
      failures: ids.length,
      ids,
      milliseconds: Date.now() - started,
    },
    position: before,
  };
}

/**
 * Checks the books: runs every rule the ledger keeps against what is stored
 * now, and returns each rule with whether it holds and the rows that break
 * it. It writes nothing. Each rule is one query over the posted entries, so
 * the time it takes grows in step with the number of entries. An app runs
 * it from a daily job and tells a person when ok is false.
 *
 * @server
 */
export function verify(): VerifyReport {
  const single = checks();
  const statements = statementsAgree();
  const all = [...single, statements.check];

  const closed = db.query<{ day: string | null }>`
    select max(closedThroughOn)::text as day
    from accountingLedger.books
  `.firstOrThrow().day;

  return {
    ok: all.every((each) => each.ok),
    checkedAt: new Date().toISOString(),
    transactions: statements.position.transactions,
    entries: statements.position.entries,
    closedThroughOn: closed,
    checks: all,
  };
}

/**
 * Checks the books from a page, and returns the report. See verify.
 *
 * @rpc
 */
export function checkBooks(): VerifyReport {
  authorize(AccountingLedgerAction.Verify);

  return verify();
}
