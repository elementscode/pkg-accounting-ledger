import { Sql, ValidationError, db, sql } from "@elements/app";
import { authorize, accountingLedgerHooks } from "./configure";
import {
  ACCOUNT_KINDS,
  Account,
  Approval,
  Approved,
  Classification,
  ImportChange,
  ImportOutcome,
  ImportResult,
  ImportState,
  ImportStatus,
  ImportedTransaction,
  AccountingLedgerAction,
  NewAccount,
  PendingImport,
  Rule,
  RuleKind,
  SavedRule,
  StoredImport,
  isBookDay,
} from "./models";
import { derivePattern } from "./patterns";
import {
  addAccounts,
  findAccount,
  findAccountById,
  listAccounts,
  lockAccounts,
  openDay,
  post,
  reverse,
} from "./services";

/* A stored import: the transaction as it came, and where it stands. */
interface ImportRow extends StoredImport {
  id: string;
  status: ImportStatus;
  accountId: string | null;
  confidence: number | null;
  reason: string | null;
  newAccount: NewAccount | null;
  transactionId: string | null;
}

/* Every stored import with the code its cash account has now, and its
   proposed account as one object or null. filter is a where clause. */
function importRows(filter: Sql): Sql {
  return sql`
    select
      i.id,
      i.source,
      i.sourceId,
      i.postedOn::text as postedOn,
      i.description,
      i.amountCents::float8 as amountCents,
      i.cashAccountId,
      cash.code as cashAccountCode,
      i.status,
      i.accountId,
      i.confidence,
      i.reason,
      case
        when i.newAccountCode is null then null
        else jsonb_build_object(
          'code', i.newAccountCode,
          'name', i.newAccountName,
          'kind', i.newAccountKind
        )
      end as newAccount,
      i.transactionId
    from accountingLedger.imports i
    join accountingLedger.accounts cash on cash.id = i.cashAccountId
    ${filter}
  `;
}

/**
 * Every saved rule, in the order of its pattern.
 *
 * @server
 */
export function listRules(): Rule[] {
  return db.query<Rule>`
    select
      id,
      pattern,
      kind,
      accountId
    from accountingLedger.rules
    order by
      lower(pattern),
      id
  `.all();
}

/** How many rules one page of the rules page holds. */
export const RULES_PAGE = 50;

/** One page of the saved rules, and how many rules there are in all. */
export interface RulePage {
  rules: Rule[];
  total: number;

  /** The page the rules are from, counted from 1. A page past the last is the last. */
  page: number;
}

/* The page to show of a list of total rows: page when it is a whole number
   from 1 to the last page, the last page when it is past it, else 1. */
function shownPage(page: number, total: number, pageSize: number): number {
  const pages = Math.max(1, Math.ceil(total / pageSize));

  if (!Number.isInteger(page)) {
    return 1;
  }

  return Math.min(Math.max(page, 1), pages);
}

/**
 * One page of the saved rules, in the order of listRules(). A page holds
 * RULES_PAGE rules, and page counts from 1.
 *
 * @server
 */
export function listRulesPage(page: number = 1): RulePage {
  const total = db.query<{ count: number }>`
    select count(*)::int as count
    from accountingLedger.rules
  `.firstOrThrow().count;

  const shown = shownPage(page, total, RULES_PAGE);

  const rules = db.query<Rule>`
    select
      id,
      pattern,
      kind,
      accountId
    from accountingLedger.rules
    order by
      lower(pattern),
      id
    limit ${RULES_PAGE}
    offset ${(shown - 1) * RULES_PAGE}
  `.all();

  return { rules, total, page: shown };
}

/**
 * The rule that matches a description, or undefined when none does. Case is
 * ignored. When several rules match, the one with the longest pattern wins,
 * since it says the most about the description.
 *
 * @server
 */
export function matchRule(description: string): Rule | undefined {
  return db.query<Rule>`
    select
      id,
      pattern,
      kind,
      accountId
    from accountingLedger.rules
    where (kind = ${RuleKind.Contains}::accountingLedger.ruleKind and position(lower(pattern) in lower(${description})) > 0)
      or (kind = ${RuleKind.Exact}::accountingLedger.ruleKind and lower(pattern) = lower(${description}))
    order by
      length(pattern) desc,
      createdAt,
      id
    limit 1
  `.first() ?? undefined;
}

/*
 * Lets one database transaction at a time write the rules: takes a lock
 * that is given back when the caller's database transaction ends. Every
 * function here that adds or changes a rule calls it before the write, and
 * after lockAccounts for the rule's account.
 *
 * A write of a rule locks its pattern until the database transaction ends.
 * A rule that takes the pattern of a second rule, while the second takes
 * the pattern of the first, holds its own pattern and asks for the other's:
 * each waits for the other, and Postgres stops one with "deadlock
 * detected". With this lock the second writer waits here, holding no
 * pattern, until the first is done.
 */
function lockRules(): void {
  db.query`select pg_advisory_xact_lock(hashtextextended('accountingLedger.rules', 0))`;
}

/* Saves a rule with no access check, for the functions here that already
   made one. A pattern that is already a rule takes the new account. The
   rule's account is locked first and the rules second, the order every
   writer of a rule takes them in. */
function writeRule(rule: SavedRule): Rule {
  checkedRule(rule);

  return db.tx(() => {
    lockAccounts([rule.accountId]);
    lockRules();

    return storeRule(rule);
  });
}

/* The pattern and the kind of a rule to save. A rule with no pattern, or
   with a kind that is not one of the two, is refused. */
function checkedRule(rule: SavedRule): { pattern: string; kind: RuleKind } {
  const pattern = String(rule.pattern ?? "").trim();
  const kind = rule.kind ?? RuleKind.Contains;

  if (pattern === "") {
    throw new ValidationError("A rule needs a pattern to look for.");
  }

  if (kind !== RuleKind.Contains && kind !== RuleKind.Exact) {
    throw new ValidationError("A rule matches a description that contains its pattern, or one that is its pattern.");
  }

  return { pattern, kind };
}

/* Adds the rule of an approval, with no access check: the approval has
   asked for ManageRules. A pattern that is already a rule keeps its rule as
   it is, and undefined is returned: an approval never points a rule that
   exists at another account. The locks are those of writeRule. */
function addRuleOnce(rule: SavedRule): Rule | undefined {
  const { pattern, kind } = checkedRule(rule);

  return db.tx(() => {
    lockAccounts([rule.accountId]);
    lockRules();

    return db.query<Rule>`
      insert into accountingLedger.rules (
        pattern,
        kind,
        accountId
      ) values (
        ${pattern},
        ${kind}::accountingLedger.ruleKind,
        ${rule.accountId}
      )
      on conflict (lower(pattern)) do nothing
      returning
        id,
        pattern,
        kind,
        accountId
    `.first() ?? undefined;
  });
}

/* Writes a rule. The caller has locked the rule's account and the rules. */
function storeRule(rule: SavedRule): Rule {
  const { pattern, kind } = checkedRule(rule);

  if (rule.id) {
    return db.query<Rule>`
      update accountingLedger.rules
      set
        pattern = ${pattern},
        kind = ${kind}::accountingLedger.ruleKind,
        accountId = ${rule.accountId}
      where id = ${rule.id}
      returning
        id,
        pattern,
        kind,
        accountId
    `.firstOrThrow("No such rule.");
  }

  return db.query<Rule>`
    insert into accountingLedger.rules (
      pattern,
      kind,
      accountId
    ) values (
      ${pattern},
      ${kind}::accountingLedger.ruleKind,
      ${rule.accountId}
    )
    on conflict (lower(pattern)) do update
    set
      kind = excluded.kind,
      accountId = excluded.accountId
    returning
      id,
      pattern,
      kind,
      accountId
  `.firstOrThrow();
}

/** A rule to add, naming its account by code. */
export interface NewRule {
  pattern: string;
  code: string;
  kind?: RuleKind;
}

/**
 * Adds rules, for an app that sets up its books when it starts. A rule
 * whose pattern already has a rule is left as it is, so calling this again
 * adds nothing twice and keeps a rule a person changed. A rule whose account
 * code is not in the chart of accounts is skipped. Returns how many it
 * added. It makes no access check: it is not an `@rpc`, and the app calls
 * it from its own code.
 *
 * The accounts of the rules are locked first, in the order of their codes
 * (see lockAccounts), and the rules second (see lockRules), so one call at
 * a time writes rules and a second call waits while it holds no pattern.
 * The rules are written in the order of their patterns, whatever order they
 * are given in.
 *
 * @server
 */
export function addRules(rules: NewRule[]): number {
  return db.tx(() => {
    const accounts = listAccounts();
    const codes = new Set(rules.map((rule) => rule.code));

    lockAccounts(accounts.filter((account) => codes.has(account.code)).map((account) => account.id));
    lockRules();

    const taken = new Set(listRules().map((rule) => rule.pattern.toLowerCase()));
    const added: { key: string; rule: SavedRule }[] = [];

    for (const rule of rules) {
      const account = accounts.find((each) => each.code === rule.code);
      const key = rule.pattern.trim().toLowerCase();

      if (account && !taken.has(key)) {
        added.push({ key, rule: { pattern: rule.pattern, kind: rule.kind, accountId: account.id } });
        taken.add(key);
      }
    }

    added.sort((a, b) => {
      if (a.key === b.key) {
        return 0;
      }

      return a.key < b.key ? -1 : 1;
    });

    for (const each of added) {
      storeRule(each.rule);
    }

    return added.length;
  });
}

/**
 * Saves a rule and returns it. With an id it changes that rule. Without
 * one it adds a rule, or gives the rule that already has the pattern its
 * new account.
 *
 * @rpc
 */
export function saveRule(rule: SavedRule): Rule {
  authorize(AccountingLedgerAction.ManageRules);

  return writeRule(rule);
}

/**
 * Deletes a rule. Transactions it already posted stay as they are.
 *
 * @rpc
 */
export function deleteRule(id: string): void {
  authorize(AccountingLedgerAction.ManageRules);

  db.query`
    delete from accountingLedger.rules
    where id = ${id}
  `;
}

/* The cash account of a transaction to import: the one with its
   cashAccountId, or with its cashAccountCode when it gives no id. */
function cashAccount(transaction: ImportedTransaction): Account {
  if (transaction.cashAccountId) {
    return findAccountById(transaction.cashAccountId);
  }

  if (transaction.cashAccountCode) {
    return findAccount(transaction.cashAccountCode);
  }

  throw new ValidationError("An imported transaction needs a cashAccountId or a cashAccountCode.");
}

/* A transaction is refused before it is stored when it could not be posted
   later: a part of a cent, no amount, a date that is not a day, or a cash
   account the chart does not have. Returns its cash account. */
function checkImported(transaction: ImportedTransaction): Account {
  if (String(transaction.source ?? "") === "" || String(transaction.sourceId ?? "") === "") {
    throw new ValidationError("An imported transaction needs a source and a sourceId.");
  }

  if (!isBookDay(transaction.postedOn)) {
    throw new ValidationError("postedOn is a calendar day, such as 2026-12-14.");
  }

  if (!Number.isSafeInteger(transaction.amountCents) || transaction.amountCents === 0) {
    throw new ValidationError("amountCents is a whole number of cents, and not zero.");
  }

  return cashAccount(transaction);
}

/* A transaction to import that was checked, with its cash account and the
   rule that matches its description, if one does. */
interface Checked {
  transaction: ImportedTransaction;
  cash: Account;
  rule?: Rule;
}

/* Checks a transaction to import, and reads its cash account and the rule
   that matches it. Nothing is written or locked. */
function checked(transaction: ImportedTransaction): Checked {
  const cash = checkImported(transaction);

  return { transaction, cash, rule: matchRule(transaction.description ?? "") };
}

/* Locks every account the imports will name, the cash accounts and the
   accounts of the matching rules, in the order of their codes (see
   lockAccounts), before the first import is stored. An import with a rule
   names two accounts: its row is stored with its cash account, and its
   entry is then posted to the rule's account. */
function lockAccountsOf(imports: Checked[]): void {
  if (imports.some((each) => each.rule)) {
    lockAccounts(imports.flatMap((each) => [each.cash.id, each.rule?.accountId]));
  }
}

/* Stores a transaction and returns its row, or undefined when its source
   and sourceId were imported before. */
function store(transaction: ImportedTransaction, cash: Account): ImportRow | undefined {
  const stored = db.query<{ id: string }>`
    insert into accountingLedger.imports (
      source,
      sourceId,
      postedOn,
      description,
      amountCents,
      cashAccountId
    ) values (
      ${transaction.source},
      ${transaction.sourceId},
      ${transaction.postedOn}::date,
      ${transaction.description ?? ""},
      ${transaction.amountCents},
      ${cash.id}
    )
    on conflict (source, sourceId) do nothing
    returning id
  `.first();

  if (!stored) {
    return undefined;
  }

  return readImport(stored.id);
}

/* The stored import with an id, locked until the database transaction ends. */
function readImport(id: string): ImportRow {
  const row = importRows(sql`
    where i.id = ${id}
    for update of i
  `);

  return db.query<ImportRow>(row).firstOrThrow("No such import.");
}

/* Posts the journal entry of an import against an account, and marks the
   import posted. Money that left the cash account is a debit on the account
   and a credit on cash. Money that arrived is the other way round. The
   entry is dated the import's day, or the first open day when that day is
   in a closed period. */
function postImport(row: ImportRow, account: Account, correctionOf: string = ""): string {
  const cents = Math.abs(row.amountCents);
  const left = row.amountCents < 0;
  const cashCode = findAccountById(row.cashAccountId).code;

  // The first posting of an import carries its source, which is posted
  // once. A correction is a second posting of the same source, so it
  // carries none, and its memo names the transaction it replaces.
  const transactionId = post({
    postedOn: openDay(row.postedOn),
    memo: correctionOf === "" ? row.description : `Correction of ${correctionOf}: ${row.description}`,
    source: correctionOf === "" ? row.source : undefined,
    sourceId: correctionOf === "" ? row.sourceId : undefined,
    lines: [
      {
        code: left ? account.code : cashCode,
        debitCents: cents,
        creditCents: 0,
      },
      {
        code: left ? cashCode : account.code,
        debitCents: 0,
        creditCents: cents,
      },
    ],
  });

  db.query`
    update accountingLedger.imports
    set
      status = ${ImportStatus.Posted}::accountingLedger.importStatus,
      postedOn = ${row.postedOn}::date,
      description = ${row.description},
      amountCents = ${row.amountCents},
      accountId = ${account.id},
      transactionId = ${transactionId}
    where id = ${row.id}
  `;

  return transactionId;
}

/* An import as it stands, by its source and sourceId, locked until the
   database transaction ends. */
function lockImport(source: string, sourceId: string): ImportRow {
  const row = importRows(sql`
    where i.source = ${source}
      and i.sourceId = ${sourceId}
    for update of i
  `);

  return db.query<ImportRow>(row).firstOrThrow(`No import has the source ${source} ${sourceId}.`);
}

function stateOf(row: ImportRow): ImportState {
  return {
    id: row.id,
    source: row.source,
    sourceId: row.sourceId,
    status: row.status,
    postedOn: row.postedOn,
    description: row.description,
    amountCents: row.amountCents,
    accountId: row.accountId,
    transactionId: row.transactionId,
  };
}

/**
 * The import of a source record as it stands, or undefined when the record
 * was never imported. An app reads it to learn whether a bank transaction
 * is in the books, and under which ledger transaction.
 *
 * @server
 */
export function findImport(source: string, sourceId: string): ImportState | undefined {
  const row = importRows(sql`
    where i.source = ${source}
      and i.sourceId = ${sourceId}
  `);

  const found = db.query<ImportRow>(row).first();

  return found ? stateOf(found) : undefined;
}

/* The reference of a transaction, for a memo that names it. */
function referenceOf(transactionId: string): string {
  return db.query<{ reference: string }>`
    select reference
    from accountingLedger.transactions
    where id = ${transactionId}
  `.firstOrThrow().reference;
}

/**
 * Applies a change a source made to a transaction it reported before: a
 * new day, description or amount. A field left out of the change stays.
 *
 * An import that is not posted yet takes the new values. For a posted
 * import the books are corrected and never edited: its transaction is
 * reversed, and a second transaction posts the new amount to the same
 * account, with a memo that names the first. Both happen in one database
 * transaction. The reversal is dated the day of the first transaction and
 * the new posting the import's new day, and each moves to the first open
 * day when its day is in a closed period, so a closed period keeps its
 * numbers. A change that changes nothing writes nothing, so the same change
 * can arrive twice. A withdrawn import is refused. Returns the import as it
 * stands.
 *
 * @server
 */
export function correctImport(source: string, sourceId: string, change: ImportChange): ImportState {
  return db.tx(() => {
    const row = lockImport(source, sourceId);

    const corrected: ImportRow = {
      ...row,
      postedOn: change.postedOn ?? row.postedOn,
      description: change.description ?? row.description,
      amountCents: change.amountCents ?? row.amountCents,
    };

    checkImported(corrected);

    const same = corrected.postedOn === row.postedOn
      && corrected.description === row.description
      && corrected.amountCents === row.amountCents;

    if (same) {
      return stateOf(row);
    }

    if (row.status === ImportStatus.Withdrawn) {
      throw new ValidationError("The import was withdrawn and cannot be changed.");
    }

    if (row.status !== ImportStatus.Posted || row.transactionId === null) {
      db.query`
        update accountingLedger.imports
        set
          postedOn = ${corrected.postedOn}::date,
          description = ${corrected.description},
          amountCents = ${corrected.amountCents}
        where id = ${row.id}
      `;

      return stateOf(corrected);
    }

    // The day and the amount are what the books hold. A new description
    // alone is not worth a reversal, and a posted import keeps the
    // description it was posted with.
    if (corrected.postedOn === row.postedOn && corrected.amountCents === row.amountCents) {
      return stateOf(row);
    }

    const first = referenceOf(row.transactionId);

    reverse(row.transactionId, { memo: `Reversal of ${first}: ${row.description}` });

    const transactionId = postImport(corrected, findAccountById(row.accountId as string), first);

    return stateOf({ ...corrected, transactionId });
  });
}

/**
 * Withdraws an import its source took back. The row stays, with the status
 * withdrawn, so the same source record is not imported again. An import
 * that was posted has its transaction reversed in the same database
 * transaction, dated the day of that transaction or the first open day when
 * that day is in a closed period. Withdrawing a withdrawn import changes
 * nothing. Returns the import as it stands.
 *
 * @server
 */
export function withdrawImport(source: string, sourceId: string): ImportState {
  return db.tx(() => {
    const row = lockImport(source, sourceId);

    if (row.status === ImportStatus.Withdrawn) {
      return stateOf(row);
    }

    if (row.status === ImportStatus.Posted && row.transactionId !== null) {
      reverse(row.transactionId, { memo: `Reversal of ${referenceOf(row.transactionId)}: ${row.description}` });
    }

    db.query`
      update accountingLedger.imports
      set
        status = ${ImportStatus.Withdrawn}::accountingLedger.importStatus,
        transactionId = null
      where id = ${row.id}
    `;

    return stateOf({ ...row, status: ImportStatus.Withdrawn, transactionId: null });
  });
}

function accountWithId(accounts: Account[], id: string | null | undefined): Account | undefined {
  return accounts.find((account) => account.id === id);
}

/* Stores a checked transaction and, when a saved rule matches its
   description, posts it at once. Returns what happened and the stored row,
   which is undefined for a duplicate. The caller has locked the accounts
   (see lockAccountsOf), in one database transaction with this call. */
function storeAndMatch(each: Checked): { result: ImportResult; row?: ImportRow } {
  const row = store(each.transaction, each.cash);

  if (!row) {
    return { result: { status: ImportOutcome.Duplicate } };
  }

  const account = each.rule ? accountWithId(listAccounts(), each.rule.accountId) : undefined;

  // A rule whose account is the import's own cash account posts nothing:
  // the import waits for a person, like one no rule matches.
  if (!account || account.id === each.cash.id) {
    return { result: { status: ImportOutcome.Review, importId: row.id }, row };
  }

  const transactionId = postImport(row, account);

  return { result: { status: ImportOutcome.Posted, transactionId, importId: row.id }, row: undefined };
}

/**
 * Calls the app's classify hook. The hook may return a promise, so this is
 * the async function the build awaits wherever askClassify is called.
 *
 * @server
 */
export async function askClassifyAsync(
  transaction: ImportedTransaction,
  accounts: Account[],
): Promise<Classification> {
  const classify = accountingLedgerHooks().classify;

  if (!classify) {
    throw new Error("No classify hook was passed to accountingLedger.configure().");
  }

  return await classify(transaction, accounts);
}

/**
 * The suggestion of the app's classify hook for a transaction.
 *
 * @server
 * @redirect to=askClassifyAsync
 */
export function askClassify(transaction: ImportedTransaction, accounts: Account[]): Classification {
  throw new Error("askClassify runs as askClassifyAsync.");
}

/* A proposed account is kept only when it is a whole account the chart
   does not already have. */
function proposedAccount(accounts: Account[], proposed: NewAccount | undefined): NewAccount | null {
  if (!proposed) {
    return null;
  }

  const code = String(proposed.code ?? "").trim();
  const name = String(proposed.name ?? "").trim();

  if (code === "" || name === "" || !ACCOUNT_KINDS.includes(proposed.kind)) {
    return null;
  }

  if (accounts.some((account) => account.code === code)) {
    return null;
  }

  return { code, name, kind: proposed.kind };
}

/* Asks the classify hook about one stored import and stores its answer for
   review. Nothing is posted. With no hook the import waits with no
   suggestion. A hook that throws does not lose the transaction: it waits
   with the error text as its reason. */
function classifyStored(row: StoredImport & { id: string }, accounts: Account[]): void {
  let accountId: string | null = null;
  let confidence: number | null = null;
  let reason: string | null = null;
  let newAccount: NewAccount | null = null;

  if (accountingLedgerHooks().classify) {
    try {
      const transaction: ImportedTransaction = {
        source: row.source,
        sourceId: row.sourceId,
        postedOn: row.postedOn,
        description: row.description,
        amountCents: row.amountCents,
        cashAccountId: row.cashAccountId,
        cashAccountCode: row.cashAccountCode,
      };

      const suggestion = askClassify(transaction, accounts);

      accountId = accountWithId(accounts, suggestion.accountId)?.id ?? null;

      // The import's own cash account is no suggestion: an entry on it
      // alone moves no money.
      if (accountId === row.cashAccountId) {
        accountId = null;
      }

      newAccount = proposedAccount(accounts, suggestion.newAccount);
      reason = String(suggestion.reason ?? "").trim() || null;

      if (accountId !== null || newAccount !== null) {
        confidence = Math.min(1, Math.max(0, Number(suggestion.confidence) || 0));
      }
    } catch (e) {
      // The text of the error is for the app's log and not for the review
      // page: it can hold a key, an address or a vendor's answer. The
      // import waits with no suggestion and no reason.
      console.error("@elements/accounting-ledger: the classify hook threw.", e);
      accountId = null;
      confidence = null;
      reason = null;
      newAccount = null;
    }
  }

  // The hook has answered, so no database transaction was open while it
  // ran. The import is locked first, the suggested account second, and the
  // import is written last: the order approve takes the two in.
  db.tx(() => {
    if (accountId !== null) {
      db.query`
        select id
        from accountingLedger.imports
        where id = ${row.id}
        for update
      `;

      lockAccounts([accountId]);
    }

    db.query`
      update accountingLedger.imports
      set
        status = ${ImportStatus.Review}::accountingLedger.importStatus,
        accountId = ${accountId},
        confidence = ${confidence},
        reason = ${reason},
        newAccountCode = ${newAccount?.code ?? null},
        newAccountName = ${newAccount?.name ?? null},
        newAccountKind = ${newAccount?.kind ?? null}::accountingLedger.accountKind
      where id = ${row.id}
        and status in (${ImportStatus.Pending}::accountingLedger.importStatus, ${ImportStatus.Review}::accountingLedger.importStatus)
    `;
  });
}

/**
 * Imports one transaction from a bank or a payment processor.
 *
 * A source and sourceId imported before is skipped: "duplicate". When a
 * saved rule matches the description, the journal entry posts at once
 * against the rule's account, with no call to classify: "posted". Otherwise
 * the transaction is stored, the classify hook is asked for an account, and
 * its answer waits on the review page: "review". Nothing is posted until a
 * person approves it.
 *
 * @server
 */
export function importTransaction(transaction: ImportedTransaction): ImportResult {
  const stored = db.tx(() => {
    const each = checked(transaction);

    lockAccountsOf([each]);

    return storeAndMatch(each);
  });

  if (stored.row) {
    classifyStored(stored.row, listAccounts());
  }

  return stored.result;
}

/** How importTransactions handles the rows no rule matches. */
export interface ImportOptions {
  /**
   * false stores the rows and returns without calling the classify hook, so
   * a job can classify them later with classifyPending. The default is
   * true.
   */
  classify?: boolean;
}

/**
 * Imports many transactions, and returns one result for each, in order.
 *
 * Every row is stored first, in one database transaction, and the rows a
 * rule matches are posted in it. The classify hook is called after that
 * transaction has committed, one row at a time, so a hook that takes
 * seconds for each row holds no database transaction open.
 *
 * The rows are stored in the order of their source and sourceId, whatever
 * order they are given in. Each stored row locks its source and sourceId
 * until the database transaction ends, so two calls at once that share rows
 * take those locks in the same order and one waits for the other. Stored in
 * the order given, two calls with the same rows in opposite orders would
 * each wait for the other, and Postgres would stop one with "deadlock
 * detected".
 *
 * @server
 */
export function importTransactions(
  transactions: ImportedTransaction[],
  options: ImportOptions = {},
): ImportResult[] {
  const keys = transactions.map((transaction) => {
    return [String(transaction.source ?? ""), String(transaction.sourceId ?? "")];
  });

  // The place of each row in the list given, in the order the rows are stored.
  const order = transactions.map((unused, at) => at).sort((a, b) => {
    const [source, sourceId] = keys[a];
    const [otherSource, otherSourceId] = keys[b];

    if (source !== otherSource) {
      return source < otherSource ? -1 : 1;
    }

    if (sourceId !== otherSourceId) {
      return sourceId < otherSourceId ? -1 : 1;
    }

    return a - b;
  });

  const stored = db.tx(() => {
    const imports: Checked[] = [];
    const results: { result: ImportResult; row?: ImportRow }[] = [];

    for (const transaction of transactions) {
      imports.push(checked(transaction));
    }

    lockAccountsOf(imports);

    for (const at of order) {
      results[at] = storeAndMatch(imports[at]);
    }

    return results;
  });

  if (options.classify !== false) {
    const accounts = listAccounts();

    for (const each of stored) {
      if (each.row) {
        classifyStored(each.row, accounts);
      }
    }
  }

  return stored.map((each) => each.result);
}

/**
 * Classifies up to limit stored imports that have not been classified yet,
 * oldest first, and returns how many it did. Call it from a job until it
 * returns 0. Each import is read, classified and saved on its own, so no
 * database transaction is open while the classify hook runs.
 *
 * @server
 */
export function classifyPending(limit: number = 50): number {
  const pending = importRows(sql`
    where i.status = ${ImportStatus.Pending}::accountingLedger.importStatus
    order by
      i.createdAt,
      i.id
    limit ${limit}
  `);

  const rows = db.query<ImportRow>(pending).all();

  const accounts = listAccounts();

  for (const row of rows) {
    const rule = matchRule(row.description);
    const account = rule ? accountWithId(accounts, rule.accountId) : undefined;

    // A rule saved since the row was stored posts it with no classify call.
    // The row is read again under its lock: a person may have approved it,
    // or its source withdrawn it, since the list above was read, and such
    // an import is left as it is. A rule that names the import's own cash
    // account posts nothing, and the import is classified.
    if (account && account.id !== row.cashAccountId) {
      db.tx(() => {
        const locked = readImport(row.id);

        if (locked.status === ImportStatus.Pending || locked.status === ImportStatus.Review) {
          postImport(locked, account);
        }
      });
    } else {
      classifyStored(row, accounts);
    }
  }

  return rows.length;
}

/**
 * The imports that are not posted yet, oldest first: those waiting for a
 * person, each with its suggested account, confidence and reason, and those
 * stored and not yet classified.
 *
 * @server
 */
export function listPendingImports(limit?: number, offset: number = 0): PendingImport[] {
  // With no limit given, every row is returned: "limit null" is no limit.
  const waiting = importRows(sql`
    where i.status in (${ImportStatus.Pending}::accountingLedger.importStatus, ${ImportStatus.Review}::accountingLedger.importStatus)
    order by
      i.postedOn,
      i.createdAt,
      i.id
    limit ${limit ?? null}::bigint
    offset ${offset}
  `);

  return db.query<PendingImport>(waiting).all();
}

/** How many waiting imports one page of the review page holds. */
export const REVIEW_PAGE = 50;

/** One page of the imports that are not posted yet, and how many wait in all. */
export interface PendingImportPage {
  imports: PendingImport[];
  waiting: number;

  /** The page the imports are from, counted from 1. A page past the last is the last. */
  page: number;
}

/**
 * One page of the imports that are not posted yet, in the order of
 * listPendingImports(). A page holds REVIEW_PAGE imports, and page counts
 * from 1.
 *
 * @server
 */
export function listPendingImportsPage(page: number = 1): PendingImportPage {
  const waiting = countPendingImports();
  const shown = shownPage(page, waiting, REVIEW_PAGE);

  return {
    imports: listPendingImports(REVIEW_PAGE, (shown - 1) * REVIEW_PAGE),
    waiting,
    page: shown,
  };
}

/**
 * How many imports are not posted yet. A page that shows only the count
 * reads this, and not every row.
 *
 * @server
 */
export function countPendingImports(): number {
  return db.query<{ count: number }>`
    select count(*)::int as count
    from accountingLedger.imports
    where status in (${ImportStatus.Pending}::accountingLedger.importStatus, ${ImportStatus.Review}::accountingLedger.importStatus)
  `.firstOrThrow().count;
}

/**
 * What the imports that are not posted yet will add to cash when they are
 * posted, in cents: the sum of their signed amounts. The bank already
 * counts these transactions and the books do not, so this is the
 * difference between the bank's cash and the ledger's cash that review will
 * close. It is not cash of the ledger, and no statement counts it.
 *
 * @server
 */
export function unpostedImportCents(): number {
  return db.query<{ cents: number }>`
    select coalesce(sum(amountCents), 0)::float8 as cents
    from accountingLedger.imports
    where status in (${ImportStatus.Pending}::accountingLedger.importStatus, ${ImportStatus.Review}::accountingLedger.importStatus)
  `.firstOrThrow().cents;
}

/* The account an approval posts to. The proposed account is created here,
   and only here, when the person asked for it. */
function approvedAccount(row: ImportRow, approval: Approval): Account {
  if (approval.createNewAccount) {
    if (!row.newAccount) {
      throw new ValidationError("This import has no proposed account to create.");
    }

    // The code was free when the account was proposed. An account that
    // took it since is not renamed or given another kind here.
    if (listAccounts().some((account) => account.code === row.newAccount?.code)) {
      throw new ValidationError(`An account with the code ${row.newAccount.code} exists now. Pick an account.`);
    }

    addAccounts([row.newAccount]);

    return findAccount(row.newAccount.code);
  }

  const account = accountWithId(listAccounts(), approval.accountId ?? row.accountId);

  if (!account) {
    throw new ValidationError("Pick an account.");
  }

  return account;
}

/* Whether the person approved what was suggested. A proposed new account is
   the suggestion when there is one. With no suggestion, any account is a
   change. */
function isSuggestion(row: ImportRow, approval: Approval, account: Account): boolean {
  if (row.newAccount) {
    return approval.createNewAccount === true;
  }

  return row.accountId !== null && row.accountId === account.id;
}

/* What approving an import did, before the reference of its transaction is read. */
type Posted = Omit<Approved, "reference">;

/* Approvals with the reference of each one's transaction, read in one query. */
function withReferences(posted: Posted[]): Approved[] {
  const rows = db.query<{ id: string; reference: string }>`
    select
      id,
      reference
    from accountingLedger.transactions
    where id = any(${posted.map((each) => each.transactionId)}::uuid[])
  `.all();

  const references = new Map(rows.map((row) => [row.id, row.reference]));

  return posted.map((each) => ({ ...each, reference: references.get(each.transactionId) ?? "" }));
}

function approve(importId: string, approval: Approval): Posted {
  return db.tx(() => {
    const row = readImport(importId);

    if (row.status === ImportStatus.Posted && row.transactionId) {
      return { importId, transactionId: row.transactionId };
    }

    if (row.status === ImportStatus.Withdrawn) {
      throw new ValidationError("The import was withdrawn by its source and cannot be approved.");
    }

    const account = approvedAccount(row, approval);

    // An entry that debits and credits the import's own cash account moves
    // no money: the import would read as posted with cash where it was.
    if (account.id === row.cashAccountId) {
      throw new ValidationError("Pick an account.");
    }

    // The two accounts of the entry are locked in the order of their codes
    // before anything is written for either (see lockAccounts).
    lockAccounts([row.cashAccountId, account.id]);

    // The person knows better than the suggestion, so the next import with
    // this description goes straight to the account they picked. The rule
    // is written before the entry is posted: a writer of a rule takes the
    // rules after its accounts and before anything else.
    const pattern = isSuggestion(row, approval, account)
      ? ""
      : String(approval.pattern ?? derivePattern(row.description)).trim();

    // Saving a rule is its own action: a person who may approve and may
    // not manage rules approves what was suggested, and nothing else. The
    // refusal ends this database transaction, so nothing is posted either.
    if (pattern !== "") {
      authorize(AccountingLedgerAction.ManageRules);
    }

    const rule = pattern === "" ? undefined : addRuleOnce({ pattern, accountId: account.id });
    const transactionId = postImport(row, account);

    if (!rule) {
      return { importId, transactionId };
    }

    return { importId, transactionId, rule };
  });
}

/* Locks the imports of a list in the order of their ids, and then their
   accounts in the order of their codes (see lockAccounts), before the first
   of them is approved. Approved one after another with no lock first, two
   calls that read the list in different orders would each hold an import
   the other asks for. */
function lockImports(ids: string[]): void {
  const rows = db.query<{ cashAccountId: string; accountId: string | null }>`
    select
      cashAccountId,
      accountId
    from accountingLedger.imports
    where id = any(${ids}::uuid[])
    order by id
    for update
  `.all();

  lockAccounts(rows.flatMap((row) => [row.cashAccountId, row.accountId]));
}

/**
 * Approves one import: posts its journal entry and returns the ledger
 * transaction. With no approval given, it posts to the suggested account.
 * An account that differs from the suggestion, or any account when there
 * was no suggestion, also saves a rule from the description, so the next
 * import like it posts without asking. A proposed new account is created
 * only when approval.createNewAccount is true.
 *
 * @rpc
 */
export function approveImport(importId: string, approval: Approval = {}): Approved {
  authorize(AccountingLedgerAction.Approve);

  return withReferences([approve(importId, approval)])[0];
}

/* The imports of a list that can be approved as suggested: they wait for
   review and have a suggested account. One that proposes a new account, or
   has no suggestion, is left for a person to look at on its own. */
function approveSuggested(rows: { id: string }[]): Approved[] {
  return withReferences(db.tx(() => {
    lockImports(rows.map((row) => row.id));

    return rows.map((row) => approve(row.id, {}));
  }));
}

/**
 * Approves several imports as they were suggested, and returns the ones it
 * posted. An import with no suggested account, or with a proposed new
 * account, is skipped.
 *
 * @rpc
 */
export function approveImports(importIds: string[]): Approved[] {
  authorize(AccountingLedgerAction.Approve);

  if (importIds.length === 0) {
    return [];
  }

  const rows = db.query<{ id: string }>`
    select id
    from accountingLedger.imports
    where id = any(${importIds}::uuid[])
      and status = ${ImportStatus.Review}::accountingLedger.importStatus
      and accountId is not null
      and accountId <> cashAccountId
      and newAccountCode is null
    order by
      postedOn,
      createdAt,
      id
  `.all();

  return approveSuggested(rows);
}

/**
 * Approves every waiting import whose suggestion has at least a confidence,
 * from 0 to 1, and returns the ones it posted. An import with a proposed
 * new account is skipped.
 *
 * @rpc
 */
export function approveAtOrAbove(confidence: number): Approved[] {
  authorize(AccountingLedgerAction.Approve);

  if (typeof confidence !== "number" || !(confidence >= 0 && confidence <= 1)) {
    throw new ValidationError("A confidence is a number from 0 to 1.");
  }

  const rows = db.query<{ id: string }>`
    select id
    from accountingLedger.imports
    where status = ${ImportStatus.Review}::accountingLedger.importStatus
      and accountId is not null
      and accountId <> cashAccountId
      and newAccountCode is null
      and confidence >= ${confidence}
    order by
      postedOn,
      createdAt,
      id
  `.all();

  return approveSuggested(rows);
}
