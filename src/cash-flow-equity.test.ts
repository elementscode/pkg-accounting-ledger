import { test, equal } from "@elements/app";
import { Comparison, cashComparison } from "./comparison";
import { Account, AccountKind, JournalLine } from "./models";
import { cashRows, statementsOf } from "./statement-rows";
import { CashFlow, balanceSheetOf, cashFlowOf, cashHeld, isEarningsAccount, linesBefore, linesWithin } from "./statements";

const ACCOUNTS: Account[] = [
  { id: "bank", code: "1000", name: "Operating Bank", kind: AccountKind.Asset },
  { id: "card", code: "2050", name: "First Harbor Business Card 9036", kind: AccountKind.Liability },
  { id: "common", code: "3000", name: "Common Stock", kind: AccountKind.Equity },
  { id: "preferred", code: "3100", name: "Preferred Stock", kind: AccountKind.Equity },
  { id: "paid", code: "3300", name: "Member Distributions", kind: AccountKind.Equity },
  { id: "kept", code: "3900", name: "Retained Earnings", kind: AccountKind.Equity },
  { id: "sales", code: "4000", name: "Subscription Revenue", kind: AccountKind.Income },
  { id: "wages", code: "6000", name: "Salaries & Wages", kind: AccountKind.Expense },
];

function entry(day: string, accountId: string, debitCents: number, creditCents: number): JournalLine {
  return { accountId, postedOn: day, debitCents, creditCents } as JournalLine;
}

/* The books open on December 1, 2025 with one entry: $1,500,000 of stock
   sold, $901,744 lost before the books began, and the $598,256 of cash
   that is left. December has a sale and wages. January has a sale, wages
   partly on the card, and a distribution. February has a sale, a stock
   buyback from the account that was paid into, and a correction of an
   earlier period posted to retained earnings. */
const LINES: JournalLine[] = [
  entry("2025-12-01", "bank", 59825600, 0),
  entry("2025-12-01", "kept", 90174400, 0),
  entry("2025-12-01", "preferred", 0, 150000000),
  entry("2025-12-10", "bank", 2000000, 0),
  entry("2025-12-10", "sales", 0, 2000000),
  entry("2025-12-20", "wages", 5000000, 0),
  entry("2025-12-20", "bank", 0, 5000000),
  entry("2026-01-10", "bank", 2500000, 0),
  entry("2026-01-10", "sales", 0, 2500000),
  entry("2026-01-20", "wages", 5000000, 0),
  entry("2026-01-20", "bank", 0, 4600000),
  entry("2026-01-20", "card", 0, 400000),
  entry("2026-01-25", "paid", 300000, 0),
  entry("2026-01-25", "bank", 0, 300000),
  entry("2026-02-10", "bank", 3000000, 0),
  entry("2026-02-10", "sales", 0, 3000000),
  entry("2026-02-15", "preferred", 1000000, 0),
  entry("2026-02-15", "bank", 0, 1000000),
  entry("2026-02-20", "kept", 0, 50000),
  entry("2026-02-20", "bank", 50000, 0),
];

const DECEMBER = { from: "2025-12-01", to: "2025-12-31" };
const JANUARY = { from: "2026-01-01", to: "2026-01-31" };
const FEBRUARY = { from: "2026-02-01", to: "2026-02-28" };

function flowOf(range: { from: string; to: string }): CashFlow {
  return cashFlowOf(ACCOUNTS, linesWithin(LINES, range), cashHeld(ACCOUNTS, linesBefore(LINES, range.from)));
}

function financing(flow: CashFlow): string {
  return flow.financing.map((row) => `${row.label} ${row.cents}`).join(", ");
}

/* The change of the cash accounts over a period, from the balance sheets
   at its two ends. */
function changeInCash(range: { from: string; to: string }): number {
  const before = balanceSheetOf(ACCOUNTS, linesBefore(LINES, range.from));
  const after = balanceSheetOf(ACCOUNTS, [...linesBefore(LINES, range.from), ...linesWithin(LINES, range)]);
  const cashOf = (rows: { label: string; cents: number }[]) => rows.find((row) => row.label === "Operating Bank")?.cents ?? 0;

  return cashOf(after.assets) - cashOf(before.assets);
}

function amounts(comparison: Comparison, label: string): string {
  const row = comparison.rows.find((each) => each.label === label);

  return (row?.cells ?? []).map((cell) => cell.amount).join(", ");
}

test("cash flow equity lines", () => {
  test("an equity account from 3900 holds earnings, and one below holds what owners paid in", () => {
    equal(ACCOUNTS.filter(isEarningsAccount).map((account) => account.name).join(", "), "Retained Earnings");
  });

  test("stock sold is proceeds, and the opening balance of retained earnings is an adjustment", () => {
    const flow = flowOf(DECEMBER);

    equal(financing(flow), "Proceeds from Preferred Stock 150000000, Adjustment to Retained Earnings -90174400");
    equal(flow.financingCents, 59825600);
  });

  test("an opening balance is not counted in net income", () => {
    const flow = flowOf(DECEMBER);

    equal(flow.netIncomeCents, -3000000);
    equal(flow.operatingCents, -3000000);
    equal(flow.netChangeCents, 56825600);
    equal(flow.closingCashCents, 56825600);
  });

  test("a distribution is a payment to owners", () => {
    const flow = flowOf(JANUARY);

    equal(financing(flow), "Payments to owners, Member Distributions -300000");
    equal(flow.adjustments.map((row) => `${row.label} ${row.cents}`).join(", "),
      "Change in First Harbor Business Card 9036 400000");
  });

  test("a month with no equity entry has no financing line", () => {
    const lines = LINES.filter((line) => line.accountId !== "paid" && line.postedOn !== "2026-01-25");
    const january = linesWithin(lines, JANUARY);
    const flow = cashFlowOf(ACCOUNTS, january, cashHeld(ACCOUNTS, linesBefore(lines, JANUARY.from)));

    equal(flow.financing.length, 0);
    equal(flow.financingCents, 0);
    equal(flow.netChangeCents, flow.netIncomeCents + 400000);
  });

  test("stock bought back is a payment to owners, and a correction of an earlier period is an adjustment", () => {
    equal(financing(flowOf(FEBRUARY)),
      "Payments to owners, Preferred Stock -1000000, Adjustment to Retained Earnings 50000");
  });

  test("in each month the sections sum to the change in the cash accounts", () => {
    let opening = 0;

    for (const range of [DECEMBER, JANUARY, FEBRUARY]) {
      const flow = flowOf(range);

      equal(flow.operatingCents + flow.investingCents + flow.financingCents, flow.netChangeCents);
      equal(flow.netChangeCents, changeInCash(range));
      equal(flow.openingCashCents, opening);
      equal(flow.openingCashCents + flow.netChangeCents, flow.closingCashCents);

      opening = flow.closingCashCents;
    }
  });

  test("the rows of the statement name each line under Financing", () => {
    const rows = cashRows(statementsOf(ACCOUNTS, LINES, DECEMBER).flow, DECEMBER);
    const at = rows.findIndex((row) => row.label === "Financing");

    equal(rows.slice(at, at + 4).map((row) => `${row.label} ${row.amount}`).join(" | "),
      "Financing  | Proceeds from Preferred Stock $1,500,000.00 | Adjustment to Retained Earnings ($901,744.00) | Cash from financing $598,256.00");
  });

  test("each row of a comparison adds up across to its total", () => {
    const cash = cashComparison(ACCOUNTS, LINES, "month");

    equal(cash.columns.map((column) => column.label).join(", "), "Dec 2025, Jan 2026, Feb 2026, Total");
    equal(amounts(cash, "Proceeds from Preferred Stock"), "$1,500,000, $0, $0, $1,500,000");
    equal(amounts(cash, "Payments to owners, Preferred Stock"), "$0, $0, ($10,000), ($10,000)");
    equal(amounts(cash, "Payments to owners, Member Distributions"), "$0, ($3,000), $0, ($3,000)");
    equal(amounts(cash, "Adjustment to Retained Earnings"), "($901,744), $0, $500, ($901,244)");
    equal(amounts(cash, "Cash from financing"), "$598,256, ($3,000), ($9,500), $585,756");
    equal(amounts(cash, "Net change in cash"), "$568,256, ($24,000), $20,500, $564,756");
  });
});
