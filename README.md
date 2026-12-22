# @elements/ledger

A double-entry general ledger for an Elements app. The package adds a chart of
accounts, journal entries, the income statement, balance sheet and cash flow
statement, and an import step that turns bank and payment processor
transactions into journal entries. Money is stored as an integer number of cents.

## Tables

The tables are in the `ledger` Postgres schema. The build applies the
migrations in `src/migrations/` when the app installs the package.

| Table | Rows |
|---|---|
| `ledger.accounts` | The chart of accounts: `code`, `name`, `kind` (`asset`, `liability`, `equity`, `income`, `cogs`, `expense`). |
| `ledger.transactions` | One dated event: `postedOn`, `reference` (`TX-0001`), `memo`, `source`, `sourceId`. |
| `ledger.entries` | The lines of a transaction: `transactionId`, `accountId`, `debitCents`, `creditCents`. |
| `ledger.rules` | A description `pattern`, its `kind` (`contains` or `exact`) and the `accountId` it maps to. |
| `ledger.imports` | Each imported transaction, its `status` (`pending`, `review`, `posted`), and the suggested `accountId`, `confidence`, `reason` and `newAccount`. |

An account whose code is below `1100` is cash. An asset whose code is `1500`
or above is a long-term asset, and buying one is investing in the cash flow
statement.

## The `index.ts` edits

The `configure` call goes in the app's `setup/packages.ts`, which every process runs: the web server, the job
worker and tests. The routes go in `index.ts`.

```ts
import * as ledger from "@elements/ledger";
import { router } from "@elements/ledger/router";

ledger.configure(config.ledger, {
  authorize: (action) => {
    switch (action) {
      case ledger.LedgerAction.Read:
        requireStaff();
        break;

      case ledger.LedgerAction.Post:
      case ledger.LedgerAction.Approve:
        requireBookkeeper();
        break;

      default:
        requireFinance();
    }
  },

  classify: (transaction, accounts) => {
    return suggestAccount(transaction, accounts);
  },
});

app.route("/ledger/*", router);
```

```jsoc config.jsoc
ledger: {
  path: "/ledger",
},
```

## configure

```ts
function configure(opts?: LedgerOptions, hooks?: LedgerHooks): void;

interface LedgerOptions {
  path?: string; // where the app mounts ledger.router, "/ledger" by default
}

interface LedgerHooks {
  authorize?: (action: LedgerAction) => unknown;

  classify?: (
    transaction: ImportedTransaction,
    accounts: Account[],
  ) => Classification | Promise<Classification>;
}
```

- `authorize` throws to refuse the current session. Every page function,
  every `@rpc` function and every write to the `journal` LiveTable calls
  `authorize` first, with the `LedgerAction` it performs. The `switch` in the
  example above gives each action its own check. A hook written with no
  parameter, `authorize: () => requireFinance()`, applies one check to every
  action. When the app passes no `authorize`, each guarded function throws
  `ForbiddenError`.
- `classify` returns the account an imported transaction belongs to. The
  ledger calls `classify` only for a transaction that no saved rule matches.
  `classify` may return a promise.

`LedgerAction` is an enum exported from `@elements/ledger` and
`@elements/ledger/models`.

| `LedgerAction` | Allows | Functions that pass it to `authorize` |
|---|---|---|
| `Read` | Opening the ledger's pages, which read the accounts, the journal, the statements, the imports and the rules. | `overviewPage`, `journalPage`, `transactionPage`, `accountsPage`, `accountPage`, `statementsPage`, `comparePage`, `reviewPage`, `rulesPage` |
| `Post` | Starting a transaction, changing its date and memo, and adding, changing or deleting a journal line. | `createTransaction`, `saveTransaction`, and the `insert`, `update` and `delete` of the `journal` LiveTable |
| `ManageAccounts` | Adding an account, changing an account, and saving a chart of accounts. | `saveAccount`, `saveChart` |
| `Approve` | Approving imported transactions, which posts their journal entries. | `approveImport`, `approveImports`, `approveAtOrAbove` |
| `ManageRules` | Adding, changing and deleting rules. | `saveRule`, `deleteRule` |

A browser receives the rows of `journal` only through a view that a page
function opened with `journal.view()`, after the page function called
`authorize(LedgerAction.Read)`. App code that calls `journal.view()` in its
own route or `@rpc` function checks access in that route or function first.
The server functions without the `@rpc` build tag, such as `post` and
`importTransaction`, do not call `authorize`. Browser code cannot call them,
and the app code that calls them decides who may.

```ts
interface ImportedTransaction {
  source: string;          // "bank", "stripe"
  sourceId: string;        // the transaction's id in the source system
  postedOn: string;        // "2026-12-14"
  description: string;
  amountCents: number;     // negative: money left cashAccountCode
  cashAccountCode: string; // the ledger account of the bank account, "1010"
}

interface Classification {
  accountId: string;       // an id from the accounts passed to classify
  confidence: number;      // 0 to 1
  reason: string;
  newAccount?: NewAccount; // created only when a person approves it
}
```

## Pages

Each page is one View template and one page function. The page function
calls `authorize(LedgerAction.Read)`, reads the request and returns the object the View takes
as its `data` attribute. The package's own page renders the View with a row
of links above it. An app with its own layout renders the View in its own
page:

```ts
// app/pages/journal/index.ts
export default function route(req: Request, res: Response) {
  return new html({ shell: shellOf(req), data: ledger.journalPage(req) });
}
```

```ehtml
// app/pages/journal/template.ehtml
import { JournalView } from "@elements/ledger/templates/journal-view";

<SiteLayout {shell}>
  <JournalView {data} />
</SiteLayout>
```

| Route under `path` | View | Import | Page function |
|---|---|---|---|
| `/` | `OverviewView` | `@elements/ledger/templates/overview-view` | `overviewPage(req)` |
| `/journal` | `JournalView` | `@elements/ledger/templates/journal-view` | `journalPage(req)` |
| `/transactions/:reference` | `TransactionView` | `@elements/ledger/templates/transaction-view` | `transactionPage(req)` |
| `/accounts` | `AccountsView` | `@elements/ledger/templates/accounts-view` | `accountsPage(req)` |
| `/accounts/:code` | `AccountView` | `@elements/ledger/templates/account-view` | `accountPage(req)` |
| `/statements` | `StatementsView` | `@elements/ledger/templates/statements-view` | `statementsPage(req)` |
| `/statements/compare` | `CompareView` | `@elements/ledger/templates/compare-view` | `comparePage(req)` |
| `/review` | `ReviewView` | `@elements/ledger/templates/review-view` | `reviewPage(req)` |
| `/rules` | `RulesView` | `@elements/ledger/templates/rules-view` | `rulesPage(req)` |

The data type of each View is exported from `@elements/ledger/models`:
`OverviewViewData`, `JournalViewData`, `TransactionViewData`,
`AccountsViewData`, `AccountViewData`, `StatementsViewData`,
`CompareViewData`, `ReviewViewData`, `RulesViewData`.

A View links to the other pages at `path`, so an app that renders the Views
in its own pages routes them at the same paths under `path`.

Smaller templates an app can use in its own page:

| Template | Import | Attributes |
|---|---|---|
| `AccountList` | `@elements/ledger/templates/account-list` | `balances` from `accountBalances()`, `path` |
| `StatementTable` | `@elements/ledger/templates/statement-table` | `rows` from `incomeRows`, `balanceRows` or `cashRows`, `label` |
| `ComparisonTable` | `@elements/ledger/templates/comparison-table` | `comparison` from `incomeComparison`, `balanceComparison` or `cashComparison`, `label` |
| `CashSources` | `@elements/ledger/templates/cash-sources` | `cash` from `sourcesAndUses` |
| `LedgerNav` | `@elements/ledger/templates/ledger-nav` | `path`, `active` |

## Posting

- `post(posting: Posting): string` posts a transaction with its lines and
  returns the transaction id. `post` refuses lines whose debits and credits
  differ. Posting the same `source` and `sourceId` again returns the first
  transaction id. Inside the caller's `db.tx()`, the transaction is part of
  the caller's database transaction.
- `addAccounts(accounts: NewAccount[]): void` adds accounts. An account
  whose code exists takes the new name and kind.
- `listAccounts(): Account[]` returns the chart of accounts in code order.
- `findAccount(code: string): Account` returns one account, or throws.
- `accountBalances(): AccountBalance[]` returns each account with its entry
  count and balance.
- `ledgerBalance(code: string, asOf: string): number` returns the balance in
  cents of one account at the end of a day.
- `findTransaction(reference: string): Transaction` returns one transaction
  by its reference.
- `journalEntries(range?: { from?: string; to?: string }): JournalLine[]`
  returns the journal lines dated in a period.
- `journal` is the `LiveTable<JournalLine>` the pages read and write. Its
  `insert`, `update` and `delete` call `authorize(LedgerAction.Post)`.
- `createTransaction(): string` (`@rpc`) starts an empty transaction and
  returns its reference.
- `saveTransaction(transaction: Transaction): void` (`@rpc`) saves a
  transaction's date and memo.
- `saveChart(accounts: NewAccount[]): Account[]` (`@rpc`) saves a chart of
  accounts in one call, for a setup page. Every account is checked before any
  is saved, and an account whose code exists takes the new name and kind.
- `saveAccount(account: SavedAccount): Account` (`@rpc`) adds an account, or
  with an `id` changes that account's code, name and kind.

## Statements

- `incomeStatement(range: DateRange): IncomeStatement` returns revenue, cost
  of sales, operating costs and net income for the entries dated from
  `range.from` to `range.to`.
- `balanceSheet(asOf: string): BalanceSheet` returns assets, liabilities and
  equity from every entry dated on or before `asOf`.
- `cashFlow(range: DateRange): CashFlow` returns the cash flow statement of
  a period by the indirect method, with the cash held before `range.from` as
  the opening cash.

The same statements can be computed from lines the caller already has:
`incomeStatementOf(accounts, lines)`, `balanceSheetOf(accounts, lines)`,
`cashFlowOf(accounts, lines, openingCashCents)` and
`statementsOf(accounts, lines, range?)`. `incomeRows`, `balanceRows` and
`cashRows` turn a statement into the rows `StatementTable` prints.
`periodChoices(lines, span)` lists the months, quarters or year to date that
have entries. `incomeComparison`, `balanceComparison` and `cashComparison`
return a statement with a column for each month or quarter.
`sourcesAndUses(accounts, lines, range?)` returns where cash came from and
where cash went. `incomeMonths`, `equityMonths` and `cashPoints` return the
chart data of the statements page.

## Import and rules

- `importTransaction(transaction: ImportedTransaction): ImportResult`
  imports one transaction. The package also exports `importTransaction`
  under the name `import`, so an app can write `ledger.import(t)`.
- `importTransactions(transactions: ImportedTransaction[], options?: { classify?: boolean }): ImportResult[]`
  stores every row in one database transaction and posts the rows a rule
  matches. After that database transaction commits, `importTransactions`
  calls `classify` for one row at a time. With `{ classify: false }` the
  rows are stored with the status `pending` and `classify` is not called.
- `classifyPending(limit = 50): number` classifies up to `limit` rows whose
  status is `pending` and returns how many rows it classified. A job calls
  `classifyPending` until it returns 0.

`ImportResult` is `{ status: "posted" | "review" | "duplicate", transactionId?, importId? }`.

1. A transaction whose `source` and `sourceId` were imported before is
   skipped, and the result is `duplicate`.
2. The saved rules are checked against the description, ignoring case. When
   several rules match, the rule with the longest pattern is used. A match
   posts the journal entry at once, and `classify` is not called. Money that
   left the cash account debits the rule's account and credits
   `cashAccountCode`. Money that arrived debits `cashAccountCode` and
   credits the rule's account.
3. With no matching rule, the ledger calls `classify` and stores the
   account, confidence and reason with the status `review`. No journal entry
   is posted. With no `classify` hook the import is stored with no
   suggestion. When `classify` throws, the import is stored with the error
   message as its reason.
4. A person approves the import on the review page, and the approval posts
   the journal entry. Approving with an account that differs from the
   suggestion, or with any account when there was no suggestion, saves a
   rule. The rule's pattern is `derivePattern(description)` unless the person
   edits the pattern. An empty pattern saves no rule.
5. An account that `classify` proposed in `newAccount` is created only when
   the person approves with `createNewAccount: true`.

- `listPendingImports(): PendingImport[]` returns the imports that are not
  posted.
- `approveImport(importId: string, approval?: Approval): Approved` (`@rpc`)
  posts one import. `Approval` is `{ accountId?, createNewAccount?, pattern? }`.
- `approveImports(importIds: string[]): Approved[]` (`@rpc`) posts several
  imports to their suggested accounts.
- `approveAtOrAbove(confidence: number): Approved[]` (`@rpc`) posts every
  import in review whose confidence is at least `confidence`.
  `approveImports` and `approveAtOrAbove` skip an import that has no
  suggested account or that proposes a new account.
- `listRules(): Rule[]` returns the saved rules.
- `matchRule(description: string): Rule | undefined` returns the rule that
  matches a description.
- `saveRule(rule: SavedRule): Rule` (`@rpc`) adds or changes a rule.
- `deleteRule(id: string): void` (`@rpc`) deletes a rule.
- `derivePattern(description: string): string` returns the description with
  its dates, trailing reference numbers and card digits removed.

`importTransaction`, `importTransactions` and `classifyPending` are written
as plain calls. The build awaits them, because they query the database and
call `classify` through a function that redirects to an async function.

```ts
bankFeeds.configure(config.bankFeeds, {
  onTransaction: (t) => {
    ledger.import({
      source: "bank",
      sourceId: t.id,
      postedOn: t.postedOn,
      description: t.description,
      amountCents: t.amountCents,
      cashAccountCode: "1010",
    });
  },
});
```
