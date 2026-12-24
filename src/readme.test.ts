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
