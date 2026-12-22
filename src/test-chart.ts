import { configure } from "./configure";
import { NewAccount } from "./models";
import { addAccounts } from "./services";

/** A chart of accounts for the tests: a company that sells labour and parts. */
export const TEST_CHART: NewAccount[] = [
  { code: "1000", name: "Operating Bank", kind: "asset" },
  { code: "1050", name: "Stripe Balance", kind: "asset" },
  { code: "1100", name: "Accounts Receivable", kind: "asset" },
  { code: "2000", name: "Accounts Payable", kind: "liability" },
  { code: "2100", name: "Sales Tax Payable", kind: "liability" },
  { code: "2200", name: "Customer Deposits", kind: "liability" },
  { code: "3000", name: "Owner's Equity", kind: "equity" },
  { code: "4000", name: "Shop Labor", kind: "income" },
  { code: "4100", name: "Parts & Materials", kind: "income" },
  { code: "5000", name: "Cost of Parts", kind: "cogs" },
  { code: "5100", name: "Payment Processing Fees", kind: "cogs" },
  { code: "5200", name: "Outside Services", kind: "cogs" },
  { code: "6000", name: "Salaries & Wages", kind: "expense" },
  { code: "6100", name: "Payroll Taxes & Benefits", kind: "expense" },
  { code: "6200", name: "Software Subscriptions", kind: "expense" },
  { code: "6300", name: "Professional Fees", kind: "expense" },
  { code: "6400", name: "Office & Admin", kind: "expense" },
  { code: "6500", name: "Hangar Rent", kind: "expense" },
  { code: "6600", name: "Insurance", kind: "expense" },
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
