import { toDollars } from "./models";

/* The currency formatters of the ledger. Money is whole cents everywhere it
   is stored or added up, and these turn cents into the text a page prints.
   The two chart formatters take dollars, since a chart plots dollars. */

const accounting = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  currencySign: "accounting",
});

const wholeAccounting = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  currencySign: "accounting",
  maximumFractionDigits: 0,
});

const plain = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

const whole = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 0,
});

const compact = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  notation: "compact",
});

/** Cents in accounting notation: "$1,234.56", and "($2,245.00)" for a negative amount. */
export function accountingDollars(cents: number): string {
  // An amount of nothing has no sign. A credit balance of zero is negative
  // zero, which would be written "($0.00)".
  if (cents === 0) {
    return accounting.format(0);
  }

  return accounting.format(toDollars(cents));
}

/**
 * A change in cents as a reader of the equation sees it: "+$450.00" for an
 * increase, "($450.00)" for a decrease, the way the statements print a
 * negative amount, and "$0.00" for no change.
 */
export function changeDollars(cents: number): string {
  if (cents > 0) {
    return `+${accounting.format(toDollars(cents))}`;
  }

  return accounting.format(toDollars(cents));
}

/** Cents in accounting notation, rounded to whole dollars: "$1,235", "($589,492)". */
export function wholeAccountingDollars(cents: number): string {
  return wholeAccounting.format(toDollars(cents));
}

/** Cents as dollars and cents with a minus sign for a negative amount: "$1,080.00". */
export function plainDollars(cents: number): string {
  return plain.format(toDollars(cents));
}

/** A tick of a chart axis, from dollars: "$12K". */
export function axisDollars(dollars: number): string {
  return compact.format(dollars);
}

/** The value in a chart tooltip, from dollars, rounded to whole dollars: "$1,235". */
export function tooltipDollars(dollars: unknown): string {
  return whole.format(Number(dollars));
}
