import { AccountKind } from "./models";

/**
 * A reference model of a ledger, for the tests: the smallest program that
 * keeps books, written to be checked by reading it. It holds accounts and
 * posted transactions in memory and adds balances up with a loop. The
 * randomized test runs the same operations against this model and against
 * the real ledger, and the two must agree after every step.
 */

/** One entry of a model transaction: a debit or a credit on an account, by code. */
export interface ModelEntry {
  code: string;
  debitCents: number;
  creditCents: number;
}

/** A posted transaction of the model. */
export interface ModelTransaction {
  id: string;
  postedOn: string;
  entries: ModelEntry[];

  /** The id of the transaction this one reverses, or "". */
  reverses: string;
}

/** The debits and credits of one account. */
export interface ModelSums {
  debitCents: number;
  creditCents: number;
}

/** Why the model refuses a transaction, or "" when it accepts it. */
export type Refusal = "" | "unknown account" | "bad amount" | "out of balance" | "closed";

function isDebitKind(kind: AccountKind): boolean {
  return kind === AccountKind.Asset || kind === AccountKind.Cogs || kind === AccountKind.Expense;
}

export class ModelLedger {
  /** The kind of each account, by code. */
  accounts: Map<string, AccountKind> = new Map();

  /** Every posted transaction, in the order it was posted. */
  posted: ModelTransaction[] = [];

  /** The day the books are closed through, or "" while no period is closed. */
  closedThrough: string = "";

  /**
   * Why a transaction cannot be posted, or "". Every entry is on a known
   * account and is a debit or a credit of whole cents, the debits equal the
   * credits and are more than zero, and the day is after the closed period.
   */
  refusal(postedOn: string, entries: ModelEntry[]): Refusal {
    let debits = 0;
    let credits = 0;

    for (const entry of entries) {
      if (!this.accounts.has(entry.code)) {
        return "unknown account";
      }

      const whole = Number.isSafeInteger(entry.debitCents) && Number.isSafeInteger(entry.creditCents);
      const oneSide = entry.debitCents === 0 || entry.creditCents === 0;

      if (!whole || !oneSide || entry.debitCents < 0 || entry.creditCents < 0) {
        return "bad amount";
      }

      debits += entry.debitCents;
      credits += entry.creditCents;
    }

    if (debits !== credits || debits === 0) {
      return "out of balance";
    }

    if (this.closedThrough !== "" && postedOn <= this.closedThrough) {
      return "closed";
    }

    return "";
  }

  /** Records a posted transaction. The caller checked it with refusal(). */
  post(id: string, postedOn: string, entries: ModelEntry[], reverses: string = ""): void {
    this.posted.push({ id, postedOn, entries: entries.map((entry) => ({ ...entry })), reverses });
  }

  find(id: string): ModelTransaction | undefined {
    return this.posted.find((transaction) => transaction.id === id);
  }

  isReversed(id: string): boolean {
    return this.posted.some((transaction) => transaction.reverses === id);
  }

  /** The first day a transaction dated a day can be posted on. */
  openDay(day: string): string {
    if (this.closedThrough !== "" && day <= this.closedThrough) {
      return nextDay(this.closedThrough);
    }

    return day;
  }

  /** The debits and credits of each account from the days from..to, both included. "" leaves an end open. */
  sums(from: string = "", to: string = ""): Map<string, ModelSums> {
    const byCode = new Map<string, ModelSums>();

    for (const code of this.accounts.keys()) {
      byCode.set(code, { debitCents: 0, creditCents: 0 });
    }

    for (const transaction of this.posted) {
      if ((from !== "" && transaction.postedOn < from) || (to !== "" && transaction.postedOn > to)) {
        continue;
      }

      for (const entry of transaction.entries) {
        const sums = byCode.get(entry.code) as ModelSums;

        sums.debitCents += entry.debitCents;
        sums.creditCents += entry.creditCents;
      }
    }

    return byCode;
  }

  /** The balance of an account the way its kind counts it, over from..to. */
  balance(code: string, from: string = "", to: string = ""): number {
    const sums = this.sums(from, to).get(code) as ModelSums;
    const net = sums.debitCents - sums.creditCents;

    return isDebitKind(this.accounts.get(code) as AccountKind) ? net : -net;
  }

  /** The total of the balances of the accounts that pass a test, over from..to. */
  total(wanted: (code: string, kind: AccountKind) => boolean, from: string = "", to: string = ""): number {
    let cents = 0;

    for (const [code, kind] of this.accounts) {
      if (wanted(code, kind)) {
        cents += this.balance(code, from, to);
      }
    }

    return cents;
  }

  /** Income less cost of sales less operating costs, over from..to. */
  netIncome(from: string = "", to: string = ""): number {
    const income = this.total((code, kind) => kind === AccountKind.Income, from, to);
    const costs = this.total((code, kind) => kind === AccountKind.Cogs || kind === AccountKind.Expense, from, to);

    return income - costs;
  }

  /** The cash held: the assets with a code below 1100. */
  cash(from: string = "", to: string = ""): number {
    return this.total((code, kind) => kind === AccountKind.Asset && code < "1100", from, to);
  }
}

/** The calendar day after a day, "2026-02-28" to "2026-03-01". */
export function nextDay(day: string): string {
  const date = new Date(`${day}T00:00:00Z`);

  date.setUTCDate(date.getUTCDate() + 1);

  return date.toISOString().slice(0, 10);
}

/** The calendar day before a day. */
export function dayBefore(day: string): string {
  const date = new Date(`${day}T00:00:00Z`);

  date.setUTCDate(date.getUTCDate() - 1);

  return date.toISOString().slice(0, 10);
}

/**
 * A seeded random number generator (mulberry32). The same seed gives the
 * same numbers, so a failing run of the randomized test is run again from
 * the seed it prints.
 */
export class Random {
  private state: number;

  constructor(seed: number) {
    this.state = seed >>> 0;
  }

  /** A number from 0 up to, not including, 1. */
  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;

    let mixed = this.state;

    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);

    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  }

  /** A whole number from 0 up to, not including, a limit. */
  below(limit: number): number {
    return Math.floor(this.next() * limit);
  }

  /** A whole number from low to high, both included. */
  between(low: number, high: number): number {
    return low + this.below(high - low + 1);
  }

  /** True with a probability from 0 to 1. */
  chance(probability: number): boolean {
    return this.next() < probability;
  }

  pick<T>(items: T[]): T {
    return items[this.below(items.length)];
  }
}
