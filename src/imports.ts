import { ValidationError, db } from "@elements/app";
import { authorize, ledgerHooks } from "./configure";
import {
  Account,
  Approval,
  Approved,
  Classification,
  ImportResult,
  ImportedTransaction,
  LedgerAction,
  NewAccount,
  PendingImport,
  Rule,
  SavedRule,
} from "./models";
import { derivePattern } from "./patterns";
import { addAccounts, findAccount, listAccounts, post } from "./services";

const DAY = /^\d{4}-\d{2}-\d{2}$/;

const KINDS = ["asset", "liability", "equity", "income", "cogs", "expense"];

/* A stored import: the transaction as it came, and where it stands. */
interface ImportRow extends ImportedTransaction {
  id: string;
  status: "pending" | "review" | "posted";
  accountId: string | null;
  confidence: number | null;
  reason: string;
  newAccount: NewAccount | null;
  transactionId: string | null;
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
    from ledger.rules
    order by
      lower(pattern),
      id
  `.all();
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
    from ledger.rules
    where (kind = 'contains' and position(lower(pattern) in lower(${description})) > 0)
      or (kind = 'exact' and lower(pattern) = lower(${description}))
    order by
      length(pattern) desc,
      createdAt
    limit 1
  `.first() ?? undefined;
}

/* Saves a rule with no access check, for the functions here that already
   made one. A pattern that is already a rule takes the new account. */
function writeRule(rule: SavedRule): Rule {
  const pattern = String(rule.pattern ?? "").trim();
  const kind = rule.kind ?? "contains";

  if (pattern === "") {
    throw new ValidationError("A rule needs a pattern to look for.");
  }

  if (kind !== "contains" && kind !== "exact") {
    throw new ValidationError("A rule matches a description that contains its pattern, or one that is its pattern.");
  }

  if (rule.id) {
    return db.query<Rule>`
      update ledger.rules
      set
        pattern = ${pattern},
        kind = ${kind},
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
    insert into ledger.rules (
      pattern,
      kind,
      accountId
    ) values (
      ${pattern},
      ${kind},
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
  kind?: "contains" | "exact";
}

/**
 * Adds rules, for an app that sets up its books when it starts. A rule
 * whose pattern already has a rule is left as it is, so calling this again
 * adds nothing twice and keeps a rule a person changed. A rule whose account
 * code is not in the chart of accounts is skipped. Returns how many it
 * added. It makes no access check: it is not an `@rpc`, and the app calls
 * it from its own code.
 *
 * @server
 */
export function addRules(rules: NewRule[]): number {
  return db.tx(() => {
    const accounts = listAccounts();
    const taken = new Set(listRules().map((rule) => rule.pattern.toLowerCase()));
    let added = 0;

    for (const rule of rules) {
      const account = accounts.find((each) => each.code === rule.code);

      if (account && !taken.has(rule.pattern.trim().toLowerCase())) {
        writeRule({ pattern: rule.pattern, kind: rule.kind, accountId: account.id });
        taken.add(rule.pattern.trim().toLowerCase());
        added += 1;
      }
    }

    return added;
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
  authorize(LedgerAction.ManageRules);

  return writeRule(rule);
}

/**
 * Deletes a rule. Transactions it already posted stay as they are.
 *
 * @rpc
 */
export function deleteRule(id: string): void {
  authorize(LedgerAction.ManageRules);

  db.query`
    delete from ledger.rules
    where id = ${id}
  `;
}

/* A transaction is refused before it is stored when it could not be posted
   later: a part of a cent, no amount, a date that is not a day, or a cash
   account the chart does not have. */
function checkImported(transaction: ImportedTransaction): void {
  if (String(transaction.source ?? "") === "" || String(transaction.sourceId ?? "") === "") {
    throw new ValidationError("An imported transaction needs a source and a sourceId.");
  }

  if (!DAY.test(transaction.postedOn)) {
    throw new ValidationError("postedOn is a calendar day, such as 2026-12-14.");
  }

  if (!Number.isInteger(transaction.amountCents) || transaction.amountCents === 0) {
    throw new ValidationError("amountCents is a whole number of cents, and not zero.");
  }

  findAccount(transaction.cashAccountCode);
}

/* Stores a transaction and returns its row, or undefined when its source
   and sourceId were imported before. */
function store(transaction: ImportedTransaction): ImportRow | undefined {
  checkImported(transaction);

  return db.query<ImportRow>`
    insert into ledger.imports (
      source,
      sourceId,
      postedOn,
      description,
      amountCents,
      cashAccountCode
    ) values (
      ${transaction.source},
      ${transaction.sourceId},
      ${transaction.postedOn}::date,
      ${transaction.description ?? ""},
      ${transaction.amountCents},
      ${transaction.cashAccountCode}
    )
    on conflict (source, sourceId) do nothing
    returning
      id,
      source,
      sourceId,
      postedOn::text as postedOn,
      description,
      amountCents::float8 as amountCents,
      cashAccountCode,
      status,
      accountId,
      confidence,
      reason,
      newAccount,
      transactionId
  `.first() ?? undefined;
}

function readImport(id: string): ImportRow {
  return db.query<ImportRow>`
    select
      id,
      source,
      sourceId,
      postedOn::text as postedOn,
      description,
      amountCents::float8 as amountCents,
      cashAccountCode,
      status,
      accountId,
      confidence,
      reason,
      newAccount,
      transactionId
    from ledger.imports
    where id = ${id}
    for update
  `.firstOrThrow("No such import.");
}

/* Posts the journal entry of an import against an account, and marks the
   import posted. Money that left the cash account is a debit on the account
   and a credit on cash. Money that arrived is the other way round. */
function postImport(row: ImportRow, account: Account): string {
  const cents = Math.abs(row.amountCents);
  const left = row.amountCents < 0;

  const transactionId = post({
    postedOn: row.postedOn,
    memo: row.description,
    source: row.source,
    sourceId: row.sourceId,
    lines: [
      {
        code: left ? account.code : row.cashAccountCode,
        debitCents: cents,
        creditCents: 0,
      },
      {
        code: left ? row.cashAccountCode : account.code,
        debitCents: 0,
        creditCents: cents,
      },
    ],
  });

  db.query`
    update ledger.imports
    set
      status = 'posted',
      accountId = ${account.id},
      transactionId = ${transactionId}
    where id = ${row.id}
  `;

  return transactionId;
}

function accountWithId(accounts: Account[], id: string | null | undefined): Account | undefined {
  return accounts.find((account) => account.id === id);
}

/* Stores a transaction and, when a saved rule matches its description,
   posts it at once. Returns what happened and the stored row, which is
   undefined for a duplicate. */
function storeAndMatch(transaction: ImportedTransaction): { result: ImportResult; row?: ImportRow } {
  return db.tx(() => {
    const row = store(transaction);

    if (!row) {
      return { result: { status: "duplicate" as const } };
    }

    const rule = matchRule(row.description);
    const account = rule ? accountWithId(listAccounts(), rule.accountId) : undefined;

    if (!account) {
      return { result: { status: "review" as const, importId: row.id }, row };
    }

    const transactionId = postImport(row, account);

    return { result: { status: "posted" as const, transactionId, importId: row.id }, row: undefined };
  });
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
  const classify = ledgerHooks().classify;

  if (!classify) {
    throw new Error("No classify hook was passed to ledger.configure().");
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

  if (code === "" || name === "" || !KINDS.includes(proposed.kind)) {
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
function classifyStored(row: ImportedTransaction & { id: string }, accounts: Account[]): void {
  let accountId: string | null = null;
  let confidence: number | null = null;
  let reason = "";
  let newAccount: NewAccount | null = null;

  if (ledgerHooks().classify) {
    try {
      const transaction: ImportedTransaction = {
        source: row.source,
        sourceId: row.sourceId,
        postedOn: row.postedOn,
        description: row.description,
        amountCents: row.amountCents,
        cashAccountCode: row.cashAccountCode,
      };

      const suggestion = askClassify(transaction, accounts);

      accountId = accountWithId(accounts, suggestion.accountId)?.id ?? null;
      newAccount = proposedAccount(accounts, suggestion.newAccount);
      reason = String(suggestion.reason ?? "");

      if (accountId !== null || newAccount !== null) {
        confidence = Math.min(1, Math.max(0, Number(suggestion.confidence) || 0));
      }
    } catch (e) {
      reason = e instanceof Error ? e.message : String(e);
    }
  }

  db.query`
    update ledger.imports
    set
      status = 'review',
      accountId = ${accountId},
      confidence = ${confidence},
      reason = ${reason},
      newAccount = ${newAccount === null ? null : JSON.stringify(newAccount)}::jsonb
    where id = ${row.id}
      and status <> 'posted'
  `;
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
  const stored = storeAndMatch(transaction);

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
 * @server
 */
export function importTransactions(
  transactions: ImportedTransaction[],
  options: ImportOptions = {},
): ImportResult[] {
  const stored = db.tx(() => {
    return transactions.map((transaction) => storeAndMatch(transaction));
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
  const rows = db.query<ImportRow>`
    select
      id,
      source,
      sourceId,
      postedOn::text as postedOn,
      description,
      amountCents::float8 as amountCents,
      cashAccountCode
    from ledger.imports
    where status = 'pending'
    order by
      createdAt,
      id
    limit ${limit}
  `.all();

  const accounts = listAccounts();

  for (const row of rows) {
    const rule = matchRule(row.description);
    const account = rule ? accountWithId(accounts, rule.accountId) : undefined;

    // A rule saved since the row was stored posts it with no classify call.
    if (account) {
      db.tx(() => postImport(readImport(row.id), account));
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
export function listPendingImports(): PendingImport[] {
  return db.query<PendingImport>`
    select
      id,
      source,
      sourceId,
      postedOn::text as postedOn,
      description,
      amountCents::float8 as amountCents,
      cashAccountCode,
      status,
      accountId,
      confidence,
      reason,
      newAccount
    from ledger.imports
    where status <> 'posted'
    order by
      postedOn,
      createdAt,
      id
  `.all();
}

/* The account an approval posts to. The proposed account is created here,
   and only here, when the person asked for it. */
function approvedAccount(row: ImportRow, approval: Approval): Account {
  if (approval.createNewAccount) {
    if (!row.newAccount) {
      throw new ValidationError("This import has no proposed account to create.");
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

function approve(importId: string, approval: Approval): Approved {
  return db.tx(() => {
    const row = readImport(importId);

    if (row.status === "posted" && row.transactionId) {
      return { importId, transactionId: row.transactionId };
    }

    const account = approvedAccount(row, approval);
    const transactionId = postImport(row, account);

    if (isSuggestion(row, approval, account)) {
      return { importId, transactionId };
    }

    // The person knows better than the suggestion, so the next import with
    // this description goes straight to the account they picked.
    const pattern = (approval.pattern ?? derivePattern(row.description)).trim();

    if (pattern === "") {
      return { importId, transactionId };
    }

    return { importId, transactionId, rule: writeRule({ pattern, accountId: account.id }) };
  });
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
  authorize(LedgerAction.Approve);

  return approve(importId, approval);
}

/* The imports of a list that can be approved as suggested: they wait for
   review and have a suggested account. One that proposes a new account, or
   has no suggestion, is left for a person to look at on its own. */
function approveSuggested(rows: { id: string }[]): Approved[] {
  return db.tx(() => rows.map((row) => approve(row.id, {})));
}

/**
 * Approves several imports as they were suggested, and returns the ones it
 * posted. An import with no suggested account, or with a proposed new
 * account, is skipped.
 *
 * @rpc
 */
export function approveImports(importIds: string[]): Approved[] {
  authorize(LedgerAction.Approve);

  if (importIds.length === 0) {
    return [];
  }

  const rows = db.query<{ id: string }>`
    select id
    from ledger.imports
    where id = any(${importIds}::uuid[])
      and status = 'review'
      and accountId is not null
      and newAccount is null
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
  authorize(LedgerAction.Approve);

  const rows = db.query<{ id: string }>`
    select id
    from ledger.imports
    where status = 'review'
      and accountId is not null
      and newAccount is null
      and confidence >= ${confidence}
    order by
      postedOn,
      createdAt,
      id
  `.all();

  return approveSuggested(rows);
}
