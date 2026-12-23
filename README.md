# @elements/ledger

A double-entry general ledger for an Elements app. The package adds a chart of
accounts, journal entries, the income statement, balance sheet and cash flow
statement, and an import step that turns bank and payment processor
transactions into journal entries. Money is stored as an integer number of cents.

## Tables

The tables are in the `ledger` Postgres schema. The build applies the
migrations in `src/migrations/` when the app installs the package.

Every table has `id`, `createdAt` and `updatedAt`.

| Table | Columns |
|---|---|
| `ledger.accounts` | The chart of accounts: `code` (unique), `name`, `kind` (`ledger.accountKind`). |
| `ledger.transactions` | One dated event: `postedOn`, `reference` (`TX-0001`, unique), `memo`, `status` (`ledger.transactionStatus`), and `source` with `sourceId`, which are both null or both set and unique together. |
| `ledger.entries` | The lines of a transaction: `transactionId` (deleted with the transaction), `accountId`, `debitCents`, `creditCents`. An entry is a debit or a credit, and neither is negative. |
| `ledger.rules` | A description `pattern` (unique without regard to case), its `kind` (`ledger.ruleKind`) and the `accountId` it maps to. |
| `ledger.imports` | Each imported transaction: `source` and `sourceId` (unique together), `postedOn`, `description`, `amountCents`, `cashAccountId`, `status` (`ledger.importStatus`), the suggested `accountId`, `confidence` and `reason`, the proposed account in `newAccountCode`, `newAccountName` and `newAccountKind` (`ledger.accountKind`), and `transactionId`. |

Every reference to an account or a transaction is a foreign key to its `id`.
An account that has an entry, a rule or an import cannot be deleted, and
neither can the transaction of a posted import. `source` and `sourceId` name
a record in another package, such as a `billing.payments.id`, and have no
foreign key.

Each column with a fixed set of values is a Postgres enum type, and the
package exports a TypeScript `enum` with the same values from
`@elements/ledger` and `@elements/ledger/models`. A function takes and
returns the `enum` member, such as `AccountKind.Asset`.

| Postgres type | TypeScript `enum` | Values |
|---|---|---|
| `ledger.accountKind` | `AccountKind` | `asset`, `liability`, `equity`, `income`, `cogs`, `expense` |
| `ledger.transactionStatus` | `TransactionStatus` | `draft`, `posted` |
| `ledger.ruleKind` | `RuleKind` | `contains`, `exact` |
| `ledger.importStatus` | `ImportStatus` | `pending`, `review`, `posted` |

`ImportOutcome` (`posted`, `review`, `duplicate`) is the `status` of an
`ImportResult`. It is not a column.

## Drafts and posted transactions

The debits and credits of a posted transaction are equal and more than zero.
A constraint trigger checks this when a database transaction commits, for
every transaction whose entries or status the database transaction wrote, and
refuses the commit when a posted transaction is out of balance.

`post` writes a posted transaction. A transaction a person writes on the
journal page or the transaction page is saved one line at a time, so it is
out of balance until its last line is saved. That transaction is a draft.
Each write of a line sets the status of its transaction in the same database
transaction: `posted` when the entries balance, `draft` when the entries do
not. A changed amount that takes a posted transaction out of balance makes
the transaction a draft until another line balances it.

`accountBalances`, `ledgerBalance`, `journalEntries` and the three statement
functions count the entries of posted transactions only. The journal page and
the transaction page show a draft and how far it is from balancing. The other
pages count posted transactions only, with `postedLines(lines)`, which picks
the lines of the posted transactions out of the journal lines a page holds.

An account whose code is below `1100` is cash. An asset whose code is `1500`
or above is a long-term asset, and buying one is investing in the cash flow
statement.

## The `index.ts` edits

The `configure` call goes in the app's `setup/packages.ts`, which every process runs: the web server, the job
worker and tests. The routes go in `index.ts`, one for each page the app adds (see Pages).

```ts
import * as ledger from "@elements/ledger";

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

    // Only true allows. Each check above throws when the person may not.
    return true;
  },

  classify: (transaction, accounts) => {
    return suggestAccount(transaction, accounts);
  },
});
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
  path?: string; // the path the app routes the ledger's pages under, "/ledger" by default
}

interface LedgerHooks {
  authorize?: (action: LedgerAction) => boolean | Promise<boolean>;

  classify?: (
    transaction: ImportedTransaction,
    accounts: Account[],
  ) => Classification | Promise<Classification>;
}
```

- `authorize` returns `true` to allow the current session. The ledger
  decides, and only `true` allows: `false`, no return value, any other value
  and a missing `authorize` each make the guarded function throw
  `ForbiddenError`. An error that `authorize` throws passes through
  unchanged, so a hook can throw `AuthError` to send a signed-out person to
  sign in. `authorize` may return a promise, and the ledger waits for it.
  Every page function, every `@rpc` function and every write to the
  `journal` LiveTable calls `authorize` first, with the `LedgerAction` it
  performs. The `switch` in the example above gives each action its own
  check. A hook written with no parameter applies one check to every action.
- `classify` returns the account an imported transaction belongs to. The
  ledger calls `classify` only for a transaction that no saved rule matches.
  `classify` may return a promise.

`LedgerAction` is an enum exported from `@elements/ledger` and
`@elements/ledger/models`.

| `LedgerAction` | Allows | Functions that pass it to `authorize` |
|---|---|---|
| `Read` | Opening the ledger's pages, which read the accounts, the journal, the statements, the imports and the rules. | The `load` function of every page |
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
  amountCents: number;      // negative: money left the cash account
  cashAccountId?: string;   // the id of the ledger account of the bank account
  cashAccountCode?: string; // or that account's code, "1010"
}

interface Classification {
  accountId: string;       // an id from the accounts passed to classify
  confidence: number;      // 0 to 1
  reason: string;
  newAccount?: NewAccount; // created only when a person approves it
}
```

An imported transaction names its cash account with `cashAccountId` or with
`cashAccountCode`. With both, the ledger uses `cashAccountId`. With neither,
or with one that no account has, the import throws. The ledger stores the
account's id, so a later change of the account's code does not affect an
import that is waiting.

## Pages

The package has no router and no `<html>` page. Each page is a folder under
`src/pages` with two files. `index.ts` exports the page's data type and a
default `load(req, res)` function, which calls `authorize(LedgerAction.Read)`,
reads the request and returns the data. `template.ehtml` exports one template
that takes the data as its `data` attribute and renders the content of the
page. The app adds a page of its own for each ledger page it uses, with its
own `<html>`, title and layout:

```ts
// app/pages/books/journal/index.ts
import { Request, Response } from "@elements/app";
import load from "@elements/ledger/pages/journal";
import html from "./template";

export default function route(req: Request, res: Response) {
  return new html({
    data: load(req, res),
  });
}
```

```ehtml
// app/pages/books/journal/template.ehtml
import type { JournalData } from "@elements/ledger/pages/journal";
import { Journal } from "@elements/ledger/pages/journal/template";
import { SiteLayout } from "#app/shared/templates/site-layout";

<html lang="en" (
  data: JournalData,
)>
  <head>
    <title>{data.title}</title>
  </head>
  <body>
    <SiteLayout>
      <Journal {data} />
    </SiteLayout>
  </body>
</html>
```

```ts
// index.ts
import journal from "#app/pages/books/journal";

app.route("/books/journal", journal);
```

The import of a page is `@elements/ledger/pages/<folder>` for `load` and the
data type, and `@elements/ledger/pages/<folder>/template` for the template.
`load` has the signature of a route, so it can call `redirect()`, throw a
not-found error, or set a status, cookie or header. Every `load` returns
`title`, the title of the page, and `path`.

| Page folder | Template | Data type | Route under `path` | What `load` checks and reads |
|---|---|---|---|---|
| `overview` | `<Overview>` | `OverviewData` | `/` | `Read`. |
| `journal` | `<Journal>` | `JournalData` | `/journal` | `Read`. The query narrows the entries: `account`, `kinds`, `from`, `to`, `back`. |
| `transaction` | `<Transaction>` | `TransactionData` | `/transactions/:reference` | `Read`. Throws a not-found error when no transaction has `req.params.reference`. |
| `accounts` | `<Accounts>` | `AccountsData` | `/accounts` | `Read`. |
| `account` | `<Account>` | `AccountData` | `/accounts/:code` | `Read`. Throws a not-found error when no account has `req.params.code`. |
| `statements` | `<Statements>` | `StatementsData` | `/statements` | `Read`. The query picks the period: `span` and `period`. |
| `compare` | `<Compare>` | `CompareData` | `/statements/compare` | `Read`. The `span` query is `month` or `quarter`. |
| `review` | `<Review>` | `ReviewData` | `/review` | `Read`. |
| `rules` | `<Rules>` | `RulesData` | `/rules` | `Read`. |

Each template links to the other pages at these paths under `path`, so the
app routes its pages at the same paths.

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
  differ. A posting has a `source` and a `sourceId` together or neither, and
  `post` throws when it has only one. Posting the same `source` and
  `sourceId` again returns the first transaction id. Inside the caller's
  `db.tx()`, the transaction is part of the caller's database transaction.
- `addAccounts(accounts: NewAccount[]): void` adds accounts. An account
  whose code exists takes the new name and kind.
- `listAccounts(): Account[]` returns the chart of accounts in code order.
- `findAccount(code: string): Account` returns the account with a code, or
  throws.
- `findAccountById(id: string): Account` returns the account with an id, or
  throws.
- `accountBalances(): AccountBalance[]` returns each account with its entry
  count and balance, from the posted transactions.
- `ledgerBalance(code: string, asOf: string): number` returns the balance in
  cents of one account at the end of a day, from the posted transactions.
- `findTransaction(reference: string): Transaction` returns one transaction
  by its reference, with its `status`.
- `journalEntries(range?: { from?: string; to?: string }): JournalLine[]`
  returns the journal lines of the posted transactions dated in a period.
- `journal` is the `LiveTable<JournalLine>` the pages read and write. Its
  `insert`, `update` and `delete` call `authorize(LedgerAction.Post)` and set
  the status of the line's transaction. `journal.view()` holds the lines of
  drafts too.
- `postedLines(lines: JournalLine[]): JournalLine[]` returns the lines of the
  posted transactions among every line of the journal.
- `createTransaction(): string` (`@rpc`) starts a draft transaction with no
  lines and returns its reference.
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

`ImportResult` is `{ status: ImportOutcome, transactionId?, importId? }`.

1. A transaction whose `source` and `sourceId` were imported before is
   skipped, and the result is `ImportOutcome.Duplicate`.
2. The saved rules are checked against the description, ignoring case. When
   several rules match, the rule with the longest pattern is used. A match
   posts the journal entry at once, and `classify` is not called. Money that
   left the cash account debits the rule's account and credits the cash
   account. Money that arrived debits the cash account and credits the
   rule's account.
3. With no matching rule, the ledger calls `classify` and stores the
   account, confidence and reason with the status `review`. No journal entry
   is posted. With no `classify` hook the import is stored with no
   suggestion, and its `reason` is null. When `classify` throws, the import is stored with the error
   message as its reason.
4. A person approves the import on the review page, and the approval posts
   the journal entry. Approving with an account that differs from the
   suggestion, or with any account when there was no suggestion, saves a
   rule. The rule's pattern is `derivePattern(description)` unless the person
   edits the pattern. An empty pattern saves no rule.
5. An account that `classify` proposed in `newAccount` is created only when
   the person approves with `createNewAccount: true`.

- `listPendingImports(): PendingImport[]` returns the imports that are not
  posted. Each has `cashAccountId` and the code that account has now in
  `cashAccountCode`. `accountId`, `confidence`, `reason` and `newAccount` are
  null when the import has no suggestion.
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
- `saveRule(rule: SavedRule): Rule` (`@rpc`) adds or changes a rule. Its
  `kind` is a `RuleKind`, and `RuleKind.Contains` when left out.
- `addRules(rules: NewRule[]): number` adds rules by account code when an
  app starts, skips a pattern that already has a rule, and returns how many
  rules it added.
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
