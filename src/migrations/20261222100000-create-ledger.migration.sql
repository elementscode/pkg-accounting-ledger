-- create ledger
--
-- A double-entry general ledger in its own schema. accountingLedger.accounts is the
-- chart of accounts. A row of accountingLedger.transactions is one dated event, and its
-- accountingLedger.entries are the lines it posts. The entries of a posted transaction
-- balance, and a trigger refuses a commit that would leave one out of
-- balance. A posted transaction and its entries never change: a correction
-- is a second transaction that reverses the first. accountingLedger.books holds the
-- day the books are closed through. accountingLedger.imports holds each transaction
-- that came from a bank or a payment processor, and accountingLedger.rules maps a
-- description pattern to an account. Money is whole cents.
--
-- The triggers named guard... refuse a write that would break the books,
-- whoever makes it: the package, an app, or a person in a database shell.
-- INVARIANTS.md lists what each one holds.
--
-- Every statement can run twice without error, and names only the ledger
-- schema.

create schema if not exists accountingLedger;

-- cogs is the cost of delivering the product, kept apart from operating
-- expenses so gross margin can be read from the ledger.
do $$
begin
  create type accountingLedger.accountKind as enum ('asset', 'liability', 'equity', 'income', 'cogs', 'expense');
exception
  when duplicate_object then null;
end;
$$;

-- draft is a transaction a person is still writing, one line at a time. Its
-- entries may be out of balance, and no balance or statement counts them.
-- posted is a transaction whose entries balance.
do $$
begin
  create type accountingLedger.transactionStatus as enum ('draft', 'posted');
exception
  when duplicate_object then null;
end;
$$;

-- contains matches a description that has the pattern anywhere in it. exact
-- matches a description that is the pattern.
do $$
begin
  create type accountingLedger.ruleKind as enum ('contains', 'exact');
exception
  when duplicate_object then null;
end;
$$;

-- pending is stored and not yet classified. review waits for a person.
-- posted has a ledger transaction. withdrawn is an import its source took
-- back: the row stays, and nothing of it is in the books.
do $$
begin
  create type accountingLedger.importStatus as enum ('pending', 'review', 'posted', 'withdrawn');
exception
  when duplicate_object then null;
end;
$$;

-- A type made by an earlier form of this file takes the new label too.
alter type accountingLedger.importStatus add value if not exists 'withdrawn';

create or replace function accountingLedger.touchUpdatedAt()
returns trigger
language plpgsql
as $$
begin
  new.updatedAt = now();
  return new;
end;
$$;

create table if not exists accountingLedger.accounts (
  id uuid primary key default uuidGenerateV7(),
  createdAt timestamptz not null default now(),
  updatedAt timestamptz not null default now(),
  code text not null,
  name text not null check (name <> ''),
  kind accountingLedger.accountKind not null,

  constraint accountsCode unique (code),

  -- Four digits, so that codes compare as text the way they compare as
  -- numbers. The statements read an account's place from its code: an asset
  -- below 1100 is cash, and one from 1500 is a long-term asset.
  constraint accountsCodeForm check (code ~ '^[0-9]{4}$')
);

create or replace trigger accountsTouchUpdatedAt
  before update on accountingLedger.accounts
  for each row execute function accountingLedger.touchUpdatedAt();

-- Refuses a change to what an account is once it has entries: its kind,
-- whether its code makes it cash (below 1100) or a long-term asset (1500 and
-- above), and whether its code makes an equity account one that holds
-- earnings (3900 and above). Each change would move every entry the account
-- already has to another line of the statements. The row is locked first, so an entry being
-- written to the account by another session is seen before the change is
-- allowed.
create or replace function accountingLedger.guardAccount()
returns trigger
language plpgsql
as $$
begin
  if new.kind = old.kind
    and (new.code < '1100') = (old.code < '1100')
    and (new.code >= '1500') = (old.code >= '1500')
    and (new.kind = 'equity' and new.code >= '3900') = (old.kind = 'equity' and old.code >= '3900') then
    return new;
  end if;

  perform 1
  from accountingLedger.accounts
  where id = old.id
  for update;

  if exists (select 1 from accountingLedger.entries where accountId = old.id) then
    raise exception 'Account % has entries, so its kind and its place in the statements cannot change.', old.code
      using errcode = 'check_violation';
  end if;

  return new;
end;
$$;

create or replace trigger accountsGuard
  before update on accountingLedger.accounts
  for each row execute function accountingLedger.guardAccount();

-- The day the books are closed through. No transaction dated on or before
-- it can be posted, and since a posted transaction never changes, nothing
-- in a closed period changes. The table has one row. closedThroughOn is null
-- while no period is closed.
create table if not exists accountingLedger.books (
  id boolean primary key default true,
  createdAt timestamptz not null default now(),
  updatedAt timestamptz not null default now(),
  closedThroughOn date,

  -- When closedThroughOn was last set. A check of the books compares it
  -- with when each transaction of the closed period was posted.
  closedAt timestamptz,

  constraint booksOneRow check (id)
);

-- Stamps the moment the closing day changes. The row is locked first, which
-- waits for every transaction that is being posted, so the stamp is later
-- than each of them.
create or replace function accountingLedger.guardBooks()
returns trigger
language plpgsql
as $$
begin
  if new.closedThroughOn is distinct from old.closedThroughOn then
    perform 1
    from accountingLedger.books
    for update;

    new.closedAt := clock_timestamp();
  end if;

  return new;
end;
$$;

create or replace trigger booksGuard
  before update on accountingLedger.books
  for each row execute function accountingLedger.guardBooks();

insert into accountingLedger.books (id)
values (true)
on conflict (id) do nothing;

create or replace trigger booksTouchUpdatedAt
  before update on accountingLedger.books
  for each row execute function accountingLedger.touchUpdatedAt();

-- The row of accountingLedger.books stays. Without it no day would be closed.
create or replace function accountingLedger.keepBooks()
returns trigger
language plpgsql
as $$
begin
  raise exception 'The row of accountingLedger.books cannot be deleted.'
    using errcode = 'check_violation';
end;
$$;

create or replace trigger booksKept
  before delete on accountingLedger.books
  for each row execute function accountingLedger.keepBooks();

create or replace trigger booksNotTruncated
  before truncate on accountingLedger.books
  for each statement execute function accountingLedger.keepBooks();

create sequence if not exists accountingLedger.transactionNumbers;

-- The reference of the transaction with a number: TX-0007, TX-0123, and
-- from ten thousand on the number as it is, TX-10080. lpad alone would cut
-- a longer number down to four digits, and two transactions would be given
-- one reference.
create or replace function accountingLedger.referenceOf(number bigint)
returns text
language sql
immutable
as $$
  select 'TX-' || case
    when number < 10000 then lpad(number::text, 4, '0')
    else number::text
  end;
$$;

create table if not exists accountingLedger.transactions (
  id uuid primary key default uuidGenerateV7(),
  createdAt timestamptz not null default now(),
  updatedAt timestamptz not null default now(),
  postedOn date not null default current_date,
  reference text not null
    default accountingLedger.referenceOf(nextval('accountingLedger.transactionNumbers')),

  -- An empty memo is a transaction nobody has described yet.
  memo text not null,
  status accountingLedger.transactionStatus not null,

  -- The record in another package the transaction was posted from. source is
  -- the app's name for the kind of record, such as 'payment' or 'bank', and
  -- sourceId is that record's id, the id of a row of another package.
  -- Both are null for a transaction a person wrote. Posting the same source
  -- and sourceId twice returns the first transaction, so an import can run
  -- again.
  source text,
  sourceId text,

  -- The posted transaction this one reverses: the same entries with each
  -- debit and credit swapped. Null for every other transaction.
  reversesId uuid references accountingLedger.transactions (id) on delete restrict,

  constraint transactionsReference unique (reference),

  -- The days the books can hold, which isBookDay in src/models.ts checks
  -- before a day is written. The periods a page lists run from the first
  -- posted day to the last, so the two days bound every such list.
  constraint transactionsPostedOnRange check (postedOn >= date '1900-01-01' and postedOn <= date '2199-12-31'),
  constraint transactionsNotOwnReversal check (reversesId <> id),
  constraint transactionsSource unique (source, sourceId),
  constraint transactionsSourcePair check ((source is null) = (sourceId is null)),
  constraint transactionsSourceNamed check (source <> '' and sourceId <> '')
);

-- A table made by an earlier form of this file takes the default too.
alter table accountingLedger.transactions
  alter column reference set default accountingLedger.referenceOf(nextval('accountingLedger.transactionNumbers'));

create index if not exists transactionsPostedOn on accountingLedger.transactions (postedOn);

create index if not exists transactionsStatus on accountingLedger.transactions (status);

-- A transaction is reversed once at most.
create unique index if not exists transactionsReversesId on accountingLedger.transactions (reversesId);

create or replace trigger transactionsTouchUpdatedAt
  before update on accountingLedger.transactions
  for each row execute function accountingLedger.touchUpdatedAt();

create table if not exists accountingLedger.entries (
  id uuid primary key default uuidGenerateV7(),
  createdAt timestamptz not null default now(),
  updatedAt timestamptz not null default now(),
  transactionId uuid not null references accountingLedger.transactions (id) on delete cascade,
  accountId uuid not null references accountingLedger.accounts (id) on delete restrict,

  -- bigint, because an integer of cents stops at about $21 million.
  debitCents bigint not null default 0,
  creditCents bigint not null default 0,

  constraint entriesDebit check (debitCents >= 0),
  constraint entriesCredit check (creditCents >= 0),

  -- An entry is a debit or a credit, never both.
  constraint entriesOneSide check (debitCents = 0 or creditCents = 0)
);

create index if not exists entriesTransactionId on accountingLedger.entries (transactionId);

create index if not exists entriesAccountId on accountingLedger.entries (accountId);

create index if not exists entriesCreatedAt on accountingLedger.entries (createdAt);

create or replace trigger entriesTouchUpdatedAt
  before update on accountingLedger.entries
  for each row execute function accountingLedger.touchUpdatedAt();

-- Holds the life of a transaction. It starts as a draft. A draft becomes
-- posted once, when its entries balance and its day is after the day the
-- books are closed through. A posted transaction is never changed and never
-- deleted. A transaction that reverses another has that one's entries with
-- each debit and credit swapped.
create or replace function accountingLedger.guardTransaction()
returns trigger
language plpgsql
as $$
declare
  closed date;
  debits bigint;
  credits bigint;
  blank bigint;
begin
  if tg_op = 'DELETE' then
    if old.status = 'posted' then
      raise exception 'Transaction % is posted and cannot be deleted. Reverse it instead.', old.reference
        using errcode = 'check_violation';
    end if;

    return old;
  end if;

  if tg_op = 'INSERT' then
    if new.status <> 'draft' then
      raise exception 'A new transaction is a draft. It is posted after its entries are written.'
        using errcode = 'check_violation';
    end if;

    -- The share lock keeps the reversed transaction as it is until this
    -- database transaction ends.
    if new.reversesId is not null and not exists (
      select 1
      from accountingLedger.transactions t
      where t.id = new.reversesId
        and t.status = 'posted'
        and t.reversesId is null
      for share
    ) then
      raise exception 'A transaction reverses a posted transaction that is not itself a reversal.'
        using errcode = 'check_violation';
    end if;

    return new;
  end if;

  if old.status = 'posted' then
    raise exception 'Transaction % is posted and cannot be changed. Reverse it instead.', old.reference
      using errcode = 'check_violation';
  end if;

  if new.id <> old.id
    or new.reference <> old.reference
    or new.reversesId is distinct from old.reversesId then
    raise exception 'The id, the reference and the reversed transaction of transaction % never change.', old.reference
      using errcode = 'check_violation';
  end if;

  if new.status <> 'posted' then
    return new;
  end if;

  -- The draft is being posted. The share lock on the row of accountingLedger.books
  -- makes a close of the books wait for this database transaction, and this
  -- one wait for a close that has not committed yet.
  select b.closedThroughOn
  into closed
  from accountingLedger.books b
  for share;

  if new.postedOn <= closed then
    raise exception 'The books are closed through %, so transaction % cannot be posted on %.', closed, new.reference, new.postedOn
      using errcode = 'check_violation';
  end if;

  select
    coalesce(sum(e.debitCents), 0),
    coalesce(sum(e.creditCents), 0),
    count(*) filter (where e.debitCents = 0 and e.creditCents = 0)
  into debits, credits, blank
  from accountingLedger.entries e
  where e.transactionId = new.id;

  if debits <> credits or debits = 0 then
    raise exception 'The entries of transaction % do not balance.', new.reference
      using errcode = 'check_violation';
  end if;

  if blank > 0 then
    raise exception 'Transaction % has an entry with no amount.', new.reference
      using errcode = 'check_violation';
  end if;

  if new.reversesId is not null and (
    exists (
      select e.accountId, e.debitCents, e.creditCents
      from accountingLedger.entries e
      where e.transactionId = new.id
      except all
      select e.accountId, e.creditCents, e.debitCents
      from accountingLedger.entries e
      where e.transactionId = new.reversesId
    )
    or exists (
      select e.accountId, e.creditCents, e.debitCents
      from accountingLedger.entries e
      where e.transactionId = new.reversesId
      except all
      select e.accountId, e.debitCents, e.creditCents
      from accountingLedger.entries e
      where e.transactionId = new.id
    )
  ) then
    raise exception 'Transaction % does not reverse every entry of the transaction it names.', new.reference
      using errcode = 'check_violation';
  end if;

  return new;
end;
$$;

create or replace trigger transactionsGuard
  before insert or update or delete on accountingLedger.transactions
  for each row execute function accountingLedger.guardTransaction();

-- Entries are written only while their transaction is a draft, and an entry
-- stays in the transaction it was written to. The share lock on the
-- transaction makes a posting of it wait for this write, and this write wait
-- for a posting that has not committed yet. A delete finds no transaction
-- when the draft itself is being deleted, and is allowed.
create or replace function accountingLedger.guardEntry()
returns trigger
language plpgsql
as $$
declare
  parentId uuid;
  postedReference text;
  parentStatus accountingLedger.transactionStatus;
begin
  if tg_op = 'UPDATE' and (new.transactionId <> old.transactionId or new.id <> old.id) then
    raise exception 'An entry stays in its transaction and keeps its id.'
      using errcode = 'check_violation';
  end if;

  if tg_op = 'DELETE' then
    parentId := old.transactionId;
  else
    parentId := new.transactionId;
  end if;

  select
    t.reference,
    t.status
  into
    postedReference,
    parentStatus
  from accountingLedger.transactions t
  where t.id = parentId
  for share;

  if found and parentStatus = 'posted' then
    raise exception 'Transaction % is posted, so its entries cannot be added, changed or deleted. Reverse it instead.', postedReference
      using errcode = 'check_violation';
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;

  return new;
end;
$$;

create or replace trigger entriesGuard
  before insert or update or delete on accountingLedger.entries
  for each row execute function accountingLedger.guardEntry();

-- truncate skips the row triggers above, so it is refused.
create or replace function accountingLedger.refuseTruncate()
returns trigger
language plpgsql
as $$
begin
  raise exception 'The ledger''s transactions and entries cannot be truncated.'
    using errcode = 'check_violation';
end;
$$;

create or replace trigger transactionsNotTruncated
  before truncate on accountingLedger.transactions
  for each statement execute function accountingLedger.refuseTruncate();

create or replace trigger entriesNotTruncated
  before truncate on accountingLedger.entries
  for each statement execute function accountingLedger.refuseTruncate();

-- Refuses a posted transaction whose debits and credits differ, or that has
-- no amount. It runs for each written entry and for each transaction whose
-- status was written, and looks at the transaction as it is at commit.
create or replace function accountingLedger.checkBalanced()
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
  from accountingLedger.transactions t
  where t.id = any(checked)
    and t.status = 'posted'
    and not exists (
      select 1
      from accountingLedger.entries e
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
    after insert or update or delete on accountingLedger.entries
    deferrable initially deferred
    for each row execute function accountingLedger.checkBalanced();
exception
  when duplicate_object then null;
end;
$$;

do $$
begin
  create constraint trigger transactionsBalanced
    after insert or update of status on accountingLedger.transactions
    deferrable initially deferred
    for each row execute function accountingLedger.checkBalanced();
exception
  when duplicate_object then null;
end;
$$;

create table if not exists accountingLedger.rules (
  id uuid primary key default uuidGenerateV7(),
  createdAt timestamptz not null default now(),
  updatedAt timestamptz not null default now(),

  -- The text looked for in a description, compared without regard to case.
  pattern text not null check (pattern <> ''),
  kind accountingLedger.ruleKind not null default 'contains',
  accountId uuid not null references accountingLedger.accounts (id) on delete restrict
);

create unique index if not exists rulesPattern on accountingLedger.rules (lower(pattern));

create index if not exists rulesAccountId on accountingLedger.rules (accountId);

create or replace trigger rulesTouchUpdatedAt
  before update on accountingLedger.rules
  for each row execute function accountingLedger.touchUpdatedAt();

create table if not exists accountingLedger.imports (
  id uuid primary key default uuidGenerateV7(),
  createdAt timestamptz not null default now(),
  updatedAt timestamptz not null default now(),

  -- The record in another package the import was read from. source is the
  -- app's name for the kind of record, such as 'bank', and sourceId is that
  -- record's id, the id of a row of another package. The same source and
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
  cashAccountId uuid not null references accountingLedger.accounts (id) on delete restrict,
  status accountingLedger.importStatus not null default 'pending',

  -- The suggested account while the import waits, and the account it was
  -- posted to after that.
  accountId uuid references accountingLedger.accounts (id) on delete restrict,

  -- How sure the classify hook was, from 0 to 1, and why. Both are null when
  -- the hook gave none.
  confidence float8 check (confidence >= 0 and confidence <= 1),
  reason text check (reason <> ''),

  -- An account the classify hook proposed. It is created only when a person
  -- approves it.
  newAccountCode text check (newAccountCode <> ''),
  newAccountName text check (newAccountName <> ''),
  newAccountKind accountingLedger.accountKind,
  transactionId uuid references accountingLedger.transactions (id) on delete restrict,

  constraint importsSource unique (source, sourceId),

  -- The days the books can hold, as for a transaction.
  constraint importsPostedOnRange check (postedOn >= date '1900-01-01' and postedOn <= date '2199-12-31'),

  constraint importsNewAccount check (
    (newAccountCode is null) = (newAccountName is null)
    and (newAccountCode is null) = (newAccountKind is null)
  ),

  -- A posted import has its transaction and its account, and no other
  -- import has a transaction.
  constraint importsPosted check ((status = 'posted') = (transactionId is not null)),
  constraint importsPostedAccount check (status <> 'posted' or accountId is not null)
);

create index if not exists importsWaiting on accountingLedger.imports (status, postedOn, createdAt);

create index if not exists importsCashAccountId on accountingLedger.imports (cashAccountId);

create index if not exists importsAccountId on accountingLedger.imports (accountId);

-- A ledger transaction is the posting of one import at most.
create unique index if not exists importsTransactionId on accountingLedger.imports (transactionId);

create or replace trigger importsTouchUpdatedAt
  before update on accountingLedger.imports
  for each row execute function accountingLedger.touchUpdatedAt();

-- Holds the life of an import. Its source, sourceId and cash account never
-- change. An import is marked posted only against an account that is not its
-- cash account, with a posted transaction that
-- moves its amount on its cash account, and that is the transaction of its
-- source or, for a correction, one with no source. A posted import is
-- changed only after its transaction was reversed: then it takes the
-- corrected day and amount with a new transaction, or is withdrawn. A
-- posted import is never deleted, and a withdrawn one is never changed or
-- deleted.
create or replace function accountingLedger.guardImport()
returns trigger
language plpgsql
as $$
declare
  -- A posted import that takes a new transaction after its first was reversed.
  correction boolean := false;
begin
  if tg_op = 'UPDATE' then
    correction := old.status = 'posted';
  end if;

  if tg_op <> 'INSERT' and old.status = 'withdrawn' then
    raise exception 'The import % % is withdrawn and cannot be changed or deleted.', old.source, old.sourceId
      using errcode = 'check_violation';
  end if;

  if tg_op = 'DELETE' and old.status = 'posted' then
    raise exception 'The import % % is posted and cannot be changed or deleted.', old.source, old.sourceId
      using errcode = 'check_violation';
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;

  if tg_op = 'UPDATE' and old.status = 'posted' and (
    new.transactionId is not distinct from old.transactionId
    or not exists (
      select 1
      from accountingLedger.transactions reversal
      where reversal.reversesId = old.transactionId
        and reversal.status = 'posted'
    )
  ) then
    raise exception 'The import % % is posted and cannot be changed or deleted.', old.source, old.sourceId
      using errcode = 'check_violation';
  end if;

  if tg_op = 'UPDATE' and (
    new.id <> old.id
    or new.source <> old.source
    or new.sourceId <> old.sourceId
    or new.cashAccountId <> old.cashAccountId
  ) then
    raise exception 'The source, sourceId and cash account of an import never change.'
      using errcode = 'check_violation';
  end if;

  -- An entry that debits and credits the cash account alone moves no money,
  -- so an import is never posted to its own cash account.
  if new.status = 'posted' and new.accountId = new.cashAccountId then
    raise exception 'The import % % cannot be posted to its own cash account.', new.source, new.sourceId
      using errcode = 'check_violation';
  end if;

  if new.status = 'posted' and not exists (
    select 1
    from accountingLedger.transactions t
    join accountingLedger.entries e on e.transactionId = t.id
    where t.id = new.transactionId
      and t.status = 'posted'
      and (
        (correction and t.source is null)
        or (not correction and t.source = new.source and t.sourceId = new.sourceId)
      )
      and not exists (
        select 1
        from accountingLedger.transactions reversal
        where reversal.reversesId = t.id
      )
      and e.accountId = new.cashAccountId
      and e.debitCents = greatest(new.amountCents, 0)
      and e.creditCents = greatest(-new.amountCents, 0)
  ) then
    raise exception 'The import % % is posted only with the posted transaction of its source that moves its amount on its cash account.', new.source, new.sourceId
      using errcode = 'check_violation';
  end if;

  return new;
end;
$$;

create or replace trigger importsGuard
  before insert or update or delete on accountingLedger.imports
  for each row execute function accountingLedger.guardImport();
