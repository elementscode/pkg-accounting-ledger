import { Request, Response, test, assert, equal, db } from "@elements/app";
import { importTransaction } from "./imports";
import booksCheckLoad from "./pages/books-check";
import { BooksCheck } from "./pages/books-check/template";
import { closeBooks, post, reverse } from "./services";
import { BOOKS, idOf, lockBooks, openLedger } from "./test-books";
import { VerifyReport, verify } from "./verify";

/* verify() must find what the triggers prevent. These tests switch the
   triggers off for the test's own database session, break the books by
   hand the way a restore gone wrong or a bug in another program could, and
   check that verify() names the broken rule and the row. Each test rolls
   back, and switching triggers off this way locks nothing. */

function sale(cents: number, postedOn: string = "2026-12-02"): string {
  return post({
    postedOn,
    memo: "Sale",
    lines: [
      { code: "1010", debitCents: cents, creditCents: 0 },
      { code: "4000", debitCents: 0, creditCents: cents },
    ],
  });
}

function referenceOf(transactionId: string): string {
  return db.query<{ reference: string }>`
    select reference
    from accountingLedger.transactions
    where id = ${transactionId}
  `.firstOrThrow().reference;
}

/* Runs a statement with every trigger of the session switched off. The
   statement is awaited, so the triggers are back on only after it ran. */
async function byForce(statement: () => unknown): Promise<void> {
  await db.queryAsync`set local session_replication_role = replica`;
  await statement();
  await db.queryAsync`set local session_replication_role = origin`;
}

/* The ids of the checks a report says are broken. */
function broken(report: VerifyReport): string[] {
  return report.checks.filter((check) => !check.ok).map((check) => check.id);
}

function idsOf(report: VerifyReport, id: string): string[] {
  return report.checks.find((check) => check.id === id)?.ids ?? [];
}

test("verify", async () => {
  test("books written through the ledger pass every check", async () => {
    openLedger(BOOKS);

    const id = sale(5000);

    reverse(id);
    sale(700);

    importTransaction({
      source: "bank",
      sourceId: "v1",
      postedOn: "2026-12-14",
      description: "Rent",
      amountCents: -1000,
      cashAccountCode: "1010",
    });

    const report = verify();

    equal(broken(report), []);
    equal(report.ok, true);
    assert(report.checks.length >= 14, `only ${report.checks.length} checks ran`);
    assert(report.transactions >= 3, "the posted transactions were not counted");
  });

  test("an amount changed by force is found as a transaction out of balance", async () => {
    openLedger(BOOKS);

    const id = sale(5000);

    await byForce(() => db.query`
      update accountingLedger.entries
      set debitCents = 5001
      where transactionId = ${id}
        and debitCents > 0
    `);

    const report = verify();

    equal(report.ok, false);
    equal(idsOf(report, "balanced"), [referenceOf(id)]);
    assert(broken(report).includes("trial-balance"), "the trial balance still passes");
    assert(broken(report).includes("equation"), "the accounting equation still passes");
    assert(broken(report).includes("statements"), "the statements still agree");
  });

  test("an entry deleted by force is found", async () => {
    openLedger(BOOKS);

    const id = sale(5000);

    await byForce(() => db.query`
      delete from accountingLedger.entries
      where transactionId = ${id}
        and creditCents > 0
    `);

    equal(idsOf(verify(), "balanced"), [referenceOf(id)]);
  });

  test("an entry with both sides, or neither, is found", async () => {
    openLedger(BOOKS);

    const id = sale(5000);

    // The check constraint refuses both sides even by force, so the entry is emptied.
    await byForce(() => db.query`
      update accountingLedger.entries
      set
        debitCents = 0,
        creditCents = 0
      where transactionId = ${id}
    `);

    const report = verify();

    equal(idsOf(report, "sides").length, 2);
    assert(broken(report).includes("balanced"), "a transaction of nothing still passes");
  });

  test("an entry whose account was deleted by force is found", async () => {
    openLedger(BOOKS);
    sale(5000);

    await byForce(() => db.query`
      delete from accountingLedger.accounts
      where code = '4000'
    `);

    const report = verify();

    equal(idsOf(report, "orphans").length, 1);
  });

  test("a draft that names a source is found", async () => {
    openLedger(BOOKS);

    const reference = db.query<{ reference: string }>`
      insert into accountingLedger.transactions (
        memo,
        status,
        source,
        sourceId
      ) values (
        'half posted',
        'draft',
        'stripe',
        'ch_9'
      )
      returning reference
    `.firstOrThrow().reference;

    equal(idsOf(verify(), "sources"), [reference]);
  });

  test("a reversal that does not mirror its transaction is found", async () => {
    openLedger(BOOKS);

    const id = sale(5000);
    const reversalId = reverse(id);

    await byForce(() => db.query`
      update accountingLedger.entries
      set debitCents = 4000
      where transactionId = ${reversalId}
        and debitCents > 0
    `);

    const report = verify();

    equal(idsOf(report, "reversals"), [referenceOf(reversalId)]);
  });

  test("an import marked posted with another transaction is found", async () => {
    openLedger(BOOKS);

    const waiting = importTransaction({
      source: "bank",
      sourceId: "v2",
      postedOn: "2026-12-14",
      description: "Rent",
      amountCents: -1000,
      cashAccountCode: "1010",
    });

    const unrelated = sale(5000);

    await byForce(() => db.query`
      update accountingLedger.imports
      set
        status = 'posted',
        accountId = ${idOf("6000")},
        transactionId = ${unrelated}
      where id = ${waiting.importId ?? ""}
    `);

    equal(idsOf(verify(), "imports"), ["bank v2"]);
  });

  test("a transaction posted into a closed period after the close is found", async () => {
    lockBooks();
    openLedger(BOOKS);

    const id = sale(5000, "2026-12-02");

    closeBooks("2026-11-30");

    equal(broken(verify()), []);

    // By force, a transaction is moved into the closed period and stamped later than the close.
    await byForce(() => db.query`
      update accountingLedger.transactions
      set
        postedOn = '2026-11-15',
        updatedAt = clock_timestamp() + interval '1 second'
      where id = ${id}
    `);

    equal(idsOf(verify(), "closed"), [referenceOf(id)]);
  });

  test("the books check page shows each rule and what breaks it", async () => {
    openLedger(BOOKS);

    const id = sale(5000);
    const request = { params: {}, query: {} } as unknown as Request;
    const clean = new BooksCheck({ data: booksCheckLoad(request, {} as Response) }).toHtml();

    assert(clean.includes("Every check passed"), "clean books are not shown as passing");
    assert(clean.includes("No period is closed"), "the closed period is not shown");

    await byForce(() => db.query`
      update accountingLedger.entries
      set debitCents = 5001
      where transactionId = ${id}
        and debitCents > 0
    `);

    const page = new BooksCheck({ data: booksCheckLoad(request, {} as Response) }).toHtml();

    assert(page.includes("checks failed"), "broken books are shown as passing");
    assert(page.includes(referenceOf(id)), "the broken transaction is not named");
    assert(page.includes("Broken"), "no rule is marked broken");
  });

  test("three thousand generated transactions are checked in under two seconds", async () => {
    openLedger(BOOKS);

    // Written with set based SQL through every trigger: drafts, their
    // entries, then one update that posts them all.
    db.query`
      insert into accountingLedger.transactions (
        postedOn,
        memo,
        status
      )
      select
        date '2026-01-01' + (number % 360),
        'generated ' || number,
        'draft'
      from generate_series(1, 3000) as number
    `;

    db.query`
      insert into accountingLedger.entries (
        transactionId,
        accountId,
        debitCents,
        creditCents
      )
      select
        t.id,
        case when side.debit then ${idOf("1010")}::uuid else ${idOf("4000")}::uuid end,
        case when side.debit then 100 + length(t.memo) else 0 end,
        case when side.debit then 0 else 100 + length(t.memo) end
      from accountingLedger.transactions t
      cross join (values (true), (false)) as side (debit)
      where t.memo like 'generated %'
    `;

    db.query`
      update accountingLedger.transactions
      set status = 'posted'
      where memo like 'generated %'
    `;

    // Postgres plans a query from what it knows of each table's size, and
    // learns that in the background after a commit. These rows are not
    // committed, so the test tells it, as a bulk load into real books would.
    db.query`analyze accountingLedger.transactions`;
    db.query`analyze accountingLedger.entries`;

    const started = Date.now();
    const report = verify();
    const took = Date.now() - started;

    const slowest = [...report.checks].sort((a, b) => b.milliseconds - a.milliseconds).slice(0, 3);

    console.log(`ledger verify: ${report.transactions} transactions, ${report.entries} entries, ${took} ms`);
    console.log(`ledger verify slowest: ${slowest.map((check) => `${check.id} ${check.milliseconds} ms`).join(", ")}`);

    equal(broken(report), []);
    assert(report.transactions >= 3000, `only ${report.transactions} transactions were checked`);
    assert(took < 2000, `verify() took ${took} ms`);
  });
});
