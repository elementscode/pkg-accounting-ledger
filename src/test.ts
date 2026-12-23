import { test, equal, throws } from "@elements/app";
import { configure } from "./configure";
import { AccountKind } from "./models";
import { accountBalances, addAccounts, createTransaction, ledgerBalance, post } from "./services";
import { AccountList } from "./templates/account-list";

const CHART = [
  { code: "1010", name: "Checking", kind: AccountKind.Asset },
  { code: "4000", name: "Subscriptions", kind: AccountKind.Income },
  { code: "6120", name: "Cloud Hosting", kind: AccountKind.Expense },
];

function balanceOf(code: string): number {
  const balance = accountBalances().find((each) => each.account.code === code);

  return balance ? balance.cents : 0;
}

test("ledger", () => {
  test("post writes a balanced transaction to both accounts", () => {
    addAccounts(CHART);

    post({
      postedOn: "2026-12-01",
      memo: "AWS Monthly Bill",
      lines: [
        { code: "6120", debitCents: 89983, creditCents: 0 },
        { code: "1010", debitCents: 0, creditCents: 89983 },
      ],
    });

    equal(balanceOf("6120"), 89983);
    equal(balanceOf("1010"), -89983);
  });

  test("post refuses lines that do not balance", () => {
    addAccounts(CHART);

    throws(() => {
      post({
        postedOn: "2026-12-01",
        memo: "Unbalanced",
        lines: [
          { code: "6120", debitCents: 100, creditCents: 0 },
          { code: "1010", debitCents: 0, creditCents: 99 },
        ],
      });
    });

    equal(balanceOf("6120"), 0);
  });

  test("posting the same source and sourceId twice keeps one transaction", () => {
    addAccounts(CHART);

    const sale = {
      postedOn: "2026-12-02",
      memo: "Stripe charge",
      source: "stripe",
      sourceId: "ch_1",
      lines: [
        { code: "1010", debitCents: 5000, creditCents: 0 },
        { code: "4000", debitCents: 0, creditCents: 5000 },
      ],
    };

    equal(post(sale), post(sale));
    equal(balanceOf("4000"), 5000);
  });

  test("the account list has each account with a link under the mount path", () => {
    addAccounts(CHART);

    const page = new AccountList({ balances: accountBalances(), path: "/books" }).toHtml();

    equal(page.includes("href='/books/accounts/1010'"), true);
    equal(page.includes("Cloud Hosting"), true);
  });

  test("an rpc function refuses when the app passed no authorize hook", () => {
    configure();

    throws(() => {
      createTransaction();
    });
  });

  test("ledgerBalance is the balance of one account at the end of a day", () => {
    addAccounts(CHART);

    post({
      postedOn: "2026-12-01",
      memo: "Subscriptions",
      lines: [
        { code: "1010", debitCents: 50000, creditCents: 0 },
        { code: "4000", debitCents: 0, creditCents: 50000 },
      ],
    });

    post({
      postedOn: "2026-12-10",
      memo: "AWS Monthly Bill",
      lines: [
        { code: "6120", debitCents: 12000, creditCents: 0 },
        { code: "1010", debitCents: 0, creditCents: 12000 },
      ],
    });

    equal(ledgerBalance("1010", "2026-11-30"), 0);
    equal(ledgerBalance("1010", "2026-12-01"), 50000);
    equal(ledgerBalance("1010", "2026-12-09"), 50000);
    equal(ledgerBalance("1010", "2026-12-10"), 38000);
    equal(ledgerBalance("4000", "2026-12-31"), 50000);
    equal(ledgerBalance("6120", "2026-12-31"), 12000);
  });
});
