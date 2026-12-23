import { configure } from "./configure";
import { AccountKind, NewAccount } from "./models";
import { addAccounts } from "./services";

/** A chart of accounts for the tests: a company that sells labour and parts. */
export const TEST_CHART: NewAccount[] = [
  { code: "1000", name: "Operating Bank", kind: AccountKind.Asset },
  { code: "1050", name: "Stripe Balance", kind: AccountKind.Asset },
  { code: "1100", name: "Accounts Receivable", kind: AccountKind.Asset },
  { code: "2000", name: "Accounts Payable", kind: AccountKind.Liability },
  { code: "2100", name: "Sales Tax Payable", kind: AccountKind.Liability },
  { code: "2200", name: "Customer Deposits", kind: AccountKind.Liability },
  { code: "3000", name: "Owner's Equity", kind: AccountKind.Equity },
  { code: "4000", name: "Shop Labor", kind: AccountKind.Income },
  { code: "4100", name: "Parts & Materials", kind: AccountKind.Income },
  { code: "5000", name: "Cost of Parts", kind: AccountKind.Cogs },
  { code: "5100", name: "Payment Processing Fees", kind: AccountKind.Cogs },
  { code: "5200", name: "Outside Services", kind: AccountKind.Cogs },
  { code: "6000", name: "Salaries & Wages", kind: AccountKind.Expense },
  { code: "6100", name: "Payroll Taxes & Benefits", kind: AccountKind.Expense },
  { code: "6200", name: "Software Subscriptions", kind: AccountKind.Expense },
  { code: "6300", name: "Professional Fees", kind: AccountKind.Expense },
  { code: "6400", name: "Office & Admin", kind: AccountKind.Expense },
  { code: "6500", name: "Hangar Rent", kind: AccountKind.Expense },
  { code: "6600", name: "Insurance", kind: AccountKind.Expense },
];

/**
 * Adds the test chart, and configures the ledger with an authorize hook that
 * allows every call. A test runs in a transaction that rolls back, so each
 * test that reads accounts calls this first.
 *
 * @server
 */
export function seedChart(): void {
  configure({}, { authorize: () => {} });
  addAccounts(TEST_CHART);
}
