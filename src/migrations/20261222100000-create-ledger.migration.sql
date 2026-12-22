-- create ledger
--
-- A double-entry general ledger in its own schema. ledger.accounts is the
-- chart of accounts. A row of ledger.transactions is one dated event, and its
-- ledger.entries are the lines it posts. The entries of a transaction
-- balance. Money is whole cents.
--
-- Every statement can run twice without error, and names only the ledger
-- schema.

create schema if not exists ledger;

create or replace function ledger.touchUpdatedAt()
returns trigger
language plpgsql
as $$
begin
  new.updatedAt = now();
  return new;
end;
$$;

create table if not exists ledger.accounts (
  id uuid primary key default uuidGenerateV7(),
  createdAt timestamptz not null default now(),
  updatedAt timestamptz not null default now(),
  code text not null unique,
  name text not null,

  -- cogs is the cost of delivering the product, kept apart from operating
  -- expenses so gross margin can be read from the ledger.
  kind text not null check (kind in ('asset', 'liability', 'equity', 'income', 'cogs', 'expense'))
);

create or replace trigger accountsTouchUpdatedAt
  before update on ledger.accounts
  for each row execute function ledger.touchUpdatedAt();

create sequence if not exists ledger.transactionNumbers;

create table if not exists ledger.transactions (
  id uuid primary key default uuidGenerateV7(),
  createdAt timestamptz not null default now(),
  updatedAt timestamptz not null default now(),
  postedOn date not null default current_date,
  reference text not null unique
    default 'TX-' || lpad(nextval('ledger.transactionNumbers')::text, 4, '0'),
  memo text not null default '',

  -- Where the transaction came from, such as 'stripe' or 'bank', and its id
  -- in that system. Posting the same source and sourceId twice returns the
  -- first transaction, so an import can run again.
  source text not null default '',
  sourceId text not null default ''
);

create index if not exists transactionsPostedOn on ledger.transactions (postedOn);

create unique index if not exists transactionsSource
  on ledger.transactions (source, sourceId)
  where sourceId <> '';

create or replace trigger transactionsTouchUpdatedAt
  before update on ledger.transactions
  for each row execute function ledger.touchUpdatedAt();

create table if not exists ledger.entries (
  id uuid primary key default uuidGenerateV7(),
  createdAt timestamptz not null default now(),
  updatedAt timestamptz not null default now(),
  transactionId uuid not null references ledger.transactions (id) on delete cascade,
  accountId uuid not null references ledger.accounts (id),

  -- bigint, because an integer of cents stops at about $21 million.
  debitCents bigint not null default 0 check (debitCents >= 0),
  creditCents bigint not null default 0 check (creditCents >= 0),

  -- An entry is a debit or a credit, never both.
  constraint entriesOneSide check (debitCents = 0 or creditCents = 0)
);

create index if not exists entriesTransactionId on ledger.entries (transactionId);

create index if not exists entriesAccountId on ledger.entries (accountId);

create or replace trigger entriesTouchUpdatedAt
  before update on ledger.entries
  for each row execute function ledger.touchUpdatedAt();
