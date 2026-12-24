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
cannot take a code that moves it into or out of cash (below 1100), the
long-term assets (1500 and above) or, for an equity account, the accounts
that hold earnings (3900 and above). A change of kind or of that part of the
code would move entries that are already posted to another line of the
statements, in closed periods too. Its name can change, and so can its code
while it stays on the same side of 1100, of 1500 and, for equity, of 3900. A
code is four digits, so codes
compare as text the way they compare as numbers.

- Database: the foreign key of `entries.accountId` (`on delete restrict`),
  `accountsGuard`, and the check `accountsCodeForm`.
- Tests: `integrity.test.ts` "4: an account with entries cannot be deleted",
  "4: an account with entries keeps its kind and its place in the
  statements", "4: an account with no entries can change its kind".
  `audit.test.ts` "ledger 11: an equity account with entries stays on its
  side of 3900, which the statements read its place from".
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
- Code: `repost` posts a record whose amounts changed. It reverses the
  transaction the record has and posts a second one whose stored sourceId
  is the record's sourceId, "#r" and a number, so the unique constraint
  holds for it too. One call at a time posts a record again: `repost` takes
  an advisory lock named by the source and sourceId first. At most one
  transaction of a record is not reversed, and `findPosting` returns it.
- Tests: `repost.test.ts`, and `concurrency.test.ts` "5, 11: eight reposts
  of one record at once with eight amounts leave one transaction that holds
  it" (50 rounds in a build) and "5, 11: eight reposts of one record at once
  with the same amount post it once".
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
import's cash account. The account it is posted to is never that cash
account: an entry on the cash account alone would move no money. A posted
import changes only after its transaction
was reversed: it then names the correcting transaction, or is withdrawn. A
withdrawn import never changes. The source, sourceId and cash account of an
import never change.

- Database: the unique constraint `importsSource`, the unique index
  `importsTransactionId`, the checks `importsPosted` and
  `importsPostedAccount`, and `importsGuard`.
- Code: `approveImport` and `classifyPending` lock the import's row before
  they post, and `correctImport` and `withdrawImport` correct by reversal.
  An approval, a rule and a suggestion that name the import's own cash
  account post nothing.
- Tests: the five `integrity.test.ts` tests whose names start with "6:",
  every test of `corrections.test.ts`, and `concurrency.test.ts` "6, 11: eight approvals
  of one import at once post one transaction" and "6, 11: eight imports of
  one bank row at once store it once and post it once". The three
  `audit.test.ts` tests whose names start with "ledger 10:". `verify()`:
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

A day is from 1900-01-01 to 2199-12-31. The periods a page lists run from
the first posted day to the last, and a posted transaction is never deleted,
so the two days bound every such list for good.

- Database: the column type, and Postgres refuses a day that is not on the
  calendar. The checks `transactionsPostedOnRange` and
  `importsPostedOnRange` hold the two days.
- Code: `isBookDay` in `src/models.ts`, which every function that takes a
  day asks before it writes or reads.
- Tests: `integrity.test.ts` "8: a day is stored and read as the day given,
  in every time zone of the database session", "8: a draft is dated the day
  its writer gives". `audit.test.ts` "ledger 12: a day is a day of the
  calendar from 1900-01-01 to 2199-12-31, in the code and in the database"
  and "ledger 12: the list of periods has an end whatever two days it is
  given".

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

## 11. Requests at the same moment cannot break the rules above, and none deadlocks with another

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
  does not take the lock. `saveRule`, `addRules` and an approval that saves
  a rule take a second advisory lock, `accountingLedger.rules`, the same
  way.
- Tests: every test of `concurrency.test.ts`, which commits on separate
  connections. For the chart: "11: eight calls of addStandardChart at once
  on books without it add each account once" and "11: addStandardChart at
  once with a posting, an import, addAccounts and callers that hold two of
  its codes", each run 20 times in a build.

### Lock Order

Two database transactions deadlock when each holds a lock the other asks
for. Postgres then ends one of them with the error "deadlock detected" and
nothing written. That cannot happen between two functions of this package,
because every function takes its locks in one order. A function takes only
some of the locks below, and never one of them after a later one.

1. The rows of `accountingLedger.imports` that exist, `for update`, in the
   order of their ids when there are several.
2. The advisory lock `accountingLedger.chart`.
3. The rows of `accountingLedger.accounts`, in the order of their codes. A
   change of an account's kind takes the row `for update`, in
   `accountsGuard`. A write of an entry, a rule or an import takes it `for
   key share`, and a function that writes for several accounts takes them
   all at once before its first write (`lockAccounts` in
   `src/services.ts`). Two `for key share` locks do not exclude each other,
   so two postings to the same accounts do not wait for each other.
4. The advisory lock `accountingLedger.rules`, and then the rows of
   `accountingLedger.rules`.
5. For each source record, in the order of source and sourceId: the unique
   key of its import, and then the unique key of its transaction. A
   reversal takes a share lock on the reversed transaction and then the
   unique key `transactionsReversesId`.
6. The row of a draft in `accountingLedger.transactions`, and then the rows
   of its entries.
7. The row of `accountingLedger.books`: a share lock by a posting, and the
   row itself by `closeBooks` and `reopenBooks`, which take nothing else.

A function that changes an import it locked in step 1 writes that import
last and takes no lock after it. A write of one line of a draft takes the
account of that line (step 3) after the draft and the line (step 6): it is
the last lock of that write, and no function holds a draft while it waits
for an account that another holds a draft for.

| Function | The locks it takes, in order |
|---|---|
| `post`, `postPayment`, `postRefund`, `postPayout`, `postReceipt`, `postInvoice` | The accounts of its lines, `for key share`, in the order of their codes. The unique key of its source and sourceId, when it has one. A share lock on the books. |
| `reverse`, `reverseTransaction` | A share lock on the reversed transaction. The unique key of the reversal. The accounts of the reversed entries, `for key share`. A share lock on the books. |
| `repost` | The advisory lock of its source record, before every lock above. The accounts of the transaction it reverses and of its new lines, together, in the order of their codes. Then the locks of `reverse` and of `post`. Test: "4, 11: a change of the kind of six accounts at once with reposts of a record to the last and the first of them". |
| `reenterTransaction` | The locks of `reverse`. It then writes a new draft, which no other request can see. |
| `importTransaction` | When a rule matches: the cash account and the rule's account, in the order of their codes. The unique key of the import. Then the locks of `post`. The classify hook's answer is stored by a second database transaction: the import, then the suggested account. |
| `importTransactions` | The cash accounts and rule accounts of every row, in the order of their codes. Then for each row, in the order of source and sourceId, the locks of `importTransaction`. |
| `approveImport` | The import. The chart lock, when it adds the proposed account. The cash account and the approved account, in the order of their codes. The rules lock, when it saves a rule. Then the locks of `post`. |
| `approveImports`, `approveAtOrAbove` | Every import of the list, in the order of the ids. Their accounts, in the order of the codes. Then the locks of `post` for each. |
| `classifyPending` | For one import at a time: the import, then the locks of `post`. |
| `correctImport`, `withdrawImport` | The import. Then the locks of `reverse`, and for a correction the locks of `post`. |
| `addAccounts`, `saveChart` | The chart lock. Each account that exists, in the order of the codes: `for update` when its kind changes. |
| `saveAccount` | The chart lock. Its one account. |
| `addStandardChart` | The chart lock. It changes no account that exists. |
| `saveRule` | The rule's account, `for key share`. The rules lock. |
| `addRules` | The accounts of the rules, in the order of their codes. The rules lock. |
| `deleteRule` | Its one rule. |
| `closeBooks`, `reopenBooks` | The row of the books. |
| `createTransaction`, `saveTransaction` | The row of one draft. |
| `journal` insert | A share lock on the draft. The account of the line. |
| `journal` update | The draft. The line. The account of the line. |
| `journal` delete | A share lock on the draft. The line. |
| `postTransaction` | The draft. Its lines with no amount, which it deletes. A share lock on the books. |
| `discardTransaction` | The draft. Its lines. |
| `sample` | The chart lock, when it adds accounts. Every account it posts to, in the order of the codes. The rules lock, which it holds to its end, so a second call at the same moment waits there. Then the locks of `post` and `importTransaction` for each entry. |

The triggers take these locks for whoever writes the row. `entriesGuard`
takes a share lock on the transaction of the entry. The foreign keys of an
entry take its transaction and its account `for key share` when the
statement that wrote the entry ends, in the order the statement wrote its
rows. The foreign keys of a rule and of an import take their accounts the
same way. `transactionsGuard` takes a share lock on the reversed
transaction when a reversal is inserted, and on the row of the books when a
draft is posted. `accountsGuard` takes the account `for update` when its
kind or its place in the statements changes. `booksGuard` takes the row of
the books. `importsGuard` takes no lock.

Before 2026-12-24 eleven pairs of functions took two locks in opposite
orders. Each has a test in `concurrency.test.ts` that races the pair 50
times in a build on separate connections. Each test failed with "deadlock
detected" before the fix, in the round shown, and passes with it. For the
pair of two `saveRule` calls that is the second of its two tests.

| Pair | The two orders that crossed | Round of the first deadlock before the fix |
|---|---|---|
| `addAccounts` changing the kind of several accounts, and `post` | `addAccounts` took the accounts in the order of their codes. `post` took the account of each line in the order of the lines. | 1 |
| The same `addAccounts`, and `importTransaction` with a matching rule | The import took its cash account when the row was stored, and the rule's account when the entry was posted. | 1 |
| The same `addAccounts`, and `importTransactions` | The batch took the accounts of each row as it reached the row. | 1 |
| The same `addAccounts`, and `approveImports` | The approval took the accounts of each import as it reached the import. | 30 |
| The same `addAccounts`, and `addRules` | `addRules` took the account of each rule in the order of the patterns. | 1 |
| `journal` update and `journal` delete of one line | The update took the draft and then the line. The delete took the line and then a share lock on the draft. | 6 |
| `postTransaction` and `journal` update of a line with no amount | The posting took the line, to delete it, and then the draft. The update took the draft and then the line. | 14 |
| `postTransaction` and `discardTransaction` of one draft | The posting took a line with no amount and then the draft. The discard took the draft and then its lines. | 2 |
| `discardTransaction` and `journal` delete | The discard took the draft and then its lines. The delete took the line and then a share lock on the draft. | 37 |
| `saveRule` on two rules that each take the other's pattern | Each held its own rule and asked for the pattern of the other. | 3, with both held at their rules (see below) |
| Two calls of `approveImports` with a `correctImport` between them | Each call took the imports in the order of their days, and the correction changed a day between the two reads. | 3 |

The tests are "4, 11: a change of the kind of six accounts at once with
postings to the last and the first of them", the four tests that follow it
with "an import that a rule posts", "a batch of imports that rules post",
"an approval of several imports" and "rules added for the last and the
first of them", "11: an edit and a delete of one line of a draft at once
both end", "11: a posting of a draft at once with an edit of its line that
has no amount", "11: a posting of a draft at once with a discard of it",
"11: a discard of a draft at once with a delete of one of its lines", "11:
two rules that each take the other's pattern at once both end" and "6, 11:
two approvals of the same imports at once with a correction that changes
their order".

The pair of two `saveRule` calls was fixed by reasoning, and the test named
"11: two rules that each take the other's pattern at once both end" never
failed before the fix: in 50 rounds each call ended with "duplicate key
value", because one update had checked the unique index before the other
had written its row. The two cross only when both have written their rows
and neither has checked the index, which is a few microseconds of one
statement. A second test makes them meet there: "11: two rules that each
take the other's pattern, each held at its own rule and let go together,
both end". It adds a trigger that stops each update with its rule locked
while the test holds an advisory lock, starts both, and lets go when both
wait. Run on 2026-12-24 against the code before the fix (commit `bdc51af`,
in a worktree with a database of its own), it failed with "deadlock
detected" in 20 of 50 rounds, first in round 3. With the rules lock the
second call waits before it locks its rule, and the test passes.

The pairs that never crossed, and why:

| Pair | Why neither waits for the other while it holds a lock the other asks for |
|---|---|
| Two postings, of any of the posting functions | Their account locks do not exclude each other. With the same source and sourceId the second waits at the unique key, and the first asks for nothing the second holds. Test: "11: a posting does not wait for a posting that is under way, to the same accounts or to others". |
| A posting and `closeBooks` or `reopenBooks` | The close takes the row of the books and nothing else. |
| `reverse`, `correctImport` or `withdrawImport`, and a change of kind | Every account of a reversed transaction has entries, so the change of kind is refused at the first of them, before it asks for a second account. |
| Two reversals of one transaction | Both hold a share lock on the reversed transaction, which does not exclude the other. The second waits at the unique key of the reversal. |
| `saveAccount` and any other function | It takes the chart lock and then one account, and nothing after. |
| `addAccounts`, `saveChart`, `addStandardChart` and `saveAccount` with each other | One at a time holds the chart lock. |
| Two calls of `importTransactions` with the same rows | Both store the rows in the order of source and sourceId. |
| An import of a row that is being approved, corrected or classified | The import waits for the row only after the other function has written it, and that function takes no lock after that write. |
| Two approvals, or an approval and a correction, a withdrawal or `classifyPending`, of one import | The second waits at the import, its first lock. |
| `deleteRule` and any other function | It takes one rule and nothing else. |
| Two edits of lines of one draft | Both take the draft first. Test: "3: edits of two lines of one draft at once all commit". |
| `journal` insert and any other write of the draft | The insert takes a share lock on the draft and writes a line no other request can see. |

This holds for each function called in a database transaction of its own.
A `db.tx()` of an app that calls several functions takes the locks of the
second call after the locks of the first. Two such transactions that call
the same functions in opposite orders can each wait for the other, as any
two database transactions can, so an app that puts several calls in one
`db.tx()` makes them in one order everywhere. One such transaction is
tested: a `db.tx()` that calls `addAccounts` and then `addStandardChart`,
in "11: addStandardChart at once with a posting, an import, addAccounts and
callers that hold two of its codes". A statement typed into a database
shell takes the locks of the triggers above in the order of its own rows.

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
only when the app's hook returns `true`. With nobody signed in the ledger
throws `AuthError` and the hook is not asked. An approval that adds a rule
asks for `ManageRules` as well as `Approve`, and `saveChart`, which returns
the chart, for `Read` as well as `ManageAccounts`.

- Held by code only: who is asking is known to the app, not to the
  database.
- Tests: `authorize.test.ts`, one test for each action and for a hook that
  is missing, returns nothing, returns `false`, or answers late.
  `signed-out.test.ts`, which names every exported function and every page.
  `readme-authorize.test.ts`. `audit.test.ts` "h3:" and "m9:".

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
