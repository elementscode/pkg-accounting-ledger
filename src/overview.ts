import { JournalLine, toDay, toDollars } from "./models";

/** One transaction as the overview lists it. */
export interface RecentTransaction {
  id: string;
  reference: string;
  memo: string;
  day: string;
  amount: string;
}

const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

const SHORT_DAY: Intl.DateTimeFormatOptions = { month: "short", day: "numeric", timeZone: "UTC" };

/* Accounting notation: a negative amount is written in parentheses. */
const accountingDollars = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  currencySign: "accounting",
});

export function money(cents: number): string {
  return accountingDollars.format(toDollars(cents));
}

/* A headline number is read at a glance, so it is rounded to whole dollars. */
const wholeAccountingDollars = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  currencySign: "accounting",
  maximumFractionDigits: 0,
});

export function headline(cents: number): string {
  return wholeAccountingDollars.format(toDollars(cents));
}

/**
 * The newest transactions, newest first. The size of a transaction is the
 * total of its debits, which is also the total of its credits.
 */
export function recentTransactions(lines: JournalLine[], count: number): RecentTransaction[] {
  const byId = new Map<string, { line: JournalLine; cents: number }>();

  for (const line of lines) {
    const found = byId.get(line.transactionId) ?? { line, cents: 0 };

    found.cents += line.debitCents;
    byId.set(line.transactionId, found);
  }

  const newest = [...byId.values()].sort((a, b) => {
    return `${toDay(b.line.postedOn)} ${b.line.reference}`.localeCompare(
      `${toDay(a.line.postedOn)} ${a.line.reference}`,
    );
  });

  return newest.slice(0, count).map(({ line, cents }) => ({
    id: line.transactionId,
    reference: line.reference,
    memo: line.memo || line.reference,
    day: new Date(toDay(line.postedOn)).toLocaleDateString("en-US", SHORT_DAY),
    amount: dollars.format(toDollars(cents)),
  }));
}

export function transactionCount(lines: JournalLine[]): number {
  return new Set(lines.map((line) => line.transactionId)).size;
}
