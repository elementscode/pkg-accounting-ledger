import { ValidationError, db } from "@elements/app";
import { Account, AccountBalance, NewAccount, PostedLine, Posting, risesWithDebit } from "./models";

/** @server */
export function listAccounts(): Account[] {
  return db.query<Account>`
    select
      id,
      code,
      name,
      kind
    from ledger.accounts
    order by code
  `.all();
}

/**
 * The account with a code such as "1000".
 *
 * @server
 */
export function findAccount(code: string): Account {
  return db.query<Account>`
    select
      id,
      code,
      name,
      kind
    from ledger.accounts
    where code = ${code}
  `.firstOrThrow(`No account has the code ${code}.`);
}

/**
 * Adds accounts to the chart of accounts. An account whose code exists keeps
 * its row and takes the new name and kind, so an app can call this at every
 * start with its chart.
 *
 * @server
 */
export function addAccounts(accounts: NewAccount[]): void {
  db.tx(() => {
    for (const account of accounts) {
      db.query`
        insert into ledger.accounts (
          code,
          name,
          kind
        ) values (
          ${account.code},
          ${account.name},
          ${account.kind}
        )
        on conflict (code) do update
        set
          name = excluded.name,
          kind = excluded.kind
      `;
    }
  });
}

/* A line is a debit or a credit, in whole cents. */
function checkLine(line: PostedLine): void {
  if (!Number.isInteger(line.debitCents) || !Number.isInteger(line.creditCents)) {
    throw new ValidationError("An amount must be a whole number of cents.");
  }

  if (line.debitCents < 0 || line.creditCents < 0) {
    throw new ValidationError("A debit or a credit cannot be negative.");
  }

  if (line.debitCents > 0 && line.creditCents > 0) {
    throw new ValidationError("A line is a debit or a credit, not both.");
  }
}

/**
 * Posts a transaction with its lines and returns its id. The lines must
 * balance: a transaction whose debits and credits differ is refused. This is
 * how an app writes to the ledger, for example from a billing hook. Called
 * inside the caller's `db.tx()`, the transaction is part of it.
 *
 * @server
 */
export function post(posting: Posting): string {
  const kept = posting.lines.filter((line) => line.debitCents + line.creditCents > 0);
  const debits = kept.reduce((sum, line) => sum + line.debitCents, 0);
  const credits = kept.reduce((sum, line) => sum + line.creditCents, 0);

  kept.forEach(checkLine);

  if (kept.length === 0 || debits !== credits) {
    throw new ValidationError("The lines of a transaction must balance.");
  }

  const source = posting.source ?? "";
  const sourceId = posting.sourceId ?? "";

  return db.tx(() => {
    if (sourceId !== "") {
      const existing = db.query<{ id: string }>`
        select id
        from ledger.transactions
        where source = ${source}
          and sourceId = ${sourceId}
      `.first();

      if (existing) {
        return existing.id;
      }
    }

    const transaction = db.query<{ id: string }>`
      insert into ledger.transactions (
        postedOn,
        memo,
        source,
        sourceId
      ) values (
        ${posting.postedOn}::date,
        ${posting.memo},
        ${source},
        ${sourceId}
      )
      returning id
    `.firstOrThrow();

    for (const line of kept) {
      db.query`
        insert into ledger.entries (
          transactionId,
          accountId,
          debitCents,
          creditCents
        ) values (
          ${transaction.id},
          ${findAccount(line.code).id},
          ${line.debitCents},
          ${line.creditCents}
        )
      `;
    }

    return transaction.id;
  });
}

interface BalanceRow extends Account {
  entries: number;
  debitCents: number;
  creditCents: number;
}

/**
 * Every account with the number of its entries and its balance. An asset or
 * a cost has a positive balance when its debits are larger. A liability,
 * equity or income account has a positive balance when its credits are.
 *
 * @server
 */
export function accountBalances(): AccountBalance[] {
  const rows = db.query<BalanceRow>`
    select
      a.id,
      a.code,
      a.name,
      a.kind,
      count(e.id)::int as entries,
      coalesce(sum(e.debitCents), 0)::float8 as debitCents,
      coalesce(sum(e.creditCents), 0)::float8 as creditCents
    from ledger.accounts a
    left join ledger.entries e on e.accountId = a.id
    group by a.id
    order by a.code
  `.all();

  return rows.map((row) => {
    const net = row.debitCents - row.creditCents;
    const account = { id: row.id, code: row.code, name: row.name, kind: row.kind };

    if (risesWithDebit(row.kind)) {
      return { account, entries: row.entries, cents: net };
    }

    return { account, entries: row.entries, cents: -net };
  });
}
