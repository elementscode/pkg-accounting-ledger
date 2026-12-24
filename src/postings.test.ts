import { NotFoundError, ValidationError, test, assert, equal, throws, db } from "@elements/app";
import { AccountKind, NewAccount, PaymentFor, PostingAccounts, TransactionStatus } from "./models";
import { postInvoice, postPayment, postPayout, postReceipt, postRefund } from "./postings";
import { closeBooks, ledgerBalance, reverse } from "./services";
import { atomic, commitChecks, idOf, lockBooks, openLedger, refusal } from "./test-books";
import { Random } from "./test-model";
import { verify } from "./verify";

/*
 * The journal entry of each money event: a payment, a refund, a payout, a
 * receipt and an invoice. The first tests state each entry line by line, as
 * the README's table does. The random test then posts sequences of them and
 * checks that every entry balances and that the processor's account holds
 * what the processor would.
 */

/* A chart with an account under each code of POSTING_ACCOUNTS, and four more. */
const CHART: NewAccount[] = [
  { code: "1010", name: "Checking", kind: AccountKind.Asset },
  { code: "1050", name: "Processor Balance", kind: AccountKind.Asset },
  { code: "1090", name: "Payouts in Transit", kind: AccountKind.Asset },
  { code: "1100", name: "Accounts Receivable", kind: AccountKind.Asset },
  { code: "2200", name: "Sales Tax Payable", kind: AccountKind.Liability },
  { code: "2300", name: "Deferred Revenue", kind: AccountKind.Liability },
  { code: "4000", name: "Sales", kind: AccountKind.Income },
  { code: "4100", name: "Shipping Income", kind: AccountKind.Income },
  { code: "4900", name: "Refunds and Returns", kind: AccountKind.Income },
  { code: "5100", name: "Payment Processing Fees", kind: AccountKind.Cogs },
  { code: "6800", name: "Bank Fees", kind: AccountKind.Expense },
];

const DAY = "2026-12-14";

/* Makes a sourceId no other call of this file has used. */
let made = 0;

function newId(): string {
  made += 1;

  return `posting-test-${made}`;
}

/* The entries of a transaction as "code debit credit", in the order of the
   codes, read with SQL of the test's own. */
function entriesOf(transactionId: string): string[] {
  const rows = db.query<{ code: string; debitCents: number; creditCents: number }>`
    select
      a.code,
      e.debitCents::float8 as debitCents,
      e.creditCents::float8 as creditCents
    from accountingLedger.entries e
    join accountingLedger.accounts a on a.id = e.accountId
    where e.transactionId = ${transactionId}
    order by
      a.code,
      e.debitCents,
      e.creditCents
  `.all();

  return rows.map((row) => `${row.code} ${row.debitCents} ${row.creditCents}`);
}

/* How many transactions a source has. */
function countOf(source: string): number {
  return db.query<{ count: number }>`
    select count(*)::int as count
    from accountingLedger.transactions
    where source = ${source}
  `.firstOrThrow().count;
}

test("postings", () => {
  test("a payment debits the processor's balance and the fee, and credits revenue, shipping and tax", () => {
    openLedger(CHART);

    const posted = postPayment({
      source: "test.payment",
      sourceId: newId(),
      postedOn: DAY,
      memo: "Order 1",
      grossCents: 11800,
      feeCents: 372,
      taxCents: 800,
      shippingCents: 1000,
      accounts: { shipping: "4100" },
    });

    equal(entriesOf(posted.id), [
      "1050 11428 0",
      "2200 0 800",
      "4000 0 10000",
      "4100 0 1000",
      "5100 372 0",
    ]);

    equal(posted.status, TransactionStatus.Posted);
    equal(posted.postedOn, DAY);
    equal(posted.memo, "Order 1");
    assert(/^TX-\d+$/.test(posted.reference), `the reference is ${posted.reference}`);
  });

  test("a payment with only a gross amount is two lines", () => {
    openLedger(CHART);

    const posted = postPayment({ source: "test.payment", sourceId: newId(), postedOn: DAY, memo: "", grossCents: 5000 });

    equal(entriesOf(posted.id), ["1050 5000 0", "4000 0 5000"]);
  });

  test("a payment for something delivered later credits deferred revenue, and one for an invoice the receivable", () => {
    openLedger(CHART);

    const later = postPayment({
      source: "test.payment",
      sourceId: newId(),
      postedOn: DAY,
      memo: "A year paid ahead",
      grossCents: 120000,
      feeCents: 3510,
      for: PaymentFor.DeferredRevenue,
    });

    const invoice = postPayment({
      source: "test.payment",
      sourceId: newId(),
      postedOn: DAY,
      memo: "Invoice 12 paid by card",
      grossCents: 45000,
      feeCents: 1335,
      for: PaymentFor.Receivable,
    });

    equal(entriesOf(later.id), ["1050 116490 0", "2300 0 120000", "5100 3510 0"]);
    equal(entriesOf(invoice.id), ["1050 43665 0", "1100 0 45000", "5100 1335 0"]);
  });

  test("a refund is the payment's entry with the sides swapped, for the amounts handed back", () => {
    openLedger(CHART);

    const whole = postRefund({
      source: "test.refund",
      sourceId: newId(),
      postedOn: DAY,
      memo: "Refund, order 1",
      amountCents: 11800,
      feeRefundedCents: 372,
      taxCents: 800,
      shippingCents: 1000,
      accounts: { shipping: "4100" },
    });

    const part = postRefund({
      source: "test.refund",
      sourceId: newId(),
      postedOn: DAY,
      memo: "Refund of one line, order 1",
      amountCents: 2700,
      taxCents: 200,
    });

    equal(entriesOf(whole.id), [
      "1050 0 11428",
      "2200 800 0",
      "4000 10000 0",
      "4100 1000 0",
      "5100 0 372",
    ]);

    equal(entriesOf(part.id), ["1050 0 2700", "2200 200 0", "4000 2500 0"]);
  });

  test("a refund debits accounts.refunds when the call names one, and what the payment was for when not", () => {
    openLedger(CHART);

    const apart = postRefund({
      source: "test.refund",
      sourceId: newId(),
      postedOn: DAY,
      memo: "Refund",
      amountCents: 3000,
      accounts: { refunds: "4900" },
    });

    const deferred = postRefund({
      source: "test.refund",
      sourceId: newId(),
      postedOn: DAY,
      memo: "Refund of a year paid ahead",
      amountCents: 3000,
      for: PaymentFor.DeferredRevenue,
    });

    equal(entriesOf(apart.id), ["1050 0 3000", "4900 3000 0"]);
    equal(entriesOf(deferred.id), ["1050 0 3000", "2300 3000 0"]);
  });

  test("a payout moves the processor's balance to the bank, and its fee is a cost", () => {
    openLedger(CHART);

    const plain = postPayout({ source: "test.payout", sourceId: newId(), postedOn: DAY, memo: "Payout", amountCents: 90000 });

    const charged = postPayout({
      source: "test.payout",
      sourceId: newId(),
      postedOn: DAY,
      memo: "Instant payout",
      amountCents: 90000,
      feeCents: 900,
      accounts: { bank: "1090", fees: "6800" },
    });

    equal(entriesOf(plain.id), ["1010 90000 0", "1050 0 90000"]);
    equal(entriesOf(charged.id), ["1050 0 90900", "1090 90000 0", "6800 900 0"]);
  });

  test("a receipt moves a receivable to the bank, and an invoice raises the receivable", () => {
    openLedger(CHART);

    const invoice = postInvoice({
      source: "test.invoice",
      sourceId: newId(),
      postedOn: DAY,
      memo: "INV-0001",
      amountCents: 54000,
      taxCents: 4000,
    });

    const receipt = postReceipt({
      source: "test.receipt",
      sourceId: newId(),
      postedOn: DAY,
      memo: "Payment on INV-0001",
      amountCents: 54000,
    });

    equal(entriesOf(invoice.id), ["1100 54000 0", "2200 0 4000", "4000 0 50000"]);
    equal(entriesOf(receipt.id), ["1010 54000 0", "1100 0 54000"]);
    equal(ledgerBalance("1100", DAY), 0);

    // A void is the ledger's reverse of the invoice's transaction.
    equal(entriesOf(reverse(invoice.id)), ["1100 0 54000", "2200 4000 0", "4000 50000 0"]);
  });

  test("an account is named by its code or by its id", () => {
    openLedger(CHART);

    const byId = postPayout({
      source: "test.payout",
      sourceId: newId(),
      postedOn: DAY,
      memo: "Payout",
      amountCents: 700,
      accounts: { bank: idOf("1090").toUpperCase(), processor: idOf("1050") },
    });

    equal(entriesOf(byId.id), ["1050 0 700", "1090 700 0"]);
  });

  test("the same source reported twice posts once and returns the first transaction", () => {
    openLedger(CHART);

    const sourceId = newId();
    const payment = { source: "test.twice", sourceId, postedOn: DAY, memo: "Order 2", grossCents: 5000, feeCents: 175 };
    const first = postPayment(payment);
    const second = postPayment(payment);
    const changed = postPayment({ ...payment, grossCents: 9000, postedOn: "2026-12-20" });

    equal(second.id, first.id);
    equal(second.reference, first.reference);
    equal(changed.id, first.id);
    equal(changed.postedOn, DAY);
    equal(countOf("test.twice"), 1);
    equal(entriesOf(first.id), ["1050 4825 0", "4000 0 5000", "5100 175 0"]);
    equal(ledgerBalance("1050", "2026-12-31"), 4825);

    // The key is the source and the sourceId together: the same id of
    // another source is another record.
    const refund = postRefund({ source: "test.twice.refund", sourceId, postedOn: DAY, memo: "Refund", amountCents: 5000 });

    assert(refund.id !== first.id, "a refund with the payment's sourceId returned the payment");
    equal(ledgerBalance("1050", "2026-12-31"), -175);
  });

  test("a posting with no source or no sourceId is refused", () => {
    openLedger(CHART);

    const event = { postedOn: DAY, memo: "No key", amountCents: 100 };

    assert(throws(() => postReceipt({ ...event, source: "", sourceId: "r1" })) instanceof ValidationError);
    assert(throws(() => postReceipt({ ...event, source: "test.nokey", sourceId: "" })) instanceof ValidationError);
    equal(countOf("test.nokey"), 0);
  });

  test("a posting whose account is not in the chart is refused with the role, and adds no account", () => {
    openLedger(CHART.filter((account) => account.code !== "5100" && account.code !== "2200"));

    const before = db.query`select id from accountingLedger.accounts`.all().length;
    const event = { source: "test.missing", sourceId: newId(), postedOn: DAY, memo: "Order 3", grossCents: 5000 };
    const noFees = throws(() => postPayment({ ...event, feeCents: 175 }));
    const noTax = throws(() => postPayment({ ...event, taxCents: 400 }));
    const noSuch = throws(() => postPayment({ ...event, accounts: { processor: "1077" } }));
    const noId = throws(() => postPayment({ ...event, accounts: { processor: "00000000-0000-4000-8000-000000000000" } }));

    assert(noFees instanceof NotFoundError, String(noFees));
    assert(noFees.message.includes("5100") && noFees.message.includes("accounts.fees"), noFees.message);
    assert(noTax instanceof NotFoundError && noTax.message.includes("accounts.salesTax"), noTax.message);
    assert(noSuch instanceof NotFoundError && noSuch.message.includes("accounts.processor"), noSuch.message);
    assert(noId instanceof NotFoundError && noId.message.includes("the id"), noId.message);
    equal(countOf("test.missing"), 0);
    equal(db.query`select id from accountingLedger.accounts`.all().length, before);

    // A line with no amount needs no account: the same payment with no fee
    // and no tax posts on a chart that has neither account.
    equal(entriesOf(postPayment(event).id), ["1050 5000 0", "4000 0 5000"]);
  });

  test("shipping has no account unless the call names one", () => {
    openLedger(CHART);

    const event = { source: "test.shipping", sourceId: newId(), postedOn: DAY, memo: "Order 4", grossCents: 5000 };
    const refused = throws(() => postPayment({ ...event, shippingCents: 500 }));

    assert(refused instanceof ValidationError && refused.message.includes("accounts.shipping"), String(refused));
    equal(countOf("test.shipping"), 0);
  });

  test("an account of the wrong kind for its role is refused", () => {
    openLedger(CHART);

    const event = { source: "test.kind", sourceId: newId(), postedOn: DAY, memo: "Order 5", grossCents: 5000, feeCents: 100 };

    const wrong: PostingAccounts[] = [
      { processor: "4000" },
      { fees: "4000" },
      { revenue: "2300" },
      { fees: "1010" },
    ];

    for (const accounts of wrong) {
      const refused = throws(() => postPayment({ ...event, accounts }));

      assert(refused instanceof ValidationError && refused.message.includes("of the kind"), String(refused));
    }

    assert(throws(() => postPayout({ ...event, amountCents: 100, accounts: { bank: "2300" } })) instanceof ValidationError);
    assert(throws(() => postRefund({ ...event, amountCents: 100, accounts: { refunds: "5100" } })) instanceof ValidationError);
    equal(countOf("test.kind"), 0);
  });

  test("amounts that make a negative, a fraction or an empty entry are refused, and nothing is written", () => {
    openLedger(CHART);

    const event = { source: "test.amounts", sourceId: newId(), postedOn: DAY, memo: "Order 6" };

    throws(() => postPayment({ ...event, grossCents: 100, feeCents: 101 }));
    throws(() => postPayment({ ...event, grossCents: 100, taxCents: 101 }));
    throws(() => postPayment({ ...event, grossCents: -100 }));
    throws(() => postPayment({ ...event, grossCents: 100.5 }));
    throws(() => postPayment({ ...event, grossCents: Number.NaN }));
    throws(() => postPayment({ ...event, grossCents: 0 }));
    throws(() => postRefund({ ...event, amountCents: 100, feeRefundedCents: 101 }));
    throws(() => postRefund({ ...event, amountCents: 100, taxCents: 60, shippingCents: 60, accounts: { shipping: "4100" } }));
    throws(() => postPayout({ ...event, amountCents: -1 }));
    throws(() => postPayout({ ...event, amountCents: 100, feeCents: -1 }));
    throws(() => postReceipt({ ...event, amountCents: 0 }));
    throws(() => postInvoice({ ...event, amountCents: 100, taxCents: 101 }));
    throws(() => postPayment({ ...event, grossCents: 100, postedOn: "14 December" }));

    equal(countOf("test.amounts"), 0);
  });

  test("12: a payment dated in a closed period is refused, and one reported before the close still returns its transaction", async () => {
    lockBooks();
    openLedger(CHART);

    const early = { source: "test.closed", sourceId: newId(), postedOn: "2026-11-20", memo: "Order 7", grossCents: 100 };
    const first = postPayment(early);

    closeBooks("2026-11-30");

    const refused = await refusal(() => postPayment({ ...early, sourceId: newId() }));

    assert(refused !== null, "a payment in a closed period was posted");
    equal(postPayment(early).id, first.id);
    equal(countOf("test.closed"), 1);
  });

  test("10: a throw in the hook after a posting removes the posting", async () => {
    openLedger(CHART);

    const thrown = await refusal(() => db.tx(() => {
      postPayment({ source: "test.undone", sourceId: newId(), postedOn: DAY, memo: "Order 8", grossCents: 100 });

      throw new Error("the app's hook threw");
    }));

    equal(thrown?.message, "the app's hook threw");
    equal(countOf("test.undone"), 0);
  });

  test("random payments, refunds and payouts balance, and the processor's account holds what the processor holds", async () => {
    openLedger(CHART);

    const random = new Random(20261224);
    const accounts: PostingAccounts = { shipping: "4100" };

    // What each account should hold, counted here with plain additions.
    const want = { processor: 0, bank: 0, fees: 0, tax: 0, shipping: 0, paidFor: 0, refunds: 0 };
    let posted = 0;

    /* Checks one transaction: its debits equal its credits, by SQL of the test's own. */
    const balanced = (id: string): void => {
      const sums = db.query<{ debits: number; credits: number; lines: number }>`
        select
          coalesce(sum(debitCents), 0)::float8 as debits,
          coalesce(sum(creditCents), 0)::float8 as credits,
          count(*)::int as lines
        from accountingLedger.entries
        where transactionId = ${id}
      `.firstOrThrow();

      assert(sums.lines >= 2 && sums.debits === sums.credits && sums.debits > 0, `${id} has ${sums.debits} and ${sums.credits}`);
      posted += 1;
    };

    const compare = (): void => {
      const paidFor = ledgerBalance("4000", DAY) + ledgerBalance("2300", DAY) - ledgerBalance("1100", DAY);

      equal(ledgerBalance("1050", DAY), want.processor);
      equal(ledgerBalance("1010", DAY), want.bank);
      equal(ledgerBalance("5100", DAY), want.fees);
      equal(ledgerBalance("2200", DAY), want.tax);
      equal(ledgerBalance("4100", DAY), want.shipping);
      equal(ledgerBalance("4900", DAY), -want.refunds);
      equal(paidFor, want.paidFor);
    };

    for (let round = 1; round <= 300; round++) {
      const grossCents = random.between(1, 5000000);
      const feeCents = random.chance(0.8) ? random.between(0, Math.min(grossCents, Math.round(grossCents * 0.029) + 30)) : 0;
      const taxCents = random.chance(0.5) ? random.between(0, Math.floor(grossCents / 10)) : 0;
      const shippingCents = random.chance(0.4) ? random.between(0, Math.floor(grossCents / 5)) : 0;
      const paidFor = random.pick([PaymentFor.Revenue, PaymentFor.Revenue, PaymentFor.DeferredRevenue, PaymentFor.Receivable]);

      await atomic(() => {
        balanced(postPayment({
          source: "test.random.payment",
          sourceId: `${round}`,
          postedOn: DAY,
          memo: `Payment ${round}`,
          grossCents,
          feeCents,
          taxCents,
          shippingCents,
          for: paidFor,
          accounts,
        }).id);
      });

      want.processor += grossCents - feeCents;
      want.fees += feeCents;
      want.tax += taxCents;
      want.shipping += shippingCents;
      want.paidFor += grossCents - taxCents - shippingCents;

      if (random.chance(0.5)) {
        // A whole refund hands back every part. A part refund hands back
        // some of the goods, with or without some of the tax.
        const whole = random.chance(0.4);
        const taxBack = whole ? taxCents : random.between(0, taxCents);
        const shippingBack = whole ? shippingCents : 0;
        const goodsBack = whole ? grossCents - taxCents - shippingCents : random.between(0, grossCents - taxCents - shippingCents);
        const amountCents = goodsBack + taxBack + shippingBack;
        const feeRefundedCents = random.chance(0.3) ? random.between(0, Math.min(feeCents, amountCents)) : 0;
        const apart = random.chance(0.3);

        if (amountCents > 0) {
          await atomic(() => {
            balanced(postRefund({
              source: "test.random.refund",
              sourceId: `${round}`,
              postedOn: DAY,
              memo: `Refund ${round}`,
              amountCents,
              feeRefundedCents,
              taxCents: taxBack,
              shippingCents: shippingBack,
              for: paidFor,
              accounts: apart ? { ...accounts, refunds: "4900" } : accounts,
            }).id);
          });

          want.processor -= amountCents - feeRefundedCents;
          want.fees -= feeRefundedCents;
          want.tax -= taxBack;
          want.shipping -= shippingBack;

          if (apart) {
            want.refunds += goodsBack;
          } else {
            want.paidFor -= goodsBack;
          }
        }
      }

      if (random.chance(0.4) && want.processor > 1) {
        // The processor pays out some of what it holds, and sometimes
        // charges for it.
        const leaving = random.between(1, want.processor);
        const payoutFee = random.chance(0.2) ? random.between(0, Math.min(leaving - 1, 500)) : 0;

        await atomic(() => {
          balanced(postPayout({
            source: "test.random.payout",
            sourceId: `${round}`,
            postedOn: DAY,
            memo: `Payout ${round}`,
            amountCents: leaving - payoutFee,
            feeCents: payoutFee,
          }).id);
        });

        want.processor -= leaving;
        want.bank += leaving - payoutFee;
        want.fees += payoutFee;
      }

      if (round % 25 === 0) {
        compare();
      }
    }

    compare();
    commitChecks();

    const report = verify();
    const broken = report.checks.filter((check) => !check.ok).map((check) => `${check.id}: ${check.ids.join(", ")}`);

    assert(report.ok, `verify() found broken rules: ${broken.join("; ")}`);
    assert(posted > 400, `only ${posted} postings ran`);
    console.log(`ledger postings: ${posted} random payments, refunds and payouts, seed 20261224`);
  });
});
