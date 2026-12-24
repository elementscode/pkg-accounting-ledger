import { ForbiddenError, ValidationError, test, assert, equal, throws, db } from "@elements/app";
import { configure } from "./test-configure";
import { equationDifferenceCents, equationTotals } from "./equation";
import { countPendingImports, listPendingImports, listRules } from "./imports";
import { AccountKind, POSTING_ACCOUNTS, PaymentFor } from "./models";
import { postInvoice, postPayment, postPayout, postReceipt, postRefund } from "./postings";
import { balanceSheet, incomeStatement } from "./reports";
import { SAMPLE_SOURCE, sample } from "./sample";
import { addAccounts, journalEntries, ledgerBalance, listAccounts } from "./services";
import { commitChecks, storedSums } from "./test-books";
import { verify } from "./verify";

const TODAY = "2026-12-24";

/* The accounts another package's hook posts to through postPayment and the
   four functions beside it, other than the bank. The sample never posts to
   one. */
const OTHERS = Object.values(POSTING_ACCOUNTS).filter((code) => code !== POSTING_ACCOUNTS.bank);

function allow(): void {
  configure({}, { authorize: () => true });
}

/* Every row the sample decides, in an order of its own, with no id, no
   reference number and no time: what two runs must write alike. */
function rows(): string[] {
  const accounts = listAccounts();
  const codeOf = new Map(accounts.map((account) => [account.id, account.code]));

  const lines = db.query<{ line: string }>`
    select
      t.postedOn::text || ' ' || coalesce(t.sourceId, 'reversal') || ' ' || t.memo || ' ' ||
        a.code || ' ' || e.debitCents || ' ' || e.creditCents as line
    from accountingLedger.entries e
    join accountingLedger.transactions t on t.id = e.transactionId
    join accountingLedger.accounts a on a.id = e.accountId
    order by 1
  `.all().map((row) => row.line);

  const imports = db.query<{ line: string }>`
    select
      i.postedOn::text || ' ' || i.sourceId || ' ' || i.description || ' ' ||
        i.amountCents || ' ' || i.status as line
    from accountingLedger.imports i
    order by 1
  `.all().map((row) => row.line);

  const rules = listRules().map((rule) => `${rule.pattern} ${codeOf.get(rule.accountId)}`).sort();
  const chart = accounts.map((account) => `${account.code} ${account.name} ${account.kind}`);

  return [...chart, ...rules, ...lines, ...imports];
}

/* The balance of each of two accounts after each day that has an entry,
   worked out here from the journal's lines. */
function lowest(code: string, risesWithDebit: boolean): number {
  const id = listAccounts().find((account) => account.code === code)?.id;

  const days = new Map<string, number>();

  for (const line of journalEntries()) {
    if (line.accountId === id) {
      const day = String(line.postedOn).slice(0, 10);
      const change = line.debitCents - line.creditCents;

      days.set(day, (days.get(day) ?? 0) + (risesWithDebit ? change : -change));
    }
  }

  let balance = 0;
  let least = 0;

  for (const day of [...days.keys()].sort()) {
    balance += days.get(day) as number;
    least = Math.min(least, balance);
  }

  return least;
}

/* The books pass every check, the checks Postgres holds until the commit
   pass, and the two sides of the equation and of the trial balance agree. */
function booksHold(): void {
  commitChecks();

  const report = verify();
  const failed = report.checks.filter((check) => !check.ok).map((check) => check.id);

  equal(failed, []);
  equal(report.ok, true);
  equal(equationDifferenceCents(equationTotals()), 0);

  const sums = storedSums("");

  equal(
    sums.reduce((sum, each) => sum + each.debitCents, 0),
    sums.reduce((sum, each) => sum + each.creditCents, 0),
  );

  const sheet = balanceSheet("2199-12-31");

  equal(sheet.totalAssetsCents, sheet.totalLiabilitiesCents + sheet.totalEquityCents);
}

/* A month of what the hooks of a billing package and an invoicing package
   post: three card payments with a fee and tax, the payout of the month, a
   refund, and an invoice that is paid by transfer. Returns the revenue. */
function monthOfSales(month: string): number {
  let revenue = 0;

  const payments: [string, number][] = [["05", 10800], ["12", 21600], ["19", 5400]];

  for (const [day, grossCents] of payments) {
    const taxCents = Math.round(grossCents / 13.5);
    const feeCents = Math.round(grossCents * 0.029) + 30;

    postPayment({
      source: "billing.payment",
      sourceId: `pay-${month}-${day}`,
      postedOn: `${month}-${day}`,
      memo: "Subscription payment",
      grossCents,
      feeCents,
      taxCents,
    });

    revenue += grossCents - taxCents;
  }

  postRefund({
    source: "billing.refund",
    sourceId: `refund-${month}`,
    postedOn: `${month}-20`,
    memo: "Refund",
    amountCents: 5400,
    taxCents: 400,
    for: PaymentFor.Revenue,
  });

  postPayout({
    source: "billing.payout",
    sourceId: `payout-${month}`,
    postedOn: `${month}-22`,
    memo: "Payout",
    amountCents: 30000,
  });

  postInvoice({
    source: "invoices.invoice",
    sourceId: `invoice-${month}`,
    postedOn: `${month}-08`,
    memo: "Invoice",
    amountCents: 250000,
  });

  postReceipt({
    source: "invoices.payment",
    sourceId: `receipt-${month}`,
    postedOn: `${month}-18`,
    memo: "Invoice paid by transfer",
    amountCents: 250000,
  });

  return revenue - 5000 + 250000;
}

const SALES_MONTHS = ["2026-03", "2026-07", "2026-11", "2026-12"];

function sales(): number {
  return SALES_MONTHS.reduce((sum, month) => sum + monthOfSales(month), 0);
}

/* The tests are in one block so they run one after another: each writes
   the same rules and the same source records. */
test("sample", () => {
  test("the sample alone passes every check of the books", () => {
    allow();

    const counts = sample({ today: TODAY });

    equal(counts.accounts, 29);
    equal(counts.rules, 2);
    equal(counts.pendingImports, 5);
    assert(counts.transactions > 100, `${counts.transactions} transactions`);

    booksHold();

    const posted = db.query<{ count: number }>`
      select count(*)::int as count
      from accountingLedger.transactions
    `.firstOrThrow().count;

    equal(posted, counts.transactions);
    equal(countPendingImports(), 5);
    equal(listRules().length, 2);
  });

  test("the history starts with the capital twelve months back and ends today", () => {
    allow();
    sample({ today: TODAY });

    const lines = journalEntries();
    const days = lines.map((line) => String(line.postedOn).slice(0, 10)).sort();

    equal(days[0], "2026-01-01");
    assert(days[days.length - 1] <= TODAY, `an entry is dated ${days[days.length - 1]}`);
    assert(days[days.length - 1] >= "2026-12-21", "the last month has no entry");
    assert(ledgerBalance("3000", "2026-01-01") >= 5000000, "the capital is under $50,000");

    for (const waiting of listPendingImports()) {
      assert(waiting.postedOn <= TODAY && waiting.postedOn >= "2026-12-19", waiting.postedOn);
    }
  });

  test("the bank and the card never go below zero, and the card ends paid down", () => {
    allow();
    sample({ today: TODAY });

    equal(lowest("1010", true), 0);
    equal(lowest("1020", true), 0);
    equal(lowest("2010", false), 0);

    // What the card holds on the last day is at most two months of charges.
    assert(ledgerBalance("2010", TODAY) < 150000, `the card holds ${ledgerBalance("2010", TODAY)}`);
  });

  test("the sample shows a reversal, a rule's postings and costs that grow", () => {
    allow();
    sample({ today: TODAY });

    const reversals = db.query<{ count: number }>`
      select count(*)::int as count
      from accountingLedger.transactions
      where reversesId is not null
    `.firstOrThrow().count;

    const byRule = db.query<{ count: number }>`
      select count(*)::int as count
      from accountingLedger.imports
      where status = 'posted'
    `.firstOrThrow().count;

    equal(reversals, 1);
    equal(byRule, 23);

    const early = incomeStatement({ from: "2026-02-01", to: "2026-02-28" });
    const late = incomeStatement({ from: "2026-11-01", to: "2026-11-30" });

    assert(late.totalOperatingCents > early.totalOperatingCents, "costs did not grow");
    const year = incomeStatement({ from: "2026-01-01", to: TODAY });

    assert(year.operating.length >= 8, "few kinds of cost");
  });

  test("a second run writes nothing", () => {
    allow();
    sample({ today: TODAY });

    const before = rows();
    const counts = sample({ today: TODAY });

    equal(counts, { accounts: 0, rules: 0, transactions: 0, pendingImports: 0 });
    equal(rows(), before);
    booksHold();
  });

  test("the same options write the same rows", async () => {
    allow();

    await db.queryAsync`savepoint sampleRows`;
    sample({ today: TODAY, months: 6 });

    const first = rows();

    await db.queryAsync`rollback to savepoint sampleRows`;
    equal(listAccounts().length, 0);
    sample({ today: TODAY, months: 6 });

    equal(rows(), first);
    equal(first.filter((row) => row.includes(" capital ")).length, 2);
    assert(first.some((row) => row.startsWith("2026-07-01 capital ")), "six months start July 1");
  });

  test("on a deploy machine the sample refuses and writes nothing", () => {
    allow();

    const before = process.env.ELEMENTS_DEPLOY_MACHINE;

    process.env.ELEMENTS_DEPLOY_MACHINE = "1";

    try {
      const err = throws(() => {
        sample({ today: TODAY });
      });

      assert(err instanceof ForbiddenError, `sample threw ${err}`);
    } finally {
      if (before === undefined) {
        delete process.env.ELEMENTS_DEPLOY_MACHINE;
      } else {
        process.env.ELEMENTS_DEPLOY_MACHINE = before;
      }
    }

    equal(listAccounts().length, 0);
    equal(rows(), []);
  });

  test("the sample posts to no account a payment, refund, payout, receipt or invoice uses", () => {
    allow();
    sample({ today: TODAY });

    for (const code of OTHERS) {
      equal(storedSums(code).map((sums) => sums.entries), [0]);
    }

    equal(incomeStatement({ from: "2026-01-01", to: TODAY }).revenue.map((row) => row.label), [
      "Interest Income",
    ]);
  });

  test("with the postings of other packages after it, each sale is in the books once", () => {
    allow();
    sample({ today: TODAY });

    const bankAlone = ledgerBalance("1010", TODAY);
    const revenue = sales();

    equal(sample({ today: TODAY }), { accounts: 0, rules: 0, transactions: 0, pendingImports: 0 });
    booksHold();

    equal(ledgerBalance("4000", TODAY), revenue);
    equal(ledgerBalance("1100", TODAY), 0);
    equal(ledgerBalance("1010", TODAY), bankAlone + SALES_MONTHS.length * (30000 + 250000));
    equal(storedSums("4000")[0].entries, SALES_MONTHS.length * 5);
  });

  test("with the postings of other packages before it, the books are the same", async () => {
    allow();

    await db.queryAsync`savepoint sampleOrder`;
    sample({ today: TODAY });
    sales();

    const sampleFirst = storedSums("");

    await db.queryAsync`rollback to savepoint sampleOrder`;

    addAccounts([
      { code: "1010", name: "Checking", kind: AccountKind.Asset },
      { code: "1050", name: "Processor", kind: AccountKind.Asset },
      { code: "1100", name: "Receivables", kind: AccountKind.Asset },
      { code: "2200", name: "Sales Tax", kind: AccountKind.Liability },
      { code: "4000", name: "Subscriptions", kind: AccountKind.Income },
      { code: "5100", name: "Card Fees", kind: AccountKind.Cogs },
    ]);

    sales();

    const counts = sample({ today: TODAY });

    booksHold();

    // The app's six accounts keep their names, and the sample adds only
    // the accounts it posts to.
    equal(counts.accounts, 13);
    equal(listAccounts().find((account) => account.code === "4000")?.name, "Subscriptions");

    const salesFirst = storedSums("").filter((sums) => sums.entries > 0);

    equal(salesFirst, sampleFirst.filter((sums) => sums.entries > 0));
  });

  test("a call on a later day adds the days since, as the same company", () => {
    allow();
    sample({ today: "2026-11-10", months: 11 });

    const capital = ledgerBalance("3000", "2026-11-10");
    const later = sample({ today: TODAY, months: 3 });

    equal(later.accounts, 0);
    equal(later.rules, 0);
    equal(later.pendingImports, 0);
    assert(later.transactions > 10, `${later.transactions} transactions`);
    equal(ledgerBalance("3000", TODAY), capital);
    equal(lowest("2010", false), 0);
    booksHold();

    // Twelve months of rent, each one import and the two entries a rule posted.
    const rent = rows().filter((row) => row.includes(" rent-"));

    equal(rent.length, 36);
  });

  test("an account of the app with a code of the sample and another kind is refused", () => {
    allow();
    addAccounts([{ code: "6510", name: "Deposits Held", kind: AccountKind.Liability }]);

    const err = throws(() => {
      sample({ today: TODAY });
    });

    assert(err instanceof ValidationError, `sample threw ${err}`);
    equal(listAccounts().length, 1);
    equal(journalEntries().length, 0);
  });

  test("a day that is not a calendar day is refused", () => {
    allow();

    const err = throws(() => {
      sample({ today: "December 24" });
    });

    assert(err instanceof ValidationError, `sample threw ${err}`);
  });

  test("every row of the sample has the sample's source", () => {
    allow();
    sample({ today: TODAY });

    const others = db.query<{ count: number }>`
      select count(*)::int as count
      from accountingLedger.transactions
      where source is distinct from ${SAMPLE_SOURCE}
        and reversesId is null
    `.firstOrThrow().count;

    equal(others, 0);
  });
});
