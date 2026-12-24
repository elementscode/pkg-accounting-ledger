import { assert, equal, test } from "@elements/app";
import * as ledger from "./index";
import journalLoad from "./pages/journal";
import statementsLoad from "./pages/statements";
import transactionLoad from "./pages/transaction";
import { RESPONSE, request, seedChart } from "./test-chart";
import { hrefsOf } from "./test-links";
import { ReadmeJournal, ReadmeStatements, ReadmeTransaction } from "./test-wrapper";

/*
 * The README's example of a posting another package's hook makes, as the
 * README prints it, so the build type checks it and the test runs it.
 */

/** @server */
export function postSale(saleId: string, day: string, memo: string, cents: number): string {
  return ledger.post({
    postedOn: day,
    memo,
    source: "sale",
    sourceId: saleId,
    lines: [
      { code: "1100", debitCents: cents, creditCents: 0 },
      { code: "4000", debitCents: 0, creditCents: cents },
    ],
  });
}

test("the readme's posting writes one transaction, and a second post of the same record writes nothing", () => {
  seedChart();

  const first = postSale("readme-sale-1", "2026-12-14", "Sale to a client", 45000);
  const second = postSale("readme-sale-1", "2026-12-14", "Sale to a client", 45000);

  equal(second, first);
  equal(ledger.ledgerBalance("1100", "2026-12-14"), 45000);
});

/* A payment as a billing package reports one to its onPaid hook. */
interface PaidPayment {
  id: string;
  occurredAt: Date;
  description: string | null;
  grossCents: number;
  feeCents: number;
  taxCents: number;
}

/*
 * The README's example of a hook that posts a payment, as the README
 * prints it.
 */
const HOOKS = {
  onPaid: (payment: PaidPayment) => {
    ledger.postPayment({
      source: "billing.payment",
      sourceId: payment.id,
      postedOn: payment.occurredAt.toISOString().slice(0, 10),
      memo: payment.description ?? "Payment",
      grossCents: payment.grossCents,
      feeCents: payment.feeCents,
      taxCents: payment.taxCents,
    });
  },
};

test("the readme's payment hook posts the payment once", async () => {
  seedChart();
  ledger.addAccounts([{ code: "2200", name: "Sales Tax Payable", kind: ledger.AccountKind.Liability }]);

  const payment = {
    id: "readme-payment-1",
    occurredAt: new Date("2026-12-14T15:00:00Z"),
    description: null,
    grossCents: 10800,
    feeCents: 343,
    taxCents: 800,
  };

  await HOOKS.onPaid(payment);
  await HOOKS.onPaid(payment);

  equal(ledger.ledgerBalance("1050", "2026-12-14"), 10457);
  equal(ledger.ledgerBalance("5100", "2026-12-14"), 343);
  equal(ledger.ledgerBalance("4000", "2026-12-14"), 10000);
  equal(ledger.ledgerBalance("2200", "2026-12-14"), 800);
  equal(ledger.effectsOfSource("billing.payment", "readme-payment-1").length, 1);
});

/*
 * The README's three pages that work by themselves, written in
 * src/test-wrapper.ehtml as an app writes them, with null for each link to
 * a page outside the three.
 */
test("the readme's three pages link only to each other", () => {
  seedChart();

  const id = postSale("readme-sale-2", "2026-12-14", "Sale to a client", 45000);
  const reference = ledger.effectOfTransaction(id).reference;

  const pages = [
    new ReadmeJournal({ data: journalLoad(request({}), RESPONSE) }).toHtml(),
    new ReadmeTransaction({ data: transactionLoad(request({}, { reference }), RESPONSE) }).toHtml(),
    new ReadmeStatements({ data: statementsLoad(request({}), RESPONSE) }).toHtml(),
  ];

  for (const page of pages) {
    for (const href of hrefsOf(page)) {
      assert(
        href.startsWith("?") ||
          href.startsWith("#") ||
          href.startsWith("/books/journal") ||
          href.startsWith("/books/transactions/"),
        `${href} leads to a page outside the three`,
      );
    }
  }

  assert(pages[1].includes("What this transaction changed."), "the transaction's page has no Equation card");
  assert(!pages[1].includes("Open in the equation"), "the transaction's page links to the equation page");
  assert(!pages[2].includes("Open the equation"), "the statements page links to the equation page");
});
