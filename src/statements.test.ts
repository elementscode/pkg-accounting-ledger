import { test, assert, equal } from "@elements/app";
import { barWidth, cashSumRows, sourcesAndUses } from "./cash-sources";
import { Account, AccountKind, JournalLine } from "./models";
import {
  balanceRows,
  cashDayUrl,
  cashPoints,
  cashRows,
  chosenPeriod,
  equityMonthUrl,
  equityMonths,
  incomeMonthUrl,
  incomeMonths,
  incomeRows,
  parseSpan,
  periodChoices,
  statementsOf,
  statementsUrl,
} from "./statement-rows";
import { balanceSheet, cashFlow, incomeStatement } from "./reports";
import { post } from "./services";
import {
  balanceSheetOf,
  cashByDay,
  cashFlowOf,
  equityByMonth,
  incomeByMonth,
  incomeStatementOf,
  period,
} from "./statements";
import { seedChart } from "./test-chart";

const ACCOUNTS: Account[] = [
  { id: "bank", code: "1000", name: "Operating Bank", kind: AccountKind.Asset },
  { id: "stripe", code: "1050", name: "Stripe Balance", kind: AccountKind.Asset },
  { id: "owed", code: "1100", name: "Accounts Receivable", kind: AccountKind.Asset },
  { id: "tax", code: "2100", name: "Sales Tax Payable", kind: AccountKind.Liability },
  { id: "owner", code: "3000", name: "Owner's Equity", kind: AccountKind.Equity },
  { id: "sales", code: "4000", name: "License Subscriptions", kind: AccountKind.Income },
  { id: "aws", code: "5000", name: "Hosting (AWS)", kind: AccountKind.Cogs },
  { id: "fees", code: "5100", name: "Payment Processing Fees", kind: AccountKind.Cogs },
  { id: "wages", code: "6000", name: "Salaries & Wages", kind: AccountKind.Expense },
];

function entry(day: string, accountId: string, debitCents: number, creditCents: number): JournalLine {
  return { accountId, postedOn: day, debitCents, creditCents } as JournalLine;
}

/* Three days: the owner invests $10,000, a Stripe sale of $1,000 plus $80
   tax with a $30 fee, an AWS bill of $400, and an invoice of $500 that is
   not paid yet. */
const LINES: JournalLine[] = [
  entry("2026-12-14", "bank", 1000000, 0),
  entry("2026-12-14", "owner", 0, 1000000),
  entry("2026-12-15", "stripe", 105000, 0),
  entry("2026-12-15", "fees", 3000, 0),
  entry("2026-12-15", "sales", 0, 100000),
  entry("2026-12-15", "tax", 0, 8000),
  entry("2026-12-16", "aws", 40000, 0),
  entry("2026-12-16", "bank", 0, 40000),
  entry("2026-12-16", "owed", 50000, 0),
  entry("2026-12-16", "sales", 0, 50000),
  entry("2026-12-16", "wages", 20000, 0),
  entry("2026-12-16", "bank", 0, 20000),
];

test("statements", () => {
  test("the income statement goes from revenue to net income", () => {
    seedChart();

    const income = incomeStatementOf(ACCOUNTS, LINES);

    equal(income.totalRevenueCents, 150000);
    equal(income.totalCostOfSalesCents, 43000);
    equal(income.grossProfitCents, 107000);
    equal(income.totalOperatingCents, 20000);
    equal(income.netIncomeCents, 87000);
    equal(income.costOfSales.map((row) => row.label).join(", "), "Hosting (AWS), Payment Processing Fees");
  });

  test("the balance sheet balances, with net income as retained earnings", () => {
    seedChart();

    const sheet = balanceSheetOf(ACCOUNTS, LINES);

    equal(sheet.totalAssetsCents, 1095000);
    equal(sheet.totalLiabilitiesCents, 8000);
    equal(sheet.totalEquityCents, 1087000);
    equal(sheet.totalAssetsCents, sheet.totalLiabilitiesCents + sheet.totalEquityCents);
    equal(sheet.equity.at(-1)?.label, "Net income to date");
    equal(sheet.equity.at(-1)?.cents, 87000);
  });

  test("the cash flow statement explains the change in cash", () => {
    seedChart();

    const flow = cashFlowOf(ACCOUNTS, LINES);

    equal(flow.netIncomeCents, 87000);
    equal(flow.adjustments.map((row) => `${row.label} ${row.cents}`).join(", "),
      "Change in Accounts Receivable -50000, Change in Sales Tax Payable 8000");
    equal(flow.operatingCents, 45000);
    equal(flow.investingCents, 0);
    equal(flow.financingCents, 1000000);
    equal(flow.netChangeCents, 1045000);
    equal(flow.closingCashCents, 1045000);
  });

  test("cash by day is a running balance of the bank and Stripe", () => {
    seedChart();

    const held = cashByDay(ACCOUNTS, LINES).map((point) => `${point.day} ${point.cents}`);

    equal(held.join(", "), "2026-12-14 1000000, 2026-12-15 1105000, 2026-12-16 1045000");
  });

  test("revenue and costs are added up for each month", () => {
    seedChart();

    const later = [...LINES, entry("2027-01-05", "sales", 0, 30000), entry("2027-01-05", "aws", 10000, 0)];
    const months = incomeByMonth(ACCOUNTS, later).map((month) => {
      return `${month.month} ${month.revenueCents} ${month.costCents}`;
    });

    equal(months.join(", "), "2026-12 150000 63000, 2027-01 30000 10000");
  });

  test("a quarter's statements count only that quarter, from the cash it opened with", () => {
    seedChart();

    const journal = [
      ...LINES,
      entry("2027-01-05", "stripe", 30000, 0),
      entry("2027-01-05", "sales", 0, 30000),
      entry("2027-01-06", "aws", 10000, 0),
      entry("2027-01-06", "bank", 0, 10000),
    ];

    const firstQuarter = { from: "2027-01-01", to: "2027-03-31" };
    const quarter = statementsOf(ACCOUNTS, journal, firstQuarter);

    equal(quarter.income.totalRevenueCents, 30000);
    equal(quarter.income.netIncomeCents, 20000);
    equal(quarter.flow.openingCashCents, 1045000);
    equal(quarter.flow.netChangeCents, 20000);
    equal(quarter.flow.closingCashCents, 1065000);

    // The balance sheet is the position on the last day, so it counts both years.
    equal(quarter.sheet.totalAssetsCents, 1115000);
    equal(quarter.sheet.totalAssetsCents, quarter.sheet.totalLiabilitiesCents + quarter.sheet.totalEquityCents);
    equal(quarter.sheet.equity.at(-1)?.cents, 107000);

    const points = cashPoints(ACCOUNTS, journal, firstQuarter);

    equal(points.map((point) => `${point.day} ${point.cash}`).join(", "), "Jan 5 10750, Jan 6 10650");
  });

  test("the periods offered are the year to date, and the quarters and months with entries", () => {
    seedChart();

    equal(periodChoices(LINES, "ytd")[0].range.from, "2026-01-01");
    equal(periodChoices(LINES, "ytd")[0].range.to, "2026-12-16");
    equal(periodChoices(LINES, "quarter").map((choice) => choice.label).join(", "), "Q4");
    equal(periodChoices(LINES, "month").map((choice) => choice.label).join(", "), "Dec");

    const twoYears = [...LINES, entry("2027-02-05", "sales", 0, 30000)];

    equal(periodChoices(twoYears, "quarter").map((choice) => choice.label).join(", "), "Q4 2026, Q1 2027");
    equal(periodChoices(twoYears, "month").map((choice) => choice.label).join(", "),
      "Dec 2026, Jan 2027, Feb 2027");
    equal(periodChoices(twoYears, "month").at(-1)?.range.to, "2027-02-28");
    equal(periodChoices(twoYears, "ytd")[0].range.from, "2027-01-01");
  });

  test("a span opens on its latest period", () => {
    seedChart();

    const twoYears = [...LINES, entry("2027-02-05", "sales", 0, 30000)];

    equal(chosenPeriod(twoYears, "quarter", "")?.id, "2027-Q1");
    equal(chosenPeriod(twoYears, "quarter", "2026-Q4")?.range.from, "2026-10-01");
    equal(chosenPeriod(twoYears, "month", "nonsense")?.id, "2027-02");
    equal(periodChoices([], "month").length, 0);
  });

  test("equity at each month end is what was invested and what was earned so far", () => {
    seedChart();

    const later = [...LINES, entry("2027-01-05", "sales", 0, 30000), entry("2027-01-05", "aws", 10000, 0)];
    const months = equityByMonth(ACCOUNTS, later).map((month) => {
      return `${month.month} ${month.investedCents} ${month.retainedCents}`;
    });

    equal(months.join(", "), "2026-12 1000000 87000, 2027-01 1000000 107000");
  });

  test("each statement line links to the journal entries behind it", () => {
    seedChart();

    const quarter = { from: "2026-10-01", to: "2026-12-31" };
    const all = statementsOf(ACCOUNTS, LINES, quarter);
    const href = (rows: { label: string; href: string }[], label: string) => {
      return rows.find((row) => row.label === label)?.href;
    };

    const income = incomeRows(all.income, quarter, "", "/ledger");

    equal(href(income, "License Subscriptions"), "/ledger/journal?account=4000&from=2026-10-01&to=2026-12-31");
    equal(href(income, "Net income"), "/ledger/journal?kinds=income,cogs,expense&from=2026-10-01&to=2026-12-31");
    equal(href(income, "Revenue"), "");

    // A balance is every entry up to the last day, so it has no first day.
    const sheet = balanceRows(all.sheet, quarter, "", "/ledger");

    equal(href(sheet, "Operating Bank"), "/ledger/journal?account=1000&to=2026-12-31");
    equal(href(sheet, "Net income to date"), "/ledger/journal?kinds=income,cogs,expense&to=2026-12-31");

    const cash = cashRows(all.flow, quarter, "", "/ledger");

    equal(href(cash, "Change in Sales Tax Payable"), "/ledger/journal?account=2100&from=2026-10-01&to=2026-12-31");
    equal(href(cash, "Cash at the start of the period"), "/ledger/journal?kinds=cash&to=2026-09-30");
    equal(href(cash, "Cash from operating"), "");
  });

  test("the statements url holds the span and period, and a line carries it as the way back", () => {
    seedChart();

    equal(statementsUrl("ytd", "ytd", "/ledger"), "/ledger/statements");
    equal(statementsUrl("quarter", "2026-Q4", "/books"), "/books/statements?span=quarter&period=2026-Q4");
    equal(parseSpan("month"), "month");
    equal(parseSpan("nonsense"), "ytd");

    const quarter = { from: "2026-10-01", to: "2026-12-31" };
    const back = `${statementsUrl("quarter", "2026-Q4", "/ledger")}#income-title`;
    const rows = incomeRows(statementsOf(ACCOUNTS, LINES, quarter).income, quarter, back, "/ledger");
    const aws = rows.find((row) => row.label === "Hosting (AWS)");

    assert(aws?.href.includes("account=5000"), "no account in the link");
    assert(aws?.href.endsWith(`back=${encodeURIComponent(back)}`), "no way back in the link");
  });

  test("a click on a chart opens the entries behind what was clicked", () => {
    seedChart();

    const income = incomeMonths(ACCOUNTS, LINES)[0];

    equal(incomeMonthUrl(income, "", "/ledger"), "/ledger/journal?kinds=income,cogs,expense&from=2026-12-01&to=2026-12-31");

    const equity = equityMonths(ACCOUNTS, LINES)[0];

    equal(equityMonthUrl(equity, "", "/books"), "/books/journal?kinds=equity,income,cogs,expense&to=2026-12-31");

    const day = cashPoints(ACCOUNTS, LINES)[1];

    equal(cashDayUrl(day, "/", "/ledger"), "/ledger/journal?kinds=cash&from=2026-12-15&to=2026-12-15&back=%2F");
  });

  test("the period runs from the first entry to the last", () => {
    seedChart();

    equal(period(LINES)?.from, "2026-12-14");
    equal(period(LINES)?.to, "2026-12-16");
    assert(period([]) === null, "a period for an empty journal");
  });

  test("an empty journal gives statements of zero", () => {
    seedChart();

    equal(incomeStatementOf(ACCOUNTS, []).netIncomeCents, 0);
    equal(balanceSheetOf(ACCOUNTS, []).totalAssetsCents, 0);
    equal(cashFlowOf(ACCOUNTS, []).netChangeCents, 0);
  });
});

function moved(
  transactionId: string,
  day: string,
  accountId: string,
  debitCents: number,
  creditCents: number,
): JournalLine {
  return { transactionId, accountId, postedOn: day, debitCents, creditCents } as JournalLine;
}

/* The owner invests $10,000. A Stripe sale of $1,000 plus $80 tax has a $30
   fee. Stripe pays $1,050 out to the bank. An invoice of $500 is not paid
   yet. In January, $80 of sales tax is sent to the state. */
const MOVES: JournalLine[] = [
  moved("a", "2026-12-14", "bank", 1000000, 0),
  moved("a", "2026-12-14", "owner", 0, 1000000),
  moved("b", "2026-12-15", "stripe", 105000, 0),
  moved("b", "2026-12-15", "fees", 3000, 0),
  moved("b", "2026-12-15", "sales", 0, 100000),
  moved("b", "2026-12-15", "tax", 0, 8000),
  moved("c", "2026-12-16", "bank", 105000, 0),
  moved("c", "2026-12-16", "stripe", 0, 105000),
  moved("d", "2026-12-16", "owed", 50000, 0),
  moved("d", "2026-12-16", "sales", 0, 50000),
  moved("e", "2027-01-10", "tax", 8000, 0),
  moved("e", "2027-01-10", "bank", 0, 8000),
];

test("sources and uses of cash", () => {
  test("each source and use is an account, largest first", () => {
    seedChart();

    const cash = sourcesAndUses(ACCOUNTS, MOVES, undefined, "", "/ledger");
    const sources = cash.sources.map((row) => `${row.label} ${row.cents}`);
    const uses = cash.uses.map((row) => `${row.label} ${row.cents}`);

    equal(
      sources.join(", "),
      "Owner's Equity 1000000, License Subscriptions 100000, Sales Tax Payable 8000",
    );
    equal(uses.join(", "), "Sales Tax Payable 8000, Payment Processing Fees 3000");
  });

  test("an unpaid invoice and a payout between cash accounts are left out", () => {
    seedChart();

    const cash = sourcesAndUses(ACCOUNTS, MOVES, undefined, "", "/ledger");

    assert(!cash.sources.some((row) => row.code === "1100"), "receivables listed as a source");
    assert(!cash.uses.some((row) => row.code === "1100"), "receivables listed as a use");
    equal(cash.totalSourcesCents, 1108000);
    equal(cash.totalUsesCents, 11000);
  });

  test("sources less uses is the cash held at the end", () => {
    seedChart();

    const cash = sourcesAndUses(ACCOUNTS, MOVES, undefined, "", "/ledger");

    equal(cash.closingCashCents, 1097000);
    equal(cash.closingCashCents, cashFlowOf(ACCOUNTS, MOVES).closingCashCents);
  });

  test("a period starts from the cash held the day before it", () => {
    seedChart();

    const range = { from: "2027-01-01", to: "2027-01-31" };
    const cash = sourcesAndUses(ACCOUNTS, MOVES, range, "/statements", "/ledger");
    const sum = cashSumRows(cash).map((row) => `${row.label} ${row.amount}`);

    equal(cash.sources.length, 0);
    equal(cash.openingCashCents, 1105000);
    equal(
      sum.join(", "),
      "Cash at the start $11,050, Sources $0, Uses ($80), Cash at the end $10,970",
    );
    equal(
      cash.uses[0].href,
      "/ledger/journal?account=2100&from=2027-01-01&to=2027-01-31&back=%2Fstatements",
    );
  });

  test("bars share one scale, and the smallest still shows", () => {
    seedChart();

    const cash = sourcesAndUses(ACCOUNTS, MOVES, undefined, "", "/ledger");

    equal(barWidth(cash.sources[0]), "max(2px, 100.00%)");
    equal(barWidth(cash.uses[1]), "max(2px, 0.30%)");
  });

  test("the statement functions read the entries of a period from the ledger", () => {
    seedChart();

    // November: the owner invests $10,000. December: a $500 sale through
    // the processor with a $15 fee, and $2,000 of wages paid from the bank.
    post({
      postedOn: "2026-11-20",
      memo: "Owner investment",
      lines: [
        { code: "1000", debitCents: 1000000, creditCents: 0 },
        { code: "3000", debitCents: 0, creditCents: 1000000 },
      ],
    });

    post({
      postedOn: "2026-12-05",
      memo: "Sale",
      lines: [
        { code: "1050", debitCents: 48500, creditCents: 0 },
        { code: "5100", debitCents: 1500, creditCents: 0 },
        { code: "4000", debitCents: 0, creditCents: 50000 },
      ],
    });

    post({
      postedOn: "2026-12-15",
      memo: "Wages",
      lines: [
        { code: "6000", debitCents: 200000, creditCents: 0 },
        { code: "1000", debitCents: 0, creditCents: 200000 },
      ],
    });

    const december = { from: "2026-12-01", to: "2026-12-31" };
    const income = incomeStatement(december);

    equal(income.totalRevenueCents, 50000);
    equal(income.grossProfitCents, 48500);
    equal(income.totalOperatingCents, 200000);
    equal(income.netIncomeCents, -151500);
    equal(incomeStatement({ from: "2026-11-01", to: "2026-11-30" }).netIncomeCents, 0);

    const november = balanceSheet("2026-11-30");

    equal(november.totalAssetsCents, 1000000);
    equal(november.totalEquityCents, 1000000);

    const yearEnd = balanceSheet("2026-12-31");

    equal(yearEnd.totalAssetsCents, 848500);
    equal(yearEnd.totalLiabilitiesCents + yearEnd.totalEquityCents, 848500);

    const flow = cashFlow(december);

    equal(flow.openingCashCents, 1000000);
    equal(flow.netIncomeCents, -151500);
    equal(flow.netChangeCents, -151500);
    equal(flow.closingCashCents, 848500);
    equal(cashFlow({ from: "2026-11-01", to: "2026-11-30" }).financingCents, 1000000);
  });
});
