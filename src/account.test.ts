import { test, assert } from "@elements/app";
import { findAccount, journal, post } from "./services";
import { Account } from "./pages/account/template";
import { seedChart } from "./test-chart";

test("account", () => {
  test("the page names the account and lists its entries under a running balance", () => {
    seedChart();

    const page = new Account({
      data: { title: "Account", path: "/books", account: findAccount("1000"), journal: journal.view() },
    }).toHtml();

    assert(page.includes("<h1>Operating Bank</h1>"), "the page is headed by the account");
    assert(page.includes("Balance"), "the page has a balance column");
    assert(page.includes("href='/books/accounts'"), "the page links back to the chart of accounts");
  });

  test("an entry links to its transaction, which comes back to this account", () => {
    seedChart();

    post({
      postedOn: "2026-12-14",
      memo: "Owner investment",
      lines: [
        { code: "1000", debitCents: 1000000, creditCents: 0 },
        { code: "3000", debitCents: 0, creditCents: 1000000 },
      ],
    });

    const page = new Account({
      data: { title: "Account", path: "/books", account: findAccount("1000"), journal: journal.view() },
    }).toHtml();

    assert(page.includes("?back=%2Fbooks%2Faccounts%2F1000"), "a reference carries the way back");
  });

  test("a code that is no account is refused", () => {
    seedChart();

    let refused = false;

    try {
      findAccount("9999");
    } catch (err) {
      refused = true;
    }

    assert(refused, "an unknown code finds no account");
  });
});
