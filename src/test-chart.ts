import { Request, Response, db } from "@elements/app";
import { configure } from "./test-configure";
import { AccountKind, NewAccount } from "./models";
import { addAccounts, createTransaction, findAccount, findTransaction, post } from "./services";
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
  configure({}, { authorize: () => true });
  addAccounts(TEST_CHART);
}

/**
 * A request with a query and params, as a page's load function reads one.
 * originalUrl is the address the request came on, which a page offers the
 * links it draws as the way back to itself.
 */
export function request(
  query: Record<string, string> = {},
  params: Record<string, string> = {},
  originalUrl: string = "",
): Request {
  return { params, query, originalUrl } as unknown as Request;
}

/** A response nothing reads. */
export const RESPONSE = {} as unknown as Response;

/* The day a number of days after January 1, 2026. */
function dayOf2026(offset: number): string {
  return new Date(Date.UTC(2026, 0, 1 + offset)).toISOString().slice(0, 10);
}

/**
 * Posts a number of transactions over 2026, one every third day from
 * January 1 and round again after 360 days: a cash sale, a software bill paid from the
 * bank, an invoice not yet paid and parts bought on credit, in turn. The
 * amount of each is its own, so no two sums are equal by chance.
 *
 * @server
 */
export function postYear(count: number): void {
  const kinds = [
    ["1000", "4000"],
    ["6200", "1000"],
    ["1100", "4100"],
    ["5000", "2000"],
  ];

  for (let index = 0; index < count; index++) {
    const [debit, credit] = kinds[index % kinds.length];
    const cents = 10000 + index * 37;

    post({
      postedOn: dayOf2026((index * 3) % 360),
      memo: `Posting ${index}`,
      lines: [
        { code: debit, debitCents: cents, creditCents: 0 },
        { code: credit, debitCents: 0, creditCents: cents },
      ],
    });
  }
}

/**
 * Writes a draft that balances and is never posted: a debit to one account
 * and a credit to another. Returns its reference. No balance, statement or
 * page of posted entries may count it.
 *
 * @server
 */
export function writeDraft(postedOn: string, memo: string, debit: string, credit: string, cents: number): string {
  const reference = createTransaction(postedOn);
  const draft = findTransaction(reference);

  db.query`
    update accountingLedger.transactions
    set memo = ${memo}
    where id = ${draft.id}
  `;

  db.query`
    insert into accountingLedger.entries (
      transactionId,
      accountId,
      debitCents,
      creditCents
    ) values (
      ${draft.id},
      ${findAccount(debit).id},
      ${cents},
      0
    ), (
      ${draft.id},
      ${findAccount(credit).id},
      0,
      ${cents}
    )
  `;

  return reference;
}
