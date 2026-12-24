import { LiveTable, NotFoundError, Sql, ValidationError, db, sql } from "@elements/app";
import { authorize } from "./configure";
import { parseFilter } from "./filter";
import { announcePosted } from "./live";
import {
  ACCOUNT_KINDS,
  Account,
  AccountBalance,
  AccountKind,
  JOURNAL_PAGE,
  JournalFilter,
  JournalLine,
  JournalTotals,
  AccountingLedgerAction,
  NewAccount,
  PostedLine,
  Posting,
  STANDARD_CHART,
  Sides,
  Transaction,
  TransactionStatus,
  isBookDay,
  risesWithDebit,
  signedCents,
  toDay,
} from "./models";
import { DateRange } from "./statements";

/** @server */
export function listAccounts(): Account[] {
  return db.query<Account>`
    select
      id,
      code,
      name,
      kind
    from accountingLedger.accounts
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
    from accountingLedger.accounts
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
    from accountingLedger.accounts
    where id = ${id}
  `.firstOrThrow("No account has that id.");
}

/*
 * Lets one database transaction at a time write the chart of accounts: takes
 * a lock that is given back when the caller's database transaction ends.
 * addAccounts, addStandardChart and saveAccount call it before they write.
 *
 * A write of an account locks its code until the database transaction ends.
 * One call writes its codes in order, but a database transaction that makes
 * two calls takes the codes of the second after the codes of the first: it
 * adds 1010 and 5100 and then the standard chart, so it holds 5100 when it
 * asks for 1050. Another that adds 1050 and then 5100 holds 1050 when it
 * asks for 5100. Each waits for the other, and Postgres stops one with
 * "deadlock detected". With this lock the second writer waits here, holding
 * no code, until the first is done. A posting takes no lock on a code and
 * does not wait here.
 */
function lockChart(): void {
  db.query`select pg_advisory_xact_lock(hashtextextended('accountingLedger.chart', 0))`;
}

/**
 * Locks accounts by id against a change of their kind, in the order of
 * their codes, until the caller's database transaction ends. A function
 * that writes entries, rules or imports for more than one account calls it
 * with every one of those accounts before its first write.
 *
 * A write of an entry, a rule or an import takes this lock (`for key
 * share`) on the account it names, when it is written. A change of an
 * account's kind takes the lock that excludes it (accountsGuard), and
 * addAccounts changes accounts in the order of their codes. A writer that
 * took its accounts as it reached them could hold 1398 and ask for 1393
 * while addAccounts holds 1393 and asks for 1398: each waits for the other,
 * and Postgres stops one with "deadlock detected". Taken in the order of
 * the codes, the writer waits at 1393 and holds nothing. Two writers never
 * wait for each other here, since the lock of one does not exclude the
 * lock of another.
 *
 * @server
 */
export function lockAccounts(ids: (string | null | undefined)[]): void {
  const held = ids.filter((id) => id !== null && id !== undefined);

  if (held.length === 0) {
    return;
  }

  db.query`
    select id
    from accountingLedger.accounts
    where id = any(${held}::uuid[])
    order by code
    for key share
  `;
}

/**
 * Adds accounts to the chart of accounts. An account whose code exists keeps
 * its row and takes the new name and kind, so an app can call this at every
 * start with its chart.
 *
 * One database transaction at a time writes the chart, so calls at once
 * take turns and none stops another (see lockChart). The accounts are also
 * written in the order of their codes, whatever order they are given in.
 *
 * @server
 */
export function addAccounts(accounts: NewAccount[]): void {
  const byCode = [...accounts].sort((a, b) => {
    if (a.code === b.code) {
      return 0;
    }

    return a.code < b.code ? -1 : 1;
  });

  db.tx(() => {
    lockChart();

    for (const account of byCode) {
      db.query`
        insert into accountingLedger.accounts (
          code,
          name,
          kind
        ) values (
          ${account.code},
          ${account.name},
          ${account.kind}::accountingLedger.accountKind
        )
        on conflict (code) do update
        set
          name = excluded.name,
          kind = excluded.kind
      `;
    }
  });
}

/**
 * Adds the accounts of STANDARD_CHART whose codes the chart of accounts
 * does not have, and returns how many it added. An account whose code
 * exists is left as it is, with its name and its kind, so an app calls this
 * each time it starts: the first call adds the chart, and a later call
 * writes nothing.
 *
 * The accounts are written by one statement, so the chart is added in full
 * or not at all. One database transaction at a time writes the chart (see
 * lockChart), so of two calls at once, from two processes of an app that
 * start together, one waits for the other and then adds nothing. The call
 * returns when the accounts are stored: a caller that posts next waits for
 * it first.
 *
 * @server
 */
export function addStandardChart(): number {
  return db.tx(() => {
    lockChart();

    return db.query<{ id: string }>`
      insert into accountingLedger.accounts (
        code,
        name,
        kind
      )
      select
        standard.code,
        standard.name,
        standard.kind::accountingLedger.accountKind
      from unnest(
        ${STANDARD_CHART.map((account) => account.code)}::text[],
        ${STANDARD_CHART.map((account) => account.name)}::text[],
        ${STANDARD_CHART.map((account) => account.kind)}::text[]
      ) as standard (code, name, kind)
      order by standard.code
      on conflict (code) do nothing
      returning id
    `.all().length;
  });
}

/* A line is a debit or a credit, in whole cents. */
function checkLine(line: PostedLine): void {
  // A safe integer is one a JavaScript number holds exactly: up to about 90
  // trillion dollars in cents. A fraction of a cent is refused too.
  if (!Number.isSafeInteger(line.debitCents) || !Number.isSafeInteger(line.creditCents)) {
    throw new ValidationError("An amount must be a whole number of cents.");
  }

  if (line.debitCents < 0 || line.creditCents < 0) {
    throw new ValidationError("A debit or a credit cannot be negative.");
  }

  if (line.debitCents > 0 && line.creditCents > 0) {
    throw new ValidationError("A line is a debit or a credit, not both.");
  }
}

/* The id of the account with each code, by code. A code no account has is
   refused. The accounts are locked as lockAccounts locks them, in the order
   of their codes, so the entries written next wait for no account while
   they hold another. */
function accountIdsByCode(codes: string[]): Map<string, string> {
  const rows = db.query<{ id: string; code: string }>`
    select
      id,
      code
    from accountingLedger.accounts
    where code = any(${codes}::text[])
    order by code
    for key share
  `.all();

  const ids = new Map(rows.map((row) => [row.code, row.id]));

  for (const code of codes) {
    if (!ids.has(code)) {
      throw new NotFoundError(`No account has the code ${code}.`);
    }
  }

  return ids;
}

/* An entry to write: the id of its account, and its debit or credit. */
interface NewEntry extends Sides {
  accountId: string;
}

/* Writes the entries of a draft in one statement. */
function writeEntries(transactionId: string, entries: NewEntry[]): void {
  db.query`
    insert into accountingLedger.entries (
      transactionId,
      accountId,
      debitCents,
      creditCents
    )
    select
      ${transactionId}::uuid,
      entry.accountId,
      entry.debitCents,
      entry.creditCents
    from unnest(
      ${entries.map((entry) => entry.accountId)}::uuid[],
      ${entries.map((entry) => entry.debitCents)}::bigint[],
      ${entries.map((entry) => entry.creditCents)}::bigint[]
    ) as entry (accountId, debitCents, creditCents)
  `;
}

/* Marks a draft posted. The database refuses it when the entries do not
   balance or the day is in a closed period. Returns false when the
   transaction is not a draft. */
function markPosted(transactionId: string): boolean {
  const posted = db.query<{ id: string }>`
    update accountingLedger.transactions
    set status = ${TransactionStatus.Posted}::accountingLedger.transactionStatus
    where id = ${transactionId}
      and status = ${TransactionStatus.Draft}::accountingLedger.transactionStatus
    returning id
  `.first();

  return posted !== undefined && posted !== null;
}

/**
 * Posts a transaction with its lines and returns its id. The lines must
 * balance: a transaction whose debits and credits differ is refused here,
 * and again by the database. This is how an app writes to the ledger, for
 * example from a billing hook. Called inside the caller's `db.tx()`, the
 * transaction is part of it, and a throw later in that `db.tx()` removes it.
 * A source and a sourceId are given together or not at all. Posting a source
 * and sourceId that were posted before writes nothing and returns the id of
 * the first transaction, also when two requests post it at the same moment.
 * A posted transaction never changes: `reverse` corrects one.
 *
 * @server
 */
export function post(posting: Posting): string {
  // A line with no amount is a blank line, and is left out. Every other
  // line is checked, so a negative amount or one that is not a number is
  // refused and never dropped.
  const kept = posting.lines.filter((line) => !(line.debitCents === 0 && line.creditCents === 0));

  kept.forEach(checkLine);

  const debits = kept.reduce((sum, line) => sum + line.debitCents, 0);
  const credits = kept.reduce((sum, line) => sum + line.creditCents, 0);

  if (kept.length === 0 || debits !== credits || !Number.isSafeInteger(debits)) {
    throw new ValidationError("The lines of a transaction must balance.");
  }

  // An empty source or sourceId is none, and is stored as null.
  const source = posting.source || null;
  const sourceId = posting.sourceId || null;

  if ((source === null) !== (sourceId === null)) {
    throw new ValidationError("A posting names a source and a sourceId together, or neither.");
  }

  let written = false;

  const id = db.tx(() => {
    const accountIds = accountIdsByCode(kept.map((line) => line.code));

    // The unique source and sourceId decide which of two requests posts.
    // The other waits here until the first commits, and then inserts no row.
    const draft = db.query<{ id: string }>`
      insert into accountingLedger.transactions (
        postedOn,
        memo,
        status,
        source,
        sourceId
      ) values (
        ${checkedDay(posting.postedOn)}::date,
        ${posting.memo ?? ""},
        ${TransactionStatus.Draft}::accountingLedger.transactionStatus,
        ${source},
        ${sourceId}
      )
      on conflict (source, sourceId) do nothing
      returning id
    `.first();

    if (!draft) {
      return db.query<{ id: string }>`
        select id
        from accountingLedger.transactions
        where source = ${source}
          and sourceId = ${sourceId}
      `.firstOrThrow("The source was posted by another request that has not finished. Post it again.").id;
    }

    writeEntries(draft.id, kept.map((line) => ({
      accountId: accountIds.get(line.code) as string,
      debitCents: line.debitCents,
      creditCents: line.creditCents,
    })));

    markPosted(draft.id);
    written = true;

    return draft.id;
  });

  if (written) {
    announcePosted(id);
  }

  return id;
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
    from accountingLedger.accounts a
    left join (
      select
        posted.id,
        posted.accountId,
        posted.debitCents,
        posted.creditCents
      from accountingLedger.entries posted
      join accountingLedger.transactions t on t.id = posted.transactionId
      where t.status = ${TransactionStatus.Posted}::accountingLedger.transactionStatus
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

/* A calendar day the books can hold, written "2026-12-14", or a refusal
   (see isBookDay). */
function checkedDay(day: string): string {
  if (!isBookDay(day)) {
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
    from accountingLedger.entries e
    join accountingLedger.transactions t on t.id = e.transactionId
    where e.accountId = ${account.id}
      and t.status = ${TransactionStatus.Posted}::accountingLedger.transactionStatus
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
      t.status,
      e.accountId,
      e.debitCents::float8 as debitCents,
      e.creditCents::float8 as creditCents,
      e.createdAt
    from accountingLedger.entries e
    join accountingLedger.transactions t on t.id = e.transactionId
    join accountingLedger.accounts a on a.id = e.accountId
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
    where t.status = ${TransactionStatus.Posted}::accountingLedger.transactionStatus
      and t.postedOn >= ${from}::date
      and t.postedOn <= ${to}::date
  `);

  return db.query<JournalLine>(lines).all();
}

/* The text of a search as a pattern for "ilike", with the characters that
   mean something in a pattern taken as themselves. */
function containing(text: string): string {
  return `%${text.replace(/[\\%_]/g, (found) => `\\${found}`)}%`;
}

/* The where clause of the posted lines a filter shows, over e, t and a. */
function postedMatching(filter: JournalFilter): Sql {
  const conditions = [sql`t.status = ${TransactionStatus.Posted}::accountingLedger.transactionStatus`];

  if (filter.from !== "") {
    conditions.push(sql`t.postedOn >= ${checkedDay(filter.from)}::date`);
  }

  if (filter.to !== "") {
    conditions.push(sql`t.postedOn <= ${checkedDay(filter.to)}::date`);
  }

  if (filter.account !== "") {
    conditions.push(sql`a.code = ${filter.account}`);
  } else if (filter.kinds.length > 0) {
    // "cash" is not a kind of account: it is the assets with a code below 1100.
    const cash = filter.kinds.includes("cash");

    conditions.push(sql`(
      a.kind::text = any(${filter.kinds}::text[])
      or (${cash}::boolean and a.kind = ${AccountKind.Asset}::accountingLedger.accountKind and a.code < '1100')
    )`);
  }

  if (filter.search !== "") {
    const pattern = containing(filter.search);

    conditions.push(sql`(
      t.memo ilike ${pattern}
      or t.reference ilike ${pattern}
      or a.name ilike ${pattern}
    )`);
  }

  return sql`where ${sql.join(conditions, sql` and `)}`;
}

/* A whole number from least to most, for a count a browser sends. */
function within(value: number, least: number, most: number): number {
  const whole = Math.floor(Number(value));

  if (!Number.isFinite(whole)) {
    return least;
  }

  return Math.min(Math.max(whole, least), most);
}

/**
 * Some of the posted journal lines a filter shows: newest day first, then
 * by reference, a transaction's debits ahead of its credits, then by entry,
 * so the order is the same on every call. first is how many lines to pass
 * over, and count is how many to read, at most JOURNAL_PAGE. A draft's
 * lines are not in it.
 *
 * @server
 */
export function journalWindow(
  filter: JournalFilter,
  first: number = 0,
  count: number = JOURNAL_PAGE,
): JournalLine[] {
  return db.query<JournalLine>`
    select
      e.id,
      e.transactionId,
      t.reference,
      t.postedOn::text as postedOn,
      t.memo,
      t.status,
      e.accountId,
      e.debitCents::float8 as debitCents,
      e.creditCents::float8 as creditCents,
      e.createdAt
    from accountingLedger.entries e
    join accountingLedger.transactions t on t.id = e.transactionId
    join accountingLedger.accounts a on a.id = e.accountId
    ${postedMatching(filter)}
    order by
      t.postedOn desc,
      t.reference desc,
      e.creditCents,
      e.id
    limit ${within(count, 0, JOURNAL_PAGE)}
    offset ${within(first, 0, Number.MAX_SAFE_INTEGER)}
  `.all();
}

/**
 * What the posted lines of a filter add up to, over every page of them.
 *
 * @server
 */
export function journalTotals(filter: JournalFilter): JournalTotals {
  return db.query<JournalTotals>`
    select
      count(*)::int as entries,
      count(distinct e.transactionId)::int as transactions,
      coalesce(sum(e.debitCents), 0)::float8 as debitCents,
      coalesce(sum(e.creditCents), 0)::float8 as creditCents
    from accountingLedger.entries e
    join accountingLedger.transactions t on t.id = e.transactionId
    join accountingLedger.accounts a on a.id = e.accountId
    ${postedMatching(filter)}
  `.firstOrThrow();
}

/** Some posted lines of the journal and what the whole filter adds up to. */
export interface JournalPage {
  lines: JournalLine[];
  totals: JournalTotals;
}

/**
 * Posted journal lines of a filter, with its totals, for a journal page
 * whose reader changed the search or turned to another page. first and
 * count are those of journalWindow.
 *
 * @rpc
 */
export function journalPage(filter: JournalFilter, first: number, count: number): JournalPage {
  authorize(AccountingLedgerAction.Read);

  const asked = sentFilter(filter);

  return { lines: journalWindow(asked, first, count), totals: journalTotals(asked) };
}

/* The filter a browser sent, read the way the journal page's load reads
   its address, by parseFilter: a value it does not know is left out, and
   the search is text of at most 100 characters. */
function sentFilter(filter: JournalFilter): JournalFilter {
  const sent = filter ?? ({} as JournalFilter);

  return parseFilter({
    account: sent.account,
    kinds: Array.isArray(sent.kinds) ? sent.kinds.join(",") : "",
    from: sent.from,
    to: sent.to,
    q: sent.search,
    effect: sent.effect === true ? "1" : "",
  });
}

/* What a spreadsheet takes for the start of a formula, as a Postgres
   regular expression: =, +, -, @, a tab or a carriage return, after any
   spaces at the start of the text. */
const FORMULA_START = "^ *[=+@\\t\\r-]";

/* A text as one field of a CSV file: in quotes, a quote in it doubled. A
   text that starts with =, +, -, @, a tab or a carriage return, with or
   without spaces before it, gets a ' in front, so a spreadsheet shows it
   and does not run it as a formula. */
function csvText(text: Sql): Sql {
  return sql`'"' || replace(case when ${text} ~ ${FORMULA_START} then '''' || ${text} else ${text} end, '"', '""') || '"'`;
}

/* An amount in cents as a field of a CSV file, in dollars: 149.60. */
function csvDollars(cents: Sql): Sql {
  return sql`round((${cents})::numeric / 100, 2)::text`;
}

/**
 * Every posted journal line a filter shows as the text of a CSV file, in
 * the order of the journal: a header line, then one line for each entry
 * with its day, reference, memo, account and amount. The amount is the
 * change to the account, in dollars, and is negative when the account went
 * down. With filter.effect the amount is three columns, what the entry
 * changed assets, liabilities or equity by. The database writes the lines,
 * so no entry is read into the app.
 *
 * @rpc
 */
export function journalExport(sent: JournalFilter): string {
  authorize(AccountingLedgerAction.Read);

  const filter = sentFilter(sent);

  const rising = ACCOUNT_KINDS.filter(risesWithDebit);
  const net = sql`e.debitCents - e.creditCents`;
  const asset = sql`a.kind = ${AccountKind.Asset}::accountingLedger.accountKind`;
  const liability = sql`a.kind = ${AccountKind.Liability}::accountingLedger.accountKind`;

  const amounts = filter.effect
    ? sql`
      case when ${asset} then ${csvDollars(net)} end,
      case when ${liability} then ${csvDollars(sql`-(${net})`)} end,
      case when not (${asset} or ${liability}) then ${csvDollars(sql`-(${net})`)} end
    `
    : sql`
      ${csvDollars(sql`case when a.kind::text = any(${rising}::text[]) then ${net} else -(${net}) end`)}
    `;

  const file = db.query<{ lines: string }>`
    select
      coalesce(string_agg(
        array_to_string(array[
          to_char(t.postedOn, 'YYYY-MM-DD'),
          ${csvText(sql`t.reference`)},
          ${csvText(sql`t.memo`)},
          ${csvText(sql`a.name`)},
          ${amounts}
        ], ',', ''),
        chr(13) || chr(10)
        order by
          t.postedOn desc,
          t.reference desc,
          e.creditCents,
          e.id
      ) || chr(13) || chr(10), '') as lines
    from accountingLedger.entries e
    join accountingLedger.transactions t on t.id = e.transactionId
    join accountingLedger.accounts a on a.id = e.accountId
    ${postedMatching(filter)}
  `.firstOrThrow();

  const header = filter.effect
    ? "Date,Ref,Memo,Account,Assets,Liabilities,Equity"
    : "Date,Ref,Memo,Account,Amount";

  return `${header}\r\n${file.lines}`;
}

/**
 * The transaction with a reference such as "TX-0002".
 *
 * @server
 */
export function findTransaction(reference: string): Transaction {
  const found = transactions(sql`where t.reference = ${reference}`);

  return db.query<Transaction>(found).firstOrThrow(`No transaction has the reference ${reference}.`);
}

/* Transactions without their lines, each with the reference of the
   transaction it reverses and of the one that reverses it. filter is a
   where clause. */
function transactions(filter: Sql): Sql {
  return sql`
    select
      t.id,
      t.reference,
      t.postedOn::text as postedOn,
      t.memo,
      t.status,
      original.reference as reverses,
      reversal.reference as reversedBy
    from accountingLedger.transactions t
    left join accountingLedger.transactions original on original.id = t.reversesId
    left join accountingLedger.transactions reversal on reversal.reversesId = t.id
      and reversal.status = ${TransactionStatus.Posted}::accountingLedger.transactionStatus
    ${filter}
  `;
}

/** The transaction with an id. @server */
export function transactionById(id: string): Transaction {
  const found = transactions(sql`where t.id = ${id}`);

  return db.query<Transaction>(found).firstOrThrow("No such transaction.");
}

/**
 * Starts a draft transaction with no lines, and returns its reference.
 * postedOn is the calendar day where the person is, "2026-12-14". Left out,
 * the draft is dated the database's current day.
 *
 * @rpc
 */
export function createTransaction(postedOn?: string): string {
  authorize(AccountingLedgerAction.Post);

  if (postedOn === undefined) {
    return db.query<{ reference: string }>`
      insert into accountingLedger.transactions (
        memo,
        status
      ) values (
        '',
        ${TransactionStatus.Draft}::accountingLedger.transactionStatus
      )
      returning reference
    `.firstOrThrow().reference;
  }

  return db.query<{ reference: string }>`
    insert into accountingLedger.transactions (
      postedOn,
      memo,
      status
    ) values (
      ${checkedDay(postedOn)}::date,
      '',
      ${TransactionStatus.Draft}::accountingLedger.transactionStatus
    )
    returning reference
  `.firstOrThrow().reference;
}

const POSTED = "A posted transaction cannot be changed. Reverse it instead.";

/**
 * Saves the date and memo of a draft. A posted transaction is refused.
 *
 * @rpc
 */
export function saveTransaction(transaction: Transaction): void {
  authorize(AccountingLedgerAction.Post);

  if (!isBookDay(transaction.postedOn)) {
    throw new ValidationError("Pick a date.");
  }

  const saved = db.query<{ id: string }>`
    update accountingLedger.transactions
    set
      postedOn = ${transaction.postedOn}::date,
      memo = ${transaction.memo}
    where id = ${transaction.id}
      and status = ${TransactionStatus.Draft}::accountingLedger.transactionStatus
    returning id
  `.first();

  if (!saved) {
    throw new ValidationError(POSTED);
  }
}

/* Posts a draft with no access check. Lines with no amount are blank lines
   a person left, and are removed first. */
function postDraft(transactionId: string): Transaction {
  return db.tx(() => {
    // The transaction is locked before its entries, the order every write
    // of a draft takes them in (see updateLine). The delete below locks
    // each line with no amount and then takes a share lock on the
    // transaction. Without this lock first, an edit that has written the
    // transaction and asks for such a line would wait for this posting,
    // and this posting for the edit.
    db.query`
      select id
      from accountingLedger.transactions
      where id = ${transactionId}
      for no key update
    `;

    db.query`
      delete from accountingLedger.entries e
      using accountingLedger.transactions t
      where t.id = e.transactionId
        and t.id = ${transactionId}
        and t.status = ${TransactionStatus.Draft}::accountingLedger.transactionStatus
        and e.debitCents = 0
        and e.creditCents = 0
    `;

    const sums = db.query<Sides>`
      select
        coalesce(sum(debitCents), 0)::float8 as debitCents,
        coalesce(sum(creditCents), 0)::float8 as creditCents
      from accountingLedger.entries
      where transactionId = ${transactionId}
    `.firstOrThrow();

    if (sums.debitCents !== sums.creditCents || sums.debitCents === 0) {
      throw new ValidationError("The entries do not balance yet.");
    }

    const closed = closedThrough();
    const draft = transactionById(transactionId);

    if (closed !== null && draft.postedOn <= closed) {
      throw new ValidationError(`The books are closed through ${closed}. Pick a later date.`);
    }

    if (!markPosted(transactionId)) {
      throw new ValidationError("The transaction is already posted.");
    }

    return transactionById(transactionId);
  });
}

/**
 * Posts a draft: from then on it counts in every balance and statement, and
 * it can no longer be changed. A draft whose entries do not balance, or
 * whose date is in a closed period, is refused. Returns the transaction.
 *
 * @rpc
 */
export function postTransaction(transactionId: string): Transaction {
  authorize(AccountingLedgerAction.Post);

  const posted = postDraft(transactionId);

  announcePosted(posted.id);

  return posted;
}

/**
 * Deletes a draft and its lines. A posted transaction is refused. The
 * draft's reference is not given to another transaction.
 *
 * @rpc
 */
export function discardTransaction(transactionId: string): void {
  authorize(AccountingLedgerAction.Post);

  const status = db.query<{ status: TransactionStatus }>`
    select status
    from accountingLedger.transactions
    where id = ${transactionId}
  `.first();

  if (status && status.status === TransactionStatus.Posted) {
    throw new ValidationError(POSTED);
  }

  db.query`
    delete from accountingLedger.transactions
    where id = ${transactionId}
  `;
}

/** How a transaction is reversed. */
export interface ReverseOptions {
  /**
   * The day of the reversal, "2026-12-14". Left out, it is the day of the
   * reversed transaction, or the first open day when that day is closed.
   */
  postedOn?: string;

  /** The memo of the reversal. Left out, it names the reversed transaction. */
  memo?: string;
}

/**
 * The day itself, or the first day after the closed period when the day is
 * in it.
 *
 * @server
 */
export function openDay(day: string): string {
  return db.query<{ day: string }>`
    select greatest(${day}::date, coalesce(closedThroughOn + 1, ${day}::date))::text as day
    from accountingLedger.books
  `.firstOrThrow().day;
}

/**
 * Reverses a posted transaction: posts a second transaction with the same
 * entries, each debit a credit and each credit a debit, that names the
 * first. The two together change no balance. Returns the id of the
 * reversal. A transaction is reversed once: reversing it again writes
 * nothing and returns the first reversal. A draft or a reversal is refused.
 * This is how a posted transaction is corrected, since it never changes.
 *
 * @server
 */
export function reverse(transactionId: string, options: ReverseOptions = {}): string {
  let written = false;

  const id = db.tx(() => {
    const original = transactionById(transactionId);

    if (original.status !== TransactionStatus.Posted) {
      throw new ValidationError("Only a posted transaction is reversed. A draft is changed or deleted.");
    }

    if (original.reverses !== null) {
      throw new ValidationError("A reversal is not reversed. Post the transaction again instead.");
    }

    const postedOn = options.postedOn ? checkedDay(options.postedOn) : openDay(original.postedOn);
    const memo = options.memo ?? `Reversal of ${original.reference}`;

    // The unique reversesId decides which of two requests reverses. The
    // other waits here until the first commits, and then inserts no row.
    const draft = db.query<{ id: string }>`
      insert into accountingLedger.transactions (
        postedOn,
        memo,
        status,
        reversesId
      ) values (
        ${postedOn}::date,
        ${memo},
        ${TransactionStatus.Draft}::accountingLedger.transactionStatus,
        ${original.id}
      )
      on conflict (reversesId) do nothing
      returning id
    `.first();

    if (!draft) {
      return db.query<{ id: string }>`
        select id
        from accountingLedger.transactions
        where reversesId = ${original.id}
      `.firstOrThrow("The transaction is being reversed by another request. Try again.").id;
    }

    db.query`
      insert into accountingLedger.entries (
        transactionId,
        accountId,
        debitCents,
        creditCents
      )
      select
        ${draft.id}::uuid,
        e.accountId,
        e.creditCents,
        e.debitCents
      from accountingLedger.entries e
      where e.transactionId = ${original.id}
      order by e.id
    `;

    markPosted(draft.id);
    written = true;

    return draft.id;
  });

  if (written) {
    announcePosted(id);
  }

  return id;
}

/* The transactions of a source record, as a condition on the transaction
   `t`: the one posted with the record's sourceId, and each one repost
   posted for the record after it, whose sourceId is the record's sourceId,
   "#r" and a number. */
function ofRecord(source: string, sourceId: string): Sql {
  return sql`
    t.source = ${source}
    and (
      t.sourceId = ${sourceId}
      or (
        left(t.sourceId, length(${sourceId}::text) + 2) = ${sourceId}::text || '#r'
        and substring(t.sourceId from length(${sourceId}::text) + 3) ~ '^[0-9]+$'
      )
    )
  `;
}

/**
 * The posted transaction that holds a source record now: the one `post` or
 * a posting function wrote for the source and sourceId, or the last one
 * `repost` wrote for them. Undefined when nothing was posted for the
 * record, and when its transaction was reversed and nothing was posted
 * after. A hook that takes a record back reads the transaction here and
 * passes its id to `reverse`.
 *
 * @server
 */
export function findPosting(source: string, sourceId: string): Transaction | undefined {
  const found = transactions(sql`
    where ${ofRecord(source, sourceId)}
      and t.status = ${TransactionStatus.Posted}::accountingLedger.transactionStatus
      and reversal.id is null
    order by t.id desc
    limit 1
  `);

  return db.query<Transaction>(found).first() ?? undefined;
}

/* One line of an entry as text, so the lines of two entries compare. */
function lineKey(line: PostedLine): string {
  return `${line.code} ${line.debitCents} ${line.creditCents}`;
}

/* Whether a posted transaction has a day and exactly some lines. */
function holds(transaction: Transaction, postedOn: string, lines: PostedLine[]): boolean {
  const stored = db.query<PostedLine>`
    select
      a.code,
      e.debitCents::float8 as debitCents,
      e.creditCents::float8 as creditCents
    from accountingLedger.entries e
    join accountingLedger.accounts a on a.id = e.accountId
    where e.transactionId = ${transaction.id}
  `.all();

  const before = stored.map(lineKey).sort();
  const after = lines.map(lineKey).sort();

  return transaction.postedOn === postedOn
    && before.length === after.length
    && before.every((key, at) => key === after[at]);
}

/**
 * Posts a source record whose amounts changed after it was posted, and
 * returns the id of the transaction that holds the record now. The
 * transaction the record has is reversed, and the posting is posted as a
 * second transaction of the same source: its stored sourceId is the
 * record's sourceId, "#r" and a number, and `findPosting` and
 * `effectsOfSource` find it by the record's own sourceId. Both happen in
 * one database transaction.
 *
 * A posting with the day and the lines the record already has writes
 * nothing and returns the transaction it has, so the same change can
 * arrive twice. A record nothing was posted for is posted as `post` posts
 * it. Two calls for one record at the same moment run one after the other.
 * A record an import posted is corrected with `correctImport`.
 *
 * @server
 */
export function repost(posting: Posting): string {
  const source = posting.source || "";
  const sourceId = posting.sourceId || "";

  if (source === "" || sourceId === "") {
    throw new ValidationError("A posting that replaces another names a source and a sourceId.");
  }

  const kept = posting.lines.filter((line) => !(line.debitCents === 0 && line.creditCents === 0));

  return db.tx(() => {
    // One call at a time posts a record again. The second waits here,
    // before it reads which transaction the record has.
    db.query`
      select pg_advisory_xact_lock(
        hashtextextended('accountingLedger.record ' || ${source}::text || ' ' || ${sourceId}::text, 0)
      )
    `;

    const current = findPosting(source, sourceId);

    if (current && holds(current, checkedDay(posting.postedOn), kept)) {
      return current.id;
    }

    // The accounts of the transaction to reverse and of the new lines are
    // locked together in the order of their codes, before either is
    // written to (see lockAccounts).
    db.query`
      select a.id
      from accountingLedger.accounts a
      where a.code = any(${kept.map((line) => line.code)}::text[])
        or a.id in (
          select e.accountId
          from accountingLedger.entries e
          where e.transactionId = ${current?.id ?? null}::uuid
        )
      order by a.code
      for key share of a
    `;

    if (current) {
      reverse(current.id);
    }

    const posted = db.query<{ count: number }>`
      select count(*)::int as count
      from accountingLedger.transactions t
      where ${ofRecord(source, sourceId)}
    `.firstOrThrow().count;

    return post({ ...posting, sourceId: posted === 0 ? sourceId : `${sourceId}#r${posted}` });
  });
}

/**
 * Reverses a posted transaction and returns the reference of the reversal.
 *
 * @rpc
 */
export function reverseTransaction(transactionId: string): string {
  authorize(AccountingLedgerAction.Post);

  return transactionById(reverse(transactionId)).reference;
}

/**
 * Reverses a posted transaction and starts a draft with the same date, memo
 * and lines, for a person to correct and post. Returns the reference of the
 * draft. When the date is in a closed period the draft is dated the first
 * open day.
 *
 * @rpc
 */
export function reenterTransaction(transactionId: string): string {
  authorize(AccountingLedgerAction.Post);

  return db.tx(() => {
    reverse(transactionId);

    const original = transactionById(transactionId);

    const draft = db.query<{ id: string; reference: string }>`
      insert into accountingLedger.transactions (
        postedOn,
        memo,
        status
      ) values (
        ${openDay(original.postedOn)}::date,
        ${original.memo},
        ${TransactionStatus.Draft}::accountingLedger.transactionStatus
      )
      returning
        id,
        reference
    `.firstOrThrow();

    db.query`
      insert into accountingLedger.entries (
        transactionId,
        accountId,
        debitCents,
        creditCents
      )
      select
        ${draft.id}::uuid,
        e.accountId,
        e.debitCents,
        e.creditCents
      from accountingLedger.entries e
      where e.transactionId = ${original.id}
      order by e.id
    `;

    return draft.reference;
  });
}

/**
 * The day the books are closed through, "2026-11-30", or null while no
 * period is closed.
 *
 * @server
 */
export function closedThrough(): string | null {
  return db.query<{ day: string | null }>`
    select closedThroughOn::text as day
    from accountingLedger.books
  `.firstOrThrow().day;
}

/**
 * Closes the books through a day: from then on no transaction dated on or
 * before it can be posted, so no balance or statement of the closed period
 * changes. A day on or before the day already closed through changes
 * nothing. Returns the day the books are closed through.
 *
 * @server
 */
export function closeBooks(through: string): string {
  db.query`
    update accountingLedger.books
    set closedThroughOn = ${checkedDay(through)}::date
    where closedThroughOn is null
      or closedThroughOn < ${through}::date
  `;

  return closedThrough() as string;
}

/**
 * Reopens the books: moves the day they are closed through back to a day,
 * or with no day, opens every period. Only a later day is left as it is.
 * Returns the day the books are closed through, or null.
 *
 * @server
 */
export function reopenBooks(through?: string): string | null {
  if (through === undefined) {
    db.query`
      update accountingLedger.books
      set closedThroughOn = null
    `;

    return null;
  }

  db.query`
    update accountingLedger.books
    set closedThroughOn = ${checkedDay(through)}::date
    where closedThroughOn > ${through}::date
  `;

  return closedThrough();
}

/**
 * Closes the books through a day, from a page. See closeBooks.
 *
 * @rpc
 */
export function closeBooksThrough(through: string): string {
  authorize(AccountingLedgerAction.Close);

  return closeBooks(through);
}

/**
 * Reopens the books from a page. See reopenBooks.
 *
 * @rpc
 */
export function reopenBooksThrough(through?: string): string | null {
  authorize(AccountingLedgerAction.Close);

  return reopenBooks(through);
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
  authorize(AccountingLedgerAction.ManageAccounts);

  // It returns the whole chart, which is what the accounts page reads, so
  // the caller must be allowed to read it, and is asked before any write.
  authorize(AccountingLedgerAction.Read);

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
  authorize(AccountingLedgerAction.ManageAccounts);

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

  return db.tx(() => {
    // The chart is locked before the code is read, so a code that another
    // request is adding at this moment is seen here and refused in words.
    lockChart();

    const taken = db.query<{ id: string }>`
      select id
      from accountingLedger.accounts
      where code = ${code}
    `.first();

    if (taken && taken.id !== account.id) {
      throw new ValidationError(`Another account has the code ${code}.`);
    }

    if (account.id) {
      return db.query<Account>`
        update accountingLedger.accounts
        set
          code = ${code},
          name = ${name},
          kind = ${account.kind}::accountingLedger.accountKind
        where id = ${account.id}
        returning
          id,
          code,
          name,
          kind
      `.firstOrThrow("No such account.");
    }

    return db.query<Account>`
      insert into accountingLedger.accounts (
        code,
        name,
        kind
      ) values (
        ${code},
        ${name},
        ${account.kind}::accountingLedger.accountKind
      )
      returning
        id,
        code,
        name,
        kind
    `.firstOrThrow();
  });
}

/* The debit or credit of a line the browser sent, checked the way post
   checks a line, so a fraction of a cent can never be stored. */
function checkedSides(line: Sides): Sides {
  const sides = { debitCents: line.debitCents, creditCents: line.creditCents };

  checkLine({ code: "", ...sides });

  return sides;
}

/* The status of the transaction of a line a person is writing. A line of a
   posted transaction is refused here with a sentence a person can act on,
   and again by the database. */
function refusePosted(transactionId: string): void {
  const found = db.query<{ status: TransactionStatus }>`
    select status
    from accountingLedger.transactions
    where id = ${transactionId}
  `.first();

  if (found && found.status === TransactionStatus.Posted) {
    throw new ValidationError(POSTED);
  }
}

function insertLine(item: Partial<JournalLine>): JournalLine {
  authorize(AccountingLedgerAction.Post);

  const line = item as JournalLine;
  const sides = checkedSides(line);

  return db.tx(() => {
    refusePosted(line.transactionId);

    // A new line either starts a draft or joins one that exists. The select
    // returns no row for one that exists, so no number is drawn from the
    // sequence for it.
    db.query`
      insert into accountingLedger.transactions (
        id,
        postedOn,
        memo,
        status
      )
      select
        ${line.transactionId}::uuid,
        ${checkedDay(toDay(line.postedOn))}::date,
        ${line.memo ?? ""},
        ${TransactionStatus.Draft}::accountingLedger.transactionStatus
      where not exists (
        select 1
        from accountingLedger.transactions
        where id = ${line.transactionId}
      )
    `;

    db.query`
      insert into accountingLedger.entries (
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

    return readLine(line.id);
  });
}

function updateLine(line: JournalLine): JournalLine {
  authorize(AccountingLedgerAction.Post);

  return db.tx(() => {
    const sides = checkedSides(line);

    // The transaction is the one the stored entry has, whatever the browser
    // sent.
    const stored = db.query<{ transactionId: string }>`
      select transactionId
      from accountingLedger.entries
      where id = ${line.id}
    `.firstOrThrow("No such journal line.");

    refusePosted(stored.transactionId);

    // The transaction is written before the entry. The write of an entry
    // takes a share lock on its transaction, in the database's guardEntry
    // trigger. With the entry written first, two edits of two lines of one
    // draft would each hold that share lock and each wait for the other to
    // give it up before writing the transaction, and Postgres would stop
    // one with "deadlock detected". Written first, the transaction is
    // locked by one edit, and the other waits for it.
    db.query`
      update accountingLedger.transactions
      set
        postedOn = ${checkedDay(toDay(line.postedOn))}::date,
        memo = ${line.memo ?? ""}
      where id = ${stored.transactionId}
    `;

    db.query`
      update accountingLedger.entries
      set
        accountId = ${line.accountId},
        debitCents = ${sides.debitCents},
        creditCents = ${sides.creditCents}
      where id = ${line.id}
    `;

    return readLine(line.id);
  });
}

/* The draft stays when its last line goes, so it keeps its reference while
   it is being built. */
function deleteLine(line: JournalLine): void {
  authorize(AccountingLedgerAction.Post);

  db.tx(() => {
    const stored = db.query<{ transactionId: string }>`
      select transactionId
      from accountingLedger.entries
      where id = ${line.id}
    `.first();

    if (!stored) {
      return;
    }

    // The transaction is locked before the entry, the order every write of
    // a draft takes them in (see updateLine). The share lock is the one the
    // database's guardEntry trigger takes when the entry is deleted, so two
    // deletes of two lines of one draft do not wait for each other.
    const draft = db.query<{ status: TransactionStatus }>`
      select status
      from accountingLedger.transactions
      where id = ${stored.transactionId}
      for share
    `.first();

    if (draft && draft.status === TransactionStatus.Posted) {
      throw new ValidationError(POSTED);
    }

    db.query`
      delete from accountingLedger.entries
      where id = ${line.id}
    `;
  });
}

/**
 * The journal lines a page edits: every ledger entry joined to its
 * transaction, so one row carries the date, memo and status of the
 * transaction and the account and amount of the entry. A write goes to both
 * tables, and is refused for a line of a posted transaction.
 * journal.view({ status: TransactionStatus.Draft }) is the lines of the
 * drafts, and journal.view({ transactionId }) the lines of one transaction.
 * A page reads posted lines with journalWindow, a page at a time.
 */
export const journal: LiveTable<JournalLine> = new LiveTable<JournalLine>({
  table: "accountingLedger.entries",

  select: ({ transactionId, status }) => {
    if (transactionId) {
      return journalLines(sql`where e.transactionId = ${transactionId}`);
    }

    if (status) {
      return journalLines(sql`where t.status = ${status}::accountingLedger.transactionStatus`);
    }

    return journalLines(sql``);
  },

  insert: insertLine,
  update: updateLine,
  delete: deleteLine,
});
