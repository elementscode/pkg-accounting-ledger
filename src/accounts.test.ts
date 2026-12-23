import { test, assert, equal } from "@elements/app";
import { balanceByDay, chartOfAccounts, register } from "./accounts";
import { Account, AccountKind, JournalLine } from "./models";
import { journal, listAccounts } from "./services";
import { Accounts } from "./pages/accounts/template";
import { seedChart } from "./test-chart";

const BANK: Account = { id: "bank", code: "1000", name: "Operating Bank", kind: AccountKind.Asset };

const TAX: Account = { id: "tax", code: "2100", name: "Sales Tax Payable", kind: AccountKind.Liability };

const UNUSED: Account = { id: "ap", code: "2000", name: "Accounts Payable", kind: AccountKind.Liability };

function entry(
  id: string,
  reference: string,
  day: string,
  accountId: string,
  debitCents: number,
  creditCents: number,
): JournalLine {
  return {
    id,
    reference,
    postedOn: day,
    accountId,
    debitCents,
    creditCents,
    createdAt: new Date(0),
  } as JournalLine;
}

/* The bank takes in $10,000, pays $400 and then $80 of sales tax that was
   collected the day before. The lines are out of date order on purpose. */
const LINES: JournalLine[] = [
  entry("3", "TX-0003", "2026-12-16", "bank", 0, 8000),
  entry("1", "TX-0001", "2026-12-14", "bank", 1000000, 0),
  entry("2", "TX-0002", "2026-12-15", "bank", 0, 40000),
  entry("4", "TX-0002", "2026-12-15", "tax", 0, 8000),
  entry("5", "TX-0003", "2026-12-16", "tax", 8000, 0),
];

test("accounts", () => {
  test("the chart groups every account by kind with its balance", () => {
    seedChart();

    const chart = chartOfAccounts([BANK, UNUSED, TAX], LINES);
    const assets = chart[0];
    const liabilities = chart[1];

    const labels = chart.map((group) => group.label).join(", ");

    equal(labels, "Assets, Liabilities, Equity, Revenue, Cost of sales, Operating costs");
    equal(assets.totalCents, 952000);
    equal(assets.accounts[0].entries, 3);
    equal(liabilities.accounts[0].account.name, "Accounts Payable");
    equal(liabilities.accounts[1].account.name, "Sales Tax Payable");
    equal(liabilities.accounts[0].cents, 0);
    equal(liabilities.totalCents, 0);
  });

  test("a register runs the balance of one account, oldest entry first", () => {
    seedChart();

    const rows = register(BANK, LINES);

    equal(rows.map((row) => row.line.reference).join(", "), "TX-0001, TX-0002, TX-0003");
    equal(rows.map((row) => row.changeCents).join(", "), "1000000, -40000, -8000");
    equal(rows.map((row) => row.balanceCents).join(", "), "1000000, 960000, 952000");
  });

  test("a liability goes up with a credit and back down with a debit", () => {
    seedChart();

    const rows = register(TAX, LINES);

    equal(rows.map((row) => row.changeCents).join(", "), "8000, -8000");
    equal(rows.at(-1)?.balanceCents, 0);
  });

  test("the balance of a day is the balance after its last entry", () => {
    seedChart();

    const sameDay = [
      entry("1", "TX-0001", "2026-12-14", "bank", 1000000, 0),
      entry("2", "TX-0002", "2026-12-14", "bank", 0, 40000),
    ];

    equal(balanceByDay(register(BANK, sameDay)), [{ day: "2026-12-14", cents: 960000 }]);
  });

  test("the page lists each account with a link to its register", () => {
    seedChart();

    const page = new Accounts({
      data: { title: "Accounts", path: "/books", accounts: listAccounts(), journal: journal.view() },
    }).toHtml();

    assert(page.includes("<h1>Accounts</h1>"), "the page has its heading");
    assert(page.includes("href='/books/accounts/1000'"), "the bank links to its register");
    assert(page.includes("Operating costs"), "the groups are named");
  });
});
