import { test, assert, equal } from "@elements/app";
import { sourcesAndUses } from "./cash-sources";
import { Comparison, comparedPeriods, incomeComparison, incomeComparisonOf } from "./comparison";
import { recentTransactions } from "./overview";
import {
  accountSums,
  accountSumsByMonth,
  balanceSheet,
  cashFlow,
  cashOnDays,
  cashSources,
  incomeStatement,
  latestTransactions,
  postedSpan,
  statements,
} from "./reports";
import { journalEntries, listAccounts, post, reverse } from "./services";
import { statementsOf } from "./statement-rows";
import {
  BalanceSheet,
  balanceSheetOf,
  cashByDay,
  cashFlowOf,
  cashHeld,
  equityByMonth,
  equityByMonthFrom,
  incomeByMonth,
  incomeByMonthFrom,
  incomeStatementOf,
  linesBefore,
  linesWithin,
  yearEndingOn,
} from "./statements";
import { postYear, seedChart, writeDraft } from "./test-chart";

const SECOND_QUARTER = { from: "2026-04-01", to: "2026-06-30" };

const YEAR = { from: "2026-01-01", to: "2026-12-31" };

/* Other test files commit transfers between asset accounts whose codes
   start with 13 while this one runs. A transfer leaves every total as it
   was, so only the lines of those accounts are left out of a comparison of
   two reads. */
function steady(sheet: BalanceSheet): BalanceSheet {
  return { ...sheet, assets: sheet.assets.filter((row) => !row.code?.startsWith("13")) };
}

function same(first: unknown, second: unknown, what: string): void {
  assert(JSON.stringify(first) === JSON.stringify(second), `${what} differs from the statement built from lines`);
}

/* The amounts of the 2026 columns of a comparison, row by row. */
function amountsOf2026(comparison: Comparison): string {
  return comparison.rows.map((row) => {
    const cells = row.cells.filter((cell) => cell.id.startsWith("2026"));

    return `${row.label}: ${cells.map((cell) => cell.amount).join(" ")}`;
  }).join("\n");
}

/* A year of postings, one of them reversed, and a draft that balances. */
function seedYear(): void {
  seedChart();
  postYear(120);

  const refund = post({
    postedOn: "2026-05-20",
    memo: "Sale entered twice",
    lines: [
      { code: "1050", debitCents: 77700, creditCents: 0 },
      { code: "4000", debitCents: 0, creditCents: 77700 },
    ],
  });

  reverse(refund, { postedOn: "2026-06-02" });
  writeDraft("2026-05-15", "Draft never counted", "1000", "4000", 99999900);
}

test("reports", () => {
  test("the income statement added up in Postgres is the one built from the journal lines", () => {
    seedYear();

    const accounts = listAccounts();

    same(
      incomeStatement(SECOND_QUARTER),
      incomeStatementOf(accounts, journalEntries(SECOND_QUARTER)),
      "the income statement",
    );

    assert(incomeStatement(SECOND_QUARTER).totalRevenueCents > 0, "the quarter has no revenue");
  });

  test("the balance sheet added up in Postgres is the one built from the journal lines", () => {
    seedYear();

    const built = balanceSheetOf(listAccounts(), journalEntries({ to: "2026-06-30" }));
    const sheet = balanceSheet("2026-06-30");

    same(steady(sheet), steady(built), "the balance sheet");
    equal(sheet.totalAssetsCents, sheet.totalLiabilitiesCents + sheet.totalEquityCents);
  });

  test("the cash flow added up in Postgres is the one built from the journal lines", () => {
    seedYear();

    const accounts = listAccounts();
    const through = journalEntries({ to: SECOND_QUARTER.to });
    const opening = cashHeld(accounts, linesBefore(through, SECOND_QUARTER.from));
    const built = cashFlowOf(accounts, linesWithin(through, SECOND_QUARTER), opening);
    const flow = cashFlow(SECOND_QUARTER);

    same(flow, built, "the cash flow");
    assert(flow.openingCashCents !== 0, "the quarter opened with no cash");
    equal(flow.closingCashCents, flow.openingCashCents + flow.netChangeCents);
  });

  test("the three statements of a period from one query are the ones built from the journal lines", () => {
    seedYear();

    const built = statementsOf(listAccounts(), journalEntries(), SECOND_QUARTER);
    const all = statements(SECOND_QUARTER);

    same(all.income, built.income, "the income statement");
    same(steady(all.sheet), steady(built.sheet), "the balance sheet");
    same(all.flow, built.flow, "the cash flow");
  });

  test("the sums by month give the income and equity charts built from the journal lines", () => {
    seedYear();

    const accounts = listAccounts();
    const lines = journalEntries(YEAR);
    const months = accountSumsByMonth(YEAR);

    equal(months.length, 12);
    same(incomeByMonthFrom(accounts, months), incomeByMonth(accounts, lines), "income by month");
    same(equityByMonthFrom(accounts, months), equityByMonth(accounts, lines), "equity by month");
  });

  test("the cash held on each day is the running balance built from the journal lines", () => {
    seedYear();

    const built = cashByDay(listAccounts(), journalEntries()).filter((point) => {
      return point.day >= SECOND_QUARTER.from && point.day <= SECOND_QUARTER.to;
    });

    same(cashOnDays(SECOND_QUARTER), built, "cash by day");
    assert(built.length > 20, "the quarter has too few days with an entry");
  });

  test("the sources and uses of cash are the ones built from the journal lines", () => {
    seedYear();

    const accounts = listAccounts();
    const built = sourcesAndUses(accounts, journalEntries(), SECOND_QUARTER, "/back", "/books");
    const cash = cashSources(SECOND_QUARTER, "/back", "/books");

    same(cash, built, "the sources and uses of a quarter");
    assert(cash.sources.length > 0 && cash.uses.length > 0, "the quarter moved no cash");
    same(
      cashSources(undefined, "", "/books"),
      sourcesAndUses(accounts, journalEntries(), undefined, "", "/books"),
      "the sources and uses of every entry",
    );
  });

  test("a comparison from the sums by month is the one built from the journal lines", () => {
    seedYear();

    const accounts = listAccounts();
    const compared = comparedPeriods(accounts, accountSumsByMonth(), postedSpan().period, "month");
    const built = incomeComparison(accounts, journalEntries(), "month", "", "/books");

    equal(amountsOf2026(incomeComparisonOf(compared, "", "/books")), amountsOf2026(built));
  });

  test("the latest transactions are the newest posted ones, sized by their debits", () => {
    seedYear();

    post({
      postedOn: "2026-12-30",
      memo: "Newest of all",
      lines: [
        { code: "6400", debitCents: 1200, creditCents: 0 },
        { code: "6500", debitCents: 300, creditCents: 0 },
        { code: "1000", debitCents: 0, creditCents: 1500 },
      ],
    });

    const latest = latestTransactions(3);
    const built = recentTransactions(journalEntries(YEAR), 3);

    equal(latest[0].memo, "Newest of all");
    equal(latest[0].cents, 1500);
    equal(latest.map((each) => each.reference).join(", "), built.map((each) => each.reference).join(", "));
  });

  test("a draft is counted in no report", () => {
    seedChart();

    post({
      postedOn: "2026-12-05",
      memo: "Sale",
      lines: [
        { code: "1000", debitCents: 50000, creditCents: 0 },
        { code: "4000", debitCents: 0, creditCents: 50000 },
      ],
    });

    const december = { from: "2026-12-01", to: "2026-12-31" };
    const accounts = listAccounts();
    const bank = accounts.find((account) => account.code === "1000")?.id ?? "";
    const before = JSON.stringify([
      incomeStatement(december),
      steady(balanceSheet("2026-12-31")),
      cashFlow(december),
      statements(december).flow,
      cashOnDays(december),
      cashSources(december, "", "/books"),
      accountSums(december).get(bank),
      accountSumsByMonth(december).map((month) => [month.month, month.sums.get(bank)]),
    ]);

    const draft = writeDraft("2026-12-10", "Draft never counted", "1000", "4000", 99999900);

    const after = JSON.stringify([
      incomeStatement(december),
      steady(balanceSheet("2026-12-31")),
      cashFlow(december),
      statements(december).flow,
      cashOnDays(december),
      cashSources(december, "", "/books"),
      accountSums(december).get(bank),
      accountSumsByMonth(december).map((month) => [month.month, month.sums.get(bank)]),
    ]);

    equal(after, before);
    equal(incomeStatement(december).totalRevenueCents, 50000);
    equal(accountSums(december).get(bank), 50000);
    equal(cashOnDays({ from: "2026-12-10", to: "2026-12-10" }).length, 0);
    assert(!latestTransactions(50).some((each) => each.reference === draft), "a draft is among the latest");
  });

  test("a reversal is summed like any other posted transaction", () => {
    seedChart();

    const sale = post({
      postedOn: "2026-12-05",
      memo: "Sale",
      lines: [
        { code: "1000", debitCents: 50000, creditCents: 0 },
        { code: "4000", debitCents: 0, creditCents: 50000 },
      ],
    });

    const december = { from: "2026-12-01", to: "2026-12-31" };

    equal(incomeStatement(december).totalRevenueCents, 50000);

    reverse(sale, { postedOn: "2026-12-06" });

    equal(incomeStatement(december).totalRevenueCents, 0);
    equal(incomeStatement({ from: "2026-12-01", to: "2026-12-05" }).totalRevenueCents, 50000);
    equal(cashFlow(december).netChangeCents, 0);

    // Both transactions moved cash, so each is a day of the cash chart.
    const days = cashOnDays(december);

    equal(days.map((point) => point.day).join(", "), "2026-12-05, 2026-12-06");
    equal(days[1].cents, days[0].cents - 50000);
  });

  test("a date that is not a calendar day is refused", () => {
    seedChart();

    let refused = false;

    try {
      incomeStatement({ from: "December", to: "2026-12-31" });
    } catch (err) {
      refused = true;
    }

    assert(refused, "a word was read as a day");
  });

  test("the year that ends on a day starts the day after the same day a year before", () => {
    seedChart();

    equal(yearEndingOn("2026-12-16"), { from: "2025-12-17", to: "2026-12-16" });
    equal(yearEndingOn("2024-02-29").from, "2023-03-02");
  });
});
