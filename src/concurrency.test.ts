/** @test tx=false timeout=5m */

import { test, assert, equal, db } from "@elements/app";
import { configure } from "./test-configure";
import {
  addRules,
  approveImport,
  approveImports,
  correctImport,
  importTransaction,
  importTransactions,
  saveRule,
} from "./imports";
import {
  AccountKind,
  ImportOutcome,
  JournalLine,
  NewAccount,
  PaymentFor,
  STANDARD_CHART,
  TransactionStatus,
} from "./models";
import { postPayment, postPayout, postRefund } from "./postings";
import {
  addAccounts,
  addStandardChart,
  closeBooks,
  createTransaction,
  discardTransaction,
  findPosting,
  findTransaction,
  journal,
  post,
  postTransaction,
  reopenBooks,
  repost,
  reverse,
  saveTransaction,
} from "./services";
import { idOf, storedSums } from "./test-books";
import { verify } from "./verify";

/*
 * Tests with real commits on separate database connections. This file's
 * tests are not wrapped in a transaction: each `db.tx()` here checks out its
 * own connection and commits, so two of them running at once are two
 * sessions racing, as two requests are.
 *
 * A committed row is visible to every other test, so this file runs alone:
 * the test runner runs a file with the `tx=false` option while no other
 * test file is running. The rows are deleted at the end of each test, with
 * the triggers that protect posted rows switched off for that one database
 * transaction. As a second guard, every transaction here moves money
 * between two assets that are neither cash nor long-term, dated in January
 * 2020, so it changes no total another test could read.
 */

const FIRST = "1391";

const SECOND = "1392";

const ACCOUNTS = [
  { code: FIRST, name: "Race Clearing A", kind: AccountKind.Asset },
  { code: SECOND, name: "Race Clearing B", kind: AccountKind.Asset },
];

/* The codes of the chart that racers add in opposite orders. */
const CHART_CODES = ["1393", "1394", "1395", "1396", "1397", "1398"];

/* The codes of the standard chart, which the tests of addStandardChart
   commit and purge. */
const STANDARD_CODES = STANDARD_CHART.map((account) => account.code);

/* How many times each race of addStandardChart is run. A deadlock needs
   two racers to meet at the right moment, so one run proves little. */
const CHART_ROUNDS = 20;

/* How many times each race of two writers that take the same locks in
   opposite orders is run. */
const ROUNDS = 50;

/* The first and the last of the chart's codes. A racer that changes the
   kind of the chart's accounts takes them from the first to the last, and a
   racer that writes to them takes the last and then the first. */
const KIND_FIRST = CHART_CODES[0];

const KIND_LAST = CHART_CODES[CHART_CODES.length - 1];

/* The patterns of the rules that racers add in opposite orders. */
const RULE_PATTERNS = ["race-rule-a", "race-rule-b", "race-rule-c", "race-rule-d", "race-rule-e", "race-rule-f"];

/* The sourceIds of the bank rows that racers import in opposite orders. */
const BATCH_IDS = ["batch-1", "batch-2", "batch-3", "batch-4", "batch-5", "batch-6"];

/* The accounts of the money postings in this file: the first account is the
   processor's balance, and the second is the receivable and the bank. */
const HELD = { processor: FIRST, receivable: SECOND, bank: SECOND };

const DAY = "2020-01-15";

const RACERS = 8;

/* Deletes everything this file committed. Only a database owner can switch
   the triggers off, and it lasts for this one database transaction. A
   transaction is this file's when its memo has "race" in it or one of its
   entries is on an account of this file: a reversal's memo names the
   reversed transaction and not this file. An entry whose account is gone
   was left by a run of this file that was stopped before its purge. */
function purge(): void {
  db.tx(() => {
    db.query`set local session_replication_role = replica`;

    const codes = [FIRST, SECOND, ...CHART_CODES, ...STANDARD_CODES];

    const ids = db.query<{ id: string }>`
      select t.id
      from accountingLedger.transactions t
      where t.memo like '%race%'
        or exists (
          select 1
          from accountingLedger.entries e
          left join accountingLedger.accounts a on a.id = e.accountId
          where e.transactionId = t.id
            and (a.code = any(${codes}::text[]) or a.id is null)
        )
    `.all().map((row) => row.id);

    db.query`
      delete from accountingLedger.imports
      where source = 'race'
    `;

    db.query`
      delete from accountingLedger.rules
      where pattern like 'race-%'
    `;

    db.query`
      delete from accountingLedger.entries
      where transactionId = any(${ids}::uuid[])
    `;

    db.query`
      delete from accountingLedger.transactions
      where id = any(${ids}::uuid[])
    `;

    db.query`
      delete from accountingLedger.accounts
      where code = any(${codes}::text[])
    `;
  });
}

/* Starts from nothing of this file's, with its two accounts and open books. */
function setUp(): void {
  purge();
  configure({}, { authorize: () => true });
  addAccounts(ACCOUNTS);
  reopenBooks();
}

/* What one racer did: the value it returned, or the error it threw. */
interface Outcome<T> {
  value?: T;
  error?: Error;
}

/* Runs a racer and keeps its error, so one racer's refusal does not stop
   the others. */
async function outcomeOf<T>(racer: () => T | Promise<T>): Promise<Outcome<T>> {
  try {
    return { value: await racer() };
  } catch (error) {
    return { error: error as Error };
  }
}

/* Runs racers at the same time, each on its own connection, and returns
   what each did. */
async function race<T>(racers: (() => T | Promise<T>)[]): Promise<Outcome<T>[]> {
  return await Promise.all(racers.map((racer) => outcomeOf(racer)));
}

/* A transfer of some cents from the second account to the first. */
function transfer(cents: number, memo: string, source?: string, sourceId?: string): string {
  return post({
    postedOn: DAY,
    memo,
    source,
    sourceId,
    lines: [
      { code: FIRST, debitCents: cents, creditCents: 0 },
      { code: SECOND, debitCents: 0, creditCents: cents },
    ],
  });
}

/* How many posted transactions have a memo. */
function postedWith(memo: string): number {
  return db.query<{ count: number }>`
    select count(*)::int as count
    from accountingLedger.transactions
    where memo = ${memo}
      and status = 'posted'
  `.firstOrThrow().count;
}

/* The debits less the credits this file's first account holds. */
function firstBalance(): number {
  const sums = storedSums(FIRST)[0];

  return sums.debitCents - sums.creditCents;
}

/* The codes of the standard chart that are stored, in order. A code stored
   twice would be listed twice. */
function standardCodesStored(): string[] {
  return db.query<{ code: string }>`
    select code
    from accountingLedger.accounts
    where code = any(${STANDARD_CODES}::text[])
    order by code
  `.all().map((row) => row.code);
}

/* The books hold every rule after a race, and this file's two accounts
   mirror each other. */
function booksHold(): void {
  const report = verify();
  const broken = report.checks.filter((check) => !check.ok).map((check) => `${check.id}: ${check.ids.join(", ")}`);

  assert(report.ok, `verify() found broken rules: ${broken.join("; ")}`);

  const [first, second] = storedSums("139");

  equal(first.debitCents - first.creditCents, second.creditCents - second.debitCents);
}

/* A gate a database transaction waits at while it holds its locks. */
function gate(): { opened: Promise<void>; open: () => void } {
  let open = () => {};

  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });

  return { opened, open };
}

function pause(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

/* Whether a promise is still waiting after a third of a second. */
async function stillWaiting(pending: Promise<unknown>): Promise<boolean> {
  let done = false;

  void pending.then(() => { done = true; }, () => { done = true; });
  await pause(300);

  return !done;
}

/*
 * Adds a trigger that makes every update of a rule wait, with its own rule
 * locked, while another session holds the advisory lock 7311135241. A test
 * holds that lock, starts two updates and lets go, so both go on at the
 * same moment from the same place. Without it two updates meet there only
 * by chance.
 */
function addRuleGate(): void {
  db.tx(() => {
    db.query`
      create or replace function accountingLedger.raceRuleGate()
      returns trigger
      language plpgsql
      as $$
      begin
        perform pg_advisory_xact_lock_shared(7311135241);
        return new;
      end;
      $$
    `;

    db.query`
      create or replace trigger rulesRaceGate
        before update on accountingLedger.rules
        for each row execute function accountingLedger.raceRuleGate()
    `;
  });
}

/* Removes the trigger of addRuleGate. */
function dropRuleGate(): void {
  db.tx(() => {
    db.query`drop trigger if exists rulesRaceGate on accountingLedger.rules`;
    db.query`drop function if exists accountingLedger.raceRuleGate()`;
  });
}

/* How many sessions of this database wait for a lock. */
function waitingSessions(): number {
  return db.query<{ count: number }>`
    select count(distinct held.pid)::int as count
    from pg_locks held
    join pg_stat_activity session on session.pid = held.pid
    where not held.granted
      and session.datname = current_database()
  `.firstOrThrow().count;
}

/* The chart of the racers' codes, each account of one kind. */
function chartOf(kind: AccountKind): NewAccount[] {
  return CHART_CODES.map((code) => ({ code, name: `Race ${code}`, kind }));
}

/* A racer that starts some milliseconds after the others, so the rounds of
   a race do not all meet at the same statement. */
function late<T>(milliseconds: number, racer: () => T | Promise<T>): () => Promise<T> {
  return async () => {
    await pause(milliseconds);

    return await racer();
  };
}

/* The errors of racers as text, without the refusals a race may end in. A
   racer that Postgres stopped for a deadlock is always among them. */
function errorsBut(outcomes: Outcome<unknown>[], ...refusals: string[]): string[] {
  return outcomes
    .filter((outcome) => outcome.error)
    .map((outcome) => String(outcome.error))
    .filter((text) => !refusals.some((refusal) => text.includes(refusal)));
}

/* Runs a race ROUNDS times and stops at the first round a racer failed in.
   Each round returns the errors of its racers. */
async function rounds(round: (at: number) => Promise<string[]>): Promise<void> {
  try {
    for (let at = 0; at < ROUNDS; at++) {
      const errors = await round(at);

      equal(errors, [], `round ${at + 1} of ${ROUNDS}`);

      if (errors.length > 0) {
        break;
      }
    }
  } finally {
    purge();
  }
}

/* Checks the books after every tenth round of a race. The check reads
   every posted transaction, and a round leaves the same kind of rows each
   time. */
function holdsAt(round: number): void {
  if (round % 10 === 9) {
    booksHold();
  }
}

/* Races one call of addAccounts that changes the kind of the six chart
   accounts, lowest code first, against writers that use the last of them
   and then the first. Before each round the six are assets with no entry,
   and `prepare` writes what the writers need. A writer that commits first
   leaves an entry, and the change of kind is then refused, which is
   invariant 4 and no failure. */
async function kindsAgainst(
  prepare: () => void | Promise<void>,
  writers: (() => unknown | Promise<unknown>)[],
): Promise<void> {
  await rounds(async (round) => {
    setUp();
    addAccounts(chartOf(AccountKind.Asset));
    await prepare();

    const outcomes = await race<unknown>([
      late(round % 3, () => addAccounts(chartOf(AccountKind.Liability))),
      ...writers.map((writer, at) => late(at % 3, writer)),
    ]);

    holdsAt(round);

    return errorsBut(outcomes, "has entries");
  });
}

/* Stores a bank row that waits for review with a suggested account, as a
   classify hook leaves it. */
function waitingImport(sourceId: string, postedOn: string, cashCode: string, suggestedCode: string): void {
  importTransactions([{
    source: "race",
    sourceId,
    postedOn,
    description: "race waiting",
    amountCents: -200,
    cashAccountCode: cashCode,
  }], { classify: false });

  db.query`
    update accountingLedger.imports
    set
      status = 'review',
      accountId = ${idOf(suggestedCode)}
    where source = 'race'
      and sourceId = ${sourceId}
  `;
}

/* The ids of this file's imports whose sourceId starts with a prefix. */
function waitingIds(prefix: string): string[] {
  return db.query<{ id: string }>`
    select id
    from accountingLedger.imports
    where source = 'race'
      and sourceId like ${prefix} || '%'
    order by sourceId
  `.all().map((row) => row.id);
}

/* A draft with a debit and a credit of 4,000 cents and a line with no
   amount, written through the journal as a page writes it. */
function draftWith(memo: string) {
  const draft = findTransaction(createTransaction(DAY));
  const view = journal.view({ transactionId: draft.id });

  saveTransaction({ ...draft, memo });

  const line = (code: string, debitCents: number, creditCents: number): Partial<JournalLine> => ({
    id: crypto.randomUUID(),
    transactionId: draft.id,
    reference: draft.reference,
    postedOn: DAY,
    memo,
    status: TransactionStatus.Draft,
    accountId: idOf(code),
    debitCents,
    creditCents,
    createdAt: new Date(),
  });

  return {
    id: draft.id,
    view,
    debit: view.insert(line(FIRST, 4000, 0)),
    credit: view.insert(line(SECOND, 0, 4000)),
    blank: view.insert(line(FIRST, 0, 0)),
  };
}

test("concurrency", () => {
  test("5, 11: eight requests posting one source at once write one transaction, and each gets its id", async () => {
    setUp();

    const racers = Array.from({ length: RACERS }, (unused, at) => {
      return async () => transfer(1000 + at, "race same source", "race", "charge-1");
    });

    const outcomes = await race(racers);
    const ids = new Set(outcomes.map((outcome) => outcome.value));

    equal(outcomes.filter((outcome) => outcome.error).map((outcome) => String(outcome.error)), []);
    equal(ids.size, 1);
    equal(postedWith("race same source"), 1);
    assert(firstBalance() >= 1000 && firstBalance() < 1000 + RACERS, `the balance is ${firstBalance()}`);
    booksHold();
    purge();
  });

  test("11: many different postings at once all commit, and the books balance", async () => {
    setUp();

    const racers = Array.from({ length: RACERS * 3 }, (unused, at) => {
      return async () => transfer(100 + at, "race many", "race", `many-${at}`);
    });

    const outcomes = await race(racers);

    equal(outcomes.filter((outcome) => outcome.error).map((outcome) => String(outcome.error)), []);
    equal(postedWith("race many"), RACERS * 3);
    equal(firstBalance(), Array.from({ length: RACERS * 3 }, (unused, at) => 100 + at).reduce((sum, cents) => sum + cents, 0));
    booksHold();
    purge();
  });

  test("3, 11: eight requests reversing one transaction at once write one reversal", async () => {
    setUp();

    const id = transfer(5000, "race to reverse");

    const outcomes = await race(Array.from({ length: RACERS }, () => {
      return async () => reverse(id, { memo: "race reversal" });
    }));

    equal(outcomes.filter((outcome) => outcome.error).map((outcome) => String(outcome.error)), []);
    equal(new Set(outcomes.map((outcome) => outcome.value)).size, 1);
    equal(postedWith("race reversal"), 1);
    equal(firstBalance(), 0);
    booksHold();
    purge();
  });

  test("6, 11: eight approvals of one import at once post one transaction", async () => {
    setUp();

    const waiting = importTransaction({
      source: "race",
      sourceId: "approve-1",
      postedOn: DAY,
      description: "race approval",
      amountCents: -7000,
      cashAccountCode: SECOND,
    });

    const accountId = idOf(FIRST);

    const outcomes = await race(Array.from({ length: RACERS }, () => {
      return async () => approveImport(waiting.importId ?? "", { accountId, pattern: "" }).transactionId;
    }));

    equal(outcomes.filter((outcome) => outcome.error).map((outcome) => String(outcome.error)), []);
    equal(new Set(outcomes.map((outcome) => outcome.value)).size, 1);
    equal(postedWith("race approval"), 1);
    equal(firstBalance(), 7000);
    booksHold();
    purge();
  });

  test("6, 11: eight imports of one bank row at once store it once and post it once", async () => {
    setUp();
    saveRule({ pattern: "race-rule", accountId: idOf(FIRST) });

    const row = {
      source: "race",
      sourceId: "import-1",
      postedOn: DAY,
      description: "race-rule import",
      amountCents: -3000,
      cashAccountCode: SECOND,
    };

    const outcomes = await race(Array.from({ length: RACERS }, () => {
      return async () => importTransactions([row])[0].status;
    }));

    const statuses = outcomes.map((outcome) => outcome.value);

    equal(outcomes.filter((outcome) => outcome.error).map((outcome) => String(outcome.error)), []);
    equal(statuses.filter((status) => status === ImportOutcome.Posted).length, 1);
    equal(statuses.filter((status) => status === ImportOutcome.Duplicate).length, RACERS - 1);
    equal(firstBalance(), 3000);
    booksHold();
    purge();
  });

  test("11: rules saved for one pattern at once leave one rule", async () => {
    setUp();

    const accounts = [idOf(FIRST), idOf(SECOND)];

    const outcomes = await race(Array.from({ length: RACERS }, (unused, at) => {
      return async () => saveRule({ pattern: "race-pattern", accountId: accounts[at % 2] }).id;
    }));

    equal(outcomes.filter((outcome) => outcome.error).map((outcome) => String(outcome.error)), []);
    equal(new Set(outcomes.map((outcome) => outcome.value)).size, 1);

    equal(db.query<{ count: number }>`
      select count(*)::int as count
      from accountingLedger.rules
      where lower(pattern) = 'race-pattern'
    `.firstOrThrow().count, 1);

    purge();
  });

  test("11: charts with the same codes in opposite orders, added at once, all commit", async () => {
    setUp();

    const forward = CHART_CODES.map((code) => ({ code, name: `Race ${code}`, kind: AccountKind.Asset }));
    const backward = [...forward].reverse();

    // Each call writes every code in one database transaction. Written in
    // the order given, a call that holds the first code and a call that
    // holds the last each wait for the other, and Postgres stops one of
    // them with "deadlock detected".
    const outcomes = await race(Array.from({ length: RACERS }, (unused, at) => {
      return async () => addAccounts(at % 2 === 0 ? forward : backward);
    }));

    equal(outcomes.filter((outcome) => outcome.error).map((outcome) => String(outcome.error)), []);

    equal(db.query<{ count: number }>`
      select count(*)::int as count
      from accountingLedger.accounts
      where code = any(${CHART_CODES}::text[])
    `.firstOrThrow().count, CHART_CODES.length);

    purge();
  });

  test("11: rules with the same patterns in opposite orders, added at once, all commit", async () => {
    setUp();

    const forward = RULE_PATTERNS.map((pattern) => ({ pattern, code: FIRST }));
    const backward = [...forward].reverse();

    // Each call writes every pattern in one database transaction. Written
    // in the order given, a call that holds the first pattern and a call
    // that holds the last each wait for the other, and Postgres stops one
    // of them with "deadlock detected".
    const outcomes = await race(Array.from({ length: RACERS }, (unused, at) => {
      return async () => addRules(at % 2 === 0 ? forward : backward);
    }));

    equal(outcomes.filter((outcome) => outcome.error).map((outcome) => String(outcome.error)), []);

    equal(db.query<{ count: number }>`
      select count(*)::int as count
      from accountingLedger.rules
      where pattern = any(${RULE_PATTERNS}::text[])
    `.firstOrThrow().count, RULE_PATTERNS.length);

    purge();
  });

  test("6, 11: batches of the same bank rows in opposite orders, imported at once, store each row once", async () => {
    setUp();

    const forward = BATCH_IDS.map((sourceId, at) => ({
      source: "race",
      sourceId,
      postedOn: DAY,
      description: "race batch",
      amountCents: -(100 + at),
      cashAccountCode: SECOND,
    }));

    const backward = [...forward].reverse();

    // Each call stores every row in one database transaction. Stored in
    // the order given, a call that holds the first row and a call that
    // holds the last each wait for the other, and Postgres stops one of
    // them with "deadlock detected".
    const outcomes = await race(Array.from({ length: RACERS }, (unused, at) => {
      return async () => importTransactions(at % 2 === 0 ? forward : backward, { classify: false }).length;
    }));

    equal(outcomes.filter((outcome) => outcome.error).map((outcome) => String(outcome.error)), []);
    equal(outcomes.map((outcome) => outcome.value), Array.from({ length: RACERS }, () => BATCH_IDS.length));

    equal(db.query<{ count: number }>`
      select count(*)::int as count
      from accountingLedger.imports
      where source = 'race'
        and sourceId = any(${BATCH_IDS}::text[])
    `.firstOrThrow().count, BATCH_IDS.length);

    purge();
  });

  test("3: edits of two lines of one draft at once all commit", async () => {
    setUp();

    const draft = findTransaction(createTransaction(DAY));
    const view = journal.view({ transactionId: draft.id });

    saveTransaction({ ...draft, memo: "race two lines" });

    const line = (code: string, debitCents: number, creditCents: number): Partial<JournalLine> => ({
      id: crypto.randomUUID(),
      transactionId: draft.id,
      reference: draft.reference,
      postedOn: DAY,
      memo: "race two lines",
      status: TransactionStatus.Draft,
      accountId: idOf(code),
      debitCents,
      creditCents,
      createdAt: new Date(),
    });

    const debit = view.insert(line(FIRST, 4000, 0));
    const credit = view.insert(line(SECOND, 0, 4000));

    // An edit of a line writes the line and its transaction. Each write of
    // a line takes a share lock on the transaction. With the line written
    // first, two edits each hold that share lock and each wait for the
    // other to give it up before writing the transaction, and Postgres
    // stops one of them with "deadlock detected".
    const outcomes = await race(Array.from({ length: RACERS }, (unused, at) => {
      return async () => {
        if (at % 2 === 0) {
          return view.update({ ...debit, debitCents: 4000 + at }).id;
        }

        return view.update({ ...credit, creditCents: 4000 + at }).id;
      };
    }));

    equal(outcomes.filter((outcome) => outcome.error).map((outcome) => String(outcome.error)), []);
    equal(findTransaction(draft.reference).status, TransactionStatus.Draft);
    purge();
  });

  test("12: a close of the books waits for a posting that is under way, and the posting is in the closed period before it closes", async () => {
    setUp();

    const hold = gate();

    // A posting whose database transaction stays open at the gate.
    const posting = db.txAsync(async () => {
      const id = await outcomeOf(async () => transfer(900, "race before close"));

      await hold.opened;

      return id.value;
    });

    await pause(150);

    const closing = outcomeOf(async () => closeBooks("2020-01-31"));

    equal(await stillWaiting(closing), true, "the close did not wait for the posting");

    hold.open();

    const id = await posting;

    equal((await closing).value, "2020-01-31");
    equal(postedWith("race before close"), 1);
    assert(typeof id === "string", "the posting did not commit");

    // After the close nothing more is posted in the period.
    equal((await outcomeOf(async () => transfer(100, "race after close"))).error instanceof Error, true);
    equal(postedWith("race after close"), 0);
    booksHold();
    reopenBooks();
    purge();
  });

  test("12: a posting waits for a close that is under way, and is refused when the close commits", async () => {
    setUp();

    const hold = gate();

    const closing = db.txAsync(async () => {
      await outcomeOf(async () => closeBooks("2020-01-31"));
      await hold.opened;
    });

    await pause(150);

    const posting = outcomeOf(async () => transfer(900, "race during close"));

    equal(await stillWaiting(posting), true, "the posting did not wait for the close");

    hold.open();
    await closing;

    const outcome = await posting;

    assert(String(outcome.error).includes("books are closed through 2020-01-31"), `got ${outcome.error ?? outcome.value}`);
    equal(postedWith("race during close"), 0);
    booksHold();
    reopenBooks();
    purge();
  });

  test("12: postings and a close racing freely leave nothing posted after the close", async () => {
    setUp();

    const racers: (() => Promise<string>)[] = Array.from({ length: RACERS * 2 }, (unused, at) => {
      return async () => transfer(10 + at, "race with close", "race", `close-${at}`);
    });

    racers.splice(RACERS, 0, async () => closeBooks("2020-01-31"));

    const outcomes = await race(racers);
    const refused = outcomes.filter((outcome) => outcome.error);

    // Each posting committed or was refused for the closed period. None failed another way.
    equal(refused.filter((outcome) => !String(outcome.error).includes("books are closed")).map((outcome) => String(outcome.error)), []);
    equal(postedWith("race with close"), RACERS * 2 - refused.length);
    booksHold();
    reopenBooks();
    purge();
  });

  test("3: a posting of a draft waits for an edit of it that is under way, and sees the edit", async () => {
    setUp();

    const draft = findTransaction(createTransaction(DAY));
    const view = journal.view({ transactionId: draft.id });

    saveTransaction({ ...draft, memo: "race draft" });

    const line = (code: string, debitCents: number, creditCents: number): Partial<JournalLine> => ({
      id: crypto.randomUUID(),
      transactionId: draft.id,
      reference: draft.reference,
      postedOn: DAY,
      memo: "race draft",
      status: TransactionStatus.Draft,
      accountId: idOf(code),
      debitCents,
      creditCents,
      createdAt: new Date(),
    });

    const debit = view.insert(line(FIRST, 4000, 0));

    view.insert(line(SECOND, 0, 4000));

    const hold = gate();

    // An edit that takes the draft out of balance, held open at the gate.
    const editing = db.txAsync(async () => {
      await db.queryAsync`
        update accountingLedger.entries
        set debitCents = 4100
        where id = ${debit.id}
      `;

      await hold.opened;
    });

    await pause(150);

    const posting = outcomeOf(async () => postTransaction(draft.id).status);

    equal(await stillWaiting(posting), true, "the posting did not wait for the edit");

    hold.open();
    await editing;

    // The posting saw the edited amount, and refused the draft.
    assert((await posting).error instanceof Error, "an unbalanced draft was posted");
    equal(findTransaction(draft.reference).status, TransactionStatus.Draft);
    equal(firstBalance(), 0);

    // The other way round: the posting is under way, and the edit waits and is refused.
    db.query`
      update accountingLedger.entries
      set debitCents = 4000
      where id = ${debit.id}
    `;

    const second = gate();

    const postingNow = db.txAsync(async () => {
      await outcomeOf(async () => postTransaction(draft.id));
      await second.opened;
    });

    await pause(150);

    const edit = outcomeOf(async () => db.queryAsync`
      update accountingLedger.entries
      set debitCents = 1
      where id = ${debit.id}
    `);

    equal(await stillWaiting(edit), true, "the edit did not wait for the posting");

    second.open();
    await postingNow;

    assert(String((await edit).error).includes("is posted"), "an entry of a posted transaction was changed");
    equal(findTransaction(draft.reference).status, TransactionStatus.Posted);
    equal(firstBalance(), 4000);
    booksHold();
    purge();
  });

  test("10: a throw after a posting, inside the caller's database transaction, leaves nothing", async () => {
    setUp();

    const before = findTransaction(createTransaction(DAY));

    db.query`
      update accountingLedger.transactions
      set memo = 'race numbered'
      where id = ${before.id}
    `;

    const outcome = await outcomeOf(() => db.tx(() => {
      transfer(2500, "race rolled back", "race", "rolled-back");
      saveRule({ pattern: "race-rolled-back", accountId: idOf(FIRST) });

      importTransaction({
        source: "race",
        sourceId: "rolled-back-import",
        postedOn: DAY,
        description: "race-rolled-back import",
        amountCents: -100,
        cashAccountCode: SECOND,
      });

      throw new Error("the app's hook threw");
    }));

    equal(outcome.error?.message, "the app's hook threw");

    const left = db.query<{ transactions: number; entries: number; rules: number; imports: number }>`
      select
        (select count(*) from accountingLedger.transactions where memo like 'race rolled back%' or memo like 'race-rolled-back%')::int as transactions,
        (select count(*) from accountingLedger.entries e join accountingLedger.accounts a on a.id = e.accountId where a.code in (${FIRST}, ${SECOND}))::int as entries,
        (select count(*) from accountingLedger.rules where pattern = 'race-rolled-back')::int as rules,
        (select count(*) from accountingLedger.imports where source = 'race')::int as imports
    `.firstOrThrow();

    equal(left, { transactions: 0, entries: 0, rules: 0, imports: 0 });

    // The source can be posted afterwards, and the numbers the rolled back
    // transactions drew are not given again.
    const id = transfer(2500, "race after rollback", "race", "rolled-back");
    const after = db.query<{ reference: string }>`
      select reference
      from accountingLedger.transactions
      where id = ${id}
    `.firstOrThrow();

    assert(Number(after.reference.slice(3)) > Number(before.reference.slice(3)) + 2, `${after.reference} follows ${before.reference}`);
    booksHold();
    purge();
  });

  test("1: with the row triggers switched off, the check at commit still refuses a posted transaction out of balance", async () => {
    setUp();

    const outcome = await outcomeOf(() => db.tx(() => {
      // Switching a trigger off is undone with the rest when the commit fails.
      db.query`alter table accountingLedger.transactions disable trigger transactions_guard`;
      db.query`alter table accountingLedger.entries disable trigger entries_guard`;

      const id = db.query<{ id: string }>`
        insert into accountingLedger.transactions (
          postedOn,
          memo,
          status
        ) values (
          ${DAY}::date,
          'race unbalanced',
          'posted'
        )
        returning id
      `.firstOrThrow().id;

      db.query`
        insert into accountingLedger.entries (
          transactionId,
          accountId,
          debitCents,
          creditCents
        ) values
          (${id}, ${idOf(FIRST)}, 500, 0),
          (${id}, ${idOf(SECOND)}, 0, 499)
      `;
    }));

    assert(String(outcome.error).includes("do not balance"), `got ${outcome.error}`);
    equal(postedWith("race unbalanced"), 0);
    booksHold();
    purge();
  });

  test("4: a change of an account's kind waits for an entry being written to it, and is refused when the entry commits", async () => {
    setUp();

    const hold = gate();

    // A draft with an entry on the first account, held open at the gate.
    const writing = db.txAsync(async () => {
      const draft = (await db.queryAsync<{ id: string }>`
        insert into accountingLedger.transactions (
          postedOn,
          memo,
          status
        ) values (
          ${DAY}::date,
          'race kind',
          'draft'
        )
        returning id
      `).firstOrThrow();

      await db.queryAsync`
        insert into accountingLedger.entries (
          transactionId,
          accountId,
          debitCents
        ) values (
          ${draft.id},
          (select id from accountingLedger.accounts where code = ${FIRST}),
          100
        )
      `;

      await hold.opened;
    });

    await pause(150);

    const changing = outcomeOf(async () => db.queryAsync`
      update accountingLedger.accounts
      set kind = 'liability'
      where code = ${FIRST}
    `);

    equal(await stillWaiting(changing), true, "the change of kind did not wait for the entry");

    hold.open();
    await writing;

    assert(String((await changing).error).includes("has entries"), "an account with an entry changed its kind");

    equal(db.query<{ kind: string }>`
      select kind
      from accountingLedger.accounts
      where code = ${FIRST}
    `.firstOrThrow().kind, AccountKind.Asset);

    purge();
  });

  test("verify() finds a trigger that was switched off", async () => {
    setUp();

    let found: string[] = [];

    // The switch is undone when this database transaction is rolled back.
    await outcomeOf(() => db.tx(() => {
      db.query`alter table accountingLedger.entries disable trigger entries_guard`;

      found = verify().checks.find((check) => check.id === "guards")?.ids ?? [];

      throw new Error("roll back");
    }));

    equal(found, ["entries_guard"]);
    booksHold();
    purge();
  });

  test("3: truncate is refused on the entries", async () => {
    setUp();
    transfer(100, "race truncate");

    // The transactions table has the same trigger. Truncating it means
    // locking three tables in turn, which could deadlock with a test file
    // running beside this one, so only its presence is checked, by verify().
    const entries = await outcomeOf(() => db.query`truncate accountingLedger.entries`);

    assert(String(entries.error).includes("cannot be truncated"), `got ${entries.error}`);
    equal(postedWith("race truncate"), 1);
    equal(firstBalance(), 100);
    booksHold();
    purge();
  });

  test("5, 11: eight reports of one payment at once post one transaction, and each gets it", async () => {
    setUp();

    const racers = Array.from({ length: RACERS }, (unused, at) => {
      return async () => postPayment({
        source: "race",
        sourceId: "payment-1",
        postedOn: DAY,
        memo: "race payment",
        grossCents: 5000 + at,
        for: PaymentFor.Receivable,
        accounts: HELD,
      });
    });

    const outcomes = await race(racers);

    equal(outcomes.filter((outcome) => outcome.error).map((outcome) => String(outcome.error)), []);
    equal(new Set(outcomes.map((outcome) => outcome.value?.id)).size, 1);
    equal(new Set(outcomes.map((outcome) => outcome.value?.reference)).size, 1);
    equal(postedWith("race payment"), 1);
    assert(firstBalance() >= 5000 && firstBalance() < 5000 + RACERS, `the balance is ${firstBalance()}`);
    booksHold();
    purge();
  });

  test("5, 11: a payment, its refund and a payout each reported eight times at once post three transactions", async () => {
    setUp();

    const event = { source: "race", postedOn: DAY, accounts: HELD };

    // The three events take turns, so reports of different events and
    // reports of the same event start beside each other.
    const racers = Array.from({ length: RACERS * 3 }, (unused, at) => {
      return async () => {
        switch (at % 3) {
          case 0:
            return postPayment({
              ...event,
              sourceId: "held-payment",
              memo: "race held payment",
              grossCents: 9000,
              for: PaymentFor.Receivable,
            });

          case 1:
            return postRefund({
              ...event,
              sourceId: "held-refund",
              memo: "race held refund",
              amountCents: 2500,
              for: PaymentFor.Receivable,
            });

          default:
            return postPayout({ ...event, sourceId: "held-payout", memo: "race held payout", amountCents: 4000 });
        }
      };
    });

    const outcomes = await race(racers);

    equal(outcomes.filter((outcome) => outcome.error).map((outcome) => String(outcome.error)), []);
    equal(new Set(outcomes.map((outcome) => outcome.value?.id)).size, 3);
    equal(postedWith("race held payment"), 1);
    equal(postedWith("race held refund"), 1);
    equal(postedWith("race held payout"), 1);

    // What the processor holds: the payment, less the refund and the payout.
    equal(firstBalance(), 9000 - 2500 - 4000);
    booksHold();
    purge();
  });

  test("11: many different payments and refunds at once all commit, and the processor's account holds their sum", async () => {
    setUp();

    const racers = Array.from({ length: RACERS * 3 }, (unused, at) => {
      return async () => {
        if (at % 4 === 3) {
          return postRefund({
            source: "race",
            sourceId: `spread-refund-${at}`,
            postedOn: DAY,
            memo: "race spread",
            amountCents: 50 + at,
            for: PaymentFor.Receivable,
            accounts: HELD,
          });
        }

        return postPayment({
          source: "race",
          sourceId: `spread-payment-${at}`,
          postedOn: DAY,
          memo: "race spread",
          grossCents: 1000 + at,
          for: PaymentFor.Receivable,
          accounts: HELD,
        });
      };
    });

    const outcomes = await race(racers);

    const held = Array.from({ length: RACERS * 3 }, (unused, at) => {
      return at % 4 === 3 ? -(50 + at) : 1000 + at;
    }).reduce((sum, cents) => sum + cents, 0);

    equal(outcomes.filter((outcome) => outcome.error).map((outcome) => String(outcome.error)), []);
    equal(postedWith("race spread"), RACERS * 3);
    equal(firstBalance(), held);
    booksHold();
    purge();
  });

  test("10: a throw after a payment is posted, inside the caller's database transaction, leaves nothing", async () => {
    setUp();

    const outcome = await outcomeOf(() => db.tx(() => {
      postPayment({
        source: "race",
        sourceId: "undone-payment",
        postedOn: DAY,
        memo: "race undone payment",
        grossCents: 700,
        for: PaymentFor.Receivable,
        accounts: HELD,
      });

      throw new Error("the app's hook threw");
    }));

    equal(outcome.error?.message, "the app's hook threw");
    equal(postedWith("race undone payment"), 0);
    equal(firstBalance(), 0);

    // The same payment reported again posts, as the first report left no row.
    postPayment({
      source: "race",
      sourceId: "undone-payment",
      postedOn: DAY,
      memo: "race undone payment",
      grossCents: 700,
      for: PaymentFor.Receivable,
      accounts: HELD,
    });

    equal(postedWith("race undone payment"), 1);
    equal(firstBalance(), 700);
    booksHold();
    purge();
  });

  test("11: eight calls of addStandardChart at once on books without it add each account once", async () => {
    try {
      for (let round = 0; round < CHART_ROUNDS; round++) {
        setUp();

        const outcomes = await race(Array.from({ length: RACERS }, () => {
          return async () => addStandardChart();
        }));

        equal(outcomes.filter((outcome) => outcome.error).map((outcome) => String(outcome.error)), []);
        equal(outcomes.reduce((sum, outcome) => sum + (outcome.value ?? 0), 0), STANDARD_CODES.length);
        equal(standardCodesStored(), STANDARD_CODES);
      }
    } finally {
      purge();
    }
  });

  test("11: addStandardChart at once with a posting, an import, addAccounts and callers that hold two of its codes", async () => {
    const own = [
      [
        { code: "1010", name: "Race Checking", kind: AccountKind.Asset },
        { code: "5100", name: "Race Card Fees", kind: AccountKind.Expense },
      ],
      [
        { code: "4000", name: "Race Sales", kind: AccountKind.Income },
        { code: "6800", name: "Race Bank Fees", kind: AccountKind.Expense },
      ],
    ];

    try {
      for (let round = 0; round < CHART_ROUNDS; round++) {
        setUp();

        const hold = gate();

        // A caller that adds two accounts of its own and then the standard
        // chart, in one database transaction, as an app's setup or a test
        // does. The first holds 1010 and 5100 and the second 4000 and 6800
        // when each asks for the rest of the chart. Written with no turn
        // taken, the first would wait at 4000 for the second and the second
        // at 1010 for the first, and Postgres would stop one of them with
        // "deadlock detected".
        const holders = own.map((accounts) => outcomeOf(() => db.txAsync(async () => {
          addAccounts(accounts);
          await hold.opened;

          return addStandardChart();
        })));

        await pause(100);

        const racing = race<unknown>([
          ...Array.from({ length: RACERS }, () => async () => addStandardChart()),
          ...Array.from({ length: 2 }, () => async () => addAccounts(STANDARD_CHART.slice(0, 8))),
          async () => transfer(100, "race beside the chart"),
          async () => importTransaction({
            source: "race",
            sourceId: `chart-${round}`,
            postedOn: DAY,
            description: "race beside the chart",
            amountCents: -500,
            cashAccountCode: SECOND,
          }),
        ]);

        await pause(50);
        hold.open();

        const outcomes = [...await Promise.all(holders), ...await racing];

        equal(outcomes.filter((outcome) => outcome.error).map((outcome) => String(outcome.error)), []);
        equal(standardCodesStored(), STANDARD_CODES);
        equal(postedWith("race beside the chart"), 1);
        booksHold();
      }
    } finally {
      purge();
    }
  });

  test("11: a posting does not wait for a posting that is under way, to the same accounts or to others", async () => {
    setUp();
    addAccounts(chartOf(AccountKind.Asset));

    const hold = gate();

    // A posting whose database transaction stays open at the gate.
    const first = db.txAsync(async () => {
      const id = await outcomeOf(async () => transfer(900, "race held open"));

      await hold.opened;

      return id.value;
    });

    await pause(150);

    const same = outcomeOf(async () => transfer(100, "race beside one held open"));

    const others = outcomeOf(async () => post({
      postedOn: DAY,
      memo: "race beside one held open",
      lines: [
        { code: KIND_LAST, debitCents: 100, creditCents: 0 },
        { code: KIND_FIRST, debitCents: 0, creditCents: 100 },
      ],
    }));

    equal(await stillWaiting(Promise.all([same, others])), false, "a posting waited for another posting");
    equal(postedWith("race beside one held open"), 2);
    equal(postedWith("race held open"), 0);

    hold.open();

    assert(typeof await first === "string", "the posting held open did not commit");
    equal(postedWith("race held open"), 1);
    booksHold();
    purge();
  });

  test("4, 11: a change of the kind of six accounts at once with postings to the last and the first of them", async () => {
    await kindsAgainst(() => {}, Array.from({ length: 4 }, () => () => post({
      postedOn: DAY,
      memo: "race kinds posting",
      lines: [
        { code: KIND_LAST, debitCents: 700, creditCents: 0 },
        { code: KIND_FIRST, debitCents: 0, creditCents: 700 },
      ],
    })));
  });

  test("4, 11: a change of the kind of six accounts at once with an import that a rule posts", async () => {
    await kindsAgainst(() => {
      saveRule({ pattern: "race-kind", accountId: idOf(KIND_FIRST) });
    }, Array.from({ length: 3 }, (unused, at) => () => importTransaction({
      source: "race",
      sourceId: `kind-import-${at}`,
      postedOn: DAY,
      description: "race-kind import",
      amountCents: -300,
      cashAccountCode: KIND_LAST,
    }).status));
  });

  test("4, 11: a change of the kind of six accounts at once with a batch of imports that rules post", async () => {
    await kindsAgainst(() => {
      saveRule({ pattern: "race-kind-high", accountId: idOf("1397") });
      saveRule({ pattern: "race-kind-low", accountId: idOf(KIND_FIRST) });
    }, Array.from({ length: 2 }, (unused, at) => () => importTransactions([
      {
        source: "race",
        sourceId: `kind-batch-${at}-1`,
        postedOn: DAY,
        description: "race-kind-high import",
        amountCents: -300,
        cashAccountCode: KIND_LAST,
      },
      {
        source: "race",
        sourceId: `kind-batch-${at}-2`,
        postedOn: DAY,
        description: "race-kind-low import",
        amountCents: -300,
        cashAccountCode: "1394",
      },
    ]).length));
  });

  test("4, 11: a change of the kind of six accounts at once with an approval of several imports", async () => {
    await kindsAgainst(() => {
      waitingImport("kind-approve-1", "2020-01-10", KIND_LAST, "1397");
      waitingImport("kind-approve-2", "2020-01-11", "1394", KIND_FIRST);
    }, Array.from({ length: 2 }, () => () => approveImports(waitingIds("kind-approve-")).length));
  });

  test("4, 11: a change of the kind of six accounts at once with rules added for the last and the first of them", async () => {
    await kindsAgainst(() => {}, Array.from({ length: 2 }, () => () => addRules([
      { pattern: "race-kind-rule-a", code: KIND_LAST },
      { pattern: "race-kind-rule-b", code: KIND_FIRST },
    ])));
  });

  test("11: an edit and a delete of one line of a draft at once both end", async () => {
    await rounds(async (round) => {
      setUp();

      const draft = draftWith("race edit and delete");

      const outcomes = await race<unknown>([
        async () => draft.view.update({ ...draft.debit, debitCents: 4100 }).id,
        late(round % 2, () => draft.view.delete(draft.debit)),
      ]);

      return errorsBut(outcomes, "No such journal line");
    });
  });

  test("11: a posting of a draft at once with an edit of its line that has no amount", async () => {
    await rounds(async (round) => {
      setUp();

      const draft = draftWith("race post and edit");

      const outcomes = await race<unknown>([
        late(round % 2, () => postTransaction(draft.id).status),
        async () => draft.view.update({ ...draft.blank, debitCents: 100 }).id,
      ]);

      holdsAt(round);

      return errorsBut(outcomes, "do not balance", "cannot be changed", "No such journal line");
    });
  });

  test("11: a posting of a draft at once with a discard of it", async () => {
    await rounds(async (round) => {
      setUp();

      const draft = draftWith("race post and discard");

      const outcomes = await race<unknown>([
        late(round % 2, () => postTransaction(draft.id).status),
        async () => discardTransaction(draft.id),
      ]);

      holdsAt(round);

      return errorsBut(outcomes, "do not balance", "cannot be changed", "cannot be deleted", "No such transaction");
    });
  });

  test("11: a discard of a draft at once with a delete of one of its lines", async () => {
    await rounds(async (round) => {
      setUp();

      const draft = draftWith("race discard and delete");

      const outcomes = await race<unknown>([
        late(round % 2, () => discardTransaction(draft.id)),
        async () => draft.view.delete(draft.debit),
      ]);

      return errorsBut(outcomes);
    });
  });

  test("11: two rules that each take the other's pattern at once both end", async () => {
    await rounds(async () => {
      setUp();

      const account = idOf(FIRST);
      const first = saveRule({ pattern: "race-swap-a", accountId: account });
      const second = saveRule({ pattern: "race-swap-b", accountId: account });

      const outcomes = await race<unknown>([
        async () => saveRule({ id: first.id, pattern: "race-swap-b", accountId: account }).id,
        async () => saveRule({ id: second.id, pattern: "race-swap-a", accountId: account }).id,
      ]);

      // A pattern has one rule, so each is refused for the pattern the
      // other still has.
      return errorsBut(outcomes, "duplicate key value");
    });
  });

  test("11: two rules that each take the other's pattern, each held at its own rule and let go together, both end", async () => {
    setUp();
    addRuleGate();

    const errors: string[] = [];

    try {
      for (let round = 0; round < ROUNDS; round++) {
        db.query`
          delete from accountingLedger.rules
          where pattern like 'race-%'
        `;

        const account = idOf(FIRST);
        const first = saveRule({ pattern: "race-swap-a", accountId: account });
        const second = saveRule({ pattern: "race-swap-b", accountId: account });
        const held = gate();
        const release = gate();

        // The test holds the lock the gate asks for, so each update of a
        // rule stops with its own rule locked, until the test lets go.
        const holder = db.txAsync(async () => {
          db.query`select pg_advisory_xact_lock(7311135241)`;
          held.open();
          await release.opened;
        });

        await held.opened;

        const racing = race<unknown>([
          async () => saveRule({ id: first.id, pattern: "race-swap-b", accountId: account }).id,
          async () => saveRule({ id: second.id, pattern: "race-swap-a", accountId: account }).id,
        ]);

        for (let tries = 0; tries < 100 && waitingSessions() < 2; tries++) {
          await pause(10);
        }

        release.open();
        await holder;

        // A pattern has one rule, so each is refused for the pattern the
        // other still has.
        for (const error of errorsBut(await racing, "duplicate key value")) {
          errors.push(`round ${round + 1}: ${error}`);
        }
      }
    } finally {
      dropRuleGate();
      purge();
    }

    equal(errors, []);
  });

  test("6, 11: two approvals of the same imports at once with a correction that changes their order", async () => {
    await rounds(async (round) => {
      setUp();
      waitingImport("flip-1", "2020-01-10", SECOND, FIRST);
      waitingImport("flip-2", "2020-01-11", SECOND, FIRST);

      const outcomes = await race<unknown>([
        async () => approveImports(waitingIds("flip-")).length,
        async () => correctImport("race", "flip-1", { postedOn: "2020-01-12" }).postedOn,
        late(round % 3, () => approveImports(waitingIds("flip-")).length),
      ]);

      equal(postedWith("race waiting"), 2);
      holdsAt(round);

      return errorsBut(outcomes);
    });
  });

  test("5, 11: eight reposts of one record at once with eight amounts leave one transaction that holds it", async () => {
    await rounds(async (round) => {
      setUp();
      transfer(500, "race repost", "race", "repost-1");

      const outcomes = await race(Array.from({ length: RACERS }, (unused, at) => {
        return async () => repost({
          postedOn: DAY,
          memo: "race repost",
          source: "race",
          sourceId: "repost-1",
          lines: [
            { code: FIRST, debitCents: 1000 + at, creditCents: 0 },
            { code: SECOND, debitCents: 0, creditCents: 1000 + at },
          ],
        });
      }));

      // Each call replaced the transaction the record had when its turn
      // came, so the record went through nine transactions, and the one
      // that holds it now is the only one not reversed.
      const held = findPosting("race", "repost-1");
      const balance = firstBalance();

      equal(postedWith("race repost"), RACERS + 1);
      equal(outcomes.filter((outcome) => outcome.value === held?.id).length, 1);
      assert(balance >= 1000 && balance < 1000 + RACERS, `the balance is ${balance}`);
      holdsAt(round);

      return errorsBut(outcomes);
    });
  });

  test("5, 11: eight reposts of one record at once with the same amount post it once", async () => {
    setUp();

    const outcomes = await race(Array.from({ length: RACERS }, () => {
      return async () => repost({
        postedOn: DAY,
        memo: "race repost same",
        source: "race",
        sourceId: "repost-2",
        lines: [
          { code: FIRST, debitCents: 800, creditCents: 0 },
          { code: SECOND, debitCents: 0, creditCents: 800 },
        ],
      });
    }));

    equal(errorsBut(outcomes), []);
    equal(new Set(outcomes.map((outcome) => outcome.value)).size, 1);
    equal(postedWith("race repost same"), 1);
    equal(firstBalance(), 800);
    booksHold();
    purge();
  });

  test("4, 11: a change of the kind of six accounts at once with reposts of a record to the last and the first of them", async () => {
    await kindsAgainst(() => {
      transfer(500, "race repost kinds", "race", "repost-3");
    }, Array.from({ length: 2 }, (unused, at) => () => repost({
      postedOn: DAY,
      memo: "race repost kinds",
      source: "race",
      sourceId: "repost-3",
      lines: [
        { code: KIND_LAST, debitCents: 700 + at, creditCents: 0 },
        { code: KIND_FIRST, debitCents: 0, creditCents: 700 + at },
      ],
    })));
  });

  test("this file leaves nothing behind", () => {
    purge();

    equal(storedSums("139").length, 0);
  });
});
