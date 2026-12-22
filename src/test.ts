import { test, equal, throws } from "@elements/app";
import { accountBalances, addAccounts, post } from "./services";
import AccountsPage from "./pages/accounts/template";

const CHART = [
  { code: "1010", name: "Checking", kind: "asset" as const },
  { code: "4000", name: "Subscriptions", kind: "income" as const },
  { code: "6120", name: "Cloud Hosting", kind: "expense" as const },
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

  test("the accounts page lists each account with a link under the mount path", () => {
    addAccounts(CHART);

    const page = new AccountsPage({ balances: accountBalances(), path: "/books" }).toHtml();

    equal(page.includes("href='/books/accounts/1010'"), true);
    equal(page.includes("Cloud Hosting"), true);
  });
});
