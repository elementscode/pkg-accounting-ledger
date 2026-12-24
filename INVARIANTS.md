# Invariants of @elements/accounting-ledger

Each statement below is true of every state the ledger's database can reach.
For each one this file says what holds it (a constraint or trigger of
`src/migrations/20261222100000-create-ledger.migration.sql`, by name, or a
function of the package) and which tests prove it. A test name is quoted
from the test file. "The model" is the reference ledger in
`src/test-model.ts`, and "the randomized test" is `src/fuzz.test.ts`, which
runs the same random operations against the package and the model.

Ten of the thirteen are held by the database: it refuses a write that
breaks one, whether the write comes from a statement typed into a database
shell, an app with a bug, or the package's own code. Three are held by code
only, and each says why.

## 1. A posted transaction balances

Every posted transaction has at least two entries, and its debits equal its
credits and are more than zero.

- Database: `transactionsGuard` checks the sums at the moment a draft is
  marked posted, and refuses a transaction inserted as posted. The constraint
  triggers `entriesBalanced` and `transactionsBalanced` check again when the
  database transaction commits.
- Code: `post` and `postTransaction` check first, to give a sentence a
  person can act on.
- Tests: `integrity.test.ts` "1: a draft is posted only when its debits equal
  its credits and are more than zero", "1: a transaction cannot be inserted
  as posted", "1: a draft out of balance that is fixed before it is posted
  passes the commit checks", "1: post refuses lines that do not balance, and
  writes nothing". `concurrency.test.ts` "1: with the row triggers switched
  off, the check at commit still refuses a posted transaction out of
  balance". The randomized test. `verify()`: `balanced`, `trial-balance`,
  `equation`.

## 2. An entry is one side, in integer cents

An entry of a posted transaction is a debit or a credit, never both and
never neither, and no amount is negative. Money is an integer number of
cents in `bigint` columns.

- Database: the check constraints `entriesDebit`, `entriesCredit` and
  `entriesOneSide`. `transactionsGuard` refuses to post a draft that has an
  entry with no amount.
- Code: `post` and the journal's line handlers accept only
  `Number.isSafeInteger` amounts, so a fraction of a cent, `NaN` and an
  amount past 2^53 are refused. A posting with one bad line is refused even
  when its other lines balance: the bad line is never dropped.
- Money arithmetic: every sum is added in Postgres as `bigint`. A sum is
  read into JavaScript as a number, which is exact up to 2^53 cents (about
  90 trillion dollars), and `verify()` has a check, `exact`, that no account
  total is past that. The package divides money in one place, cents by 100
  to print dollars. It rounds in one place, `toCents`, which turns a typed
  dollar amount into cents with `Math.round`: to the nearest cent, and a
  half cent toward positive infinity. The package never splits an amount
  into parts, so no leftover cent has to be given to one of the parts.
- Tests: `integrity.test.ts` "2: an entry is a debit or a credit in integer
  cents, never both and never negative", "2: amounts near the largest exact
  number are stored and added exactly". `verify()`: `sides`, `exact`.

## 3. A posted transaction never changes, and a correction is a reversal

No update or delete changes a posted transaction or any of its entries:
not the amounts, accounts, sides, day, memo, source or reference. Entries
are written only while their transaction is a draft. A draft can be changed
and deleted freely. A correction is a second posted transaction that names
the first in `reversesId` and has its entries with each debit and credit
swapped. A transaction is reversed once at most, and a reversal is not
reversed.

- Database: `transactionsGuard` (no update or delete of a posted row, a new
  row is a draft, `id`, `reference` and `reversesId` never change, a
  reversal names a posted transaction that is not a reversal and mirrors
  every entry of it). `entriesGuard` (an entry is added, changed or deleted
  only under a draft, and stays in its transaction). The unique index
  `transactionsReversesId`. The check `transactionsNotOwnReversal`.
  `transactionsNotTruncated` and `entriesNotTruncated` refuse `truncate`.
- Code: `saveTransaction`, `discardTransaction`, `postTransaction` and the
  journal's line handlers refuse a posted transaction with a sentence.
  `reverse` and `reenterTransaction` write corrections.
- Tests: the ten `integrity.test.ts` tests whose names start with "3:".
  `concurrency.test.ts` "3, 11: eight requests reversing one transaction at
  once write one reversal", "3: a posting of a draft waits for an edit of it
  that is under way, and sees the edit", "3: truncate is refused on the
  entries". The randomized test's tampering operation. `verify()`:
  `reversals`.

## 4. An account with entries stays what it is

An account that has an entry cannot be deleted, cannot change its kind, and
cannot take a code that moves it into or out of cash (below 1100) or the
long-term assets (1500 and above). A change of kind or of that part of the
code would move entries that are already posted to another line of the
statements. Its name can change, and so can its code while it stays on the
same side of 1100 and of 1500. A code is four digits, so codes
compare as text the way they compare as numbers.

- Database: the foreign key of `entries.accountId` (`on delete restrict`),
  `accountsGuard`, and the check `accountsCodeForm`.
- Tests: `integrity.test.ts` "4: an account with entries cannot be deleted",
  "4: an account with entries keeps its kind and its place in the
  statements", "4: an account with no entries can change its kind".
  `concurrency.test.ts` "4: a change of an account's kind waits for an entry
  being written to it, and is refused when the entry commits".

## 5. A source record posts once

`(source, sourceId)` is on one transaction at most. Posting a source that
was posted before writes nothing and returns the first transaction, also
when two requests post it at the same moment.

- Database: the unique constraint `transactionsSource` and the check
  `transactionsSourcePair`.
- Code: `post` inserts with `on conflict (source, sourceId) do nothing`, so
  the second of two requests waits for the first to commit and then reads
  its transaction. `postPayment`, `postRefund`, `postPayout`, `postReceipt`
  and `postInvoice` read the accounts of their lines and then write only
  through `post`, and refuse a call with no source or no sourceId.
- Tests: `integrity.test.ts` "5: a source and sourceId are stored once".
  `concurrency.test.ts` "5, 11: eight requests posting one source at once
  write one transaction, and each gets its id", "5, 11: eight reports of
  one payment at once post one transaction, and each gets it" and "5, 11: a
  payment, its refund and a payout each reported eight times at once post
  three transactions". `postings.test.ts` "the same source reported twice
  posts once and returns the first transaction". The randomized test, which
  posts through `post` and through the five functions. `verify()`:
  `sources`.

## 6. An import posts once, and its status agrees with its transaction

A source record is imported once. An import is posted exactly when it names
a posted transaction, and that transaction moves the import's amount on the
import's cash account. A posted import changes only after its transaction
was reversed: it then names the correcting transaction, or is withdrawn. A
withdrawn import never changes. The source, sourceId and cash account of an
import never change.

- Database: the unique constraint `importsSource`, the unique index
  `importsTransactionId`, the checks `importsPosted` and
  `importsPostedAccount`, and `importsGuard`.
- Code: `approveImport` and `classifyPending` lock the import's row before
  they post, and `correctImport` and `withdrawImport` correct by reversal.
- Tests: the five `integrity.test.ts` tests whose names start with "6:",
  every test of `corrections.test.ts`, and `concurrency.test.ts` "6, 11: eight approvals
  of one import at once post one transaction" and "6, 11: eight imports of
  one bank row at once store it once and post it once". `verify()`:
  `imports`.

## 7. Balances and statements are computed from posted entries, and nothing else

The ledger stores no balance and no total. Every balance, the trial
balance, the three statements and every figure a page shows is a query over
the entries of posted transactions. So: debits equal credits over everything
posted. Assets equal liabilities plus equity plus net income to date. The
income statement of a period equals the change in equity over it less what
owners put in. The cash flow statement starts from the cash held the day
before the period and ends with the cash held on its last day, which is
what the next period starts with. A draft counts in none of them.

- Held by code only: these are statements about what queries return, and a
  constraint checks stored rows, not query results. No table has a column
  for a balance or a total, so no stored figure can differ from the entries.
- Code: `src/reports.ts` and `accountBalances`, `ledgerBalance` and
  `journalEntries` in `src/services.ts`, each of which reads
  `status = 'posted'`.
- Tests: the randomized test compares, after every operation, each
  account's debits, credits and entry count with the model by SQL that
  shares nothing with the package (`storedSums`), and every 25 operations
  the statements with the model and with each other. `reports.test.ts`.
  `schema.test.ts` "balances and statements count posted transactions
  only". `verify()`: `statements`.

## 8. A day is the calendar day the caller gave

`postedOn` is a Postgres `date`. It is written from a string such as
`"2026-12-14"` with `::date` and read back as text, so no time zone takes
part and the day is the same in every time zone of the database session.
The ledger never turns an instant into a day for a posting: an app that has
an instant, such as the moment a payment was made, picks the day in the
company's time zone and passes that day. Two places choose a day when none
is given. `createTransaction()` with no argument dates a draft the
database's current day, and the journal page passes today's date in the
browser's time zone. A date the journal page's data grid editor returns is
a `Date` at midnight UTC, and `toDay` takes its UTC day.

- Database: the column type, and Postgres refuses a day that is not on the
  calendar.
- Tests: `integrity.test.ts` "8: a day is stored and read as the day given,
  in every time zone of the database session", "8: a draft is dated the day
  its writer gives".

## 9. A reference is unique and never given twice

Every transaction has its own reference, the reference never changes, and
a number that a rolled back or deleted transaction drew is not given again.

- Database: the unique constraint `transactionsReference`, the sequence
  `accountingLedger.transactionNumbers` (a sequence does not roll back),
  `accountingLedger.referenceOf`, and `transactionsGuard`.
- Tests: `integrity.test.ts` "9: a reference is unique, cannot change, and
  is not given again after a rollback or a deleted draft", "9: references
  stay distinct past ten thousand transactions". `verify()`: `references`.

## 10. A posting that fails leaves nothing

Every write of more than one statement is inside one `db.tx()`. A posting
made inside a caller's `db.tx()` is part of it, so a throw anywhere before
the commit removes the transaction, its entries, the import's new status and
any rule saved with it. The ledger calls two hooks of the app. `authorize`
runs before anything is read or written. `classify` runs outside every
database transaction, and when it throws the import waits for review with
the error as its reason.

- Held by code only: Postgres makes a database transaction all or nothing,
  and which statements are in one database transaction is decided by where
  the code calls `db.tx()`.
- Tests: `concurrency.test.ts` "10: a throw after a posting, inside the
  caller's database transaction, leaves nothing". The randomized test's
  failing hook, which throws at four points. `imports.test.ts` "a classify
  hook that throws keeps the transaction for review with the error as its
  reason".

## 11. Requests at the same moment cannot break the rules above

- Database: the unique indexes decide a race between two posts of one
  source, two reversals of one transaction and two imports of one record.
  `entriesGuard` takes a share lock on the transaction, so a posting and an
  edit of the same draft wait for each other. `transactionsGuard` takes a
  share lock on the row of `accountingLedger.books`, so a posting and a close of the
  books wait for each other. `accountsGuard` locks the account row.
- Code: `approveImport`, `classifyPending`, `correctImport` and
  `withdrawImport` read the import `for update`. `addAccounts`,
  `addStandardChart` and `saveAccount` take one advisory lock,
  `accountingLedger.chart`, before they write an account, and hold it until
  their database transaction ends. So one database transaction at a time
  writes the chart, and a second waits while it holds no code. A posting
  does not take the lock.
- A deadlock that Postgres reports ends one of the two database
  transactions with an error and nothing written. No path between two
  operations of the package is known to deadlock.
- Tests: every test of `concurrency.test.ts`, which commits on separate
  connections. For the chart: "11: eight calls of addStandardChart at once
  on books without it add each account once" and "11: addStandardChart at
  once with a posting, an import, addAccounts and callers that hold two of
  its codes", each run 20 times in a build.

## 12. Nothing changes in a closed period

`accountingLedger.books` has one row with `closedThroughOn`. No transaction dated on
or before that day can be posted, and a posted transaction never changes
(invariant 3), so the balances and statements of a closed period stay as
they are. The day moves forward with `closeBooks` and back only with
`reopenBooks`. A reversal, a correction of an import, or an import dated in
a closed period is dated the first open day.

- Database: `transactionsGuard`, the check `booksOneRow`, `booksKept`,
  `booksNotTruncated`, and `booksGuard`, which stamps `closedAt`.
- Tests: the five `integrity.test.ts` tests whose names start with "12:",
  the three `concurrency.test.ts` tests whose names start with "12:", and
  `corrections.test.ts` "a correction of an import in a closed period is
  dated the first open day, and the closed period keeps its numbers".
  `verify()`: `closed`, `books`.

## 13. Every function a browser can reach asks the app first

Each page's `load`, each `@rpc` function and each write of the `journal`
LiveTable calls `authorize(action)` before it reads or writes, and goes on
only when the app's hook returns `true`.

- Held by code only: who is asking is known to the app, not to the
  database.
- Tests: `authorize.test.ts`, one test for each action and for a hook that
  is missing, returns nothing, returns `false`, or answers late.

## What Each Trigger Costs

Measured on 2026-12-23 on the development machine, with a loop of 3,000
postings of two entries each in one database transaction (insert a draft,
insert two entries, mark it posted), with the commit checks run after each
statement. The figures are for one posting, and moved by a third between
runs.

| What ran | Microseconds per posting |
|---|---|
| No ledger trigger but the one that sets `updatedAt` | 54 |
| `transactionsGuard` and `entriesGuard`, without the two commit checks | 81 |
| Every trigger | 211 to 325 |

- `transactionsGuard` runs once for the insert of the draft (no query) and
  once when the draft is marked posted: one read of the row of
  `accountingLedger.books` with a share lock, and one sum over the draft's entries by
  the index `entriesTransactionId`. A reversal adds two comparisons of its
  entries with the entries of the transaction it names.
- `entriesGuard` runs once for each entry written: one read of the entry's
  transaction by its primary key, with a share lock.
- `entriesBalanced` and `transactionsBalanced` run at commit, once for each
  entry written and once for the change of status, and each sums the
  entries of one transaction. They are the larger part of the cost, about
  130 to 240 microseconds for a posting of two entries, and they repeat what
  `transactionsGuard` already checked. They stay because they are the last
  check before the commit and do not depend on the row triggers.
- `accountsGuard` runs on an update of an account and reads nothing unless
  the kind or the place of the code changes. `importsGuard` runs on a write
  of an import and reads the import's transaction only when the import is
  marked posted. `booksGuard` runs when the books are closed or reopened.

## How the Tests Were Checked

On 2026-12-23 the tests were checked by breaking the code on purpose, one
line at a time, running every test, and putting the line back. Twenty-four
faults were tried: debits and credits swapped in `post`, the `on conflict`
of a twice posted source removed, `<` for `<=` on the closing day, the
entry trigger made to refuse nothing, the posted filter dropped from the
statement sums, the first day of a period counted twice, `<` for `<=` in
`ledgerBalance`, the balance check taken out of the trigger and out of
`post`, the sign of an import flipped, a reversal that copies the wrong
side, the posted transaction trigger made to allow updates, `authorize`
made not to wait for its hook, the row lock taken out of an approval, out
of the entry trigger, out of the posting's read of `accountingLedger.books` and out
of the account trigger, the old filter that dropped a bad line put back in
`post`, references cut to four digits, the account trigger and the import trigger
made to refuse nothing, the commit check made to raise nothing, a journal
page that repeats its last line, and a reversal with no `on conflict`.
With twenty-three of the faults at least one test failed. With one fault
every test passed: with the row lock taken out of `accountsGuard`, a change of an account's kind no longer
waited for an entry being written to the account. The test
`concurrency.test.ts` "4: a change of an account's kind waits for an entry
being written to it, and is refused when the entry commits" was written for
it, and fails with that fault.
