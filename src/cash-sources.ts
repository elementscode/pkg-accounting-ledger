import { journalQuery } from "./filter";
import { Account, AccountKind, Back, JournalLine } from "./models";
import { wholeAccountingDollars } from "./money";
import { AccountSums, DateRange, cashHeld, isCash, linesBefore, linesWithin } from "./statements";

/**
 * One place cash came from, or one place it went: an account, the cash it
 * brought in or took out over the period, and how long its bar is. share is
 * the amount as a fraction of the largest amount in either list, so every
 * bar of the two lists is on one scale.
 */
export interface CashMovement {
  id: string;
  label: string;
  code: string;
  cents: number;
  amount: string;
  share: number;

  /** The journal query of the account's entries in the period, such as "?account=4000". */
  query: string;
}

/** Where cash came from and where it went over a period. */
export interface SourcesAndUses {
  sources: CashMovement[];
  uses: CashMovement[];
  totalSourcesCents: number;
  totalUsesCents: number;
  openingCashCents: number;
  closingCashCents: number;
}

/** One line of the sum under the bars: cash at the start, in, out, at the end. */
export interface CashSumRow {
  id: string;
  label: string;
  amount: string;
  total: boolean;
}

function money(cents: number): string {
  return wholeAccountingDollars(cents);
}

/* The lines of each transaction, by transaction id. */
function byTransaction(lines: JournalLine[]): JournalLine[][] {
  const found = new Map<string, JournalLine[]>();

  for (const line of lines) {
    const soFar = found.get(line.transactionId) ?? [];

    soFar.push(line);
    found.set(line.transactionId, soFar);
  }

  return [...found.values()];
}

/* The name of a movement. Cash that went out against a revenue account was
   paid back to customers, so that use is named as refunds and does not read
   as the revenue of the same name among the sources. */
function movementName(group: string, account: Account): string {
  if (group === "use" && account.kind === AccountKind.Income) {
    return `${account.name} refunds`;
  }

  return account.name;
}

/* The amounts of a list as movements, largest first. */
function movements(
  group: string,
  accounts: Account[],
  centsOf: Map<string, number>,
  largestCents: number,
  days: Partial<DateRange>,
  back: Back | undefined,
): CashMovement[] {
  const rows: CashMovement[] = [];

  for (const account of accounts) {
    const cents = centsOf.get(account.id) ?? 0;

    if (cents === 0) {
      continue;
    }

    rows.push({
      id: `${group} ${account.code}`,
      label: movementName(group, account),
      code: account.code,
      cents,
      amount: money(cents),
      share: largestCents === 0 ? 0 : cents / largestCents,
      query: journalQuery({ account: account.code, ...days, back: back?.href, backText: back?.text }),
    });
  }

  return rows.sort((a, b) => b.cents - a.cents);
}

/**
 * Where cash came from and where it went, from the lines of a period.
 *
 * A transaction that moves cash has lines on cash accounts and lines on
 * other accounts, and the two sets are equal and opposite because the
 * transaction balances. So each line on another account says why cash
 * moved: a credit there is cash that came in, and a debit is cash that went
 * out. A payment through a processor is counted in full as a source, with
 * its fee as a use. A transaction that moves no cash, such as an invoice not
 * yet paid, is left out, and so is a transfer from one cash account to
 * another.
 *
 * An account can be in both lists: sales tax collected is a source, and
 * sales tax sent to the state is a use.
 */
export function sourcesAndUses(
  accounts: Account[],
  journal: JournalLine[],
  range: DateRange | undefined,
  back?: Back,
): SourcesAndUses {
  const lines = range ? linesWithin(journal, range) : journal;
  const openingCashCents = range ? cashHeld(accounts, linesBefore(journal, range.from)) : 0;
  const cash = new Set(accounts.filter(isCash).map((account) => account.id));
  const cameFrom = new Map<string, number>();
  const wentTo = new Map<string, number>();

  for (const transaction of byTransaction(lines)) {
    if (!transaction.some((line) => cash.has(line.accountId))) {
      continue;
    }

    for (const line of transaction) {
      if (cash.has(line.accountId)) {
        continue;
      }

      const cents = line.creditCents - line.debitCents;

      if (cents > 0) {
        cameFrom.set(line.accountId, (cameFrom.get(line.accountId) ?? 0) + cents);
      }

      if (cents < 0) {
        wentTo.set(line.accountId, (wentTo.get(line.accountId) ?? 0) - cents);
      }
    }
  }

  return sourcesAndUsesFrom(accounts, cameFrom, wentTo, openingCashCents, range, back);
}

/**
 * Where cash came from and where it went, from sums by account id. cameFrom
 * is the cash each account brought in, and wentTo the cash each took out,
 * both in cents and more than zero. openingCashCents is the cash held when
 * the period began.
 */
export function sourcesAndUsesFrom(
  accounts: Account[],
  cameFrom: AccountSums,
  wentTo: AccountSums,
  openingCashCents: number,
  range: DateRange | undefined,
  back?: Back,
): SourcesAndUses {
  const largestCents = Math.max(0, ...cameFrom.values(), ...wentTo.values());
  const days: Partial<DateRange> = range ?? {};
  const sources = movements("source", accounts, cameFrom, largestCents, days, back);
  const uses = movements("use", accounts, wentTo, largestCents, days, back);
  const totalSourcesCents = sources.reduce((sum, row) => sum + row.cents, 0);
  const totalUsesCents = uses.reduce((sum, row) => sum + row.cents, 0);

  return {
    sources,
    uses,
    totalSourcesCents,
    totalUsesCents,
    openingCashCents,
    closingCashCents: openingCashCents + totalSourcesCents - totalUsesCents,
  };
}

/** The sum under the bars: cash at the start, plus sources, less uses. */
export function cashSumRows(cash: SourcesAndUses): CashSumRow[] {
  return [
    {
      id: "start",
      label: "Cash at the start",
      amount: money(cash.openingCashCents),
      total: false,
    },
    {
      id: "sources",
      label: "Sources",
      amount: money(cash.totalSourcesCents),
      total: false,
    },
    {
      id: "uses",
      label: "Uses",
      amount: money(-cash.totalUsesCents),
      total: false,
    },
    {
      id: "end",
      label: "Cash at the end",
      amount: money(cash.closingCashCents),
      total: true,
    },
  ];
}

/** The width of a bar, as a css length. The smallest amount still shows. */
export function barWidth(movement: CashMovement): string {
  return `max(2px, ${(movement.share * 100).toFixed(2)}%)`;
}
