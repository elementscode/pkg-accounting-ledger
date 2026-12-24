import { test, assert, equal } from "@elements/app";
import { configure } from "./test-configure";
import { AccountKind, POSTING_ACCOUNTS, STANDARD_CHART } from "./models";
import { postInvoice, postPayment, postPayout, postReceipt, postRefund } from "./postings";
import { sample } from "./sample";
import { addAccounts, addStandardChart, ledgerBalance, listAccounts } from "./services";
import { verify } from "./verify";

const DAY = "2026-12-24";

/* The chart of accounts as "code name kind", in the order of the codes. */
function chart(): string[] {
  return listAccounts().map((account) => `${account.code} ${account.name} ${account.kind}`);
}

const STANDARD = STANDARD_CHART.map((account) => `${account.code} ${account.name} ${account.kind}`);

test("addStandardChart", () => {
  test("the standard chart has 29 accounts in the order of their codes, each code once", () => {
    const codes = STANDARD_CHART.map((account) => account.code);

    equal(codes.length, 29);
    equal([...new Set(codes)].sort(), codes);
  });

  test("the standard chart has the account of every code the posting functions use", () => {
    const codes = STANDARD_CHART.map((account) => account.code);

    for (const code of Object.values(POSTING_ACCOUNTS)) {
      assert(codes.includes(code), `the standard chart has no account ${code}`);
    }
  });

  test("it adds every account to books with none, and a second call adds nothing", () => {
    equal(listAccounts().length, 0);
    equal(addStandardChart(), 29);
    equal(chart(), STANDARD);

    const ids = listAccounts().map((account) => account.id);

    equal(addStandardChart(), 0);
    equal(chart(), STANDARD);
    equal(listAccounts().map((account) => account.id), ids);
  });

  test("it keeps the name and the kind of an account whose code exists", () => {
    addAccounts([
      { code: "1010", name: "First Harbor Checking 4418", kind: AccountKind.Asset },
      { code: "5100", name: "Card Fees", kind: AccountKind.Expense },
    ]);

    equal(addStandardChart(), 27);

    const accounts = listAccounts();
    const bank = accounts.find((account) => account.code === "1010");
    const fees = accounts.find((account) => account.code === "5100");

    equal(bank?.name, "First Harbor Checking 4418");
    equal(fees?.name, "Card Fees");
    equal(fees?.kind, AccountKind.Expense);
    equal(accounts.length, 29);
  });

  test("it adds only the missing accounts to a chart that has some, and leaves an account of the app", () => {
    addAccounts([
      ...STANDARD_CHART.slice(0, 20),
      { code: "7100", name: "Research", kind: AccountKind.Expense },
    ]);

    equal(addStandardChart(), 9);
    equal(chart(), [...STANDARD, "7100 Research expense"]);
    equal(addStandardChart(), 0);
  });

  test("the five posting functions post to the standard chart with no accounts named", () => {
    configure({}, { authorize: () => true });
    addStandardChart();

    const about = { postedOn: DAY, memo: "Standard chart" };

    postPayment({ ...about, source: "chart.payment", sourceId: "1", grossCents: 10800, feeCents: 343, taxCents: 800 });
    postRefund({ ...about, source: "chart.refund", sourceId: "1", amountCents: 2700, taxCents: 200 });
    postPayout({ ...about, source: "chart.payout", sourceId: "1", amountCents: 5000 });
    postInvoice({ ...about, source: "chart.invoice", sourceId: "1", amountCents: 21600, taxCents: 1600 });
    postReceipt({ ...about, source: "chart.receipt", sourceId: "1", amountCents: 21600 });

    equal(ledgerBalance(POSTING_ACCOUNTS.bank, DAY), 26600);
    equal(ledgerBalance(POSTING_ACCOUNTS.processor, DAY), 10800 - 343 - 2700 - 5000);
    equal(ledgerBalance(POSTING_ACCOUNTS.receivable, DAY), 0);
    equal(ledgerBalance(POSTING_ACCOUNTS.salesTax, DAY), 800 - 200 + 1600);
    equal(ledgerBalance(POSTING_ACCOUNTS.revenue, DAY), 10000 - 2500 + 20000);
    equal(ledgerBalance(POSTING_ACCOUNTS.fees, DAY), 343);
    assert(verify().ok, "the books do not pass their check");
  });

  test("sample adds the same chart to books with none, and adds nothing to books that have it", () => {
    const counts = sample({ months: 2, today: DAY });

    equal(counts.accounts, 29);
    equal(chart(), STANDARD);
  });

  test("sample on books that have the standard chart counts no account", () => {
    addStandardChart();

    equal(sample({ months: 2, today: DAY }).accounts, 0);
    equal(chart(), STANDARD);
  });
});
