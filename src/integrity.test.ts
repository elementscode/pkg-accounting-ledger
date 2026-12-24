import { test, assert, equal, throws, db } from "@elements/app";
import { configure } from "./test-configure";
import { approveImport, classifyPending, importTransaction, importTransactions, saveRule } from "./imports";
import { AccountKind, ImportOutcome, ImportStatus, TransactionStatus } from "./models";
import {
  addAccounts,
  closeBooks,
  closedThrough,
  createTransaction,
  discardTransaction,
  findTransaction,
  journalEntries,
  ledgerBalance,
  openDay,
  post,
  postTransaction,
  reenterTransaction,
  reopenBooks,
  reverse,
  saveAccount,
  saveTransaction,
} from "./services";
import { BOOKS, commitChecks, idOf, lockBooks, openLedger, rawDraft } from "./test-books";

/* These tests try to break each rule of INVARIANTS.md with plain SQL, the
   way a hand-written statement in a database shell or a bug in an app
   would, and check that the database refuses. The number in a test's name
   is the number of the invariant. */

/* A sale of some cents posted on a day, and its transaction id. */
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

interface Stored {
  status: TransactionStatus;
  postedOn: string;
  memo: string;
  reference: string;
  debits: number;
  credits: number;
  entries: number;
}

/* A transaction as it is stored, with what its entries add up to. */
function stored(transactionId: string): Stored {
  return db.query<Stored>`
    select
      t.status,
      t.postedOn::text as postedOn,
      t.memo,
      t.reference,
      coalesce(sum(e.debitCents), 0)::float8 as debits,
      coalesce(sum(e.creditCents), 0)::float8 as credits,
      count(e.id)::int as entries
    from accountingLedger.transactions t
    left join accountingLedger.entries e on e.transactionId = t.id
    where t.id = ${transactionId}
    group by t.id
  `.firstOrThrow();
}

function exists(transactionId: string): boolean {
  return !db.query`
    select 1
    from accountingLedger.transactions
    where id = ${transactionId}
  `.empty();
}

/* Marks a draft posted by plain SQL. */
function rawPost(transactionId: string): void {
  db.query`
    update accountingLedger.transactions
    set status = 'posted'
    where id = ${transactionId}
  `;
}

/* Checks that a statement is refused with a message that has some words. */
function refusedWith(words: string, statement: () => unknown): void {
  const err = throws(statement);

  assert(err.message.includes(words), `expected "${words}", got ${err}`);
}

/* Configures a classify hook that proposes a new account with the code 6210. */
function configureProposal(): void {
  configure({}, {
    authorize: () => true,
    classify: () => ({
      accountId: "",
      confidence: 0.8,
      reason: "Design software",
      newAccount: { code: "6210", name: "Design Software", kind: AccountKind.Expense },
    }),
  });
}

test("integrity", () => {
  test("1: a draft is posted only when its debits equal its credits and are more than zero", () => {
    openLedger(BOOKS);

    const short = rawDraft("2026-12-02", [["1010", 5000, 0], ["4000", 0, 4999]]);
    const empty = rawDraft("2026-12-02", []);
    const oneSided = rawDraft("2026-12-02", [["1010", 5000, 0]]);
    const zero = rawDraft("2026-12-02", [["1010", 0, 0], ["4000", 0, 0]]);
    const blankLine = rawDraft("2026-12-02", [["1010", 700, 0], ["4000", 0, 700], ["6000", 0, 0]]);

    refusedWith("do not balance", () => rawPost(short));
    refusedWith("do not balance", () => rawPost(empty));
    refusedWith("do not balance", () => rawPost(oneSided));
    refusedWith("do not balance", () => rawPost(zero));
    refusedWith("no amount", () => rawPost(blankLine));

    for (const id of [short, empty, oneSided, zero, blankLine]) {
      equal(stored(id).status, TransactionStatus.Draft);
    }

    const good = rawDraft("2026-12-02", [["1010", 5000, 0], ["4000", 0, 5000]]);

    rawPost(good);
    commitChecks();
    equal(stored(good).status, TransactionStatus.Posted);
  });

  test("1: a transaction cannot be inserted as posted", () => {
    openLedger(BOOKS);

    refusedWith("A new transaction is a draft", () => db.query`
      insert into accountingLedger.transactions (
        memo,
        status
      ) values (
        'posted at once',
        'posted'
      )
    `);
  });

  test("1: a draft out of balance that is fixed before it is posted passes the commit checks", () => {
    openLedger(BOOKS);

    const draft = rawDraft("2026-12-02", [["1010", 5000, 0], ["4000", 0, 100]]);

    db.query`
      update accountingLedger.entries
      set creditCents = 5000
      where transactionId = ${draft}
        and creditCents > 0
    `;

    rawPost(draft);
    commitChecks();

    equal(stored(draft).debits, 5000);
    equal(stored(draft).credits, 5000);
  });

  test("1: post refuses lines that do not balance, and writes nothing", () => {
    openLedger(BOOKS);

    const before = journalEntries().length;

    throws(() => post({
      postedOn: "2026-12-02",
      memo: "Off by one",
      lines: [
        { code: "1010", debitCents: 100, creditCents: 0 },
        { code: "4000", debitCents: 0, creditCents: 99 },
      ],
    }));

    throws(() => post({ postedOn: "2026-12-02", memo: "Nothing", lines: [] }));

    throws(() => post({
      postedOn: "2026-12-02",
      memo: "No such account",
      lines: [
        { code: "1010", debitCents: 100, creditCents: 0 },
        { code: "9999", debitCents: 0, creditCents: 100 },
      ],
    }));

    equal(journalEntries().length, before);
  });

  test("2: an entry is a debit or a credit in integer cents, never both and never negative", () => {
    openLedger(BOOKS);

    const draft = rawDraft("2026-12-02", [["1010", 5000, 0], ["4000", 0, 5000]]);

    refusedWith("entries_one_side", () => db.query`
      update accountingLedger.entries
      set
        debitCents = 5000,
        creditCents = 5000
      where transactionId = ${draft}
    `);

    refusedWith("entries_debit", () => db.query`
      update accountingLedger.entries
      set debitCents = -1
      where transactionId = ${draft}
        and debitCents > 0
    `);

    refusedWith("entries_credit", () => db.query`
      update accountingLedger.entries
      set creditCents = -1
      where transactionId = ${draft}
        and creditCents > 0
    `);

    for (const cents of [0.5, 100.25, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53]) {
      throws(() => post({
        postedOn: "2026-12-02",
        memo: "Not whole cents",
        lines: [
          { code: "1010", debitCents: cents, creditCents: 0 },
          { code: "4000", debitCents: 0, creditCents: cents },
        ],
      }));
    }

    throws(() => post({
      postedOn: "2026-12-02",
      memo: "Both sides",
      lines: [
        { code: "1010", debitCents: 100, creditCents: 100 },
        { code: "4000", debitCents: 0, creditCents: 0 },
      ],
    }));

    // A bad line beside lines that balance is refused, not dropped.
    for (const cents of [-50, Number.NaN]) {
      throws(() => post({
        postedOn: "2026-12-02",
        memo: "A bad third line",
        lines: [
          { code: "1010", debitCents: 100, creditCents: 0 },
          { code: "4000", debitCents: 0, creditCents: 100 },
          { code: "6000", debitCents: cents, creditCents: 0 },
        ],
      }));
    }

    equal(ledgerBalance("4000", "2026-12-31"), 0);

    throws(() => post({
      postedOn: "2026-12-02",
      memo: "Negative",
      lines: [
        { code: "1010", debitCents: -100, creditCents: 0 },
        { code: "4000", debitCents: 0, creditCents: -100 },
      ],
    }));
  });

  test("2: amounts near the largest exact number are stored and added exactly", () => {
    openLedger(BOOKS);

    const large = 4_000_000_000_000_000;

    sale(large);
    sale(1);

    equal(ledgerBalance("1010", "2026-12-31"), large + 1);
    equal(ledgerBalance("4000", "2026-12-31"), large + 1);
  });

  test("3: a posted transaction is never changed", () => {
    openLedger(BOOKS);

    const id = sale(5000);
    const before = stored(id);

    refusedWith("posted and cannot be changed", () => db.query`
      update accountingLedger.transactions
      set postedOn = '2026-11-02'
      where id = ${id}
    `);

    refusedWith("posted and cannot be changed", () => db.query`
      update accountingLedger.transactions
      set memo = 'renamed'
      where id = ${id}
    `);

    refusedWith("posted and cannot be changed", () => db.query`
      update accountingLedger.transactions
      set status = 'draft'
      where id = ${id}
    `);

    refusedWith("posted and cannot be changed", () => db.query`
      update accountingLedger.transactions
      set
        source = 'bank',
        sourceId = 'x'
      where id = ${id}
    `);

    equal(stored(id), before);
  });

  test("3: a posted transaction is never deleted", () => {
    openLedger(BOOKS);

    const id = sale(5000);

    refusedWith("posted and cannot be deleted", () => db.query`
      delete from accountingLedger.transactions
      where id = ${id}
    `);

    equal(exists(id), true);
    equal(stored(id).entries, 2);
  });

  test("3: the entries of a posted transaction are never added, changed, moved or deleted", () => {
    openLedger(BOOKS);

    const id = sale(5000);
    const other = rawDraft("2026-12-02", []);

    refusedWith("entries cannot be added", () => db.query`
      update accountingLedger.entries
      set debitCents = debitCents + 1
      where transactionId = ${id}
        and debitCents > 0
    `);

    refusedWith("entries cannot be added", () => db.query`
      update accountingLedger.entries
      set accountId = ${idOf("1020")}
      where transactionId = ${id}
        and debitCents > 0
    `);

    refusedWith("entries cannot be added", () => db.query`
      delete from accountingLedger.entries
      where transactionId = ${id}
    `);

    refusedWith("entries cannot be added", () => db.query`
      insert into accountingLedger.entries (
        transactionId,
        accountId,
        debitCents
      ) values (
        ${id},
        ${idOf("1010")},
        1
      )
    `);

    refusedWith("stays in its transaction", () => db.query`
      update accountingLedger.entries
      set transactionId = ${other}
      where transactionId = ${id}
    `);

    equal(stored(id).debits, 5000);
    equal(stored(id).credits, 5000);
    equal(stored(id).entries, 2);
  });

  test("3: an entry of a draft cannot be moved into a posted transaction", () => {
    openLedger(BOOKS);

    const id = sale(5000);
    const draft = rawDraft("2026-12-02", [["1010", 100, 0]]);

    throws(() => db.query`
      update accountingLedger.entries
      set transactionId = ${id}
      where transactionId = ${draft}
    `);

    equal(stored(id).entries, 2);
  });

  test("3: a draft is changed and deleted freely, and its lines go with it", () => {
    openLedger(BOOKS);

    const draft = rawDraft("2026-12-02", [["1010", 100, 0], ["4000", 0, 70]]);

    db.query`
      update accountingLedger.transactions
      set
        postedOn = '2026-12-05',
        memo = 'renamed'
      where id = ${draft}
    `;

    db.query`
      update accountingLedger.entries
      set creditCents = 100
      where transactionId = ${draft}
        and creditCents > 0
    `;

    equal(stored(draft).postedOn, "2026-12-05");
    equal(stored(draft).credits, 100);

    db.query`
      delete from accountingLedger.transactions
      where id = ${draft}
    `;

    equal(exists(draft), false);

    equal(db.query`
      select 1
      from accountingLedger.entries
      where transactionId = ${draft}
    `.empty(), true);
  });

  test("3: the functions that change a draft refuse a posted transaction", () => {
    openLedger(BOOKS);

    const id = sale(5000);
    const posted = findTransaction(stored(id).reference);

    throws(() => saveTransaction({ ...posted, memo: "renamed" }));
    throws(() => discardTransaction(id));
    throws(() => postTransaction(id));

    equal(stored(id).memo, "Sale");
    equal(exists(id), true);
  });

  test("3: a reversal posts the same entries with each debit and credit swapped, once", () => {
    openLedger(BOOKS);

    const id = sale(5000);
    const reversalId = reverse(id);

    equal(stored(reversalId).status, TransactionStatus.Posted);
    equal(stored(reversalId).postedOn, "2026-12-02");
    equal(ledgerBalance("1010", "2026-12-31"), 0);
    equal(ledgerBalance("4000", "2026-12-31"), 0);

    // Reversing again writes nothing and returns the first reversal.
    equal(reverse(id), reversalId);
    equal(ledgerBalance("1010", "2026-12-31"), 0);

    // A reversal is not reversed, and neither is a draft.
    throws(() => reverse(reversalId));
    throws(() => reverse(rawDraft("2026-12-02", [])));

    const original = findTransaction(stored(id).reference);

    equal(original.reversedBy, stored(reversalId).reference);
    equal(findTransaction(stored(reversalId).reference).reverses, original.reference);
  });

  test("3: the database refuses a reversal that does not mirror the transaction it names", () => {
    openLedger(BOOKS);

    const id = sale(5000);

    const wrong = db.query<{ id: string }>`
      insert into accountingLedger.transactions (
        postedOn,
        memo,
        status,
        reversesId
      ) values (
        '2026-12-03',
        'wrong amounts',
        'draft',
        ${id}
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
        (${wrong}, ${idOf("1010")}, 0, 4000),
        (${wrong}, ${idOf("4000")}, 4000, 0)
    `;

    refusedWith("does not reverse every entry", () => rawPost(wrong));

    // Naming another transaction afterwards is refused too.
    refusedWith("never change", () => db.query`
      update accountingLedger.transactions
      set reversesId = null
      where id = ${wrong}
    `);
  });

  test("3: a transaction reverses only a posted transaction that is not a reversal, and only one does", () => {
    openLedger(BOOKS);

    const id = sale(5000);
    const reversalId = reverse(id);
    const draft = rawDraft("2026-12-02", []);

    const reversing = (target: string) => () => db.query`
      insert into accountingLedger.transactions (
        memo,
        status,
        reversesId
      ) values (
        'by hand',
        'draft',
        ${target}
      )
    `;

    refusedWith("reverses a posted transaction", reversing(draft));
    refusedWith("reverses a posted transaction", reversing(reversalId));
    refusedWith("transactions_reverses_id", reversing(id));
  });

  test("3: reversing and re-entering leaves a draft with the same lines to correct", () => {
    openLedger(BOOKS);

    const id = sale(5000);
    const draft = findTransaction(reenterTransaction(id));

    equal(draft.status, TransactionStatus.Draft);
    equal(draft.postedOn, "2026-12-02");
    equal(stored(draft.id).debits, 5000);
    equal(ledgerBalance("4000", "2026-12-31"), 0);

    postTransaction(draft.id);

    equal(ledgerBalance("4000", "2026-12-31"), 5000);
  });

  test("4: an account with entries cannot be deleted", () => {
    openLedger(BOOKS);
    sale(5000);

    throws(() => db.query`
      delete from accountingLedger.accounts
      where code = '4000'
    `);

    // An entry of a draft holds its account too.
    rawDraft("2026-12-02", [["6000", 100, 0]]);

    throws(() => db.query`
      delete from accountingLedger.accounts
      where code = '6000'
    `);
  });

  test("4: an account with entries keeps its kind and its place in the statements", () => {
    openLedger(BOOKS);
    sale(5000);

    refusedWith("has entries", () => db.query`
      update accountingLedger.accounts
      set kind = 'liability'
      where code = '1010'
    `);

    // 1010 is cash. A code of 1100 or more would make it something else.
    refusedWith("has entries", () => db.query`
      update accountingLedger.accounts
      set code = '1150'
      where code = '1010'
    `);

    refusedWith("has entries", () => db.query`
      update accountingLedger.accounts
      set code = '1600'
      where code = '1010'
    `);

    throws(() => saveAccount({ id: idOf("4000"), code: "4000", name: "Sales", kind: AccountKind.Expense }));
    throws(() => addAccounts([{ code: "4000", name: "Sales", kind: AccountKind.Liability }]));

    // Its name, and a code that keeps its place, can change.
    equal(saveAccount({ id: idOf("1010"), code: "1015", name: "Main Checking", kind: AccountKind.Asset }).code, "1015");
    equal(ledgerBalance("1015", "2026-12-31"), 5000);
  });

  test("4: an account with no entries can change its kind", () => {
    openLedger(BOOKS);

    addAccounts([{ code: "2000", name: "Payables", kind: AccountKind.Equity }]);

    equal(db.query<{ kind: string }>`
      select kind
      from accountingLedger.accounts
      where code = '2000'
    `.firstOrThrow().kind, AccountKind.Equity);
  });

  test("5: a source and sourceId are stored once", () => {
    openLedger(BOOKS);

    const first = post({
      postedOn: "2026-12-02",
      memo: "Charge",
      source: "stripe",
      sourceId: "ch_1",
      lines: [
        { code: "1010", debitCents: 5000, creditCents: 0 },
        { code: "4000", debitCents: 0, creditCents: 5000 },
      ],
    });

    // Posting it again, even with other amounts, returns the first and writes nothing.
    const again = post({
      postedOn: "2026-12-09",
      memo: "Charge again",
      source: "stripe",
      sourceId: "ch_1",
      lines: [
        { code: "1010", debitCents: 9999, creditCents: 0 },
        { code: "4000", debitCents: 0, creditCents: 9999 },
      ],
    });

    equal(again, first);
    equal(ledgerBalance("4000", "2026-12-31"), 5000);

    refusedWith("transactions_source", () => db.query`
      insert into accountingLedger.transactions (
        memo,
        status,
        source,
        sourceId
      ) values (
        'by hand',
        'draft',
        'stripe',
        'ch_1'
      )
    `);

    refusedWith("transactions_source_pair", () => db.query`
      insert into accountingLedger.transactions (
        memo,
        status,
        source
      ) values (
        'by hand',
        'draft',
        'stripe'
      )
    `);
  });

  test("6: an import is posted only with the posted transaction of its source and amount", () => {
    openLedger(BOOKS);

    const waiting = importTransaction({
      source: "bank",
      sourceId: "b1",
      postedOn: "2026-12-14",
      description: "Rent December",
      amountCents: -120000,
      cashAccountCode: "1010",
    });

    const importId = waiting.importId ?? "";
    const unrelated = sale(5000);

    throws(() => db.query`
      update accountingLedger.imports
      set status = 'posted'
      where id = ${importId}
    `);

    refusedWith("imports_posted", () => db.query`
      update accountingLedger.imports
      set transactionId = ${unrelated}
      where id = ${importId}
    `);

    // A posted transaction that is not the import's own is refused.
    refusedWith("posted only with the posted transaction of its source", () => db.query`
      update accountingLedger.imports
      set
        status = 'posted',
        accountId = ${idOf("6000")},
        transactionId = ${unrelated}
      where id = ${importId}
    `);

    // So is the right source with another amount on the cash account.
    const wrongAmount = post({
      postedOn: "2026-12-14",
      memo: "Rent December",
      source: "bank",
      sourceId: "b1",
      lines: [
        { code: "6000", debitCents: 100, creditCents: 0 },
        { code: "1010", debitCents: 0, creditCents: 100 },
      ],
    });

    refusedWith("posted only with the posted transaction of its source", () => db.query`
      update accountingLedger.imports
      set
        status = 'posted',
        accountId = ${idOf("6000")},
        transactionId = ${wrongAmount}
      where id = ${importId}
    `);
  });

  test("6: the source and cash account of an import never change, and a posted import changes only after a reversal", () => {
    openLedger(BOOKS);

    const waiting = importTransaction({
      source: "bank",
      sourceId: "b2",
      postedOn: "2026-12-14",
      description: "Rent December",
      amountCents: -120000,
      cashAccountCode: "1010",
    });

    const importId = waiting.importId ?? "";

    refusedWith("never change", () => db.query`
      update accountingLedger.imports
      set source = 'other'
      where id = ${importId}
    `);

    refusedWith("never change", () => db.query`
      update accountingLedger.imports
      set cashAccountId = ${idOf("1020")}
      where id = ${importId}
    `);

    refusedWith("never change", () => db.query`
      update accountingLedger.imports
      set sourceId = 'b3'
      where id = ${importId}
    `);

    const approved = approveImport(importId, { accountId: idOf("6000"), pattern: "" });

    equal(ledgerBalance("6000", "2026-12-31"), 120000);

    refusedWith("is posted and cannot be changed", () => db.query`
      update accountingLedger.imports
      set
        status = 'review',
        transactionId = null
      where id = ${importId}
    `);

    refusedWith("is posted and cannot be changed", () => db.query`
      delete from accountingLedger.imports
      where id = ${importId}
    `);

    // Approving it again posts nothing and returns the same transaction.
    equal(approveImport(importId, { accountId: idOf("5000"), pattern: "" }).transactionId, approved.transactionId);
    equal(ledgerBalance("6000", "2026-12-31"), 120000);
    equal(ledgerBalance("5000", "2026-12-31"), 0);
  });

  test("6: a source is imported once", () => {
    openLedger(BOOKS);
    saveRule({ pattern: "Rent", accountId: idOf("6000") });

    const row = {
      source: "bank",
      sourceId: "b4",
      postedOn: "2026-12-14",
      description: "Rent December",
      amountCents: -120000,
      cashAccountCode: "1010",
    };

    const results = importTransactions([row, row, { ...row, amountCents: -1 }]);

    equal(results.map((each) => each.status), [ImportOutcome.Posted, ImportOutcome.Duplicate, ImportOutcome.Duplicate]);
    equal(importTransaction(row).status, ImportOutcome.Duplicate);
    equal(ledgerBalance("6000", "2026-12-31"), 120000);
  });

  test("6: classifyPending leaves an import alone that was posted since it was listed", () => {
    openLedger(BOOKS);

    const [stored] = importTransactions([{
      source: "bank",
      sourceId: "b5",
      postedOn: "2026-12-14",
      description: "Rent December",
      amountCents: -120000,
      cashAccountCode: "1010",
    }], { classify: false });

    const importId = stored.importId ?? "";

    // A person approves it to cost of sales, and a rule for rent is saved after.
    approveImport(importId, { accountId: idOf("5000"), pattern: "" });
    saveRule({ pattern: "Rent", accountId: idOf("6000") });
    classifyPending();

    const row = db.query<{ status: ImportStatus; accountId: string }>`
      select
        status,
        accountId
      from accountingLedger.imports
      where id = ${importId}
    `.firstOrThrow();

    equal(row.status, ImportStatus.Posted);
    equal(row.accountId, idOf("5000"));
    equal(ledgerBalance("5000", "2026-12-31"), 120000);
    equal(ledgerBalance("6000", "2026-12-31"), 0);
  });

  test("6: approving a proposed account does not rename an account that took its code", () => {
    openLedger(BOOKS);

    configureProposal();

    const waiting = importTransaction({
      source: "bank",
      sourceId: "b6",
      postedOn: "2026-12-14",
      description: "Figma seats",
      amountCents: -4500,
      cashAccountCode: "1010",
    });

    // Someone adds an account with the proposed code before the approval.
    addAccounts([{ code: "6210", name: "Travel", kind: AccountKind.Expense }]);

    throws(() => approveImport(waiting.importId ?? "", { createNewAccount: true }));

    equal(db.query<{ name: string }>`
      select name
      from accountingLedger.accounts
      where code = '6210'
    `.firstOrThrow().name, "Travel");
  });

  test("8: a day is stored and read as the day given, in every time zone of the database session", () => {
    openLedger(BOOKS);

    const zones = ["UTC", "Pacific/Kiritimati", "Etc/GMT+12", "America/Los_Angeles", "Asia/Kolkata", "Pacific/Chatham"];
    const days = ["2026-12-31", "2027-01-01", "2028-02-29", "2026-03-08", "2026-11-01"];

    for (const zone of zones) {
      db.query`select set_config('TimeZone', ${zone}, true)`;

      for (const day of days) {
        const id = sale(100, day);

        equal(stored(id).postedOn, day);
        equal(journalEntries({ from: day, to: day }).filter((line) => line.transactionId === id).length, 2);
        equal(journalEntries({ from: day, to: day }).every((line) => line.postedOn === day), true);
      }
    }

    // A day that is not on the calendar is refused.
    throws(() => sale(100, "2026-02-30"));
    throws(() => sale(100, "2026-12-02T23:59:00-08:00"));
    throws(() => sale(100, "12/02/2026"));
  });

  test("8: a draft is dated the day its writer gives", () => {
    openLedger(BOOKS);

    db.query`select set_config('TimeZone', 'Pacific/Kiritimati', true)`;

    equal(findTransaction(createTransaction("2026-12-31")).postedOn, "2026-12-31");
  });

  test("9: a reference is unique, cannot change, and is not given again after a rollback or a deleted draft", () => {
    openLedger(BOOKS);

    const number = (reference: string) => Number(reference.slice(3));
    const first = findTransaction(createTransaction());

    // A draft that is rolled back used a number.
    throws(() => {
      createTransaction();

      throw new Error("rolled back");
    });

    const second = findTransaction(createTransaction());

    assert(number(second.reference) > number(first.reference) + 1, `${second.reference} follows ${first.reference}`);

    // A deleted draft's number is not given again.
    discardTransaction(second.id);

    const third = findTransaction(createTransaction());

    assert(number(third.reference) > number(second.reference), `${third.reference} reuses ${second.reference}`);

    refusedWith("never change", () => db.query`
      update accountingLedger.transactions
      set reference = 'TX-0000'
      where id = ${third.id}
    `);

    refusedWith("transactions_reference", () => db.query`
      insert into accountingLedger.transactions (
        memo,
        status,
        reference
      ) values (
        'by hand',
        'draft',
        ${third.reference}
      )
    `);
  });

  test("9: references stay distinct past ten thousand transactions", () => {
    const references = db.query<{ reference: string }>`
      select accountingLedger.referenceOf(number) as reference
      from unnest(array[7, 123, 9999, 10000, 10080, 10081, 10089, 100800, 1234567]::bigint[]) as number
    `.all().map((row) => row.reference);

    equal(references, ["TX-0007", "TX-0123", "TX-9999", "TX-10000", "TX-10080", "TX-10081", "TX-10089", "TX-100800", "TX-1234567"]);
  });

  test("12: nothing is posted on or before the day the books are closed through", () => {
    lockBooks();
    openLedger(BOOKS);

    const before = sale(5000, "2026-11-30");

    equal(closeBooks("2026-11-30"), "2026-11-30");

    // By the package's functions.
    throws(() => sale(100, "2026-11-30"));
    throws(() => sale(100, "2026-01-15"));

    // By hand.
    const draft = rawDraft("2026-11-30", [["1010", 100, 0], ["4000", 0, 100]]);

    refusedWith("books are closed through 2026-11-30", () => rawPost(draft));

    // The day after is open.
    sale(100, "2026-12-01");

    // The closed transaction cannot be changed or deleted, like every posted one.
    throws(() => db.query`
      delete from accountingLedger.transactions
      where id = ${before}
    `);

    equal(ledgerBalance("4000", "2026-11-30"), 5000);
    equal(ledgerBalance("4000", "2026-12-31"), 5100);
  });

  test("12: the closing day only moves back when the books are reopened", () => {
    lockBooks();
    openLedger(BOOKS);

    closeBooks("2026-11-30");

    // An earlier day does not reopen anything.
    equal(closeBooks("2026-10-31"), "2026-11-30");
    equal(closedThrough(), "2026-11-30");

    equal(reopenBooks("2026-10-31"), "2026-10-31");
    sale(100, "2026-11-15");

    equal(reopenBooks(), null);
    sale(100, "2026-01-15");
  });

  test("12: a correction of a closed transaction is dated the first open day", () => {
    lockBooks();
    openLedger(BOOKS);

    const id = sale(5000, "2026-11-10");

    closeBooks("2026-11-30");

    equal(openDay("2026-11-10"), "2026-12-01");
    equal(openDay("2026-12-05"), "2026-12-05");

    const reversalId = reverse(id);

    equal(stored(reversalId).postedOn, "2026-12-01");
    equal(ledgerBalance("4000", "2026-11-30"), 5000);
    equal(ledgerBalance("4000", "2026-12-31"), 0);

    // A reversal dated in the closed period by its caller is refused.
    const other = sale(700, "2026-12-03");

    throws(() => reverse(other, { postedOn: "2026-11-20" }));
  });

  test("12: an import dated in a closed period posts on the first open day", () => {
    lockBooks();
    openLedger(BOOKS);
    saveRule({ pattern: "Rent", accountId: idOf("6000") });
    closeBooks("2026-11-30");

    const result = importTransaction({
      source: "bank",
      sourceId: "late",
      postedOn: "2026-11-28",
      description: "Rent November",
      amountCents: -120000,
      cashAccountCode: "1010",
    });

    equal(result.status, ImportOutcome.Posted);
    equal(stored(result.transactionId ?? "").postedOn, "2026-12-01");
    equal(ledgerBalance("6000", "2026-11-30"), 0);
  });

  test("12: the books have one row, and it cannot be deleted", () => {
    lockBooks();

    refusedWith("cannot be deleted", () => db.query`delete from accountingLedger.books`);

    throws(() => db.query`
      insert into accountingLedger.books (
        id
      ) values (
        true
      )
    `);

    throws(() => db.query`
      insert into accountingLedger.books (
        id
      ) values (
        false
      )
    `);
  });
});
