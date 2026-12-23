import { LiveTable, Sql, ValidationError, db, sql } from "@elements/app";
import { authorize } from "./configure";
import {
  ACCOUNT_KINDS,
  Account,
  AccountBalance,
  JournalLine,
  LedgerAction,
  NewAccount,
  PostedLine,
  Posting,
  Sides,
  Transaction,
  TransactionStatus,
  risesWithDebit,
  signedCents,
  toDay,
} from "./models";
import {
  BalanceSheet,
  CashFlow,
  DateRange,
  IncomeStatement,
  balanceSheetOf,
  cashFlowOf,
  cashHeld,
  incomeStatementOf,
} from "./statements";

/** @server */
export function listAccounts(): Account[] {
  return db.query<Account>`
    select
      id,
      code,
      name,
      kind
    from ledger.accounts
    order by code
  `.all();
}

/**
 * The account with a code such as "1000".
 *
 * @server
 */
export function findAccount(code: string): Account {
  return db.query<Account>`
    select
      id,
      code,
      name,
      kind
    from ledger.accounts
    where code = ${code}
  `.firstOrThrow(`No account has the code ${code}.`);
}

/**
 * The account with an id.
 *
 * @server
 */
export function findAccountById(id: string): Account {
  return db.query<Account>`
    select
      id,
      code,
      name,
      kind
    from ledger.accounts
    where id = ${id}
  `.firstOrThrow("No account has that id.");
}

/**
 * Adds accounts to the chart of accounts. An account whose code exists keeps
 * its row and takes the new name and kind, so an app can call this at every
 * start with its chart.
 *
 * @server
 */
export function addAccounts(accounts: NewAccount[]): void {
  db.tx(() => {
    for (const account of accounts) {
      db.query`
        insert into ledger.accounts (
          code,
          name,
          kind
        ) values (
          ${account.code},
          ${account.name},
          ${account.kind}::ledger.accountKind
        )
        on conflict (code) do update
        set
          name = excluded.name,
          kind = excluded.kind
      `;
    }
  });
}

/* A line is a debit or a credit, in whole cents. */
function checkLine(line: PostedLine): void {
  if (!Number.isInteger(line.debitCents) || !Number.isInteger(line.creditCents)) {
    throw new ValidationError("An amount must be a whole number of cents.");
  }

  if (line.debitCents < 0 || line.creditCents < 0) {
    throw new ValidationError("A debit or a credit cannot be negative.");
  }

  if (line.debitCents > 0 && line.creditCents > 0) {
    throw new ValidationError("A line is a debit or a credit, not both.");
  }
}

/**
 * Posts a transaction with its lines and returns its id. The lines must
 * balance: a transaction whose debits and credits differ is refused here,
 * and again by the database when the write commits. This is how an app
 * writes to the ledger, for example from a billing hook. Called inside the
 * caller's `db.tx()`, the transaction is part of it. A source and a sourceId
 * are given together or not at all.
 *
 * @server
 */
export function post(posting: Posting): string {
  const kept = posting.lines.filter((line) => line.debitCents + line.creditCents > 0);
  const debits = kept.reduce((sum, line) => sum + line.debitCents, 0);
  const credits = kept.reduce((sum, line) => sum + line.creditCents, 0);

  kept.forEach(checkLine);

  if (kept.length === 0 || debits !== credits) {
    throw new ValidationError("The lines of a transaction must balance.");
  }

  // An empty source or sourceId is none, and is stored as null.
  const source = posting.source || null;
  const sourceId = posting.sourceId || null;

  if ((source === null) !== (sourceId === null)) {
    throw new ValidationError("A posting names a source and a sourceId together, or neither.");
  }

  return db.tx(() => {
    if (sourceId !== null) {
      const existing = db.query<{ id: string }>`
        select id
        from ledger.transactions
        where source = ${source}
          and sourceId = ${sourceId}
      `.first();

      if (existing) {
        return existing.id;
      }
    }

    const transaction = db.query<{ id: string }>`
      insert into ledger.transactions (
        postedOn,
        memo,
        status,
        source,
        sourceId
      ) values (
        ${posting.postedOn}::date,
        ${posting.memo ?? ""},
        ${TransactionStatus.Posted}::ledger.transactionStatus,
        ${source},
        ${sourceId}
      )
      returning id
    `.firstOrThrow();

    for (const line of kept) {
      db.query`
        insert into ledger.entries (
          transactionId,
          accountId,
          debitCents,
          creditCents
        ) values (
          ${transaction.id},
          ${findAccount(line.code).id},
          ${line.debitCents},
          ${line.creditCents}
        )
      `;
    }

    return transaction.id;
  });
}

interface BalanceRow extends Account {
  entries: number;
  debitCents: number;
  creditCents: number;
}

/**
 * Every account with the number of its entries and its balance, from the
 * posted transactions. An asset or
 * a cost has a positive balance when its debits are larger. A liability,
 * equity or income account has a positive balance when its credits are.
 *
 * @server
 */
export function accountBalances(): AccountBalance[] {
  const rows = db.query<BalanceRow>`
    select
      a.id,
      a.code,
      a.name,
      a.kind,
      count(e.id)::int as entries,
      coalesce(sum(e.debitCents), 0)::float8 as debitCents,
      coalesce(sum(e.creditCents), 0)::float8 as creditCents
    from ledger.accounts a
    left join (
      select
        posted.id,
        posted.accountId,
        posted.debitCents,
        posted.creditCents
      from ledger.entries posted
      join ledger.transactions t on t.id = posted.transactionId
      where t.status = ${TransactionStatus.Posted}::ledger.transactionStatus
    ) e on e.accountId = a.id
    group by a.id
    order by a.code
  `.all();

  return rows.map((row) => {
    const net = row.debitCents - row.creditCents;
    const account = { id: row.id, code: row.code, name: row.name, kind: row.kind };

    if (risesWithDebit(row.kind)) {
      return { account, entries: row.entries, cents: net };
    }

    return { account, entries: row.entries, cents: -net };
  });
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/* A calendar day written "2026-12-14", or a refusal. */
function checkedDay(day: string): string {
  if (!DAY.test(day)) {
    throw new ValidationError("A date is written as a calendar day, such as 2026-12-14.");
  }

  return day;
}

/**
 * The balance of one account at the end of a day, in whole cents, from the
 * posted transactions. An asset
 * or a cost is positive when its debits are larger, and a liability, equity
 * or income account when its credits are. An app passes this to a bank feed
 * to reconcile a cash account against the bank's ending balance.
 *
 * @server
 */
export function ledgerBalance(code: string, asOf: string): number {
  const account = findAccount(code);

  const sums = db.query<Sides>`
    select
      coalesce(sum(e.debitCents), 0)::float8 as debitCents,
      coalesce(sum(e.creditCents), 0)::float8 as creditCents
    from ledger.entries e
    join ledger.transactions t on t.id = e.transactionId
    where e.accountId = ${account.id}
      and t.status = ${TransactionStatus.Posted}::ledger.transactionStatus
      and t.postedOn <= ${checkedDay(asOf)}::date
  `.firstOrThrow();

  return signedCents(account.kind, sums);
}

/* Every ledger entry joined to its transaction and account, oldest first.
   filter is a where clause, or nothing for every entry. */
function journalLines(filter: Sql): Sql {
  return sql`
    select
      e.id,
      e.transactionId,
      t.reference,
      t.postedOn::text as postedOn,
      t.memo,
      e.accountId,
      e.debitCents::float8 as debitCents,
      e.creditCents::float8 as creditCents,
      e.createdAt
    from ledger.entries e
    join ledger.transactions t on t.id = e.transactionId
    join ledger.accounts a on a.id = e.accountId
    ${filter}
    order by
      e.createdAt,
      a.code,
      e.id
  `;
}

function readLine(id: string): JournalLine {
  const line = journalLines(sql`where e.id = ${id}`);

  return db.query<JournalLine>(line).firstOrThrow("No such journal line.");
}

/**
 * The journal lines of the posted transactions dated in a period, oldest
 * first. A draft's lines are left out. With no from, the period starts at
 * the first entry. With no to, it ends at the last. The statement functions
 * that take lines, such as incomeStatementOf, read these.
 *
 * @server
 */
export function journalEntries(range: Partial<DateRange> = {}): JournalLine[] {
  const from = range.from ? checkedDay(range.from) : "0001-01-01";
  const to = range.to ? checkedDay(range.to) : "9999-12-31";

  const lines = journalLines(sql`
    where t.status = ${TransactionStatus.Posted}::ledger.transactionStatus
      and t.postedOn >= ${from}::date
      and t.postedOn <= ${to}::date
  `);

  return db.query<JournalLine>(lines).all();
}

/**
 * The income statement of a period: what was earned, what it cost and the
 * result, from the entries dated from range.from to range.to.
 *
 * @server
 */
export function incomeStatement(range: DateRange): IncomeStatement {
  return incomeStatementOf(listAccounts(), journalEntries(range));
}

/**
 * The balance sheet at the end of a day: what the company has and who has a
 * claim on it, from every entry dated on or before the day.
 *
 * @server
 */
export function balanceSheet(asOf: string): BalanceSheet {
  return balanceSheetOf(listAccounts(), journalEntries({ to: asOf }));
}

/**
 * The cash flow statement of a period. It starts from the cash held at the
 * end of the day before range.from.
 *
 * @server
 */
export function cashFlow(range: DateRange): CashFlow {
  const accounts = listAccounts();
  const through = journalEntries({ to: range.to });
  const before = through.filter((line) => toDay(line.postedOn) < range.from);
  const during = through.filter((line) => toDay(line.postedOn) >= range.from);

  return cashFlowOf(accounts, during, cashHeld(accounts, before));
}

/**
 * The transaction with a reference such as "TX-0002".
 *
 * @server
 */
export function findTransaction(reference: string): Transaction {
  return db.query<Transaction>`
    select
      id,
      reference,
      postedOn::text as postedOn,
      memo,
      status
    from ledger.transactions
    where reference = ${reference}
  `.firstOrThrow(`No transaction has the reference ${reference}.`);
}

/**
 * Starts a draft transaction dated today with no lines, and returns its
 * reference.
 *
 * @rpc
 */
export function createTransaction(): string {
  authorize(LedgerAction.Post);

  return db.query<{ reference: string }>`
    insert into ledger.transactions (
      memo,
      status
    ) values (
      '',
      ${TransactionStatus.Draft}::ledger.transactionStatus
    )
    returning reference
  `.firstOrThrow().reference;
}

/**
 * Saves the date and memo of a transaction.
 *
 * @rpc
 */
export function saveTransaction(transaction: Transaction): void {
  authorize(LedgerAction.Post);

  if (!DAY.test(transaction.postedOn)) {
    throw new ValidationError("Pick a date.");
  }

  db.query`
    update ledger.transactions
    set
      postedOn = ${transaction.postedOn}::date,
      memo = ${transaction.memo}
    where id = ${transaction.id}
  `;
}

/** An account to add, or with an id, an account to change. */
export interface SavedAccount extends NewAccount {
  id?: string;
}

/**
 * Saves a chart of accounts in one call, for a setup page. Each account is
 * checked before any is saved: a code such as "6120", a name, a kind, and no
 * code twice. An account whose code exists keeps its entries and takes the
 * new name and kind. Returns the chart of accounts after the save.
 *
 * @rpc
 */
export function saveChart(accounts: NewAccount[]): Account[] {
  authorize(LedgerAction.ManageAccounts);

  const codes = new Set<string>();

  const chart = accounts.map((account) => {
    const code = String(account.code ?? "").trim();
    const name = String(account.name ?? "").trim();

    if (code === "") {
      throw new ValidationError("An account needs a code, such as 6120.");
    }

    if (name === "") {
      throw new ValidationError(`Account ${code} needs a name.`);
    }

    if (!ACCOUNT_KINDS.includes(account.kind)) {
      throw new ValidationError(`Pick what kind of account ${code} is.`);
    }

    if (codes.has(code)) {
      throw new ValidationError(`The code ${code} is used twice.`);
    }

    codes.add(code);

    return { code, name, kind: account.kind };
  });

  addAccounts(chart);

  return listAccounts();
}

/**
 * Adds an account to the chart of accounts, or with an id, changes the
 * code, name and kind of the account that has it. Returns the account.
 *
 * @rpc
 */
export function saveAccount(account: SavedAccount): Account {
  authorize(LedgerAction.ManageAccounts);

  const code = String(account.code ?? "").trim();
  const name = String(account.name ?? "").trim();

  if (code === "") {
    throw new ValidationError("An account needs a code, such as 6120.");
  }

  if (name === "") {
    throw new ValidationError("An account needs a name.");
  }

  if (!ACCOUNT_KINDS.includes(account.kind)) {
    throw new ValidationError("Pick what kind of account it is.");
  }

  const taken = db.query<{ id: string }>`
    select id
    from ledger.accounts
    where code = ${code}
  `.first();

  if (taken && taken.id !== account.id) {
    throw new ValidationError(`Another account has the code ${code}.`);
  }

  if (account.id) {
    return db.query<Account>`
      update ledger.accounts
      set
        code = ${code},
        name = ${name},
        kind = ${account.kind}::ledger.accountKind
      where id = ${account.id}
      returning
        id,
        code,
        name,
        kind
    `.firstOrThrow("No such account.");
  }

  return db.query<Account>`
    insert into ledger.accounts (
      code,
      name,
      kind
    ) values (
      ${code},
      ${name},
      ${account.kind}::ledger.accountKind
    )
    returning
      id,
      code,
      name,
      kind
  `.firstOrThrow();
}

/* The debit or credit of a line the browser sent, checked the way post
   checks a line, so a fraction of a cent can never be stored. */
function checkedSides(line: Sides): Sides {
  const sides = { debitCents: line.debitCents, creditCents: line.creditCents };

  checkLine({ code: "", ...sides });

  return sides;
}

/* Sets the status of a transaction from its entries, after a line of it was
   written in the journal: posted when its debits and credits are equal and
   more than zero, a draft otherwise. It runs in the database transaction of
   the line's write, so a line that takes a posted transaction out of balance
   makes it a draft in the same commit, and the commit is not refused. */
function settle(transactionId: string): void {
  db.query`
    update ledger.transactions t
    set status = (
      select
        (case
          when coalesce(sum(e.debitCents), 0) = coalesce(sum(e.creditCents), 0)
            and coalesce(sum(e.debitCents), 0) > 0
            then ${TransactionStatus.Posted}
          else ${TransactionStatus.Draft}
        end)::ledger.transactionStatus
      from ledger.entries e
      where e.transactionId = t.id
    )
    where t.id = ${transactionId}
  `;
}

function insertLine(item: Partial<JournalLine>): JournalLine {
  authorize(LedgerAction.Post);

  const line = item as JournalLine;
  const sides = checkedSides(line);

  return db.tx(() => {
    // A new line either starts a transaction or joins one that exists. The
    // select returns no row for one that exists, so no number is drawn from
    // the sequence and the references stay without gaps.
    db.query`
      insert into ledger.transactions (
        id,
        postedOn,
        memo,
        status
      )
      select
        ${line.transactionId}::uuid,
        ${toDay(line.postedOn)}::date,
        ${line.memo ?? ""},
        ${TransactionStatus.Draft}::ledger.transactionStatus
      where not exists (
        select 1
        from ledger.transactions
        where id = ${line.transactionId}
      )
    `;

    db.query`
      insert into ledger.entries (
        id,
        transactionId,
        accountId,
        debitCents,
        creditCents
      ) values (
        ${line.id},
        ${line.transactionId},
        ${line.accountId},
        ${sides.debitCents},
        ${sides.creditCents}
      )
    `;

    settle(line.transactionId);

    return readLine(line.id);
  });
}

function updateLine(line: JournalLine): JournalLine {
  authorize(LedgerAction.Post);

  return db.tx(() => {
    const sides = checkedSides(line);

    // The transaction is the one the stored entry has, whatever the browser
    // sent.
    const entry = db.query<{ transactionId: string }>`
      update ledger.entries
      set
        accountId = ${line.accountId},
        debitCents = ${sides.debitCents},
        creditCents = ${sides.creditCents}
      where id = ${line.id}
      returning transactionId
    `.firstOrThrow("No such journal line.");

    db.query`
      update ledger.transactions
      set
        postedOn = ${toDay(line.postedOn)}::date,
        memo = ${line.memo ?? ""}
      where id = ${entry.transactionId}
    `;

    settle(entry.transactionId);

    return readLine(line.id);
  });
}

/* The transaction stays when its last line goes, so it keeps its reference
   while it is being built. */
function deleteLine(line: JournalLine): void {
  authorize(LedgerAction.Post);

  db.tx(() => {
    const entry = db.query<{ transactionId: string }>`
      delete from ledger.entries
      where id = ${line.id}
      returning transactionId
    `.first();

    if (entry) {
      settle(entry.transactionId);
    }
  });
}

/**
 * The journal: every ledger entry joined to its transaction, so one row
 * carries the date and memo of the transaction and the account and amount of
 * the entry. A write goes to both tables, and sets the transaction's status
 * from its entries: posted when they balance, a draft when they do not.
 * journal.view() is every line, of drafts too, and
 * journal.view({ transactionId }) the lines of one transaction. postedLines
 * picks the lines of the posted transactions out of a view.
 */
export const journal: LiveTable<JournalLine> = new LiveTable<JournalLine>({
  table: "ledger.entries",

  select: ({ transactionId }) => {
    if (transactionId) {
      return journalLines(sql`where e.transactionId = ${transactionId}`);
    }

    return journalLines(sql``);
  },

  insert: insertLine,
  update: updateLine,
  delete: deleteLine,
});
