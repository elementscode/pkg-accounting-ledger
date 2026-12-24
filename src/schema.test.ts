import { test, assert, equal, throws, db } from "@elements/app";
import { configure } from "./test-configure";
import {
  approveImport,
  classifyPending,
  importTransaction,
  importTransactions,
  listPendingImports,
  listRules,
  saveRule,
} from "./imports";
import {
  ACCOUNT_KINDS,
  Account,
  AccountKind,
  Classification,
  ImportOutcome,
  ImportStatus,
  ImportedTransaction,
  JournalLine,
  RuleKind,
  TransactionStatus,
} from "./models";
import {
  accountBalances,
  addAccounts,
  createTransaction,
  findAccount,
  findTransaction,
  journal,
  journalEntries,
  ledgerBalance,
  listAccounts,
  post,
  postTransaction,
  saveAccount,
} from "./services";

const CHART = [
  { code: "1010", name: "Checking", kind: AccountKind.Asset },
  { code: "4000", name: "Subscriptions", kind: AccountKind.Income },
  { code: "6120", name: "Cloud Hosting", kind: AccountKind.Expense },
];

function setUp(classify?: (t: ImportedTransaction, accounts: Account[]) => Classification): void {
  configure({}, { authorize: () => true, classify });
  addAccounts(CHART);
}

function bank(sourceId: string, cash: Partial<ImportedTransaction>): ImportedTransaction {
  return {
    source: "bank",
    sourceId,
    postedOn: "2026-12-14",
    description: "AWS Monthly Bill",
    amountCents: -89983,
    ...cash,
  };
}

/* A sale posted with post(), and its transaction id. */
function sale(cents: number): string {
  return post({
    postedOn: "2026-12-02",
    memo: "Subscription",
    lines: [
      { code: "1010", debitCents: cents, creditCents: 0 },
      { code: "4000", debitCents: 0, creditCents: cents },
    ],
  });
}

function statusOf(transactionId: string): TransactionStatus {
  return db.query<{ status: TransactionStatus }>`
    select status
    from accountingLedger.transactions
    where id = ${transactionId}
  `.firstOrThrow().status;
}

/* Runs the checks Postgres holds until the commit now, as a commit would.
   A test runs in a database transaction that never commits. */
function commitChecks(): void {
  db.query`set constraints all immediate`;
  db.query`set constraints all deferred`;
}

function line(transactionId: string, code: string, debitCents: number, creditCents: number): JournalLine {
  return {
    id: crypto.randomUUID(),
    transactionId,
    reference: "",
    postedOn: "2026-12-18",
    memo: "Stripe sale",
    status: TransactionStatus.Draft,
    accountId: findAccount(code).id,
    debitCents,
    creditCents,
    createdAt: new Date(),
  };
}

function balanceOf(code: string): number {
  return accountBalances().find((each) => each.account.code === code)?.cents ?? 0;
}

/*
 * Each column that holds one of a list of values: the column, its check
 * constraint under the name Postgres stores, which is the migration's name
 * in snake_case, and the TypeScript enum that is the list.
 */
const VALUE_COLUMNS = [
  {
    column: "accountingLedger.accounts.kind",
    constraint: "accounts_kind_check",
    values: Object.values(AccountKind) as string[],
  },
  {
    column: "accountingLedger.transactions.status",
    constraint: "transactions_status_check",
    values: Object.values(TransactionStatus) as string[],
  },
  {
    column: "accountingLedger.rules.kind",
    constraint: "rules_kind_check",
    values: Object.values(RuleKind) as string[],
  },
  {
    column: "accountingLedger.imports.status",
    constraint: "imports_status_check",
    values: Object.values(ImportStatus) as string[],
  },
  {
    column: "accountingLedger.imports.newAccountKind",
    constraint: "imports_new_account_kind_check",
    values: Object.values(AccountKind) as string[],
  },
];

/*
 * The values each check constraint of the package's tables allows, by the
 * constraint's stored name, in the order the migration lists them. The
 * tables are named in the query, because Elements converts a name written
 * in the SQL and passes a ${} value as it is.
 */
function allowedValues(): Record<string, string[]> {
  const rows = db.query<{ name: string; definition: string }>`
    select
      held.conname as name,
      pg_get_constraintdef(held.oid) as definition
    from pg_constraint as held
    where
      held.contype = 'c'
      and held.conrelid in (
        'accountingLedger.accounts'::regclass,
        'accountingLedger.transactions'::regclass,
        'accountingLedger.rules'::regclass,
        'accountingLedger.imports'::regclass
      )
  `.all();

  const allowed: Record<string, string[]> = {};

  for (const row of rows) {
    allowed[row.name] = [...row.definition.matchAll(/'((?:[^']|'')*)'::text/g)].map((found) => found[1]);
  }

  return allowed;
}

test("schema", () => {
  test("each check constraint allows exactly the values of its TypeScript enum", () => {
    const constraints = allowedValues();

    for (const each of VALUE_COLUMNS) {
      const allowed = constraints[each.constraint] ?? [];
      const where = `${each.column} (${each.constraint})`;

      for (const value of each.values) {
        equal(allowed.includes(value), true, `${where} does not allow "${value}", a value of the enum`);
      }

      for (const value of allowed) {
        equal(each.values.includes(value), true, `${where} allows "${value}", which the enum does not have`);
      }

      equal(allowed, each.values, `${where} lists its values in another order than the enum`);
    }
  });

  test("no enum type is left in the ledger's schema", () => {
    const types = db.query<{ name: string }>`
      select t.typname as name
      from pg_type t
      join pg_namespace n on n.oid = t.typnamespace
      where t.typtype = 'e'
        and n.nspname = 'accounting_ledger'
    `.all();

    equal(types.map((type) => type.name), []);
  });

  test("every kind of account is stored and read back as its enum member", () => {
    configure({}, { authorize: () => true });

    ACCOUNT_KINDS.forEach((kind, index) => {
      saveAccount({ code: `9${index}00`, name: `Account ${kind}`, kind });
    });

    equal(listAccounts().map((account) => account.kind), ACCOUNT_KINDS);
    equal(Object.values(AccountKind), ACCOUNT_KINDS);
  });

  test("a kind of account outside the list is refused by the database", () => {
    const err = throws(() => addAccounts([{ code: "9999", name: "Other", kind: "other" as AccountKind }]));

    assert(err.message.includes("accounts_kind_check"), `got ${err}`);
  });

  test("an account needs a code and a name, and a code is used once", () => {
    throws(() => addAccounts([{ code: "", name: "No code", kind: AccountKind.Asset }]));
    throws(() => addAccounts([{ code: "9999", name: "", kind: AccountKind.Asset }]));

    addAccounts(CHART);

    throws(() => db.query`
      insert into accountingLedger.accounts (
        code,
        name,
        kind
      ) values (
        '1010',
        'Savings',
        'asset'
      )
    `);
  });

  test("each kind of rule is stored and read back as its enum member", () => {
    setUp();

    const account = findAccount("6120");

    equal(saveRule({ pattern: "aws", accountId: account.id }).kind, RuleKind.Contains);
    equal(saveRule({ pattern: "AWS Monthly Bill", kind: RuleKind.Exact, accountId: account.id }).kind, RuleKind.Exact);
    equal(listRules().map((rule) => rule.kind), [RuleKind.Contains, RuleKind.Exact]);

    throws(() => saveRule({ pattern: "github", kind: "prefix" as RuleKind, accountId: account.id }));

    const err = throws(() => db.query`
      update accountingLedger.rules
      set kind = 'prefix'
    `);

    assert(err.message.includes("rules_kind_check"), `got ${err}`);
  });

  test("an account with a rule cannot be deleted", () => {
    setUp();

    const account = findAccount("6120");

    saveRule({ pattern: "aws", accountId: account.id });

    throws(() => db.query`
      delete from accountingLedger.accounts
      where id = ${account.id}
    `);
  });

  test("an import is pending, then waits for review, then is posted", () => {
    setUp();

    const [stored] = importTransactions([bank("TX1", { cashAccountCode: "1010" })], { classify: false });

    equal(stored.status, ImportOutcome.Review);
    equal(listPendingImports()[0].status, ImportStatus.Pending);

    classifyPending();

    equal(listPendingImports()[0].status, ImportStatus.Review);

    // A status outside the list is refused while the import waits, where
    // the list is the one rule it breaks.
    const err = throws(() => db.query`
      update accountingLedger.imports
      set status = 'archived'
    `);

    assert(err.message.includes("imports_status_check"), `got ${err}`);

    approveImport(stored.importId ?? "", { accountId: findAccount("6120").id, pattern: "" });

    const posted = db.query<{ status: ImportStatus }>`
      select status
      from accountingLedger.imports
      where id = ${stored.importId ?? ""}
    `.firstOrThrow();

    equal(posted.status, ImportStatus.Posted);
    equal(listPendingImports().length, 0);
  });

  test("an import names its cash account by id or by code, and one of them is needed", () => {
    setUp();

    const cash = findAccount("1010");
    const byId = importTransaction(bank("TX1", { cashAccountId: cash.id }));
    const byCode = importTransaction(bank("TX2", { cashAccountCode: "1010" }));

    equal(byId.status, ImportOutcome.Review);
    equal(byCode.status, ImportOutcome.Review);
    equal(listPendingImports().map((each) => each.cashAccountId), [cash.id, cash.id]);
    equal(listPendingImports().map((each) => each.cashAccountCode), ["1010", "1010"]);

    throws(() => importTransaction(bank("TX3", {})));
    throws(() => importTransaction(bank("TX4", { cashAccountId: crypto.randomUUID() })));
    throws(() => importTransaction(bank("TX5", { cashAccountCode: "1999" })));

    equal(listPendingImports().length, 2);
  });

  test("an import keeps its cash account when the account's code changes", () => {
    setUp();

    const cash = findAccount("1010");
    const waiting = importTransaction(bank("TX1", { cashAccountCode: "1010" }));

    saveAccount({ ...cash, code: "1020" });

    equal(listPendingImports()[0].cashAccountCode, "1020");

    approveImport(waiting.importId ?? "", { accountId: findAccount("6120").id, pattern: "" });

    equal(ledgerBalance("1020", "2026-12-31"), -89983);
    equal(ledgerBalance("6120", "2026-12-31"), 89983);
  });

  test("an account with an import cannot be deleted", () => {
    setUp();

    importTransaction(bank("TX1", { cashAccountCode: "1010" }));

    throws(() => db.query`
      delete from accountingLedger.accounts
      where code = '1010'
    `);
  });

  test("a proposed account is stored in three columns, all set or none", () => {
    setUp((transaction, accounts) => ({
      accountId: "",
      confidence: 0.8,
      reason: "No account fits",
      newAccount: { code: "6300", name: "Professional Fees", kind: AccountKind.Expense },
    }));

    importTransaction(bank("TX1", { cashAccountCode: "1010" }));

    equal(listPendingImports()[0].newAccount, { code: "6300", name: "Professional Fees", kind: AccountKind.Expense });

    throws(() => db.query`
      update accountingLedger.imports
      set newAccountName = null
    `);

    const err = throws(() => db.query`
      update accountingLedger.imports
      set newAccountKind = 'other'
    `);

    assert(err.message.includes("imports_new_account_kind_check"), `got ${err}`);
  });

  test("an import refuses no amount, a confidence over 1, and a status that disagrees with its transaction", () => {
    setUp();

    const waiting = importTransaction(bank("TX1", { cashAccountCode: "1010" }));
    const transactionId = sale(5000);

    throws(() => db.query`
      update accountingLedger.imports
      set amountCents = 0
    `);

    throws(() => db.query`
      update accountingLedger.imports
      set confidence = 1.5
    `);

    throws(() => db.query`
      update accountingLedger.imports
      set status = 'posted'
    `);

    throws(() => db.query`
      update accountingLedger.imports
      set transactionId = ${transactionId}
    `);

    // Posted with a transaction and no account.
    throws(() => db.query`
      update accountingLedger.imports
      set
        status = 'posted',
        transactionId = ${transactionId}
    `);

    equal(listPendingImports()[0].id, waiting.importId);
  });

  test("the transaction of a posted import cannot be deleted", () => {
    setUp();

    const waiting = importTransaction(bank("TX1", { cashAccountCode: "1010" }));
    const approved = approveImport(waiting.importId ?? "", { accountId: findAccount("6120").id, pattern: "" });

    throws(() => db.query`
      delete from accountingLedger.transactions
      where id = ${approved.transactionId}
    `);
  });

  test("post writes a posted transaction, and createTransaction a draft", () => {
    setUp();

    equal(statusOf(sale(5000)), TransactionStatus.Posted);
    equal(findTransaction(createTransaction()).status, TransactionStatus.Draft);

    const err = throws(() => db.query`
      update accountingLedger.transactions
      set status = 'void'
      where status = 'draft'
    `);

    assert(err.message.includes("transactions_status_check"), `got ${err}`);
  });

  test("a transaction is inserted as a draft, never as posted", () => {
    setUp();

    const err = throws(() => db.query`
      insert into accountingLedger.transactions (
        memo,
        status
      ) values (
        'Empty',
        'posted'
      )
    `);

    assert(err.message.includes("A new transaction is a draft"), `got ${err}`);
  });

  test("a draft with entries that do not balance commits, and cannot be marked posted", () => {
    setUp();

    const draft = findTransaction(createTransaction());

    db.query`
      insert into accountingLedger.entries (
        transactionId,
        accountId,
        debitCents
      ) values (
        ${draft.id},
        ${findAccount("1010").id},
        5000
      )
    `;

    commitChecks();

    const err = throws(() => db.query`
      update accountingLedger.transactions
      set status = 'posted'
      where id = ${draft.id}
    `);

    assert(err.message.includes("do not balance"), `got ${err}`);
    equal(statusOf(draft.id), TransactionStatus.Draft);
  });

  test("an entry is a debit or a credit, and neither is negative", () => {
    setUp();

    const draft = findTransaction(createTransaction());
    const transactionId = draft.id;

    journal.view({ status: TransactionStatus.Draft }).insert(line(transactionId, "1010", 5000, 0));

    throws(() => db.query`
      update accountingLedger.entries
      set
        debitCents = 5000,
        creditCents = 5000
      where transactionId = ${transactionId}
    `);

    throws(() => db.query`
      update accountingLedger.entries
      set debitCents = -1
      where transactionId = ${transactionId}
    `);

    throws(() => db.query`
      update accountingLedger.entries
      set creditCents = -1
      where transactionId = ${transactionId}
    `);
  });

  test("an account with an entry cannot be deleted", () => {
    setUp();
    sale(5000);

    throws(() => db.query`
      delete from accountingLedger.accounts
      where code = '4000'
    `);
  });

  test("a transaction written a line at a time is a draft until a person posts it", () => {
    setUp();

    const view = journal.view({ status: TransactionStatus.Draft });
    const transactionId = crypto.randomUUID();
    const debit = view.insert(line(transactionId, "1010", 10800, 0));

    equal(statusOf(transactionId), TransactionStatus.Draft);

    const credit = view.insert(line(transactionId, "4000", 0, 10000));

    // Out of balance, it cannot be posted.
    throws(() => postTransaction(transactionId));
    equal(statusOf(transactionId), TransactionStatus.Draft);

    // In balance it is still a draft: balancing does not post it.
    view.update({ ...credit, creditCents: 10800 });
    equal(statusOf(transactionId), TransactionStatus.Draft);
    commitChecks();

    equal(postTransaction(transactionId).status, TransactionStatus.Posted);
    commitChecks();

    // A posted line is not changed or deleted through the journal.
    throws(() => view.update({ ...debit, debitCents: 1 }));
    throws(() => view.delete(credit));
    throws(() => view.insert(line(transactionId, "1010", 1, 0)));
    equal(balanceOf("1010"), 10800);
  });

  test("posting a draft drops its lines with no amount", () => {
    setUp();

    const view = journal.view({ status: TransactionStatus.Draft });
    const transactionId = crypto.randomUUID();

    view.insert(line(transactionId, "1010", 0, 0));
    throws(() => postTransaction(transactionId));

    view.insert(line(transactionId, "1010", 900, 0));
    view.insert(line(transactionId, "4000", 0, 900));
    postTransaction(transactionId);

    equal(journalEntries().filter((each) => each.transactionId === transactionId).length, 2);
  });

  test("balances and statements count posted transactions only", () => {
    setUp();
    sale(5000);

    const draft = crypto.randomUUID();
    const view = journal.view({ status: TransactionStatus.Draft });

    view.insert(line(draft, "1010", 700, 0));
    view.insert(line(draft, "4000", 0, 700));

    equal(balanceOf("1010"), 5000);
    equal(accountBalances().find((each) => each.account.code === "1010")?.entries, 1);
    equal(ledgerBalance("1010", "2026-12-31"), 5000);
    equal(journalEntries().some((each) => each.transactionId === draft), false);
    equal(journal.view({ status: TransactionStatus.Draft }).filter((each) => each.transactionId === draft).length, 2);

    postTransaction(draft);

    equal(balanceOf("1010"), 5700);
    equal(journalEntries().filter((each) => each.transactionId === draft).length, 2);
  });

  test("a transaction has a source and a sourceId together, or neither", () => {
    setUp();

    const lines = [
      { code: "1010", debitCents: 5000, creditCents: 0 },
      { code: "4000", debitCents: 0, creditCents: 5000 },
    ];

    throws(() => post({ postedOn: "2026-12-02", memo: "Sale", source: "billing.payment", lines }));
    throws(() => post({ postedOn: "2026-12-02", memo: "Sale", sourceId: "pay_1", lines }));

    const first = post({ postedOn: "2026-12-02", memo: "Sale", lines });
    const second = post({ postedOn: "2026-12-02", memo: "Sale", source: "", sourceId: "", lines });

    assert(first !== second, "two transactions with no source were taken for one");

    const stored = db.query<{ source: string | null; sourceId: string | null }>`
      select
        source,
        sourceId
      from accountingLedger.transactions
      where id = ${second}
    `.firstOrThrow();

    equal(stored.source, null);
    equal(stored.sourceId, null);

    throws(() => db.query`
      update accountingLedger.transactions
      set source = 'bank'
      where id = ${second}
    `);

    throws(() => db.query`
      update accountingLedger.transactions
      set
        source = '',
        sourceId = ''
      where id = ${second}
    `);
  });
});
