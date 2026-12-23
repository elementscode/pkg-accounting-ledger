import { JournalLine, toDay } from "./models";
import { plainDollars } from "./money";

/** One transaction as the overview lists it. */
export interface RecentTransaction {
  id: string;
  reference: string;
  memo: string;
  day: string;
  amount: string;
}

const SHORT_DAY: Intl.DateTimeFormatOptions = { month: "short", day: "numeric", timeZone: "UTC" };

/**
 * A posted transaction and its size in cents: the total of its debits, which
 * is also the total of its credits. postedOn is a calendar day.
 */
export interface TransactionSize {
  id: string;
  reference: string;
  memo: string;
  postedOn: string;
  cents: number;
}

/** Transactions as the overview lists them, in the order given. */
export function recentRows(transactions: TransactionSize[]): RecentTransaction[] {
  return transactions.map((each) => ({
    id: each.id,
    reference: each.reference,
    memo: each.memo || each.reference,
    day: new Date(each.postedOn).toLocaleDateString("en-US", SHORT_DAY),
    amount: plainDollars(each.cents),
  }));
}

/** "1 transaction", "12 transactions". */
export function transactionsLabel(count: number): string {
  if (count === 1) {
    return "1 transaction";
  }

  return `${count} transactions`;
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

  return recentRows(newest.slice(0, count).map(({ line, cents }) => ({
    id: line.transactionId,
    reference: line.reference,
    memo: line.memo,
    postedOn: toDay(line.postedOn),
    cents,
  })));
}

export function transactionCount(lines: JournalLine[]): number {
  return new Set(lines.map((line) => line.transactionId)).size;
}
