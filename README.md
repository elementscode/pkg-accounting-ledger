# @elements/accounting-ledger

The books of a business, for bookkeeping and accounting: a double-entry general ledger for an Elements app. The package adds a chart of
accounts, journal entries, the income statement, balance sheet and cash flow
statement, and an import step that turns bank and payment processor
transactions into journal entries. Money is stored as an integer number of cents.

## Integration

### Install

```bash Terminal
elements install @elements/accounting-ledger
```

### Config Keys

The package reads no config key.

### Setup

```ts setup/packages.ts
import { session } from "@elements/app";
import * as ledger from "@elements/accounting-ledger";

ledger.configure({}, {
  authorize: () => session.isLoggedIn(),
});
```

This `authorize` allows every action to a signed-in person. The books start
with no accounts: `elements run app/scripts/chart.ts` runs this program
once. An account code is four digits.

```ts app/scripts/chart.ts
import { Services } from "@elements/app";
import config from "#config";
import * as ledger from "@elements/accounting-ledger";
import { AccountKind } from "@elements/accounting-ledger/models";

Services.start(config);

function main(): void {
  ledger.addAccounts([
    { code: "1010", name: "Checking", kind: AccountKind.Asset },
    { code: "1100", name: "Accounts Receivable", kind: AccountKind.Asset },
    { code: "3000", name: "Owner's Capital", kind: AccountKind.Equity },
    { code: "4000", name: "Sales", kind: AccountKind.Income },
    { code: "6000", name: "Operating Costs", kind: AccountKind.Expense },
  ]);
}

main();
```

### Routes

These three pages work by themselves: the journal, the page of one
transaction and the statements. A link to a page the app does not route is
`null`. `app/shared/styles/page.css` is a file of every new app.

```ts app/pages/books/journal/index.ts
import { Request, Response } from "@elements/app";
import load from "@elements/accounting-ledger/pages/journal";
import html from "./template";

export default function route(req: Request, res: Response) {
  return new html({ data: load(req, res) });
}
```

```ehtml app/pages/books/journal/template.ehtml
import "#app/shared/styles/page.css";
import type { JournalData } from "@elements/accounting-ledger/pages/journal";
import { Journal } from "@elements/accounting-ledger/pages/journal/template";

<html lang="en" (data: JournalData)>
  <head><title>{data.title}</title></head>
  <body>
    <Journal {data} links={{ transaction: (reference) => `/books/transactions/${reference}` }} />
  </body>
</html>
```

The `index.ts` of the other two pages is the journal's, with `transaction`
or `statements` in place of `journal` in the import.

```ehtml app/pages/books/transaction/template.ehtml
import "#app/shared/styles/page.css";
import type { TransactionData } from "@elements/accounting-ledger/pages/transaction";
import { Transaction } from "@elements/accounting-ledger/pages/transaction/template";

<html lang="en" (data: TransactionData)>
  <head><title>{data.title}</title></head>
  <body>
    <Transaction
      {data}
      links={{
        journal: "/books/journal",
        transaction: (reference) => `/books/transactions/${reference}`,
        equation: null,
      }}
    />
  </body>
</html>
```

```ehtml app/pages/books/statements/template.ehtml
import "#app/shared/styles/page.css";
import type { StatementsData } from "@elements/accounting-ledger/pages/statements";
import { Statements } from "@elements/accounting-ledger/pages/statements/template";

<html lang="en" (data: StatementsData)>
  <head><title>{data.title}</title></head>
  <body>
    <Statements {data} links={{ journal: "/books/journal", equation: null }} />
  </body>
</html>
```

```ts index.ts
import journal from "#app/pages/books/journal";
import transaction from "#app/pages/books/transaction";
import statements from "#app/pages/books/statements";

app.route("/books/journal", journal);
app.route("/books/transactions/:reference", transaction);
app.route("/books/statements", statements);
```

The other eight pages are written the same way: the import names the
folder, and the tag is the folder name in PascalCase (`<BooksCheck>`,
`BooksCheckData`). A member marked `?` accepts `null`.

| Folder | Route line | `links` members | The `null` it replaces |
|---|---|---|---|
| `equation` | `app.route("/books/equation", equation);` | `journal`, `transaction` | `equation` on the transaction, statements and review pages |
| `accounts` | `app.route("/books/accounts", accounts);` | `account?` | `accounts` on the account page |
| `account` | `app.route("/books/accounts/:code", account);` | `accounts?`, `transaction` | `account` on the accounts page |
| `overview` | `app.route("/books", overview);` | `journal`, `statements`, `transaction` | |
| `compare` | `app.route("/books/statements/compare", compare);` | `journal` | |
| `review` | `app.route("/books/review", review);` | `rules?`, `equation?` | `review` on the rules page |
| `rules` | `app.route("/books/rules", rules);` | `review?` | `rules` on the review page |
| `books-check` | `app.route("/books/check", booksCheck);` | none: `<BooksCheck>` takes only `data` | |

### Menu

| Path | Label | Icon |
|---|---|---|
| `/books/journal` | Journal | `list-ordered` |
| `/books/statements` | Statements | `trending-up` |

### Hooks

The ledger needs no hook but `authorize`. Another package writes to the
books when the app calls `post` from that package's hook, such as `onIssued`
of `@elements/accounting-invoices`. `post` takes a `Posting`, whose lines
are each a `PostedLine`, and returns the transaction's id, a UUID. A bank
package's hook calls `importTransactions` the same way (see API).

```ts
interface Posting {
  postedOn: string;     // a calendar day, "2026-12-14"
  memo: string;
  lines: PostedLine[];  // the debits and the credits sum to the same cents
  source?: string;      // with sourceId, names the app's record in any text:
  sourceId?: string;    // a second post of the same two writes nothing
}

interface PostedLine {
  code: string;         // the four digit code of an account of the chart
  debitCents: number;   // a line is a debit or a credit: the other is 0
  creditCents: number;
}
```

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

`elements scaffold show services` describes the services scaffold, which uses
this package in `setup/packages.ts` and
`app/pages/books/journal/template.ehtml`.

## Exports

| Import | What it has |
|---|---|
| `@elements/accounting-ledger` | `configure` and every function and type under API. |
| `@elements/accounting-ledger/models` | The types, the enums and the functions that only compute. Browser code can import it. |
| `@elements/accounting-ledger/pages/<folder>` | A page's `load(req, res)`, its data type and its links type. |
| `@elements/accounting-ledger/pages/<folder>/template` | The page's template. |
| `@elements/accounting-ledger/templates/<folder>` | A smaller template for an app's own page. |

## Hooks

| Hook | Type | When the ledger calls it |
|---|---|---|
| `authorize` | `(action: AccountingLedgerAction) => boolean \| Promise<boolean>` | First in every page's `load`, every `@rpc` function and every write to the `journal` LiveTable. Only `true` allows. Any other answer, or no hook, is a `ForbiddenError`. An error the hook throws, such as `AuthError`, is thrown on unchanged. |
| `classify` | `(transaction: ImportedTransaction, accounts: Account[]) => Classification \| Promise<Classification>` | For an imported transaction no saved rule matches. An `ImportedTransaction` is `{ source, sourceId, postedOn, description, amountCents }` and an `Account` is `{ id, code, name, kind }`. The answer is `{ accountId, confidence, reason, newAccount? }`: an id from `accounts`, a confidence from 0 to 1, a sentence a person reads, and a `{ code, name, kind }` to create when a person approves it. The hook posts nothing, whatever its confidence. The import then waits on the review page with the suggestion. A throw stores the error message as the reason. |

## Pages

Every `load` returns `title`, which the template writes as its `<h1>`.

| Folder | Menu label | Icon | What `load` reads |
|---|---|---|---|
| `overview` | Overview | `layout-dashboard` | Nothing from the request. |
| `journal` | Journal | `list-ordered` | The query `account`, `kinds`, `from`, `to`, `q` for a search, `back` with `backText` for the link back, `effect=1` for the equation columns, `page` for the page of entries, counted from 1, and `size` for the entries on a page. One page is 50 entries, the lines of the drafts first and then the posted lines, newest first. |
| `equation` | Equation | `variable` | The query `from`, `to`, `account`, `q`, `view=expanded`, `page`, and `at`, the reference of a transaction whose row the page opens at. One page is 50 transactions, oldest first. |
| `transaction` | | | `req.params.reference`, and the query `back` with `backText`. Not found when no transaction has the reference. |
| `accounts` | Accounts | `list` | Nothing from the request. |
| `account` | | | `req.params.code` and the query `page`. One page is 100 entries. Not found when no account has the code. |
| `statements` | Statements | `trending-up` | The query `span` and `period`. |
| `compare` | Compare | `move-horizontal` | The query `span`: `month` or `quarter`. |
| `review` | Pending Transactions | `inbox` | The query `page`. One page is 50 waiting imports, oldest first. |
| `rules` | Rules | `list-checks` | The query `page`. One page is 50 rules. |
| `books-check` | Books Check | `check-circle` | Nothing from the request. It runs `verify()`. |

An address in `links` has no query. The package writes a query after it:
the journal's filter after `journal`, the row to open after `equation`, and
the link back after `transaction(reference)`.

| Smaller template | Attributes |
|---|---|
| `statement-table`, `<StatementTable>` | `rows` from `incomeRows`, `balanceRows` or `cashRows`, `label`, `journal` (the address of the journal page). |
| `comparison-table`, `<ComparisonTable>` | `comparison` from `incomeComparisonOf`, `balanceComparisonOf` or `cashComparisonOf`, `label`, `journal`. |
| `cash-sources`, `<CashSources>` | `cash` from `cashSources`, `journal`. |
| `equation-band`, `<EquationBand>` | `amounts` from `equationTotals(day)`, `day`, `journal`, and optional `view`, `back`, `equation` (the address of the equation page) and `class`. |
| `equation-effect`, `<EquationEffect>` | `effects` from `effectsOfSource`, `effectsOfSources` or `effectOfTransaction`, `links` (`{ transaction: (reference: string) => string; equation: string \| null }`), and optional `back` (`{ href, text }`, the page the template is on), `transactionLink` and `empty`. It draws what a record of another package did to the books on that record's page. |

## Configuration

`configure(opts?: AccountingLedgerOptions, hooks?: AccountingLedgerHooks): void`.
The ledger has no option.

## API

A day is a calendar day written `"2026-12-14"`. An amount is an integer
count of cents. An id is a UUID, and a reference is `TX-0001`. Balances,
statements and pages count posted transactions only. Cash is the posted
balance of the asset accounts whose code is below `1100`, and an asset
whose code is `1500` or above is a long-term asset. An equity account
whose code is below `3900` holds what owners paid in and took out, which
the cash flow statement lists under Financing as `Proceeds from Preferred
Stock` or `Payments to owners, Member Distributions`. An equity account
from `3900` holds earnings kept and opening balances, and an entry posted
to one is listed as `Adjustment to Retained Earnings`.

| Posting and accounts | What it does |
|---|---|
| `post(posting: Posting): string` | Posts a transaction and returns its id. `Posting` is `{ postedOn, memo, lines, source?, sourceId? }` and each of `lines` is a `PostedLine`, `{ code, debitCents, creditCents }`. A balanced pair: `{ code: "1100", debitCents: 12500, creditCents: 0 }` and `{ code: "4000", debitCents: 0, creditCents: 12500 }`. It throws when debits and credits differ, and when the day is in a closed period. The transaction is posted at once, with no draft and no approval, and `post` adds no account: each `code` is already in the chart. |
| `reverse(transactionId: string, options?: { postedOn?: string; memo?: string }): string` | Posts the reversal of a posted transaction and returns its id. A posted transaction is never changed or deleted. Reversing a second time returns the first reversal. |
| `closeBooks(through: string): string`, `reopenBooks(through?: string): string \| null`, `closedThrough(): string \| null` | Close the books through a day, move that day back or open every period, and read the day. A reversal, a correction or an import dated in a closed period is dated the first open day. |
| `addAccounts(accounts: NewAccount[]): void` | Adds accounts. A `NewAccount` is `{ code: "1010", name: "Checking", kind: AccountKind.Asset }`. An account whose code exists takes the new name and kind. |
| `listAccounts(): Account[]`, `findAccount(code: string): Account`, `findAccountById(id: string): Account` | Read the chart of accounts. The two finders throw when no account matches. |
| `accountBalances(): AccountBalance[]`, `ledgerBalance(code: string, asOf: string): number` | Each account with its entry count and balance, and one account's balance at the end of a day. |
| `findTransaction(reference: string): Transaction` | One transaction with its status. |
| `journalEntries(range?: { from?: string; to?: string }): JournalLine[]` | The lines of the posted transactions of a period. |
| `journalWindow(filter: JournalFilter, first?: number, count?: number): JournalLine[]`, `journalTotals(filter)` | Up to `count` posted lines a filter shows after the first `first` of them, newest first, and the count and sums of every line. |
| `journal` | The `LiveTable<JournalLine>` the pages write drafts through. |
| `verify(): VerifyReport` | Tests every rule of the books against the stored rows and writes nothing. The report has `ok` and, for each check, `id`, `title`, `ok`, `failures` and the first twenty `ids` that fail. |

| Statements and cash | What it returns |
|---|---|
| `incomeStatement(range: DateRange): IncomeStatement` | Revenue, cost of sales, operating costs and net income of a period. A `DateRange` is `{ from: "2026-01-01", to: "2026-12-31" }`, both days counted. |
| `balanceSheet(asOf: string): BalanceSheet` | Assets, liabilities and equity at the end of a day. Equity ends with the line "Net income to date" (`NET_INCOME_TO_DATE`). |
| `cashFlow(range: DateRange): CashFlow` | The cash flow statement of a period by the indirect method. |
| `statements(range?)`, `accountSums(range?)`, `accountSumsByMonth(range?)` | The three statements from one query, and the sums they are built from. |
| `incomeRows`, `balanceRows`, `cashRows` | A statement as the rows `<StatementTable>` prints. |
| `cashOn(day: string): number`, `cashOnDays(range?)`, `cashByMonth({ from, to })`, `cashAccounts()` | Cash at the end of a day, of each day, the cash in and out of each month, and the accounts that hold cash. |
| `cashSources(range, back?)` | Where cash came from and where it went, for `<CashSources>`. |
| `unpostedImportCents(): number` | The sum of the imports that wait, which a bank counts and the books do not yet. |
| `firstEntryOn(): string \| null`, `postedSpan()` | The first posted day, and the first and last posted day with the count of posted transactions. |
| `latestTransactions(count)`, `accountRegister(account, page)`, `accountBalanceOnDays(account, range?)` | The rows the overview and account pages read. |

| Equation | What it returns |
|---|---|
| `equationRows(query?: EquationQuery): EquationWindow` | One page of the accounting equation worksheet. The query is `{ from?, to?, account?, search?, page? }`. |
| `equationTotals(asOf?: string): EquationAmounts` | The balance of each part of the equation at the end of a day. `equationDifferenceCents(amounts)` is 0 when assets equal liabilities plus equity. |
| `effectsOfSource(source: string, sourceId: string): TransactionEffect[]` | What the posted transaction of one source record changed each part of the equation by, with the transaction that reverses it. |
| `effectsOfSources(records: SourceRecord[]): TransactionEffect[]` | The same for several records, each `{ source, sourceId }`, oldest first. |
| `effectOfTransaction(id: string): TransactionEffect`, `effectOfLines(accounts, lines)`, `netEffect(effects)` | The effect of one transaction, of lines a page holds, and the sum of several effects. |

| Imports and rules | What it does |
|---|---|
| `importTransaction(transaction: ImportedTransaction): ImportResult` | Imports one transaction: `{ source, sourceId, postedOn, description, amountCents, cashAccountId? or cashAccountCode? }`. A negative amount is money that left the cash account. The result is `{ status: ImportOutcome, transactionId?, importId? }`. A source record imported before is `duplicate`. A matching rule posts the entry at once, and the longest matching pattern is used. An import no rule matches posts nothing until `approveImport` approves it. |
| `importTransactions(transactions: ImportedTransaction[], options?: { classify?: boolean }): ImportResult[]` | Imports several in one database transaction, then calls `classify` for each row no rule matched. With `{ classify: false }` those rows are stored as `pending`. |
| `classifyPending(limit = 50): number` | Classifies up to `limit` pending rows and returns how many. A job calls it until it returns 0. |
| `findImport(source: string, sourceId: string): ImportState \| undefined` | The import of a source record. |
| `correctImport(source, sourceId, change: { postedOn?, description?, amountCents? }): ImportState` | Applies a change the bank reported. A posted import is reversed and posted again with the new amount. |
| `withdrawImport(source, sourceId): ImportState` | Gives the import the status `withdrawn` and reverses its transaction when it was posted. |
| `listPendingImports(limit?, offset?)`, `countPendingImports()`, `listPendingImportsPage(page?)` | The imports that wait, oldest first. |
| `listRules()`, `listRulesPage(page?)`, `matchRule(description: string)`, `addRules(rules: NewRule[]): number` | Read the rules, find the rule that matches a description, and add rules by account code. A `NewRule` is `{ pattern: "ACME HOSTING", code: "6000", kind?: RuleKind }`. |
| `derivePattern(description: string): string` | The description with its dates, trailing reference numbers and card digits removed. |

| `@rpc` function | What it does |
|---|---|
| `createTransaction(postedOn?: string): string` | Starts a draft and returns its reference. |
| `saveTransaction(transaction: Transaction): void` | Saves a draft's date and memo. |
| `postTransaction(transactionId: string): Transaction`, `discardTransaction(transactionId: string): void` | Post a draft whose lines balance, or delete a draft. |
| `reverseTransaction(transactionId: string): string`, `reenterTransaction(transactionId: string): string` | Reverse a posted transaction and return the reversal's reference. The second also starts a draft with the same lines and returns the draft's reference. |
| `journalPage`, `refreshEquation` | Read a page of the journal or of the equation worksheet again. |
| `journalExport(filter: JournalFilter): string` | Every posted line a filter shows as the text of a CSV file, in the order of the journal: the day, reference, memo, account and amount in dollars. |
| `saveAccount(account: SavedAccount): Account`, `saveChart(accounts: NewAccount[]): Account[]` | Add or change one account, or save a chart of accounts in one call. A `SavedAccount` is `{ id?, code, name, kind }`, and an `Account` is `{ id, code, name, kind }`. |
| `approveImport(importId: string, approval?: Approval): Approved` | Posts one import. `Approval` is `{ accountId?, createNewAccount?, pattern? }`. An account that differs from the suggestion saves a rule. |
| `approveImports(importIds: string[]): Approved[]`, `approveAtOrAbove(confidence: number): Approved[]` | Post several imports to their suggested accounts. |
| `saveRule(rule: SavedRule): Rule`, `deleteRule(id: string): void` | Add, change or delete a rule. A `SavedRule` is `{ id?, pattern, kind?, accountId }`. |
| `closeBooksThrough(through)`, `reopenBooksThrough(through?)`, `checkBooks()` | The `@rpc` forms of `closeBooks`, `reopenBooks` and `verify`. |

## Permissions

| `AccountingLedgerAction` | Functions that pass it to `authorize` |
|---|---|
| `Read` | The `load` of every page but `books-check`, `journalPage`, `journalExport`, `refreshEquation` |
| `Post` | `createTransaction`, `saveTransaction`, `postTransaction`, `discardTransaction`, `reverseTransaction`, `reenterTransaction`, and each write to the `journal` LiveTable |
| `ManageAccounts` | `saveAccount`, `saveChart` |
| `Approve` | `approveImport`, `approveImports`, `approveAtOrAbove` |
| `ManageRules` | `saveRule`, `deleteRule` |
| `Verify` | The `load` of the `books-check` page, `checkBooks` |
| `Close` | `closeBooksThrough`, `reopenBooksThrough` |

A function with no `@rpc` build tag, such as `post` or `importTransactions`,
does not call `authorize`. The app code that calls it decides who may.

## Tables

The tables are in the `accountingLedger` Postgres schema. Every table has
`id` (a UUID), `createdAt` and `updatedAt`.

| Table | Columns |
|---|---|
| `accounts` | `code` (four digits, unique), `name`, `kind`. |
| `books` | One row: `closedThroughOn`, the day the books are closed through, and `closedAt`. |
| `transactions` | `postedOn`, `reference` (`TX-0001`, unique), `memo`, `status`, `source` with `sourceId` (both null or both set, unique together), `reversesId`. |
| `entries` | `transactionId` (deleted with a draft), `accountId`, `debitCents`, `creditCents`. An entry is a debit or a credit, and neither is negative. |
| `rules` | `pattern` (unique without regard to case), `kind`, `accountId`. |
| `imports` | `source` and `sourceId` (unique together), `postedOn`, `description`, `amountCents`, `cashAccountId`, `status`, the suggested `accountId`, `confidence` and `reason`, the proposed account in `newAccountCode`, `newAccountName` and `newAccountKind`, and `transactionId`. |

`source` and `sourceId` name a record of another package and have no
foreign key. An account that has an entry, a rule or an import cannot be
deleted.

## Enums

Each is exported from `@elements/accounting-ledger/models`.

| Postgres type | TypeScript `enum` | Values |
|---|---|---|
| `accountingLedger.accountKind` | `AccountKind` | `asset`, `liability`, `equity`, `income`, `cogs`, `expense` |
| `accountingLedger.transactionStatus` | `TransactionStatus` | `draft`, `posted` |
| `accountingLedger.ruleKind` | `RuleKind` | `contains`, `exact` |
| `accountingLedger.importStatus` | `ImportStatus` | `pending`, `review`, `posted`, `withdrawn` |
| not a column | `ImportOutcome` | `posted`, `review`, `duplicate` |

## Tests

`elements test` in the package's folder runs them. `INVARIANTS.md` lists
each rule of the books, the constraint or trigger that holds it and the
tests that prove it. `src/fuzz.test.ts` runs random operations against the
ledger and against a reference ledger in memory, and
`src/concurrency.test.ts` runs requests at the same moment on separate
database connections.
