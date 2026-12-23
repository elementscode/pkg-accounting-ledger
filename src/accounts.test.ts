import { test, assert, equal } from "@elements/app";
import { chartFromBalances, placeAccount } from "./accounts";
import { Account, AccountKind, kindName } from "./models";
import load from "./pages/accounts";
import { Accounts } from "./pages/accounts/template";
import { post } from "./services";
import { RESPONSE, request, seedChart, writeDraft } from "./test-chart";
import { LINKS, hrefsOf, strayLinks } from "./test-links";

const BANK: Account = { id: "bank", code: "1000", name: "Operating Bank", kind: AccountKind.Asset };

const TAX: Account = { id: "tax", code: "2100", name: "Sales Tax Payable", kind: AccountKind.Liability };

const UNUSED: Account = { id: "ap", code: "2000", name: "Accounts Payable", kind: AccountKind.Liability };

test("accounts", () => {
  test("the chart groups every account by kind with its balance", () => {
    seedChart();

    const chart = chartFromBalances([
      { account: BANK, entries: 3, cents: 952000 },
      { account: UNUSED, entries: 0, cents: 0 },
      { account: TAX, entries: 2, cents: 8000 },
    ]);

    const assets = chart[0];
    const liabilities = chart[1];
    const labels = chart.map((group) => group.label).join(", ");

    equal(labels, "Assets, Liabilities, Equity, Revenue, Cost of sales, Operating costs");
    equal(assets.totalCents, 952000);
    equal(assets.accounts[0].entries, 3);
    equal(liabilities.accounts[0].account.name, "Accounts Payable");
    equal(liabilities.accounts[1].account.name, "Sales Tax Payable");
    equal(liabilities.accounts[0].cents, 0);
    equal(liabilities.totalCents, 8000);
  });

  test("a kind of account has one name", () => {
    seedChart();

    equal(kindName(AccountKind.Income), "Revenue");
    equal(kindName(AccountKind.Cogs), "Cost of sales");
    equal(kindName(AccountKind.Expense), "Operating cost");
  });

  test("the page lists each account with a link to its register", () => {
    seedChart();

    const page = new Accounts({ data: load(request(), RESPONSE), links: LINKS }).toHtml();

    assert(page.includes(">Accounts</h1>"), "the page has its heading");
    assert(page.includes(`href='${LINKS.account("1000")}'`), "the bank links to its register");
    equal(strayLinks(page), [], "every link of the page comes from its links");
    assert(page.includes("Operating costs"), "the groups are named");
  });

  test("with no account link the page writes each account's name as text", () => {
    seedChart();

    const page = new Accounts({ data: load(request(), RESPONSE), links: { account: null } }).toHtml();

    assert(
      /<span class='accounting-ledger-accounts-name'>(<!--.*?-->)?Operating Bank/.test(page),
      "the bank's name is not drawn as text",
    );
    assert(!page.includes("/app-routes/"), "a link to the page of one account is written");
    equal(hrefsOf(page), [], "the page links nowhere");
  });

  test("the page has the balance of each account from its posted entries, and no draft", () => {
    seedChart();

    post({
      postedOn: "2026-12-14",
      memo: "Insurance for the year",
      lines: [
        { code: "6600", debitCents: 123456, creditCents: 0 },
        { code: "2000", debitCents: 0, creditCents: 123456 },
      ],
    });

    writeDraft("2026-12-15", "Draft never counted", "6600", "2000", 99999900);

    const data = load(request(), RESPONSE);
    const costs = data.groups.find((group) => group.id === AccountKind.Expense);
    const insurance = costs?.accounts.find((balance) => balance.account.code === "6600");
    const page = new Accounts({ data, links: LINKS }).toHtml();

    equal(insurance?.cents, 123456);
    equal(insurance?.entries, 1);
    assert(page.includes("$1,234.56"), "the balance is not printed");
    assert(page.includes(`data-account-change='${insurance?.account.id}'`), "the Change button does not name its account");
    assert(page.includes("Add an account"), "the form that adds an account is not on the page");
    assert(!page.includes("Change an account"), "the dialog that changes an account is open before Change is pressed");
    assert(!page.includes("999,999"), "a draft is counted in a balance");
  });

  test("a saved account takes its place in the chart and keeps its balance", () => {
    seedChart();

    const chart = chartFromBalances([
      { account: BANK, entries: 3, cents: 952000 },
      { account: UNUSED, entries: 0, cents: 0 },
      { account: TAX, entries: 2, cents: 8000 },
    ]);

    const added = placeAccount(chart, { id: "new", code: "2050", name: "Credit Card", kind: AccountKind.Liability });

    equal(added[1].accounts.map((balance) => balance.account.code).join(", "), "2000, 2050, 2100");
    equal(added[1].accounts[1].entries, 0);
    equal(added[1].totalCents, 8000);

    const renamed = placeAccount(added, { ...BANK, name: "Checking" });

    equal(renamed[0].accounts[0].account.name, "Checking");
    equal(renamed[0].accounts[0].cents, 952000);
    equal(renamed[0].accounts[0].entries, 3);

    // The same entries on a kind that goes up with a debit read the other way.
    const moved = placeAccount(renamed, { ...TAX, kind: AccountKind.Asset });

    equal(moved[0].accounts.map((balance) => balance.account.code).join(", "), "1000, 2100");
    equal(moved[0].totalCents, 944000);
    equal(moved[1].accounts.map((balance) => balance.account.code).join(", "), "2000, 2050");
  });
});
