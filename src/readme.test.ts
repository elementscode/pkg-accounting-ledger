import { equal, test } from "@elements/app";
import * as ledger from "./index";
import { AccountKind } from "./models";
import type { Account, Classification, ImportedTransaction } from "./models";
import { ReadmeEffect, ReadmeJournal } from "./test-wrapper";

/*
 * The README's smallest example of the classify hook. The function and the
 * configure call below are the ones the README prints, with an authorize
 * hook that allows everything in place of the app's own, so the build type
 * checks them, and the test runs the function.
 */

/* Suggests the first expense account for money that left, and the first
   income account for money that arrived, with a low confidence. */
function classify(transaction: ImportedTransaction, accounts: Account[]): Classification {
  const kind = transaction.amountCents < 0 ? AccountKind.Expense : AccountKind.Income;
  const account = accounts.find((each) => each.kind === kind);

  if (!account) {
    throw new Error(`The chart of accounts has no ${kind} account.`);
  }

  return {
    accountId: account.id,
    confidence: 0.3,
    reason: `The first ${kind} account. Pick the right one.`,
  };
}

function configureAsTheReadmeDoes(): void {
  ledger.configure({}, {
    authorize: () => true,
    classify,
  });
}

test("the readme's classify hook suggests an expense account for money that left", () => {
  const accounts: Account[] = [
    { id: "a", code: "4000", name: "Fees", kind: AccountKind.Income },
    { id: "b", code: "6000", name: "Software", kind: AccountKind.Expense },
  ];

  const spent: ImportedTransaction = {
    source: "bank",
    sourceId: "readme-1",
    postedOn: "2026-12-14",
    description: "CLOUD HOSTING",
    amountCents: -4200,
    cashAccountCode: "1010",
  };

  configureAsTheReadmeDoes();
  ledger.configure();

  equal(classify(spent, accounts).accountId, "b");
  equal(classify({ ...spent, amountCents: 4200 }, accounts).accountId, "a");
});

/*
 * The README's two templates that pass `links`, written in
 * src/test-wrapper.ehtml as an app writes them, so the build type checks
 * the links of the examples.
 */
test("the readme's templates pass the links a page and a panel need", () => {
  const panel = new ReadmeEffect({ books: [], invoiceId: "42" }).toHtml();

  equal(panel.includes("Nothing has been posted for this record yet."), true);
  equal(typeof ReadmeJournal, "function");
});
