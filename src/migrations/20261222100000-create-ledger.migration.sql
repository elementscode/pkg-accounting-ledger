-- create ledger
--
-- A double-entry general ledger in its own schema. ledger.accounts is the
-- chart of accounts. A row of ledger.transactions is one dated event, and its
-- ledger.entries are the lines it posts. The entries of a posted transaction
-- balance, and a trigger refuses a commit that would leave one out of
-- balance. ledger.imports holds each transaction that came from a bank or a
-- payment processor, and ledger.rules maps a description pattern to an
-- account. Money is whole cents.
--
-- Every statement can run twice without error, and names only the ledger
-- schema.

create schema if not exists ledger;

-- cogs is the cost of delivering the product, kept apart from operating
-- expenses so gross margin can be read from the ledger.
do $$
begin
  create type ledger.accountKind as enum ('asset', 'liability', 'equity', 'income', 'cogs', 'expense');
exception
  when duplicate_object then null;
end;
$$;

-- draft is a transaction a person is still writing, one line at a time. Its
-- entries may be out of balance, and no balance or statement counts them.
-- posted is a transaction whose entries balance.
do $$
begin
  create type ledger.transactionStatus as enum ('draft', 'posted');
exception
  when duplicate_object then null;
end;
$$;

-- contains matches a description that has the pattern anywhere in it. exact
-- matches a description that is the pattern.
do $$
begin
  create type ledger.ruleKind as enum ('contains', 'exact');
exception
  when duplicate_object then null;
end;
$$;

-- pending is stored and not yet classified. review waits for a person.
-- posted has a ledger transaction.
do $$
begin
  create type ledger.importStatus as enum ('pending', 'review', 'posted');
exception
  when duplicate_object then null;
end;
$$;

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
  code text not null check (code <> ''),
  name text not null check (name <> ''),
  kind ledger.accountKind not null,

  constraint accountsCode unique (code)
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
  reference text not null
    default 'TX-' || lpad(nextval('ledger.transactionNumbers')::text, 4, '0'),

  -- An empty memo is a transaction nobody has described yet.
  memo text not null,
  status ledger.transactionStatus not null,

  -- The record in another package the transaction was posted from. source is
  -- the app's name for the kind of record, such as 'billing.payment' or
  -- 'bank', and sourceId is that record's id, such as a billing.payments.id.
  -- Both are null for a transaction a person wrote. Posting the same source
  -- and sourceId twice returns the first transaction, so an import can run
  -- again.
  source text,
  sourceId text,

  constraint transactionsReference unique (reference),
  constraint transactionsSource unique (source, sourceId),
  constraint transactionsSourcePair check ((source is null) = (sourceId is null)),
  constraint transactionsSourceNamed check (source <> '' and sourceId <> '')
);

create index if not exists transactionsPostedOn on ledger.transactions (postedOn);

create index if not exists transactionsStatus on ledger.transactions (status);

create or replace trigger transactionsTouchUpdatedAt
  before update on ledger.transactions
  for each row execute function ledger.touchUpdatedAt();

create table if not exists ledger.entries (
  id uuid primary key default uuidGenerateV7(),
  createdAt timestamptz not null default now(),
  updatedAt timestamptz not null default now(),
  transactionId uuid not null references ledger.transactions (id) on delete cascade,
  accountId uuid not null references ledger.accounts (id) on delete restrict,

  -- bigint, because an integer of cents stops at about $21 million.
  debitCents bigint not null default 0,
  creditCents bigint not null default 0,

  constraint entriesDebit check (debitCents >= 0),
  constraint entriesCredit check (creditCents >= 0),

  -- An entry is a debit or a credit, never both.
  constraint entriesOneSide check (debitCents = 0 or creditCents = 0)
);

create index if not exists entriesTransactionId on ledger.entries (transactionId);

create index if not exists entriesAccountId on ledger.entries (accountId);

create index if not exists entriesCreatedAt on ledger.entries (createdAt);

create or replace trigger entriesTouchUpdatedAt
  before update on ledger.entries
  for each row execute function ledger.touchUpdatedAt();

-- Refuses a posted transaction whose debits and credits differ, or that has
-- no amount. It runs for each written entry and for each transaction whose
-- status was written, and looks at the transaction as it is at commit.
create or replace function ledger.checkBalanced()
returns trigger
language plpgsql
as $$
declare
  checked uuid[];
  unbalanced text;
begin
  if tg_table_name = 'transactions' then
    checked := array[new.id];
  elsif tg_op = 'INSERT' then
    checked := array[new.transactionId];
  elsif tg_op = 'DELETE' then
    checked := array[old.transactionId];
  else
    checked := array[old.transactionId, new.transactionId];
  end if;

  select t.reference
  into unbalanced
  from ledger.transactions t
  where t.id = any(checked)
    and t.status = 'posted'
    and not exists (
      select 1
      from ledger.entries e
      where e.transactionId = t.id
      having sum(e.debitCents) = sum(e.creditCents)
        and sum(e.debitCents) > 0
    )
  limit 1;

  if unbalanced is not null then
    raise exception 'The entries of transaction % do not balance.', unbalanced
      using errcode = 'check_violation';
  end if;

  return null;
end;
$$;

-- Deferred to the commit, so the entries of a transaction can be written one
-- statement at a time inside one database transaction. Postgres has no
-- "create or replace" for a constraint trigger, so each is created in a block
-- that can run twice.
do $$
begin
  create constraint trigger entriesBalanced
    after insert or update or delete on ledger.entries
    deferrable initially deferred
    for each row execute function ledger.checkBalanced();
exception
  when duplicate_object then null;
end;
$$;

do $$
begin
  create constraint trigger transactionsBalanced
    after insert or update of status on ledger.transactions
    deferrable initially deferred
    for each row execute function ledger.checkBalanced();
exception
  when duplicate_object then null;
end;
$$;

create table if not exists ledger.rules (
  id uuid primary key default uuidGenerateV7(),
  createdAt timestamptz not null default now(),
  updatedAt timestamptz not null default now(),

  -- The text looked for in a description, compared without regard to case.
  pattern text not null check (pattern <> ''),
  kind ledger.ruleKind not null default 'contains',
  accountId uuid not null references ledger.accounts (id) on delete restrict
);

create unique index if not exists rulesPattern on ledger.rules (lower(pattern));

create index if not exists rulesAccountId on ledger.rules (accountId);

create or replace trigger rulesTouchUpdatedAt
  before update on ledger.rules
  for each row execute function ledger.touchUpdatedAt();

create table if not exists ledger.imports (
  id uuid primary key default uuidGenerateV7(),
  createdAt timestamptz not null default now(),
  updatedAt timestamptz not null default now(),

  -- The record in another package the import was read from. source is the
  -- app's name for the kind of record, such as 'bank', and sourceId is that
  -- record's id, such as a bankFeeds.transactions.id. The same source and
  -- sourceId is imported once.
  source text not null check (source <> ''),
  sourceId text not null check (sourceId <> ''),
  postedOn date not null,

  -- A bank sends some transactions with no description.
  description text not null,

  -- Signed: negative is money leaving the cash account, positive is money
  -- arriving.
  amountCents bigint not null check (amountCents <> 0),

  -- The ledger account of the bank account the money left or arrived in.
  cashAccountId uuid not null references ledger.accounts (id) on delete restrict,
  status ledger.importStatus not null default 'pending',

  -- The suggested account while the import waits, and the account it was
  -- posted to after that.
  accountId uuid references ledger.accounts (id) on delete restrict,

  -- How sure the classify hook was, from 0 to 1, and why. Both are null when
  -- the hook gave none.
  confidence float8 check (confidence >= 0 and confidence <= 1),
  reason text check (reason <> ''),

  -- An account the classify hook proposed. It is created only when a person
  -- approves it.
  newAccountCode text check (newAccountCode <> ''),
  newAccountName text check (newAccountName <> ''),
  newAccountKind ledger.accountKind,
  transactionId uuid references ledger.transactions (id) on delete restrict,

  constraint importsSource unique (source, sourceId),

  constraint importsNewAccount check (
    (newAccountCode is null) = (newAccountName is null)
    and (newAccountCode is null) = (newAccountKind is null)
  ),

  -- A posted import has its transaction and its account, and no other
  -- import has a transaction.
  constraint importsPosted check ((status = 'posted') = (transactionId is not null)),
  constraint importsPostedAccount check (status <> 'posted' or accountId is not null)
);

create index if not exists importsWaiting on ledger.imports (status, postedOn, createdAt);

create index if not exists importsCashAccountId on ledger.imports (cashAccountId);

create index if not exists importsAccountId on ledger.imports (accountId);

-- A ledger transaction is the posting of one import at most.
create unique index if not exists importsTransactionId on ledger.imports (transactionId);

create or replace trigger importsTouchUpdatedAt
  before update on ledger.imports
  for each row execute function ledger.touchUpdatedAt();
