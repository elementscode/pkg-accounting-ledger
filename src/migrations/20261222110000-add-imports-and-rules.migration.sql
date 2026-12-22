-- add imports and rules
--
-- ledger.imports holds each transaction that came from a bank or a payment
-- processor, whether it is still waiting for a person or already posted.
-- ledger.rules maps a description pattern to an account, so a transaction a
-- rule matches posts without asking.
--
-- Every statement can run twice without error, and names only the ledger
-- schema.

create table if not exists ledger.rules (
  id uuid primary key default uuidGenerateV7(),
  createdAt timestamptz not null default now(),
  updatedAt timestamptz not null default now(),

  -- The text looked for in a description, compared without regard to case.
  pattern text not null check (pattern <> ''),

  -- contains matches a description that has the pattern anywhere in it.
  -- exact matches a description that is the pattern.
  kind text not null default 'contains' check (kind in ('contains', 'exact')),
  accountId uuid not null references ledger.accounts (id) on delete cascade
);

create unique index if not exists rulesPattern on ledger.rules (lower(pattern));

create or replace trigger rulesTouchUpdatedAt
  before update on ledger.rules
  for each row execute function ledger.touchUpdatedAt();

create table if not exists ledger.imports (
  id uuid primary key default uuidGenerateV7(),
  createdAt timestamptz not null default now(),
  updatedAt timestamptz not null default now(),

  -- Where the transaction came from, such as 'bank' or 'stripe', and its id
  -- in that system. The same source and sourceId is imported once.
  source text not null,
  sourceId text not null,
  postedOn date not null,
  description text not null default '',

  -- Signed: negative is money leaving the cash account, positive is money
  -- arriving.
  amountCents bigint not null,

  -- The code of the ledger account of the bank account, such as '1010'.
  cashAccountCode text not null,

  -- pending is stored and not yet classified. review waits for a person.
  -- posted has a ledger transaction.
  status text not null default 'pending' check (status in ('pending', 'review', 'posted')),

  -- The suggested account while the import waits, and the account it was
  -- posted to after that.
  accountId uuid references ledger.accounts (id) on delete set null,
  confidence float8,
  reason text not null default '',

  -- An account the classify hook proposed: { code, name, kind }. It is
  -- created only when a person approves it.
  newAccount jsonb,
  transactionId uuid references ledger.transactions (id) on delete set null,

  constraint importsSource unique (source, sourceId)
);

create index if not exists importsStatus on ledger.imports (status);

create or replace trigger importsTouchUpdatedAt
  before update on ledger.imports
  for each row execute function ledger.touchUpdatedAt();
