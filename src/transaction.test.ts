import { test, assert, equal } from "@elements/app";
import { Account, AccountKind, JournalLine } from "./models";
import {
  createTransaction,
  findTransaction,
  journal,
  listAccounts,
  saveTransaction,
} from "./services";
import { toDisplay } from "./models";
import { Transaction } from "./pages/transaction/template";
import { seedChart } from "./test-chart";
import { LINKS, strayLinks } from "./test-links";
import {
  defaultAccount,
  editedLine,
  lineEffectCents,
  sheetColumns,
  sheetRows,
  totalCents,
  unexplainedCents,
} from "./transaction-sheet";

const ACCOUNTS: Account[] = [
  { id: "stripe", code: "1050", name: "Stripe Balance", kind: AccountKind.Asset },
  { id: "bank", code: "1000", name: "Operating Bank", kind: AccountKind.Asset },
  { id: "tax", code: "2100", name: "Sales Tax Payable", kind: AccountKind.Liability },
  { id: "sales", code: "4000", name: "License Subscriptions", kind: AccountKind.Income },
  { id: "fees", code: "5100", name: "Payment Processing Fees", kind: AccountKind.Cogs },
];

function entry(accountId: string, debitCents: number, creditCents: number): JournalLine {
  return { id: accountId, accountId, debitCents, creditCents, createdAt: new Date() } as JournalLine;
}

function accountId(code: string): string {
  const account = listAccounts().find((each) => each.code === code);

  if (!account) {
    throw new Error(`no account ${code}`);
  }

  return account.id;
}

test("transaction", () => {
  test("a Stripe sale balances with the fee as a minus on the equity side", () => {
    seedChart();

    const lines = [
      entry("stripe", 10450, 0),
      entry("sales", 0, 10000),
      entry("tax", 0, 800),
      entry("fees", 350, 0),
    ];

    equal(totalCents(ACCOUNTS, lines, "assets"), 10450);
    equal(totalCents(ACCOUNTS, lines, "claims"), 10450);
    equal(lineEffectCents(ACCOUNTS, lines[3]), -350);
    equal(unexplainedCents(ACCOUNTS, lines), 0);
  });

  test("a sale with only its asset line leaves the whole amount unexplained", () => {
    seedChart();

    equal(unexplainedCents(ACCOUNTS, [entry("stripe", 10450, 0)]), 10450);
  });

  test("a payout is two asset lines that cancel", () => {
    seedChart();

    const lines = [entry("bank", 105000, 0), entry("stripe", 0, 105000)];

    equal(totalCents(ACCOUNTS, lines, "assets"), 0);
    equal(unexplainedCents(ACCOUNTS, lines), 0);
  });

  test("the first line starts on an asset and a later line on income", () => {
    seedChart();

    equal(defaultAccount(ACCOUNTS, [])?.name, "Stripe Balance");
    equal(defaultAccount(ACCOUNTS, [entry("stripe", 10450, 0)])?.name, "License Subscriptions");
  });

  test("a line shows an amount in the column of its account and none in the others", () => {
    seedChart();

    const asset = toDisplay(ACCOUNTS, entry("stripe", 10450, 0));
    const fee = toDisplay(ACCOUNTS, entry("fees", 350, 0));
    const tax = toDisplay(ACCOUNTS, entry("tax", 0, 800));

    equal(asset.assets, 104.5);
    equal(asset.liabilities, null);
    equal(asset.equity, null);
    equal(fee.assets, null);
    equal(fee.equity, -3.5);
    equal(tax.liabilities, 8);
    equal(tax.equity, null);
  });

  test("a typed credit replaces the debit in the debits and credits view", () => {
    seedChart();

    const row = { ...toDisplay(ACCOUNTS, entry("stripe", 10000, 0)), credit: 40 };
    const change = { rowId: "stripe", row, column: "credit", key: "credit", value: 40, previous: 0 };
    const edited = editedLine(ACCOUNTS, change, "debitCredit");

    equal(edited.debitCents, 0);
    equal(edited.creditCents, 4000);
  });

  test("a typed minus is a credit in the plus and minus view", () => {
    seedChart();

    const row = toDisplay(ACCOUNTS, entry("sales", 0, 0));
    const change = { rowId: "sales", row, column: "net", key: "net", value: -100, previous: 0 };
    const edited = editedLine(ACCOUNTS, change, "signed");

    equal(edited.creditCents, 10000);
    equal(edited.debitCents, 0);
  });

  test("a typed cost in the equity column is a debit of whole cents", () => {
    seedChart();

    const row = toDisplay(ACCOUNTS, entry("fees", 0, 0));
    const change = { rowId: "fees", row, column: "equity", key: "equity", value: -3.43, previous: null };
    const edited = editedLine(ACCOUNTS, change, "equation");

    equal(edited.debitCents, 343);
    equal(edited.creditCents, 0);
  });

  test("the three views total the same entry three ways", () => {
    seedChart();

    const lines = [
      entry("stripe", 10457, 0),
      entry("fees", 343, 0),
      entry("sales", 0, 10000),
      entry("tax", 0, 800),
    ];

    const total = sheetRows(ACCOUNTS, lines, "debitCredit").at(-1)!;

    equal(total.debit, 108);
    equal(total.credit, 108);
    equal(total.net, 0);
    equal(total.assets, 104.57);
    equal(total.liabilities, 8);
    equal(total.equity, 96.57);
    equal(total.offByCents, 0);

    const headers = (mode: "equation" | "debitCredit" | "signed") => {
      return sheetColumns(ACCOUNTS, mode).map((column) => column.header).join(" ");
    };

    equal(headers("equation"), "Account Assets = Liabilities + Equity");
    equal(headers("debitCredit"), "Account Debit = Credit");
  });

  test("a new transaction is numbered and can be renamed and dated", () => {
    seedChart();

    const transaction = findTransaction(createTransaction());

    assert(transaction.reference.startsWith("TX-"), "no reference");

    saveTransaction({ ...transaction, memo: "Stripe sale", postedOn: "2026-12-21" });

    const saved = findTransaction(transaction.reference);

    equal(saved.memo, "Stripe sale");
    equal(saved.postedOn, "2026-12-21");
  });

  test("the page shows a transaction's lines and how far off it is", () => {
    seedChart();

    const transaction = findTransaction(createTransaction());

    journal.view({ transactionId: transaction.id }).insert({
      reference: transaction.reference,
      postedOn: transaction.postedOn,
      memo: "",
      accountId: accountId("1050"),
      debitCents: 10450,
      creditCents: 0,
      createdAt: new Date(),
    });

    const page = new Transaction({
      data: {
        title: "Transaction",
        transaction,
        accounts: listAccounts(),
        lines: journal.view({ transactionId: transaction.id }),
        canReverse: false,
        back: "",
        backText: "",
      },
      links: LINKS,
    }).toHtml();

    assert(page.includes(`href='${LINKS.journal}'`), "with no way back the page does not go back to the journal");
    equal(strayLinks(page), [], "every link of the page comes from its links");

    assert(page.includes("Off by $104.50"), "the totals row does not say how far off it is");
    assert(page.includes("Delete draft"), "a draft has no button that deletes it");
    assert(!page.includes("role='alertdialog'") && !page.includes('role="alertdialog"'), "the question that deletes a draft is open before it is asked");
    assert(!page.includes(">Reverse<"), "a draft has a button that reverses it");
    assert(!page.includes("Balanced"), "shown as balanced");
    assert(page.includes("Stripe Balance"), "the line is not in the grid");
  });

  test("a view of one transaction holds only its lines", () => {
    seedChart();

    const first = findTransaction(createTransaction());
    const second = findTransaction(createTransaction());

    journal.view({ transactionId: first.id }).insert({
      reference: first.reference,
      postedOn: first.postedOn,
      memo: "",
      accountId: accountId("1000"),
      debitCents: 500,
      creditCents: 0,
      createdAt: new Date(),
    });

    equal(journal.view({ transactionId: first.id }).length, 1);
    equal(journal.view({ transactionId: second.id }).length, 0);
  });
});
