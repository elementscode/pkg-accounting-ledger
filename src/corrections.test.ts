import { test, assert, equal, throws, db } from "@elements/app";
import {
  approveImport,
  correctImport,
  countPendingImports,
  findImport,
  importTransaction,
  listPendingImports,
  saveRule,
  unpostedImportCents,
  withdrawImport,
} from "./imports";
import { AccountKind, ImportOutcome, ImportStatus } from "./models";
import { balanceSheet, cashAccounts, cashByMonth, cashFlow, cashOn, firstEntryOn } from "./reports";
import { addAccounts, closeBooks, ledgerBalance, post } from "./services";
import { NET_INCOME_TO_DATE } from "./statements";
import { BOOKS, idOf, lockBooks, openLedger } from "./test-books";
import { verify } from "./verify";

/* A bank changes or takes back a transaction it reported, and the books
   follow by reversal, never by editing a posted row. Also here: the one
   definition of cash, and the first day of the books. */

/* Imports a bank row of rent and returns its import id. */
function rent(sourceId: string, amountCents: number = -120000, postedOn: string = "2026-12-14"): string {
  return importTransaction({
    source: "bank",
    sourceId,
    postedOn,
    description: "Rent December",
    amountCents,
    cashAccountCode: "1010",
  }).importId ?? "";
}

interface Posted {
  postedOn: string;
  memo: string;
  source: string | null;
  reverses: string | null;
}

function posted(transactionId: string): Posted {
  return db.query<Posted>`
    select
      t.postedOn::text as postedOn,
      t.memo,
      t.source,
      original.reference as reverses
    from accountingLedger.transactions t
    left join accountingLedger.transactions original on original.id = t.reversesId
    where t.id = ${transactionId}
  `.firstOrThrow();
}

test("corrections", () => {
  test("findImport returns an import by its source, and undefined for one never imported", () => {
    openLedger(BOOKS);

    const importId = rent("c1");
    const found = findImport("bank", "c1");

    equal(found?.id, importId);
    equal(found?.status, ImportStatus.Review);
    equal(found?.amountCents, -120000);
    equal(found?.transactionId, null);
    equal(findImport("bank", "never"), undefined);
  });

  test("an import that waits takes a corrected day, description and amount", () => {
    openLedger(BOOKS);
    rent("c2");

    const corrected = correctImport("bank", "c2", { amountCents: -125000, postedOn: "2026-12-15" });

    equal(corrected.status, ImportStatus.Review);
    equal(corrected.amountCents, -125000);
    equal(corrected.postedOn, "2026-12-15");
    equal(corrected.description, "Rent December");
    equal(findImport("bank", "c2")?.amountCents, -125000);

    // Approved afterwards, the corrected amount is what posts.
    approveImport(corrected.id, { accountId: idOf("6000"), pattern: "" });

    equal(ledgerBalance("6000", "2026-12-31"), 125000);
    equal(ledgerBalance("6000", "2026-12-14"), 0);
  });

  test("a posted import is corrected by a reversal and a second posting, and the first transaction stays", () => {
    openLedger(BOOKS);

    const importId = rent("c3");
    const first = approveImport(importId, { accountId: idOf("6000"), pattern: "" }).transactionId;
    const corrected = correctImport("bank", "c3", { amountCents: -130000 });

    assert(corrected.transactionId !== first, "the import still names its first transaction");
    equal(corrected.status, ImportStatus.Posted);
    equal(corrected.amountCents, -130000);
    equal(ledgerBalance("6000", "2026-12-31"), 130000);
    equal(ledgerBalance("1010", "2026-12-31"), -130000);

    // The first transaction is as it was, and a reversal names it.
    const reversal = db.query<{ id: string }>`
      select id
      from accountingLedger.transactions
      where reversesId = ${first}
    `.firstOrThrow().id;

    equal(posted(first).source, "bank");
    assert(posted(reversal).memo.includes("Rent December"), "the reversal does not say what it reverses");
    assert(posted(corrected.transactionId ?? "").memo.startsWith("Correction of TX-"), "the new posting does not name the first");
    equal(posted(corrected.transactionId ?? "").source, null);
    equal(verify().checks.filter((check) => !check.ok).map((check) => check.id), []);
  });

  test("the same correction arriving twice writes nothing the second time", () => {
    openLedger(BOOKS);

    approveImport(rent("c4"), { accountId: idOf("6000"), pattern: "" });

    const once = correctImport("bank", "c4", { amountCents: -130000 });
    const twice = correctImport("bank", "c4", { amountCents: -130000 });

    equal(twice.transactionId, once.transactionId);
    equal(ledgerBalance("6000", "2026-12-31"), 130000);

    // A correction that changes nothing, and one of the description alone, reverse nothing.
    equal(correctImport("bank", "c4", {}).transactionId, once.transactionId);
    equal(correctImport("bank", "c4", { description: "Rent" }).transactionId, once.transactionId);
    equal(ledgerBalance("6000", "2026-12-31"), 130000);
  });

  test("a correction of an import in a closed period is dated the first open day, and the closed period keeps its numbers", () => {
    lockBooks();
    openLedger(BOOKS);

    const first = approveImport(rent("c5", -120000, "2026-11-20"), { accountId: idOf("6000"), pattern: "" }).transactionId;

    closeBooks("2026-11-30");

    const corrected = correctImport("bank", "c5", { amountCents: -90000 });

    const reversal = db.query<{ id: string }>`
      select id
      from accountingLedger.transactions
      where reversesId = ${first}
    `.firstOrThrow().id;

    equal(posted(reversal).postedOn, "2026-12-01");
    equal(posted(corrected.transactionId ?? "").postedOn, "2026-12-01");
    equal(ledgerBalance("6000", "2026-11-30"), 120000);
    equal(ledgerBalance("6000", "2026-12-31"), 90000);
    equal(findImport("bank", "c5")?.postedOn, "2026-11-20");
  });

  test("a withdrawn import that waited is kept as withdrawn, and is in no list", () => {
    openLedger(BOOKS);

    const importId = rent("c6");
    const before = countPendingImports();
    const withdrawn = withdrawImport("bank", "c6");

    equal(withdrawn.status, ImportStatus.Withdrawn);
    equal(countPendingImports(), before - 1);
    equal(listPendingImports().some((each) => each.id === importId), false);
    equal(findImport("bank", "c6")?.status, ImportStatus.Withdrawn);

    // It is not imported again, approved or corrected, and a second withdrawal changes nothing.
    equal(importTransaction({
      source: "bank",
      sourceId: "c6",
      postedOn: "2026-12-14",
      description: "Rent December",
      amountCents: -120000,
      cashAccountCode: "1010",
    }).status, ImportOutcome.Duplicate);

    throws(() => approveImport(importId, { accountId: idOf("6000"), pattern: "" }));
    throws(() => correctImport("bank", "c6", { amountCents: -1 }));
    equal(withdrawImport("bank", "c6").status, ImportStatus.Withdrawn);
    equal(ledgerBalance("6000", "2026-12-31"), 0);
  });

  test("a withdrawn import that was posted has its transaction reversed", () => {
    openLedger(BOOKS);
    saveRule({ pattern: "Rent", accountId: idOf("6000") });

    rent("c7");

    equal(ledgerBalance("6000", "2026-12-31"), 120000);

    const withdrawn = withdrawImport("bank", "c7");

    equal(withdrawn.status, ImportStatus.Withdrawn);
    equal(withdrawn.transactionId, null);
    equal(ledgerBalance("6000", "2026-12-31"), 0);
    equal(ledgerBalance("1010", "2026-12-31"), 0);
    equal(withdrawImport("bank", "c7").status, ImportStatus.Withdrawn);
    equal(verify().checks.filter((check) => !check.ok).map((check) => check.id), []);
  });

  test("an import that was never made cannot be corrected or withdrawn", () => {
    openLedger(BOOKS);

    throws(() => correctImport("bank", "never", { amountCents: -1 }));
    throws(() => withdrawImport("bank", "never"));
  });

  test("6: the database lets a posted import change only after its transaction was reversed, and a withdrawn one never", () => {
    openLedger(BOOKS);

    const importId = rent("c8");
    const first = approveImport(importId, { accountId: idOf("6000"), pattern: "" }).transactionId;

    const other = post({
      postedOn: "2026-12-14",
      memo: "By hand",
      lines: [
        { code: "6000", debitCents: 130000, creditCents: 0 },
        { code: "1010", debitCents: 0, creditCents: 130000 },
      ],
    });

    // Not reversed yet: no new amount, no new transaction, no withdrawal.
    const byHand = () => db.query`
      update accountingLedger.imports
      set
        amountCents = -130000,
        transactionId = ${other}
      where id = ${importId}
    `;

    const err = throws(byHand);

    assert(err.message.includes("is posted and cannot be changed"), `got ${err}`);

    throws(() => db.query`
      update accountingLedger.imports
      set
        status = 'withdrawn',
        transactionId = null
      where id = ${importId}
    `);

    equal(findImport("bank", "c8")?.transactionId, first);

    withdrawImport("bank", "c8");

    throws(() => db.query`
      update accountingLedger.imports
      set status = 'review'
      where id = ${importId}
    `);

    throws(() => db.query`
      delete from accountingLedger.imports
      where id = ${importId}
    `);
  });

  test("firstEntryOn is the day of the first posted transaction", () => {
    openLedger(BOOKS);

    post({
      postedOn: "1999-03-04",
      memo: "Opening",
      lines: [
        { code: "1010", debitCents: 100, creditCents: 0 },
        { code: "3000", debitCents: 0, creditCents: 100 },
      ],
    });

    equal(firstEntryOn(), "1999-03-04");
  });

  test("cash is one number: cashOn, the cash flow statement and the cash accounts of the balance sheet agree", () => {
    openLedger(BOOKS);

    // A card is a liability. What it owes is not taken off cash.
    addAccounts([{ code: "2150", name: "Company Card", kind: AccountKind.Liability }]);

    const lines = (debit: string, credit: string, cents: number) => [
      { code: debit, debitCents: cents, creditCents: 0 },
      { code: credit, debitCents: 0, creditCents: cents },
    ];

    post({ postedOn: "2026-10-05", memo: "Sale", lines: lines("1010", "4000", 500000) });
    post({ postedOn: "2026-10-20", memo: "Rent", lines: lines("6000", "1010", 120000) });
    post({ postedOn: "2026-11-03", memo: "To savings", lines: lines("1020", "1010", 200000) });
    post({ postedOn: "2026-11-10", memo: "On the card", lines: lines("6000", "2150", 30000) });
    post({ postedOn: "2026-11-25", memo: "Invoice not paid", lines: lines("1200", "4000", 70000) });
    post({ postedOn: "2026-12-02", memo: "Sale", lines: lines("1020", "4000", 40000) });

    // An import that waits is not posted, so it is not cash of the ledger.
    rent("c9", -99000, "2026-12-03");

    equal(cashAccounts().map((account) => account.code), ["1010", "1020"]);
    equal(cashOn("2026-10-31"), 380000);
    equal(cashOn("2026-11-30"), 380000);
    equal(cashOn("2026-12-31"), 420000);
    equal(cashOn("2026-12-31"), cashFlow({ from: "2026-10-01", to: "2026-12-31" }).closingCashCents);

    const sheet = balanceSheet("2026-12-31");
    const onSheet = sheet.assets.filter((row) => row.code === "1010" || row.code === "1020");

    equal(onSheet.reduce((sum, row) => sum + row.cents, 0), 420000);
    equal(unpostedImportCents(), -99000);

    // By month: the transfer to savings is neither in nor out.
    equal(cashByMonth({ from: "2026-10-01", to: "2026-12-31" }), [
      { month: "2026-10", inCents: 500000, outCents: 120000, closingCents: 380000 },
      { month: "2026-11", inCents: 0, outCents: 0, closingCents: 380000 },
      { month: "2026-12", inCents: 40000, outCents: 0, closingCents: 420000 },
    ]);

    // A later start carries the cash held before it.
    equal(cashByMonth({ from: "2026-12-01", to: "2026-12-31" }), [
      { month: "2026-12", inCents: 40000, outCents: 0, closingCents: 420000 },
    ]);
  });

  test("the earnings line of a balance sheet has its own name beside an account named Retained Earnings", () => {
    openLedger(BOOKS);
    addAccounts([{ code: "3900", name: "Retained Earnings", kind: AccountKind.Equity }]);

    post({
      postedOn: "2026-01-01",
      memo: "Losses before the books began",
      lines: [
        { code: "3900", debitCents: 5000, creditCents: 0 },
        { code: "2000", debitCents: 0, creditCents: 5000 },
      ],
    });

    post({
      postedOn: "2026-12-02",
      memo: "Sale",
      lines: [
        { code: "1010", debitCents: 9000, creditCents: 0 },
        { code: "4000", debitCents: 0, creditCents: 9000 },
      ],
    });

    const labels = balanceSheet("2026-12-31").equity.map((row) => row.label);

    equal(labels, ["Retained Earnings", NET_INCOME_TO_DATE]);
    equal(NET_INCOME_TO_DATE, "Net income to date");
  });
});
