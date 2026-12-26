![The financial statements page: an income statement for the year to date, a chart of revenue and costs by month, and the balance sheet equation of assets, liabilities and equity.](.github/accounting-ledger.png)

# @elements/accounting-ledger

The books of a business: a double-entry general ledger with a chart of
accounts, journal entries, the income statement, balance sheet and cash flow
statement, and an import step that turns bank and payment processor
transactions into journal entries. Money is an integer number of cents.

Install [Elements](https://elements.dev), then add this package to your app:

```bash Terminal
elements install @elements/accounting-ledger
```

Or tell your agent to add `@elements/accounting-ledger` to your app.

## Integration

### Install

```bash Terminal
elements install @elements/accounting-ledger
```

### Config Keys

The package reads no config key.

### Setup

```ts setup/packages.ts
import * as auth from "@elements/auth";
import * as ledger from "@elements/accounting-ledger";
import { AccountingLedgerAction } from "@elements/accounting-ledger/models";

/** @server */
export function authorizeLedger(action: AccountingLedgerAction): boolean {
  switch (action) {
    case AccountingLedgerAction.Read:
    case AccountingLedgerAction.Post:
    case AccountingLedgerAction.Approve:
    case AccountingLedgerAction.ManageRules:
    case AccountingLedgerAction.Verify:
      auth.requireRoles(["finance"]);

      return true;

    case AccountingLedgerAction.ManageAccounts:
    case AccountingLedgerAction.Close:
      auth.requireRoles(["finance", "owner"]);

      return true;

    default:
      return false;
  }
}

ledger.configure({}, {
  authorize: authorizeLedger,
});
```

`authorize` is required. This one opens the books to a user with the
`finance` role of `@elements/auth`, and the chart of accounts and the close
to one who is also an `owner`.

The chart of accounts is rows the app adds in a migration of its own. The
books start with no account, and a posting adds none. The posting functions
find each account by its code, so the migration has at least these seven,
and any account the app posts to by code:

```sql app/migrations/20270104090000-chart-of-accounts.migration.sql
-- The chart of accounts the books start with.

insert into accountingLedger.accounts (
  code,
  name,
  kind
) values (
  '1010',
  'Checking',
  'asset'
), (
  '1050',
  'Payment Processor Balance',
  'asset'
), (
  '1100',
  'Accounts Receivable',
  'asset'
), (
  '2200',
  'Sales Tax Payable',
  'liability'
), (
  '2300',
  'Deferred Revenue',
  'liability'
), (
  '4000',
  'Sales',
  'income'
), (
  '5100',
  'Payment Processing Fees',
  'cogs'
)
on conflict (code) do nothing;
```

A posting function that finds no account at a role's code throws an error
that names `accounts.<role>`. In development, `sample` adds the accounts
its entries post to that the chart lacks (see Sample Data).

### Routes

The journal, the page of one transaction and the statements work by
themselves. A link to a page the app does not route is `null`.

```ts index.ts
import journal from "#app/pages/books/journal";
import transaction from "#app/pages/books/transaction";
import statements from "#app/pages/books/statements";

app.route("/books/journal", journal);
app.route("/books/transactions/:reference", transaction);
app.route("/books/statements", statements);
```

```ts app/pages/books/journal/index.ts
import { Request, Response } from "@elements/app";
import load from "@elements/accounting-ledger/pages/journal";
import html from "./template";

export default function route(req: Request, res: Response) {
  return new html({ data: load(req, res) });
}
```

```ehtml app/pages/books/journal/template.ehtml
import "./style.css";
import type { JournalData } from "@elements/accounting-ledger/pages/journal";
import { Journal } from "@elements/accounting-ledger/pages/journal/template";

<html lang="en" (data: JournalData)>
  <head><title>{data.title}</title></head>
  <body>
    <Journal {data} links={{ transaction: (reference) => `/books/transactions/${reference}` }} />
  </body>
</html>
```

```css app/pages/books/journal/style.css
@import "#app/shared/styles/page.css";
```

Every other page is written the same way: the import names the folder, and
the tag and data type are the folder name in PascalCase (`<Transaction>`,
`TransactionData`). Pages lists the `links` of each page. With these three
routes, `equation` is `null` on the transaction and statements pages.

### Menu

| Path | Label | Icon |
|---|---|---|
| `/books/journal` | Journal | `list-ordered` |
| `/books/statements` | Statements | `trending-up` |

### Hooks

The ledger needs no hook but `authorize`. Another package writes to the
books when the app calls `postPayment`, `postRefund`, `postPayout`,
`postReceipt` or `postInvoice` from that package's hook. Setup's migration
adds the accounts each one posts to, and API lists their codes. Any other entry is a
`post`. Each line is a debit or a credit with the other 0. `source` and
`sourceId` name the app's record: a second `post` of the same two writes
nothing and returns the first id. A hook that takes a record back reverses
the transaction `findPosting` gives for it, and a hook for a record whose
amounts changed calls `repost`.

```ts app/books/postings.ts
import * as ledger from "@elements/accounting-ledger";

/** @server */
export function postSale(saleId: string, day: string, memo: string, cents: number): string {
  return ledger.post({
    postedOn: day,
    memo,
    source: "sale",
    sourceId: saleId,
    lines: [
      { code: "1100", debitCents: cents, creditCents: 0 },
      { code: "4000", debitCents: 0, creditCents: cents },
    ],
  });
}
```

A bank package's hook calls `importTransactions` the same way (see API). The
optional hook is `classify`: see Hooks. `elements scaffold show services`
describes an app with `@elements/accounting-ledger`.

### Sample Data

`elements run app/scripts/sample.ts` posts a year of a small company's
entries to a development database: the accounts of the standard chart that
the entries post to and the chart lacks, the owner's capital, each month's
costs, five bank lines on the review page and two rules. The script prints
how many of each it wrote.

```ts app/scripts/sample.ts
import "../../setup";
import * as ledger from "@elements/accounting-ledger";

async function main(): Promise<void> {
  console.log(ledger.sample());
  process.exit(0);
}

main();
```

Everything an app must do is above. What follows is reference: read a section when you need it.

## Hooks

`configure(opts?: AccountingLedgerOptions, hooks?: AccountingLedgerHooks): void`.

| Hook | Type | When the ledger calls it |
|---|---|---|
| `authorize` | `(action: AccountingLedgerAction) => boolean \| Promise<boolean>` | First in every page's `load`, every `@rpc` function and every write to the `journal` LiveTable. Only `true` allows. Any other answer, or no hook, is a `ForbiddenError`. An error the hook throws is thrown on unchanged. With nobody signed in the ledger throws `AuthError`, which an app's guard sends to sign in, and does not call the hook. |
| `classify` | `(transaction: ImportedTransaction, accounts: Account[]) => Classification \| Promise<Classification>` | For an imported transaction no saved rule matches. The answer is `{ accountId, confidence, reason, newAccount? }`: an id from `accounts`, a confidence from 0 to 1, a sentence, and a `{ code, name, kind }` to create on approval. After a throw the import waits with no suggestion, and the error is written to the app's log. |

## Pages

`@elements/accounting-ledger/pages/<folder>` exports `load`, the data type
and the links type (`JournalLinks`). A member of `links` marked `?` accepts
`null`. An address in `links` has no query: the package writes the query
after it.

| Folder | Route | `links` members | Menu label, icon | Query `load` reads |
|---|---|---|---|---|
| `overview` | `/books` | `journal`, `statements`, `transaction` | Overview, `layout-dashboard` | |
| `journal` | in Integration | `transaction` | in Integration | `account`, `kinds`, `from`, `to`, `q`, `back`, `backText`, `effect=1`, `page`, `size` |
| `transaction` | in Integration | `journal`, `transaction`, `equation?` | | `back`, `backText`. Not found for an unknown `reference`. |
| `statements` | in Integration | `journal`, `equation?` | in Integration | `span`, `period` |
| `equation` | `/books/equation` | `journal`, `transaction` | Equation, `variable` | `from`, `to`, `account`, `q`, `view=expanded`, `page`, `at` |
| `accounts` | `/books/accounts` | `account?` | Accounts, `list` | |
| `account` | `/books/accounts/:code` | `accounts?`, `transaction` | | `page`. Not found for an unknown `code`. |
| `compare` | `/books/statements/compare` | `journal` | Compare, `move-horizontal` | `span`: `month` or `quarter` |
| `review` | `/books/review` | `rules?`, `equation?` | Pending Transactions, `inbox` | `page` |
| `rules` | `/books/rules` | `review?` | Rules, `list-checks` | `page` |
| `books-check` | `/books/check` | none: `<BooksCheck>` takes only `data` | Books Check, `check-circle` | |

A smaller template, for an app's own page, is imported from
`@elements/accounting-ledger/templates/<folder>`.

| Smaller template | Attributes |
|---|---|
| `<StatementTable>` in `statement-table` | `rows` from `incomeRows`, `balanceRows` or `cashRows`, `label`, `journal` (the address of the journal page). |
| `<ComparisonTable>` in `comparison-table` | `comparison` from `incomeComparisonOf`, `balanceComparisonOf` or `cashComparisonOf`, `label`, `journal`. |
| `<CashSources>` in `cash-sources` | `cash` from `cashSources`, `journal`. |
| `<EquationBand>` in `equation-band` | `amounts` from `equationTotals(day)`, `day`, `journal`, and optional `view`, `back`, `equation` and `class`. |
| `<EquationEffect>` in `equation-effect` | `effects` from `effectsOfSource`, `effectsOfSources` or `effectOfTransaction`, `links` (`{ transaction: (reference: string) => string; equation: string \| null }`), and optional `back` (`{ href, text }`), `transactionLink` and `empty`. It draws the effect of another package's record on the books. |

## API

Everything here is imported from `@elements/accounting-ledger`. The types,
the enums and the functions that only compute are also in
`@elements/accounting-ledger/models`, which browser code can import.

A day is a calendar day written `"2026-12-14"`, from `1900-01-01`
(`FIRST_BOOK_DAY`) to `2199-12-31` (`LAST_BOOK_DAY`). An id is a UUID, and a
reference is `TX-0001`. Balances, statements and pages count posted
transactions only.

Cash is the asset accounts below `1100`. An asset from `1500` is a long-term asset. An equity account
below `3900` holds what owners paid in and took out, which the cash flow
statement lists under Financing. An equity account from `3900` holds
earnings kept and opening balances.

A parameter with no type below is a `string` or the type the row names.

| Posting and accounts | Result | Access |
|---|---|---|
| `post(posting: Posting): string` | Posts a transaction at once and returns its id. `Posting` is `{ postedOn, memo, lines, source?, sourceId? }` and a line is `{ code, debitCents, creditCents }`. Throws when debits and credits differ, and when the day is in a closed period. | the caller authorizes |
| `reverse(transactionId, options?: { postedOn?, memo? }): string` | Posts the reversal and returns its id. A posted transaction is never changed or deleted. Reversing a second time returns the first reversal. | the caller authorizes |
| `findPosting(source, sourceId): Transaction \| undefined` | The posted transaction that holds a source record now, or `undefined` when none was posted or it was reversed. A hook that voids a record passes its `id` to `reverse`. | the caller authorizes |
| `repost(posting: Posting): string` | Posts a record whose amounts changed: reverses the transaction `findPosting` gives for the posting's `source` and `sourceId` and posts the new lines, in one database transaction, and returns the new id. The same day and lines again write nothing. `findPosting` and `effectsOfSource` find the new transaction by the same `sourceId`. | the caller authorizes |
| `closeBooks(through): string`, `reopenBooks(through?): string \| null`, `closedThrough(): string \| null` | Close the books through a day, move that day back or open every period, and read the day. A reversal, a correction or an import dated in a closed period is dated the first open day. | the caller authorizes |
| `addStandardChart(): number` | Adds the accounts of `STANDARD_CHART` whose codes the chart lacks and returns how many it added. An account whose code exists keeps its name and kind. It is for a script run with `elements run` or a test, which calls it in its body. `sample` calls it. An app's own chart is the migration of Setup. | the caller authorizes |
| `addAccounts(accounts: NewAccount[]): void` | Adds accounts, each `{ code, name, kind }`, with a code of four digits. An account whose code exists takes the new name and kind. | the caller authorizes |
| `listAccounts(): Account[]`, `findAccount(code): Account`, `findAccountById(id): Account` | Read the chart. An `Account` is `{ id, code, name, kind }`. The two finders throw when no account matches. | the caller authorizes |
| `accountBalances(): AccountBalance[]`, `ledgerBalance(code, asOf): number` | Each account with its entry count and balance, and one account's balance at the end of a day. | the caller authorizes |
| `findTransaction(reference): Transaction` | One transaction with its status. | the caller authorizes |
| `journalEntries(range?: { from?, to? }): JournalLine[]` | The lines of the posted transactions of a period. | the caller authorizes |
| `journal` | The `LiveTable<JournalLine>` the pages write drafts through. | checks access itself |
| `verify(): VerifyReport` | Tests every rule of the books against the stored rows and writes nothing. The report has `ok` and a list of `checks`. | the caller authorizes |
| `sample(options?: { months?, today? }): SampleCounts` | Posts the sample entries of Integration: `months` calendar months (12 when left out) up to `today`. Returns the counts `{ accounts, rules, transactions, pendingImports }`, each 0 on a second call. It posts no sale, payment, invoice or pay run, and throws `ForbiddenError` on a deploy machine. | the caller authorizes |
| `journalWindow`, `journalTotals`, `latestTransactions`, `accountRegister`, `accountBalanceOnDays`, `firstEntryOn`, `postedSpan`, `incomeRows`, `balanceRows`, `cashRows` | The reads the package's pages make. | the caller authorizes |

A hook of another package calls a posting function with that package's
record:

```ts setup/packages.ts
onPaid: (payment) => {
  ledger.postPayment({
    source: "billing.payment",
    sourceId: payment.id,
    postedOn: payment.occurredAt.toISOString().slice(0, 10),
    memo: payment.description ?? "Payment",
    grossCents: payment.grossCents,
    feeCents: payment.feeCents,
    taxCents: payment.taxCents,
  });
},
```

Each function takes `{ source, sourceId, postedOn, memo, accounts? }` with
the amounts its row names, in cents. Each posts through `post` and returns
the `Transaction`:
`{ id, reference, postedOn, memo, status, reverses, reversedBy }`. An amount
left out is 0, and a line of 0 cents is not posted. A function throws when a
line would be negative, such as a fee larger than the payment.

| Function | Debits | Credits | Access |
|---|---|---|---|
| `postPayment(payment: PaymentPosting): Transaction` with `grossCents`, `feeCents?`, `taxCents?`, `shippingCents?`, `for?` | `processor`: gross less fee. `fees`: fee. | The account of `for`: gross less tax and shipping. `shipping`: shipping. `salesTax`: tax. | the caller authorizes |
| `postRefund(refund: RefundPosting): Transaction` with `amountCents`, `feeRefundedCents?`, `taxCents?`, `shippingCents?`, `for?` | `refunds` when the call names one, or the account of `for`: amount less tax and shipping. `shipping`: shipping. `salesTax`: tax. | `processor`: amount less the fee refunded. `fees`: the fee refunded. | the caller authorizes |
| `postPayout(payout: PayoutPosting): Transaction` with `amountCents`, `feeCents?` | `bank`: amount. `fees`: fee. | `processor`: amount plus fee. | the caller authorizes |
| `postReceipt(receipt: ReceiptPosting): Transaction` with `amountCents` | `bank`: amount. | `receivable`: amount. | the caller authorizes |
| `postInvoice(invoice: InvoicePosting): Transaction` with `amountCents`, `taxCents?` | `receivable`: amount. | `revenue`: amount less tax. `salesTax`: tax. | the caller authorizes |

`for` is a `PaymentFor`: `Revenue` (the default) credits `revenue`,
`DeferredRevenue` credits `deferredRevenue`, and `Receivable` credits
`receivable`. A refund takes the `for` of its payment. `reverse` with the
`id` of an invoice's transaction voids the invoice.

A name in the Debits and Credits columns is a member of `accounts`, a
`PostingAccounts`. A call names an account by its code or its id, such as
`accounts: { bank: "1090" }`. A member left out is the account with the code
below, which is `POSTING_ACCOUNTS`. A function throws when the chart has no
such account, or the account is of another kind, and the error names the
member, such as `accounts.bank`. No function adds an account. An app with
its own chart passes its account for each member: one of these codes on a
different account of the same kind is posted to with no error.

| `accounts` member | Code when left out | Kind of account |
|---|---|---|
| `bank` | `1010` | Asset |
| `processor` | `1050` | Asset |
| `receivable` | `1100` | Asset |
| `salesTax` | `2200` | Liability |
| `deferredRevenue` | `2300` | Liability |
| `revenue` | `4000` | Revenue |
| `fees` | `5100` | Cost of sales or operating cost |
| `shipping` | none: a call with `shippingCents` names it | Revenue |
| `refunds` | none: the account of `for` | Revenue |

| Statements and cash | Result | Access |
|---|---|---|
| `incomeStatement(range: DateRange): IncomeStatement` | Revenue, cost of sales, operating costs and net income of a period. A `DateRange` is `{ from: "2026-01-01", to: "2026-12-31" }`, both days counted. | the caller authorizes |
| `balanceSheet(asOf: string): BalanceSheet` | Assets, liabilities and equity at the end of a day. Equity ends with the line "Net income to date" (`NET_INCOME_TO_DATE`). | the caller authorizes |
| `cashFlow(range: DateRange): CashFlow` | The cash flow statement of a period by the indirect method. | the caller authorizes |
| `statements(range?)`, `accountSums(range?)`, `accountSumsByMonth(range?)` | The three statements from one query, and the sums they are built from. | the caller authorizes |
| `cashOn(day): number`, `cashOnDays(range?)`, `cashByMonth({ from, to })`, `cashAccounts()` | Cash at the end of a day, of each day, the cash in and out of each month, and the accounts that hold cash. | the caller authorizes |
| `cashSources(range, back?)` | The sources and uses of cash, for `<CashSources>`. | the caller authorizes |
| `unpostedImportCents(): number` | The sum of the imports that wait. | the caller authorizes |

| Equation | Result | Access |
|---|---|---|
| `equationRows(query?: EquationQuery): EquationWindow` | One page of the accounting equation worksheet. The query is `{ from?, to?, account?, search?, page? }`. | the caller authorizes |
| `equationTotals(asOf?): EquationAmounts` | The balance of each part of the equation at the end of a day. `equationDifferenceCents(amounts)` is 0 when assets equal liabilities plus equity. | the caller authorizes |
| `effectsOfSource(source, sourceId): TransactionEffect[]` | The change the posted transaction of one source record made to each part of the equation, with the transaction that reverses it. | the caller authorizes |
| `effectsOfSources(records: SourceRecord[]): TransactionEffect[]` | The same for several records, each `{ source, sourceId }`, oldest first. | the caller authorizes |
| `effectOfTransaction(id): TransactionEffect`, `effectOfLines(accounts, lines)`, `netEffect(effects)` | The effect of one transaction, of lines a page holds, and the sum of several effects. | the caller authorizes |

| Imports and rules | Result | Access |
|---|---|---|
| `importTransaction(transaction: ImportedTransaction): ImportResult` | Imports `{ source, sourceId, postedOn, description, amountCents, cashAccountId? or cashAccountCode? }`. A negative amount is money that left the cash account. The result is `{ status: ImportOutcome, transactionId?, importId? }`. A source record imported before is `duplicate`. The rule with the longest matching pattern posts the entry at once, to an account other than the import's cash account. Any other import posts nothing until `approveImport`. | the caller authorizes |
| `importTransactions(transactions, options?: { classify?: boolean }): ImportResult[]` | Imports several in one database transaction, then calls `classify` for each row no rule matched. With `{ classify: false }` those rows are stored as `pending`. | the caller authorizes |
| `classifyPending(limit = 50): number` | Classifies up to `limit` pending rows and returns the count. A job calls it until it returns 0. | the caller authorizes |
| `findImport(source, sourceId): ImportState \| undefined` | The import of a source record. | the caller authorizes |
| `correctImport(source, sourceId, change: { postedOn?, description?, amountCents? }): ImportState` | Applies a change the bank reported. A posted import is reversed and posted again with the new amount. | the caller authorizes |
| `withdrawImport(source, sourceId): ImportState` | Sets the status `withdrawn` and reverses the import's transaction when it was posted. | the caller authorizes |
| `listPendingImports(limit?, offset?)`, `countPendingImports()`, `listPendingImportsPage(page?)` | The imports that wait, oldest first. | the caller authorizes |
| `listRules()`, `listRulesPage(page?)`, `matchRule(description)`, `addRules(rules): number` | Read the rules, find the rule that matches a description, and add rules by account code. A `NewRule` is `{ pattern: "ACME HOSTING", code: "6000", kind?: RuleKind }`. | the caller authorizes |
| `derivePattern(description): string` | The description with its dates, trailing reference numbers and card digits removed. | reads no data |

| `@rpc` function | Result | Access |
|---|---|---|
| `createTransaction(postedOn?): string` | Starts a draft and returns its reference. | checks access itself |
| `saveTransaction(transaction): void` | Saves a draft's date and memo. | checks access itself |
| `postTransaction(transactionId): Transaction`, `discardTransaction(transactionId): void` | Post a draft whose lines balance, or delete a draft. | checks access itself |
| `reverseTransaction(transactionId): string`, `reenterTransaction(transactionId): string` | Reverse a posted transaction and return the reversal's reference. The second also starts a draft with the same lines and returns the draft's reference. | checks access itself |
| `journalPage`, `refreshEquation`, `journalExport(filter): string` | Read a page of the journal or of the equation worksheet again, and every posted line of a filter as CSV text. | checks access itself |
| `saveAccount(account): Account`, `saveChart(accounts): Account[]` | Add or change one account, or save a chart in one call. A `SavedAccount` is `{ id?, code, name, kind }`. | checks access itself |
| `approveImport(importId, approval?): Approved` | Posts one import. `Approval` is `{ accountId?, createNewAccount?, pattern? }`. The account is any but the import's cash account. An account that differs from the suggestion adds a rule for a pattern that has none, which also asks for `ManageRules`. | checks access itself |
| `approveImports(importIds): Approved[]`, `approveAtOrAbove(confidence): Approved[]` | Post several imports to their suggested accounts. `confidence` is a number from 0 to 1. | checks access itself |
| `saveRule(rule): Rule`, `deleteRule(id): void` | Add, change or delete a rule. A `SavedRule` is `{ id?, pattern, kind?, accountId }`. | checks access itself |
| `closeBooksThrough(through)`, `reopenBooksThrough(through?)`, `checkBooks()` | The `@rpc` forms of `closeBooks`, `reopenBooks` and `verify`. | checks access itself |

## Permissions

The Access column of API says who checks access for each function. Every
page's `load` checks access itself.

| `AccountingLedgerAction` | Functions that pass it to `authorize` |
|---|---|
| `Read` | The `load` of every page but `books-check`, `journalPage`, `journalExport`, `refreshEquation` |
| `Post` | The six `@rpc` functions named `...Transaction`, and each write to the `journal` LiveTable |
| `ManageAccounts` | `saveAccount`, `saveChart`, which returns the chart and so asks for `Read` too |
| `Approve` | The three `approve...` functions |
| `ManageRules` | `saveRule`, `deleteRule`, and `approveImport` when it adds a rule |
| `Verify` | The `load` of the `books-check` page, `checkBooks` |
| `Close` | `closeBooksThrough`, `reopenBooksThrough` |

## Tables

Schema `accountingLedger`. Every table has `id` (a UUID), `createdAt` and
`updatedAt`. `source` and `sourceId` have no foreign key. An account that
has an entry, a rule or an import cannot be deleted, and one that has an
entry keeps its kind and its side of the codes `1100`, `1500` and, for
equity, `3900`.

| Table | Columns |
|---|---|
| `accounts` | `code` (unique), `name`, `kind` |
| `books` | One row: `closedThroughOn`, `closedAt` |
| `transactions` | `postedOn`, `reference` (unique), `memo`, `status`, `source` with `sourceId` (both null or both set, unique together), `reversesId` |
| `entries` | `transactionId` (deleted with a draft), `accountId`, `debitCents`, `creditCents` |
| `rules` | `pattern` (unique without regard to case), `kind`, `accountId` |
| `imports` | `source` and `sourceId` (unique together), `postedOn`, `description`, `amountCents`, `cashAccountId`, `status`, `accountId`, `confidence`, `reason`, `newAccountCode`, `newAccountName`, `newAccountKind`, `transactionId` |

## Values

| Column | TypeScript `enum` | Values |
|---|---|---|
| `accounts.kind`, `imports.newAccountKind` | `AccountKind` | `asset`, `liability`, `equity`, `income`, `cogs`, `expense` |
| `transactions.status` | `TransactionStatus` | `draft`, `posted` |
| `rules.kind` | `RuleKind` | `contains`, `exact` |
| `imports.status` | `ImportStatus` | `pending`, `review`, `posted`, `withdrawn` |
| not a column | `ImportOutcome` | `posted`, `review`, `duplicate` |

## Tests

`INVARIANTS.md` lists
each rule of the books with the constraint and the tests that prove it.
