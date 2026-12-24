import { test, assert, equal } from "@elements/app";
import {
  Comparison,
  balanceComparison,
  cashComparison,
  compareQuery,
  incomeComparison,
  parseCompareSpan,
} from "./comparison";
import { Account, AccountKind, JournalLine } from "./models";
import load from "./pages/compare";
import { Compare } from "./pages/compare/template";
import { ComparisonTable } from "./templates/comparison-table";
import { LINKS, strayLinks } from "./test-links";
import { post } from "./services";
import { RESPONSE, request, seedChart, writeDraft } from "./test-chart";

const ACCOUNTS: Account[] = [
  { id: "bank", code: "1000", name: "Operating Bank", kind: AccountKind.Asset },
  { id: "owner", code: "3000", name: "Owner's Equity", kind: AccountKind.Equity },
  { id: "sales", code: "4000", name: "License Subscriptions", kind: AccountKind.Income },
  { id: "aws", code: "5000", name: "Hosting (AWS)", kind: AccountKind.Cogs },
];

function entry(
  day: string,
  accountId: string,
  debitCents: number,
  creditCents: number,
): JournalLine {
  return { accountId, postedOn: day, debitCents, creditCents } as JournalLine;
}

/* The owner invests $10,000 in January. A $1,000 sale is made in January and
   a $2,000 sale in February. The only AWS bill, $400, is paid in February. */
const LINES: JournalLine[] = [
  entry("2026-01-05", "bank", 1000000, 0),
  entry("2026-01-05", "owner", 0, 1000000),
  entry("2026-01-20", "bank", 100000, 0),
  entry("2026-01-20", "sales", 0, 100000),
  entry("2026-02-10", "bank", 200000, 0),
  entry("2026-02-10", "sales", 0, 200000),
  entry("2026-02-12", "aws", 40000, 0),
  entry("2026-02-12", "bank", 0, 40000),
];

function amounts(comparison: Comparison, label: string): string {
  const row = comparison.rows.find((each) => each.label === label);

  return (row?.cells ?? []).map((cell) => cell.amount).join(", ");
}

test("compare", () => {
  test("the income statement has a column for each month and a total", () => {
    seedChart();

    const income = incomeComparison(ACCOUNTS, LINES, "month");

    equal(income.columns.map((column) => column.label).join(", "), "Jan, Feb, Total");
    equal(amounts(income, "Total revenue"), "$1,000, $2,000, $3,000");
    equal(amounts(income, "Net income"), "$1,000, $1,600, $2,600");
  });

  test("an account with no amount in a month reads as zero, in its own place", () => {
    seedChart();

    const income = incomeComparison(ACCOUNTS, LINES, "month");
    const labels = income.rows.map((row) => row.label);

    equal(amounts(income, "Hosting (AWS)"), "$0, $400, $400");
    equal(labels.indexOf("Hosting (AWS)"), labels.indexOf("Cost of sales") + 1);
  });

  test("the balance sheet is the position at each month end, with no total", () => {
    seedChart();

    const sheet = balanceComparison(ACCOUNTS, LINES, "month");

    equal(sheet.columns.map((column) => column.label).join(", "), "Jan, Feb");
    equal(amounts(sheet, "Total assets"), "$11,000, $12,600");
    equal(amounts(sheet, "Total liabilities and equity"), "$11,000, $12,600");
  });

  test("a month's cash flow starts from the cash the month before ended with", () => {
    seedChart();

    const flow = cashComparison(ACCOUNTS, LINES, "month");

    equal(amounts(flow, "Cash at the start of the period"), "$0, $11,000, $0");
    equal(amounts(flow, "Cash at the end of the period"), "$11,000, $12,600, $12,600");
  });

  test("a quarter is one column", () => {
    seedChart();

    const income = incomeComparison(ACCOUNTS, LINES, "quarter");

    equal(income.columns.map((column) => column.label).join(", "), "Q1, Total");
    equal(amounts(income, "Net income"), "$2,600, $2,600");
  });

  test("an amount links to its entries and carries the comparison as the way back", () => {
    seedChart();

    const from = { href: "/statements/compare#income-title", text: "Compare periods" };
    const income = incomeComparison(ACCOUNTS, LINES, "month", from);
    const revenue = income.rows.find((row) => row.label === "Total revenue");
    const back = "back=%2Fstatements%2Fcompare%23income-title&backText=Compare%20periods";

    equal(revenue?.cells[1].query, `?kinds=income&from=2026-02-01&to=2026-02-28&${back}`);
    equal(revenue?.cells[2].total, true);
  });

  test("the table gives every column of figures the width of its longest figure", () => {
    seedChart();

    // The longest figure is "$10,000", seven characters, and a column has
    // room for one more: eight characters of six tenths of an em each.
    const cash = cashComparison(ACCOUNTS, LINES, "month");
    const table = new ComparisonTable({ comparison: cash, label: "Cash flow statement", journal: "/journal" }).toHtml();

    assert(table.includes("--accounting-ledger-comparison-figure: 4.8em"), "the figures are not eight characters wide");
  });

  test("the table draws each row's name in the cell that wraps it", () => {
    seedChart();

    const cash = cashComparison(ACCOUNTS, LINES, "month");
    const table = new ComparisonTable({ comparison: cash, label: "Cash flow statement", journal: "/journal" }).toHtml();
    const names = table.split("accounting-ledger-comparison-name").length - 1;

    equal(names, cash.rows.length);
    assert(table.includes(">Proceeds from Owner&#39;s Equity<") || table.includes(">Proceeds from Owner's Equity<"),
      "what the owner paid in is not named as proceeds");
  });

  test("the query holds the span, and months are the span it opens on", () => {
    seedChart();

    equal(parseCompareSpan("quarter"), "quarter");
    equal(parseCompareSpan("week"), "month");
    equal(compareQuery("month"), "?");
    equal(compareQuery("quarter"), "?span=quarter");
  });

  test("the page draws the three statements", () => {
    seedChart();

    const page = new Compare({ data: load(request({ span: "quarter" }), RESPONSE), links: LINKS }).toHtml();

    assert(page.includes("Income statement"), "the income statement is drawn");
    assert(page.includes("Balance sheet"), "the balance sheet is drawn");
    assert(page.includes("Cash flow statement"), "the cash flow statement is drawn");
  });

  test("the page has a column for each month from the posted entries, and no draft", () => {
    seedChart();

    post({
      postedOn: "2026-01-20",
      memo: "January labor",
      lines: [
        { code: "1000", debitCents: 100000, creditCents: 0 },
        { code: "4000", debitCents: 0, creditCents: 100000 },
      ],
    });

    post({
      postedOn: "2026-02-10",
      memo: "February labor",
      lines: [
        { code: "1000", debitCents: 200000, creditCents: 0 },
        { code: "4000", debitCents: 0, creditCents: 200000 },
      ],
    });

    writeDraft("2026-02-11", "Draft never counted", "1000", "4000", 99999900);

    const data = load(request({}, {}, "/served/compare"), RESPONSE);
    const labor = data.income.rows.find((row) => row.label === "Shop Labor");
    const january = labor?.cells.find((cell) => cell.id.startsWith("2026-01 "));
    const february = labor?.cells.find((cell) => cell.id.startsWith("2026-02 "));
    const bank = data.balance.rows.find((row) => row.label === "Operating Bank");
    const page = new Compare({ data, links: LINKS }).toHtml();

    equal(data.view.span, "month");
    equal(january?.amount, "$1,000");
    equal(february?.amount, "$2,000");
    assert(february?.query.startsWith("?account=4000&from=2026-02-01&to=2026-02-28"), "a cell has no entries to open");
    assert(february?.query.includes("back=%2Fserved%2Fcompare%23income-title"), "a cell has no way back");
    assert(february?.query.includes("backText=Compare%20periods"), "the way back has no words");
    equal(bank?.cells.find((cell) => cell.id.startsWith("2026-02 "))?.amount, "$3,000");
    equal(data.spans.quarter, "?span=quarter");
    assert(page.includes(`href='${LINKS.journal}?account=4000&amp;from=2026-02-01`), "a cell does not open the journal of the links");
    equal(strayLinks(page), [], "every link of the page comes from its links");
    assert(page.includes("$2,000"), "February is not drawn");
    assert(!page.includes("999,999"), "a draft is counted in a column");
  });

  test("a quarter column adds up its months", () => {
    seedChart();

    post({
      postedOn: "2026-01-20",
      memo: "January labor",
      lines: [
        { code: "1000", debitCents: 100000, creditCents: 0 },
        { code: "4000", debitCents: 0, creditCents: 100000 },
      ],
    });

    post({
      postedOn: "2026-02-10",
      memo: "February labor",
      lines: [
        { code: "1000", debitCents: 200000, creditCents: 0 },
        { code: "4000", debitCents: 0, creditCents: 200000 },
      ],
    });

    const data = load(request({ span: "quarter" }), RESPONSE);
    const labor = data.income.rows.find((row) => row.label === "Shop Labor");

    equal(labor?.cells.find((cell) => cell.id.startsWith("2026-Q1 "))?.amount, "$3,000");
  });
});
