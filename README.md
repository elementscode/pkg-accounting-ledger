# @elements/accounting-ledger

A double-entry general ledger for an Elements app. The package adds a chart of
accounts, journal entries, the income statement, balance sheet and cash flow
statement, and an import step that turns bank and payment processor
transactions into journal entries. Money is stored as an integer number of cents.

## Integration

The examples are copied from the scaffold `apps/services`, except where
a line says otherwise. `apps/services` also installs `@elements/auth`,
`@elements/bank-feeds` and `@elements/accounting-invoices`, which the hooks
below connect to the books.

### Install

```bash Terminal
elements install @elements/accounting-ledger
```

### Config Keys

The package has no config key, so an app's `config.jsoc` needs no
`accountingLedger` section. The app's `index.ts` decides the path of each
page, and the app's page templates decide where each page links to.

### Setup

The call goes in `setup/packages.ts`, which the web server, the job worker
and tests all run. The first argument is the options, and the package has
none.

```ts setup/packages.ts
import * as ledger from "@elements/accounting-ledger";
import { authorizeAccountingLedger } from "#app/shared/guard";

ledger.configure({}, {
  authorize: authorizeAccountingLedger,
});
```

The books start with no accounts. An app adds its chart of accounts with
`addAccounts`, and a person adds and renames accounts on the accounts page.

### Routes

The package has eleven pages. Each is a page of the app, which holds `<html>`
and the app's layout. This is the journal page of an app that routes the
ledger under `/b/books`. `shellFor`, `Shell`, `SiteLayout` and the favicon
are files of the scaffold `apps/services`. The other pages are written the
same way, with the folder, template, data type and links type from the table
under "Pages".

The app's template passes `links` to the package's template: the address of
each page the package's page links to. A link to one record is a function of
its id. `links` is required, so a page that leaves a link out is a compile
error. The package builds no path of its own. A link from a page to itself,
such as a page of results or a filter, is a query the browser reads against
the address it is on.

```ts app/pages/books/journal/index.ts
import { Request, Response } from "@elements/app";
import load from "@elements/accounting-ledger/pages/journal";
import { shellFor } from "#app/shared/shell";
import html from "./template";

export default function route(req: Request, res: Response) {
  return new html({
    shell: shellFor(req),
    data: load(req, res),
  });
}
```

```ehtml app/pages/books/journal/template.ehtml
import "./style.css";
import favicon from "#app/shared/assets/favicons/favicon.svg";
import type { JournalData } from "@elements/accounting-ledger/pages/journal";
import { Journal } from "@elements/accounting-ledger/pages/journal/template";
import { Shell } from "#app/shared/site";
import { SiteLayout } from "#app/shared/templates/site-layout";

<html lang="en" class="page-books-journal" (
  shell: Shell = { sidebarOpen: true, userName: "" },
  data: JournalData,
)>
  <head>
    <title>{data.title}</title>
    <meta name="description" content="The general journal: every transaction and the entries it posts.">
    <link rel="icon" type="image/svg+xml" href={favicon} />
  </head>
  <body>
    <SiteLayout {shell} active="journal">
      <Journal
        {data}
        links={{
          transaction: (reference: string) => `/b/books/transactions/${reference}`,
        }}
      />
    </SiteLayout>
  </body>
</html>
```

The routes go in `index.ts`, at the paths the app chooses. The paths here
are the ones the `links` above name. This app routes ten of the eleven
pages: it has a page of its own at `/b` and does not route the package's
overview page.

```ts index.ts
import journal from "#app/pages/books/journal";
import equation from "#app/pages/books/equation";
import transaction from "#app/pages/books/transaction";
import accounts from "#app/pages/books/accounts";
import account from "#app/pages/books/account";
import statements from "#app/pages/books/statements";
import compare from "#app/pages/books/compare";
import review from "#app/pages/books/review";
import rules from "#app/pages/books/rules";
import booksCheck from "#app/pages/books/books-check";

app.route("/b/books/journal", journal);
app.route("/b/books/equation", equation);
app.route("/b/books/transactions/:reference", transaction);
app.route("/b/books/accounts", accounts);
app.route("/b/books/accounts/:code", account);
app.route("/b/books/statements", statements);
app.route("/b/books/statements/compare", compare);
app.route("/b/books/review", review);
app.route("/b/books/rules", rules);
app.route("/b/books/books-check", booksCheck);
```

### Menu

The menu entries, in the form of the menu list in
`app/shared/templates/site-layout/index.ehtml`. The page of one transaction
and the page of one account have no menu entry. `apps/services` lists the
review page with its banking pages.

```ts app/shared/templates/site-layout/index.ehtml
{ page: "review", label: "Review", href: "/b/books/review", icon: "inbox", audience: "finance" },
{ page: "statements", label: "Statements", href: "/b/books/statements", icon: "trending-up", audience: "finance" },
{ page: "compare", label: "Compare", href: "/b/books/statements/compare", icon: "move-horizontal", audience: "finance" },
{ page: "journal", label: "Journal", href: "/b/books/journal", icon: "list-ordered", audience: "finance" },
{ page: "equation", label: "Equation", href: "/b/books/equation", icon: "variable", audience: "finance" },
{ page: "accounts", label: "Accounts", href: "/b/books/accounts", icon: "list", audience: "finance" },
{ page: "rules", label: "Rules", href: "/b/books/rules", icon: "list-checks", audience: "finance" },
{ page: "books-check", label: "Books Check", href: "/b/books/books-check", icon: "check-circle", audience: "finance" },
```

### Hooks

`authorize` decides who may take each action. The package allows an action
only when the hook returns `true`. The app keeps one list of roles for each
action and checks it with `requireRoles` of `@elements/auth`, which throws
when nobody is signed in or a role is missing. `FINANCE` is
`["staff", "finance"]`.

```ts app/shared/guard.ts
import { AccountingLedgerAction } from "@elements/accounting-ledger/models";
import * as auth from "@elements/auth";
import { FINANCE } from "./access";

const LEDGER: Record<AccountingLedgerAction, string[]> = {
  [AccountingLedgerAction.Read]: FINANCE,
  [AccountingLedgerAction.Post]: FINANCE,
  [AccountingLedgerAction.ManageAccounts]: FINANCE,
  [AccountingLedgerAction.Approve]: FINANCE,
  [AccountingLedgerAction.ManageRules]: FINANCE,
  [AccountingLedgerAction.Verify]: FINANCE,
  [AccountingLedgerAction.Close]: FINANCE,
};

/** @server */
export function authorizeAccountingLedger(action: AccountingLedgerAction): boolean {
  auth.requireRoles(LEDGER[action]);

  return true;
}
```

`classify` returns the account an imported transaction belongs to, for a
transaction no saved rule matches. `apps/services` passes no `classify`, and
such a transaction waits on the review page for a person to pick its account.
`apps/saas` passes a function that asks a model, in
`app/shared/books/classify.ts`. This smaller example is compiled and run by
the package's test `src/readme.test.ts`, which passes a hook that allows
every action where the app passes `authorizeAccountingLedger`:

```ts setup/packages.ts
import { AccountKind } from "@elements/accounting-ledger/models";
import type { Account, Classification, ImportedTransaction } from "@elements/accounting-ledger/models";

/* Suggests the first expense account for money that left, and the first
   income account for money that arrived, with a low confidence. */
function classify(transaction: ImportedTransaction, accounts: Account[]): Classification {
  const kind = transaction.amountCents < 0 ? AccountKind.Expense : AccountKind.Income;
  const account = accounts.find((each) => each.kind === kind);

  if (!account) {
    throw new Error(`The chart of accounts has no ${kind} account.`);
  }

  return {
    accountId: account.id,
    confidence: 0.3,
    reason: `The first ${kind} account. Pick the right one.`,
  };
}

ledger.configure({}, {
  authorize: authorizeAccountingLedger,
  classify,
});
```

Another package writes to the books through `post`, inside its own database
transaction. `apps/services` posts one journal entry when an invoice of
`@elements/accounting-invoices` is issued, from that package's `onIssued`
hook. `CODES` is the app's list of account codes.

```ts app/shared/books/postings.ts
import type { Posting } from "@elements/accounting-ledger/models";
import { CODES } from "./chart";

export interface IssuedInvoice {
  id: string;
  number: string;
  clientName: string;
  issuedOn: string;
  totalCents: number;
}

export function issuedPosting(invoice: IssuedInvoice): Posting {
  return {
    postedOn: invoice.issuedOn,
    memo: `${invoice.number}, ${invoice.clientName}`,
    source: "invoice",
    sourceId: invoice.id,
    lines: [
      { code: CODES.receivables, debitCents: invoice.totalCents, creditCents: 0 },
      { code: CODES.fees, debitCents: 0, creditCents: invoice.totalCents },
    ],
  };
}
```

```ts setup/packages.ts
onIssued: (invoice) => {
  ledger.post(issuedPostingOf(invoice));
},
```

A bank transaction of `@elements/bank-feeds` goes to the books as an import.
The app passes these three functions as the `onTransaction`,
`onTransactionChanged` and `onTransactionRemoved` hooks of
`@elements/bank-feeds`. `ledgerAccountIdFor` is a function of the same file
that returns the id of the account a bank account posts to.

```ts app/shared/books/bank.ts
import * as ledger from "@elements/accounting-ledger";
import type { BankAccount, BankTransaction } from "@elements/bank-feeds";

/** @server */
export function importBankTransaction(transaction: BankTransaction, account: BankAccount): void {
  const cashAccountId = ledgerAccountIdFor(account);

  ledger.importTransactions(
    [
      {
        source: "bank",
        sourceId: transaction.id,
        postedOn: transaction.postedOn,
        description: transaction.description,
        amountCents: transaction.amountCents,
        cashAccountId,
      },
    ],
    { classify: false },
  );
}

/** @server */
export function correctBankTransaction(transaction: BankTransaction): void {
  ledger.correctImport("bank", transaction.id, {
    postedOn: transaction.postedOn,
    description: transaction.description,
    amountCents: transaction.amountCents,
  });
}

/** @server */
export function withdrawBankTransaction(transaction: BankTransaction): void {
  ledger.withdrawImport("bank", transaction.id);
}
```

The app checks the books once a day from a job. `verify` tests every rule of
the books against the stored rows and writes nothing.

```ts app/jobs/check-books.ts
import { Job } from "@elements/app";
import * as ledger from "@elements/accounting-ledger";

export class CheckBooksJob extends Job {
  run() {
    const report = ledger.verify();

    for (const check of report.checks) {
      if (!check.ok) {
        console.error(`books check failed: ${check.id} (${check.title}), ${check.failures} rows: ${check.ids.join(", ")}`);
      }
    }
  }
}
```

```ts index.ts
import { CheckBooksJob } from "#app/jobs/check-books";

app.cron("every day at 6am", "check the books", () => new CheckBooksJob().schedule());
```

### The Effect of a Record on the Books

An app page that shows a record of another package, such as an invoice, can
show what that record did to the books. The page's route reads the effects
with the `source` and `sourceId` the app posted the record with, and the
template draws them with `EquationEffect`. The route checks the ledger's
`Read` action through the app's guard first, so only a person who may read
the ledger sees the panel.

```ts app/pages/invoices/invoice/index.ts
import { Request, Response } from "@elements/app";
import { TransactionEffect, effectsOfSources } from "@elements/accounting-ledger";
import { AccountingLedgerAction } from "@elements/accounting-ledger/models";
import load from "@elements/accounting-invoices/pages/invoice";
import { mayLedger } from "#app/shared/guard";
import html from "./template";

export default function route(req: Request, res: Response) {
  const data = load(req, res);
  let books: TransactionEffect[] | null = null;

  if (mayLedger(AccountingLedgerAction.Read)) {
    books = effectsOfSources([
      { source: "invoice", sourceId: data.invoice.id },
      ...data.invoice.payments.map((payment) => ({ source: "invoice.payment", sourceId: payment.id })),
    ]);
  }

  return new html({ data, books });
}
```

```ehtml app/pages/invoices/invoice/template.ehtml
import { Card, CardContent } from "@elements/ui/card";
import { EquationEffect } from "@elements/accounting-ledger/templates/equation-effect";

<Card e:if={books !== null} title="Books">
  <CardContent>
    <EquationEffect
      effects={books ?? []}
      links={{
        transaction: (reference: string) => `/b/books/transactions/${reference}`,
        equation: "/b/books/equation",
      }}
      back={{
        href: `/b/invoices/${data.invoice.id}`,
        text: "Invoice",
      }}
    />
  </CardContent>
</Card>
```

`mayLedger` is the app's own function: it returns whether the signed-in
person has the roles the app's guard table lists for the action. Each panel
links to the transaction's page and to the equation page at the
transaction's row. `links` gives the address of each, so the app routes
both. `back` is the app's own page: the transaction's page shows a link
with the words of `text` that returns to `href`.

## Tables

The tables are in the `accountingLedger` Postgres schema. The build applies the
migrations in `src/migrations/` when the app installs the package.

Every table has `id`, `createdAt` and `updatedAt`.

| Table | Columns |
|---|---|
| `accountingLedger.accounts` | The chart of accounts: `code` (four digits, unique), `name`, `kind` (`accountingLedger.accountKind`). |
| `accountingLedger.books` | One row: `closedThroughOn`, the day the books are closed through, and `closedAt`, when that day was last set. |
| `accountingLedger.transactions` | One dated event: `postedOn`, `reference` (`TX-0001`, unique), `memo`, `status` (`accountingLedger.transactionStatus`), `source` with `sourceId`, which are both null or both set and unique together, and `reversesId`, the posted transaction this one reverses. |
| `accountingLedger.entries` | The lines of a transaction: `transactionId` (deleted with a draft), `accountId`, `debitCents`, `creditCents`. An entry is a debit or a credit, and neither is negative. |
| `accountingLedger.rules` | A description `pattern` (unique without regard to case), its `kind` (`accountingLedger.ruleKind`) and the `accountId` it maps to. |
| `accountingLedger.imports` | Each imported transaction: `source` and `sourceId` (unique together), `postedOn`, `description`, `amountCents`, `cashAccountId`, `status` (`accountingLedger.importStatus`), the suggested `accountId`, `confidence` and `reason`, the proposed account in `newAccountCode`, `newAccountName` and `newAccountKind` (`accountingLedger.accountKind`), and `transactionId`. |

Every reference to an account or a transaction is a foreign key to its `id`.
An account that has an entry, a rule or an import cannot be deleted, and
neither can the transaction of a posted import. `source` and `sourceId` name
a record in another package, such as a `billing.payments.id`, and have no
foreign key.

Each column with a fixed set of values is a Postgres enum type, and the
package exports a TypeScript `enum` with the same values from
`@elements/accounting-ledger` and `@elements/accounting-ledger/models`. A function takes and
returns the `enum` member, such as `AccountKind.Asset`.

| Postgres type | TypeScript `enum` | Values |
|---|---|---|
| `accountingLedger.accountKind` | `AccountKind` | `asset`, `liability`, `equity`, `income`, `cogs`, `expense` |
| `accountingLedger.transactionStatus` | `TransactionStatus` | `draft`, `posted` |
| `accountingLedger.ruleKind` | `RuleKind` | `contains`, `exact` |
| `accountingLedger.importStatus` | `ImportStatus` | `pending`, `review`, `posted`, `withdrawn` |

`ImportOutcome` (`posted`, `review`, `duplicate`) is the `status` of an
`ImportResult`. It is not a column.

## Integrity

What the ledger guarantees about the books, for the person who owns them:

- Every posted transaction balances. Its debits equal its credits.
- A posted transaction is never changed and never deleted. A mistake is
  corrected by a second transaction that reverses the first, and both stay
  in the journal.
- A payment, a bank transaction or any other record of another system is
  posted once, even when two requests post it at the same moment or a job
  runs twice.
- A posting is written in full or not at all. When an error stops a posting
  after its first entry, the transaction and that entry are removed.
- Once the books are closed through a day, no transaction is posted on or
  before that day, so the statements of a closed period stay as they are.
- Every balance and every statement is added up from the posted entries each
  time it is read. No total is stored that could disagree with the entries.
- Money is an integer number of cents everywhere it is stored or added.
- A day is the calendar day that was given. No time zone moves it.
- The books can be checked at any time: `verify()`, which the books check
  page calls, tests every rule against the stored rows and names each row
  that breaks a rule.

How the ledger keeps them:

- The rules are held by the database, with constraints and triggers on the
  ledger's tables. The database refuses a write that breaks a rule, whether
  the write comes from a statement typed into a database shell, an app with
  a bug, or the package's own code. A person who owns
  the database can switch a trigger off, and the books check reports a
  trigger that is missing or off.
- `INVARIANTS.md` in this package lists each rule, the constraint, trigger
  or function that holds the rule, the tests that prove it, and what each
  trigger costs for a posting.
- The tests try to break each rule with plain SQL. A randomized test runs
  the same random operations against the ledger and against a small
  reference ledger in memory (`src/test-model.ts`), and compares every
  account after each operation. Another test file runs two or more requests
  at the same moment, each on its own database connection: posts of one
  source, approvals of one import, a posting
  against a close of the books, and an edit of a draft against its posting.

## Transactions

A transaction is a draft or posted (`TransactionStatus`).

- `post` writes a posted transaction in one call. This is how an app writes
  to the ledger.
- A transaction a person writes on the journal page or the transaction page
  is a draft. Its lines are saved one at a time, so the lines are out of
  balance until the last one is saved. A draft is changed and deleted freely,
  and no balance or statement counts a draft. The person posts the draft
  with the Post button (`postTransaction`), which the ledger refuses while
  the lines do not balance or the date is in a closed period.
- A posted transaction is read only on every page. `reverse(transactionId)`
  posts a second transaction with the same entries, each debit a credit and
  each credit a debit, that names the first. The two together change no
  balance. The pages offer Reverse, and Reverse and re-enter, which also
  starts a draft with the same lines to correct and post.
- A transaction is reversed once. Reversing it again returns the first
  reversal. A reversal is not reversed.

`accountBalances`, `ledgerBalance`, `journalEntries`, the statement functions
and every page count the entries of posted transactions only.

## Periods

`closeBooks("2026-11-30")` closes the books through a day. After that, no
transaction dated on or before the day is posted. `closedThrough()` returns
the day, or null. `reopenBooks(day)` moves the day back, and `reopenBooks()`
opens every period. The books check page has a day field and two buttons,
Close through this day and Reopen.

A reversal is dated the day of the transaction it reverses, and a correction
or an import the day its record gives. When that day is in a closed period,
each is dated the first open day.

## Cash

Cash is the posted balance of the asset accounts whose code is below `1100`.
Every statement, function and page of the ledger counts cash by that rule.
The asset accounts below `1100` are the bank accounts and a payment
processor's balance that is on its way to a bank account. A credit card is a
liability, and the amount owed on the card is not taken off cash. An imported bank transaction that waits for review is
not posted, so it is not in cash.

- `cashOn(day)` returns the cash held at the end of a day, in cents. It is
  the number the cash flow statement ends with on that day.
- `cashByMonth({ from, to })` returns `{ month, inCents, outCents, closingCents }`
  for each month that has a transaction that touches a cash account. A
  transfer between two cash accounts is neither in nor out.
- `cashAccounts()` returns the accounts that hold cash.
- `unpostedImportCents()` returns the sum of the signed amounts of the
  imports that wait. A bank counts those transactions and the books do not
  yet, so this is the difference between the bank's balance and `cashOn`
  that review will close. An app shows it as a figure of its own, never as
  cash.

An asset whose code is `1500` or above is a long-term asset, and buying one
is investing in the cash flow statement. An account code is four digits.

## Verification

`verify()` runs every rule against the stored books and returns a
`VerifyReport`: `ok`, and for each check its `id`, `title`, `ok`, `failures`,
the first twenty `ids` that fail, and `milliseconds`. `verify` writes
nothing. Each check is one query over the posted entries, so the time grows
in step with the number of entries: 3,000 transactions with 6,000 entries
take 30 to 80 milliseconds on a development machine. After a bulk load, run
`analyze` on `accountingLedger.transactions` and `accountingLedger.entries` first, so Postgres
plans the queries for the size the tables now have.

An app runs it from a daily job and tells a person when a check fails.
"Integration" at the top of this page has the job and its cron line.
`elements man jobs` has the rules for jobs and cron. When a check fails:

1. Stop posting to the books until the cause is known.
2. Open the books check page. Each failing check names the transactions,
   entries or imports that break it.
3. The check named `guards` means a trigger or constraint is missing or
   switched off. Apply the package's migration again, which creates each
   one, and run the check again.
4. For any other check, the rows were written while a trigger was off, or
   by a restore of older data. Find when with `updatedAt` on the rows, and
   restore the ledger's tables from the last backup that passes the check.
   Do not edit a posted row to make a check pass.

## Configuration

```ts
function configure(opts?: AccountingLedgerOptions, hooks?: AccountingLedgerHooks): void;

interface AccountingLedgerOptions {} // the ledger has no options

interface AccountingLedgerHooks {
  authorize?: (action: AccountingLedgerAction) => boolean | Promise<boolean>;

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
  `journal` LiveTable calls `authorize` first, with the `AccountingLedgerAction` it
  performs. The table of roles under "Integration" gives each action its
  own list of roles. A hook written with no parameter applies one check to
  every action.
- `classify` returns the account an imported transaction belongs to. The
  ledger calls `classify` only for a transaction that no saved rule matches.
  `classify` may return a promise.

## Permissions

`AccountingLedgerAction` is an enum exported from `@elements/accounting-ledger` and
`@elements/accounting-ledger/models`.

| `AccountingLedgerAction` | Allows | Functions that pass it to `authorize` |
|---|---|---|
| `Read` | Opening the ledger's pages, which read the accounts, the journal, the statements, the imports and the rules. | The `load` function of every page but the books check, `searchJournal`, `moreJournal` |
| `Post` | Starting a draft, changing it, posting it or deleting it, and reversing a posted transaction. | `createTransaction`, `saveTransaction`, `postTransaction`, `discardTransaction`, `reverseTransaction`, `reenterTransaction`, and the `insert`, `update` and `delete` of the `journal` LiveTable |
| `ManageAccounts` | Adding an account, changing an account, and saving a chart of accounts. | `saveAccount`, `saveChart` |
| `Approve` | Approving imported transactions, which posts their journal entries. | `approveImport`, `approveImports`, `approveAtOrAbove` |
| `ManageRules` | Adding, changing and deleting rules. | `saveRule`, `deleteRule` |
| `Verify` | Opening the books check page and running the check. | The `load` function of the `books-check` page, `checkBooks` |
| `Close` | Closing the books through a day, and reopening them. | `closeBooksThrough`, `reopenBooksThrough` |

The enum's numbers are `Read` 0 to `Close` 6. `Verify` and `Close` were added
after the first five, so a hook written before them reaches its `default`
branch for both.

A browser receives the rows of `journal` only through a view that a page
function opened with `journal.view({ status })` or
`journal.view({ transactionId })`, after the page function called
`authorize(AccountingLedgerAction.Read)`. App code that opens a view in its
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

## API

An app imports these functions from `@elements/accounting-ledger`.

### Posting

- `post(posting: Posting): string` posts a transaction with its lines and
  returns the transaction id. `post` refuses lines whose debits and credits
  differ. A posting has a `source` and a `sourceId` together or neither, and
  `post` throws when it has only one. Posting the same `source` and
  `sourceId` again returns the first transaction id. Inside the caller's
  `db.tx()`, the transaction is part of the caller's database transaction.
  A line whose debit and credit are both 0 is left out, and any other line
  that is not a debit or a credit of an integer number of cents makes `post`
  throw. `postedOn` is a calendar day, `"2026-12-14"`.
- `reverse(transactionId: string, options?: { postedOn?: string; memo?: string }): string`
  posts the reversal of a posted transaction and returns its id.
- `closeBooks(through: string): string`, `reopenBooks(through?: string): string | null`
  and `closedThrough(): string | null` are under "Periods" above.
- `addAccounts(accounts: NewAccount[]): void` adds accounts. An account
  whose code exists takes the new name and kind. A new kind is refused for
  an account that has entries.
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
- `journalWindow(filter: JournalFilter, after?: string): JournalWindow`
  returns one page of the posted lines a filter shows, newest first, and
  `next`, which is passed as `after` to read the page before it.
  `journalTotals(filter)` returns the count and sums of every page.
  `searchJournal` and `moreJournal` are the `@rpc` forms the journal page
  calls.
- `journal` is the `LiveTable<JournalLine>` the pages write drafts through.
  Its `insert`, `update` and `delete` call `authorize(AccountingLedgerAction.Post)` and
  refuse a line of a posted transaction.
  `journal.view({ status: TransactionStatus.Draft })` is the lines of the
  drafts and `journal.view({ transactionId })` the lines of one transaction.
- `createTransaction(postedOn?: string): string` (`@rpc`) starts a draft
  with no lines and returns its reference. The journal page passes the
  calendar day where the person is.
- `saveTransaction(transaction: Transaction): void` (`@rpc`) saves a draft's
  date and memo.
- `postTransaction(transactionId: string): Transaction` (`@rpc`) posts a
  draft. `discardTransaction(transactionId: string): void` (`@rpc`) deletes
  a draft.
- `reverseTransaction(transactionId: string): string` (`@rpc`) reverses a
  posted transaction and returns the reference of the reversal.
  `reenterTransaction(transactionId: string): string` (`@rpc`) also starts a
  draft with the same lines and returns the draft's reference.
- `closeBooksThrough(through)` and `reopenBooksThrough(through?)` are the
  `@rpc` forms of `closeBooks` and `reopenBooks`. `checkBooks()` is the
  `@rpc` form of `verify()`.
- `saveChart(accounts: NewAccount[]): Account[]` (`@rpc`) saves a chart of
  accounts in one call, for a setup page. Every account is checked before any
  is saved, and an account whose code exists takes the new name and kind.
- `saveAccount(account: SavedAccount): Account` (`@rpc`) adds an account, or
  with an `id` changes that account's code, name and kind.

### Statements

- `incomeStatement(range: DateRange): IncomeStatement` returns revenue, cost
  of sales, operating costs and net income for the entries dated from
  `range.from` to `range.to`.
- `balanceSheet(asOf: string): BalanceSheet` returns assets, liabilities and
  equity from every entry dated on or before `asOf`.
- `cashFlow(range: DateRange): CashFlow` returns the cash flow statement of
  a period by the indirect method, with the cash held before `range.from` as
  the opening cash.

Each of the three adds the entries up in Postgres. The equity of a balance
sheet ends with a line the ledger works out, named "Net income to date"
(`NET_INCOME_TO_DATE`): every posted entry of income less every posted entry
of cost up to the day of the sheet. The ledger never moves income into an
equity account, so that line is what the company has earned since its books
began, and it is a different line from an equity account named Retained
Earnings.

- `firstEntryOn(): string | null` returns the day of the first posted
  transaction. `postedSpan()` returns the first and last posted day and the
  number of posted transactions.
- `statements(range?)` returns the three statements of a period from one
  query. `accountSums(range?)` and `accountSumsByMonth(range?)` return the
  sums the statements are built from.
- `cashOn`, `cashByMonth` and `cashAccounts` are under "Cash" above.
  `cashOnDays(range?)` returns the cash held at the end of each day, and
  `cashSources(range, back?)` where cash came from and where cash went.
- `latestTransactions(count)`, `accountRegister(account, page)` and
  `accountBalanceOnDays(account, range?)` are what the overview and account
  pages read.

- `equationRows(query?: EquationQuery): EquationWindow` returns one page of
  the accounting equation worksheet: the posted transactions of a period,
  oldest first by day, reference and id, 50 (`EQUATION_PAGE`) a page. Each
  row has what the transaction changed assets, liabilities, capital, revenue
  and expenses by, the balance of each after it, and the accounts it
  changed. `opening` is the balance before the first row of the page,
  `closing` the balance at the end of the period. The query is
  `{ from?, to?, account?, search?, page? }`: `account` is a code and keeps
  the transactions that changed that account, and `search` looks in the
  reference and the memo. Postgres adds up the changes and runs the
  balances.
- `equationTotals(asOf?: string): EquationAmounts` returns the balance of
  each part of the equation at the end of a day, in cents. Assets equal
  liabilities plus `equityCents(amounts)`, which is capital plus revenue
  less expenses. `equationDifferenceCents(amounts)` is 0 when they do.

`EQUATION_PARTS` gives the part of the equation each `AccountKind` is in:
`asset` is assets, `liability` is liabilities, `equity` is capital, `income`
is revenue, and `cogs` and `expense` are both expenses. Revenue and expenses
are temporary equity accounts: revenue adds to equity and an expense takes
away from it. `equationQuery(filter)` builds the query of the equation page
for a filter, such as `?from=2026-01-01&to=2026-12-15`, and
`parseEquationFilter(query, lastDay)` reads it.

The effect of a transaction is what it changed each part of the equation
by. Each function below adds it up in Postgres, as an integer count of
cents, with the same `EQUATION_PARTS`.

- `effectsOfSource(source: string, sourceId: string): TransactionEffect[]`
  returns the posted transaction of one source record, and the transaction
  that reverses it when there is one. `source` and `sourceId` are the ones
  the app posted with. A record nothing was posted for gives an empty list.
- `effectsOfSources(records: SourceRecord[]): TransactionEffect[]` returns
  the same for several records in one call, oldest first by day, then
  reference: an invoice with each of its payments, or an order with each of
  its refunds. A draft is never listed.
- `effectOfTransaction(id: string): TransactionEffect` returns the effect of
  one transaction by its id. A draft has what it would change when it is
  posted, and its change may leave the equation out of balance.
- `effectOfLines(accounts, lines)` works the same change out from lines a
  page holds, with no query, so a page shows the effect of a draft as its
  lines are typed. `netEffect(effects)` adds the changes of several
  transactions.
- `equationAtQuery(reference)` builds the query that opens the equation
  page at the row of one posted transaction, such as
  `?at=TX-0042#accounting-ledger-equation-TX-0042`. An app's link is its
  equation page's address followed by that query.
  `equationPlaceOf(reference, lastDay)` returns the period and page of the
  worksheet that has the row.
- `refreshEquation(filter, follows)` is the `@rpc` function the equation
  page calls to read its page of the worksheet again after a transaction is
  posted. It checks `Read`.

A `TransactionEffect` has the transaction's `id`, `reference`, `postedOn`,
`memo`, `status`, `source` and `sourceId`, the references `reverses` and
`reversedBy`, `change` (an `EquationAmounts`) and `entries` (each account
changed, with its part and its change in cents). `changeDollars(cents)`
prints a change: `+$450.00`, `($450.00)` or `$0.00`.

`incomeRows`, `balanceRows` and `cashRows` turn a statement into the rows
`StatementTable` prints. No function of the package builds a path. A
function that describes a link returns a query, which starts with `?`:
`journalQuery(filter)` for the journal page, `transactionQuery(back?)` for
the page of one transaction, `statementsQuery(span, period)`,
`compareQuery(span)` and `registerQuery(page)`. A link from another page is
that page's address from `links` followed by the query, and a link from a
page to itself is the query alone. A row of `incomeRows(income, range,
back?)` has the journal query of its entries in `query`, and
`StatementTable` writes the link from its `journal` attribute and that
query.

`back` is a `Back`, `{ href, text }`: the address of the page that draws a
link and the words of the link back to it. The journal page and the page of
one transaction read `back` and `backText` from their query and show the
link above their heading. A package page gets its own address from the
request, with `addressOf(req)`, and `backTo(here, text, heading?)` makes the
`Back` for it. `href` is followed only when it is a path of the app.

The statements can still be computed from journal lines the caller already
has: `incomeStatementOf(accounts, lines)`, `balanceSheetOf(accounts, lines)`,
`cashFlowOf(accounts, lines, openingCashCents)` and
`statementsOf(accounts, lines, range?)`.

### Imports

- `importTransaction(transaction: ImportedTransaction): ImportResult`
  imports one transaction.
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

6. An import whose day is in a closed period posts on the first open day.

A bank can change or take back a transaction it reported before:

- `findImport(source: string, sourceId: string): ImportState | undefined`
  returns the import of a source record: its `id`, `status`, `postedOn`,
  `description`, `amountCents`, `accountId` and `transactionId`.
- `correctImport(source, sourceId, change: { postedOn?, description?, amountCents? }): ImportState`
  applies a change. An import that waits takes the new values. A posted
  import is corrected in one database transaction: `reverse` reverses its
  transaction, and a second transaction posts the new amount to the same
  account with a memo that names the first. Each of the two is dated its
  own day, or the first open day when that day is in a closed period, so a
  closed period keeps its numbers. The same change a second time writes
  nothing. A new description alone does not reverse a posted import.
- `withdrawImport(source, sourceId): ImportState` gives the import the
  status `withdrawn`. The row stays, so the record is not imported again.
  A posted import has its transaction reversed first. Withdrawing a second
  time changes nothing, and a withdrawn import cannot be corrected or
  approved.

- `listPendingImports(limit?: number, offset?: number): PendingImport[]`
  returns the imports with the status `pending` or `review`, oldest first.
  `countPendingImports(): number` returns how many there are.
  `listPendingImportsPage(page?: number): PendingImportPage` returns one page
  of `REVIEW_PAGE` (50) imports as `{ imports, waiting, page }`. Each import has
  `cashAccountId` and the code that account has now in
  `cashAccountCode`. `accountId`, `confidence`, `reason` and `newAccount` are
  null when the import has no suggestion.
- `approveImport(importId: string, approval?: Approval): Approved` (`@rpc`)
  posts one import. `Approval` is `{ accountId?, createNewAccount?, pattern? }`.
  `Approved` is `{ importId, transactionId, reference, rule? }`: `reference`
  is the reference of the posted transaction, and the review page links an
  approved row to that transaction's row of the equation page with it.
- `approveImports(importIds: string[]): Approved[]` (`@rpc`) posts several
  imports to their suggested accounts.
- `approveAtOrAbove(confidence: number): Approved[]` (`@rpc`) posts every
  import in review whose confidence is at least `confidence`.
  `approveImports` and `approveAtOrAbove` skip an import that has no
  suggested account or that proposes a new account.
- `listRules(): Rule[]` returns the saved rules.
  `listRulesPage(page?: number): RulePage` returns one page of `RULES_PAGE`
  (50) rules as `{ rules, total, page }`.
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
"Integration" at the top of this page has the three functions an app passes
to `@elements/bank-feeds` to import, correct and withdraw a bank transaction.

## Pages

The package has no router and no `<html>` page. Each page is a folder under
`src/pages` with two files. `index.ts` exports the page's data type and a
default `load(req, res)` function, which calls `authorize(AccountingLedgerAction.Read)`,
reads the request and returns the data. `template.ehtml` exports one template
that takes the data as its `data` attribute and renders the content of the
page. The app adds a page of its own for each ledger page it uses, with its
own `<html>`, title and layout. "Integration" at the top of this page has the
journal page of an app and the routes.

The import of a page is `@elements/accounting-ledger/pages/<folder>` for `load` and the
data type, and `@elements/accounting-ledger/pages/<folder>/template` for the template.
`load` has the signature of a route, so it can call `redirect()`, throw a
not-found error, or set a status, cookie or header. Every `load` returns
`title`. The template writes `title` as the page's `<h1>`, and the
app writes it in its `<title>`. An app that names a page otherwise in its
menu sets `data.title` to the menu's label before it passes `data` to the
template.

The route in the table is an example: the app's `index.ts` chooses each
path. The params are fixed, because `load` reads them: `:reference` on the
page of one transaction and `:code` on the page of one account.

| Page folder | Template | Data type | Example route | What `load` checks and reads |
|---|---|---|---|---|
| `overview` | `<Overview>` | `OverviewData` | `/b/books` | `Read`. |
| `journal` | `<Journal>` | `JournalData` | `/b/books/journal` | `Read`. The query narrows the entries on the server: `account`, `kinds`, `from`, `to`, `q` for a search, and `back` with `backText` for the link back. `effect=1` shows what each entry changed assets, liabilities and equity by, in three columns in place of the Amount column. |
| `equation` | `<Equation>` | `EquationData` | `/b/books/equation` | `Read`. The query picks the rows: `from` and `to` for the period, `account`, `q` for a search of the reference and the memo, `view=expanded` for equity in its parts, and `page`. With no period it shows the year of the last posted transaction. `at` is the reference of a posted transaction: the page shows the page of the worksheet that has its row, and marks the row. |
| `transaction` | `<Transaction>` | `TransactionData` | `/b/books/transactions/:reference` | `Read`. Throws a not-found error when no transaction has `req.params.reference`. The `back` and `backText` query is the link back. With none the link goes to `links.journal`. |
| `accounts` | `<Accounts>` | `AccountsData` | `/b/books/accounts` | `Read`. |
| `account` | `<Account>` | `AccountData` | `/b/books/accounts/:code` | `Read`. The `page` query picks a page of the register. Throws a not-found error when no account has `req.params.code`. |
| `statements` | `<Statements>` | `StatementsData` | `/b/books/statements` | `Read`. The query picks the period: `span` and `period`. |
| `compare` | `<Compare>` | `CompareData` | `/b/books/statements/compare` | `Read`. The `span` query is `month` or `quarter`. |
| `review` | `<Review>` | `ReviewData` | `/b/books/review` | `Read`. The `page` query picks a page of the waiting imports. |
| `rules` | `<Rules>` | `RulesData` | `/b/books/rules` | `Read`. The `page` query picks a page of the rules. |
| `books-check` | `<BooksCheck>` | `BooksCheckData` | `/b/books/books-check` | `Verify`. Runs `verify()`. |

Each template but `<BooksCheck>`, which links to no page, takes a required
`links` attribute as well as `data`. Its type is exported from the page's
folder with the data type. A member that is a `string` is the address of a
page, and a member that is a function returns the address of one record.

| Template | Links type | Members |
|---|---|---|
| `<Overview>` | `OverviewLinks` | `journal: string`, `statements: string`, `transaction: (reference: string) => string` |
| `<Journal>` | `JournalLinks` | `transaction: (reference: string) => string` |
| `<Equation>` | `EquationLinks` | `journal: string`, `transaction: (reference: string) => string` |
| `<Transaction>` | `TransactionLinks` | `journal: string`, `transaction: (reference: string) => string`, `equation: string` |
| `<Accounts>` | `AccountsLinks` | `account: (code: string) => string` |
| `<Account>` | `AccountLinks` | `accounts: string`, `transaction: (reference: string) => string` |
| `<Statements>` | `StatementsLinks` | `journal: string`, `equation: string` |
| `<Compare>` | `CompareLinks` | `journal: string` |
| `<Review>` | `ReviewLinks` | `rules: string`, `equation: string` |
| `<Rules>` | `RulesLinks` | `review: string` |

An address in `links` has no query, because the package writes a query
after it: the journal's filter after `journal`, the row to open after
`equation`, and the link back after `transaction(reference)`.

No page sends the journal to the browser. `load` adds up balances and
statements in Postgres and returns the finished rows. The journal page holds
the lines of the drafts, which a person edits in place, and one page of 200
posted lines, newest first, with a button that loads the 200 before them.
The account page shows 100 entries of the register a page. The review page
shows 50 waiting imports a page, oldest first, and the rules page 50 rules a
page. Each of the three reads its page from Postgres, with the page number
in the URL. The equation page shows 50 transactions a page, oldest first,
the same way. Each transaction is a row of what it changed assets,
liabilities and equity by and a row of the balances after it, with a check
that assets equal liabilities plus equity. At 40rem and narrower each
transaction is a card with a line for each part of the equation.

The equation page updates when a transaction is posted in another session.
Every function that posts a transaction (`post`, `postTransaction`,
`reverse`) notifies a `Channel` with the transaction's id after its write.
The equation page listens to the channel and calls `refreshEquation`, which
reads the page of the worksheet again: the new row is added, on the last
page at the end, and the balances of the band change. The rows already
drawn stay where they are. A new row is tinted for about two seconds, and
not at all for a person who asked for reduced motion.

The page of one transaction shows its `EquationEffect` under its entries.
For a draft the panel is marked as a draft and follows each line as it is
typed, with the difference while the entries do not balance. The statements
page states the equation above its balance sheet with `EquationBand`, for
the last day of the period.

Every page is built from the page templates of `@elements/ui`: `PageHeader`
for the title, `TableFrame` around each table, `Toolbar` for the controls
over a table, `FormSection` for a form and `DetailList` for the facts of one
record. The journal and the entries of a transaction are a `DataGrid` inside
a `TableFrame`.

Smaller templates an app can use in its own page:

| Template | Import | Attributes |
|---|---|---|
| `StatementTable` | `@elements/accounting-ledger/templates/statement-table` | `rows` from `incomeRows`, `balanceRows` or `cashRows`, `label`, `journal` (the address of the journal page) |
| `ComparisonTable` | `@elements/accounting-ledger/templates/comparison-table` | `comparison` from `incomeComparisonOf`, `balanceComparisonOf` or `cashComparisonOf`, `label`, `journal` (the address of the journal page) |
| `CashSources` | `@elements/accounting-ledger/templates/cash-sources` | `cash` from `cashSources`, `journal` (the address of the journal page) |
| `EquationEffect` | `@elements/accounting-ledger/templates/equation-effect` | `effects` from `effectsOfSource`, `effectsOfSources` or `effectOfTransaction`, `links` (an `EquationEffectLinks`: `transaction: (reference: string) => string` and `equation: string`), `back` (a `Back`, the page the template is on), `transactionLink` (false on the transaction's own page), `empty` (the line shown for no effects) |
| `EquationBand` | `@elements/accounting-ledger/templates/equation-band` | `amounts` from `equationTotals(day)`, `day`, `journal` (the address of the journal page), `view`, `back` (a `Back`), `equation` (the address of the equation page, for a link to it), `class` |

`journal`, and `links` on `EquationEffect`, are required: the app's page
that places the template gives the addresses, as it does for a page
template.

`EquationEffect` draws one panel for each transaction: what the transaction
is, its reference and day, then Assets = Liabilities + Equity with the
change to each and the accounts changed under each, a mark that the
transaction balances, and a link that opens the equation page at its row. A
reversed transaction names the transaction that reverses it. Several
transactions end with a line for their net change. The panels lay
themselves out by the width they are given: in a card narrower than 40rem
each term of the equation is a line.
