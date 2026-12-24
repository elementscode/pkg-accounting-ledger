import { ForbiddenError, ValidationError, db, isDeployMachine } from "@elements/app";
import { addRules, importTransaction, importTransactions } from "./imports";
import {
  Account,
  AccountKind,
  ImportOutcome,
  ImportedTransaction,
  NewAccount,
  kindName,
  localToday,
} from "./models";
import { addAccounts, listAccounts, post, reverse, transactionById } from "./services";

/*
 * Sample books for a new app: what a small company's ledger holds that no
 * other package posts. sample() adds a chart of accounts when the app has
 * none, the owner's capital, and then month after month the rent, the bank's
 * fee, software paid by card, contractors, insurance, the card's payment and
 * the interest on savings, up to today. A few bank lines wait on the review
 * page, and two rules are saved.
 *
 * Every write goes through a function an app calls: addAccounts, addRules,
 * post, reverse, importTransaction and importTransactions. So every rule of
 * the books holds for the sample as for any posting, and nothing here
 * writes a row itself.
 *
 * The sample posts no revenue, no payment, refund, payout, receipt or
 * invoice, and no payroll. Of the accounts in POSTING_ACCOUNTS it uses only
 * the bank, and never the processor's balance, the receivable, the sales
 * tax, the deferred revenue, the revenue or the fees. Those are posted by
 * the hooks of the packages that own the records, through postPayment and
 * the four functions beside it, so an app that fills another package with
 * its own sample gets each sale in the books once.
 *
 * It never closes the books, so a posting of another package dated in the
 * same months is never refused.
 */

/** The source of every transaction and import the sample writes. */
export const SAMPLE_SOURCE = "accountingLedger.sample";

/** What sample() takes. */
export interface SampleOptions {
  /** How many calendar months of history, counting the month of `today`. The default is 12. */
  months?: number;

  /**
   * The day the history ends, "2026-12-14". The default is the calendar day
   * of the machine that runs the call.
   */
  today?: string;
}

/** What one call of sample() wrote. A second call returns 0 for each. */
export interface SampleCounts {
  /** Accounts added to the chart. */
  accounts: number;

  /** Rules saved. */
  rules: number;

  /** Transactions posted, each with its entries. */
  transactions: number;

  /** Imports stored that wait on the review page. */
  pendingImports: number;
}

/* The chart a small company starts with. It has the account of every code
   in POSTING_ACCOUNTS, so postPayment and the four functions beside it post
   to it with no `accounts`. */
const SAMPLE_CHART: NewAccount[] = [
  { code: "1010", name: "Checking", kind: AccountKind.Asset },
  { code: "1020", name: "Savings", kind: AccountKind.Asset },
  { code: "1050", name: "Payment Processor Balance", kind: AccountKind.Asset },
  { code: "1100", name: "Accounts Receivable", kind: AccountKind.Asset },
  { code: "1200", name: "Prepaid Expenses", kind: AccountKind.Asset },
  { code: "1500", name: "Equipment", kind: AccountKind.Asset },
  { code: "2000", name: "Accounts Payable", kind: AccountKind.Liability },
  { code: "2010", name: "Business Credit Card", kind: AccountKind.Liability },
  { code: "2100", name: "Payroll Liabilities", kind: AccountKind.Liability },
  { code: "2200", name: "Sales Tax Payable", kind: AccountKind.Liability },
  { code: "2300", name: "Deferred Revenue", kind: AccountKind.Liability },
  { code: "3000", name: "Owner's Capital", kind: AccountKind.Equity },
  { code: "3100", name: "Owner's Draws", kind: AccountKind.Equity },
  { code: "3900", name: "Retained Earnings", kind: AccountKind.Equity },
  { code: "4000", name: "Sales", kind: AccountKind.Income },
  { code: "4900", name: "Interest Income", kind: AccountKind.Income },
  { code: "5100", name: "Payment Processing Fees", kind: AccountKind.Cogs },
  { code: "6000", name: "Salaries and Wages", kind: AccountKind.Expense },
  { code: "6010", name: "Payroll Taxes", kind: AccountKind.Expense },
  { code: "6100", name: "Software Subscriptions", kind: AccountKind.Expense },
  { code: "6200", name: "Contractors", kind: AccountKind.Expense },
  { code: "6300", name: "Legal and Accounting", kind: AccountKind.Expense },
  { code: "6400", name: "Advertising and Marketing", kind: AccountKind.Expense },
  { code: "6500", name: "Office Expenses", kind: AccountKind.Expense },
  { code: "6510", name: "Rent", kind: AccountKind.Expense },
  { code: "6700", name: "Insurance", kind: AccountKind.Expense },
  { code: "6800", name: "Bank Fees", kind: AccountKind.Expense },
  { code: "6950", name: "Interest Expense", kind: AccountKind.Expense },
  { code: "6990", name: "Uncategorized Expense", kind: AccountKind.Expense },
];

const CHECKING = "1010";
const SAVINGS = "1020";
const EQUIPMENT = "1500";
const CARD = "2010";
const CAPITAL = "3000";
const INTEREST_INCOME = "4900";
const SOFTWARE = "6100";
const CONTRACTORS = "6200";
const LEGAL = "6300";
const OFFICE = "6500";
const RENT = "6510";
const INSURANCE = "6700";
const BANK_FEES = "6800";
const INTEREST_EXPENSE = "6950";

/* The bank's line for the rent and for its own fee, and the rule that posts
   each. Both lines arrive as imports, so the sample's history has entries a
   rule posted. */
const RENT_LINE = "ACH DEBIT HARBORVIEW PROPERTIES RENT";
const FEE_LINE = "MONTHLY SERVICE FEE";

const SAMPLE_RULES = [
  { pattern: "HARBORVIEW PROPERTIES", code: RENT },
  { pattern: FEE_LINE, code: BANK_FEES },
];

/* A subscription paid by card: the day of the month it is charged, its
   price in cents, the month of the history it starts in, counted from 0,
   and the month it was cancelled in. */
interface Subscription {
  name: string;
  slug: string;
  day: number;
  cents: number;
  from: number;
  until?: number;

  /** Cents the price goes up by from the month `risesAt`. */
  rise?: number;
  risesAt?: number;
}

const SUBSCRIPTIONS: Subscription[] = [
  { name: "Pinebrook Hosting", slug: "pinebrook", day: 4, cents: 18400, from: 0 },
  { name: "Cobalt Mail", slug: "cobalt", day: 7, cents: 3600, from: 0, rise: 1200, risesAt: 6 },
  { name: "Ledgerleaf Bookkeeping", slug: "ledgerleaf", day: 9, cents: 5500, from: 0 },
  { name: "Fernway Video Calls", slug: "fernway", day: 12, cents: 1500, from: 2, until: 8 },
  { name: "Brightloop Analytics", slug: "brightloop", day: 16, cents: 9900, from: 4 },
  { name: "Stonegate Design Suite", slug: "stonegate", day: 18, cents: 6200, from: 6 },
  {
    name: "Harbor Desk Support",
    slug: "harbordesk",
    day: 23,
    cents: 4900,
    from: 8,
    rise: 1900,
    risesAt: 10,
  },
];

/* The bank lines that wait on the review page: how many days before today
   each is dated, its description and its cents. A negative amount left the
   bank. No sample rule matches one. */
const WAITING: [number, string, number][] = [
  [5, "WIRE OUT TOMAS LINDQVIST INV 1042", -180000],
  [4, "DEBIT CARD PURCHASE CEDAR STREET OFFICE SUPPLY", -13862],
  [3, "ACH CREDIT STATE REVENUE DEPT REFUND", 21400],
  [2, "ACH DEBIT ORCHARD LANE COWORKING DAY PASSES", -4500],
  [1, "ACH DEBIT BRIGHTLINE MUTUAL POLICY ENDORSEMENT", -7350],
];

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/* A calendar month. month is 1 for January. */
interface Month {
  year: number;
  month: number;
}

function monthOf(day: string): Month {
  return { year: Number(day.slice(0, 4)), month: Number(day.slice(5, 7)) };
}

/* The month a number of months after another, or before it for a negative number. */
function monthAfter(first: Month, months: number): Month {
  const index = first.year * 12 + (first.month - 1) + months;

  return { year: Math.floor(index / 12), month: (index % 12) + 1 };
}

function monthsBetween(first: Month, last: Month): number {
  return (last.year - first.year) * 12 + (last.month - first.month);
}

/* "2026-03", the part of a key that names a month. */
function monthLabel(month: Month): string {
  return `${month.year}-${String(month.month).padStart(2, "0")}`;
}

/* A day of a month, "2026-03-09". The sample uses no day after the 28th. */
function dayIn(month: Month, day: number): string {
  return `${monthLabel(month)}-${String(day).padStart(2, "0")}`;
}

/* The day a number of days before another. */
function daysBefore(day: string, days: number): string {
  const [year, month, date] = day.split("-").map(Number);

  return new Date(Date.UTC(year, month - 1, date - days)).toISOString().slice(0, 10);
}

/* A whole number from 0 up to, and not including, a limit, that is always
   the same for the same text. It varies the amounts with no random number,
   so the same options write the same rows. */
function vary(text: string, limit: number): number {
  let hash = 2166136261;

  for (let at = 0; at < text.length; at++) {
    hash = Math.imul(hash ^ text.charCodeAt(at), 16777619) >>> 0;
  }

  return hash % limit;
}

/* One write of the plan: a posting of two lines, a bank line to import, or
   the reversal of an earlier posting of the plan. */
interface Planned {
  day: string;
  key: string;
  memo: string;
  debit: string;
  credit: string;
  cents: number;

  /** The entry arrives as a bank line, which a rule posts. */
  imported?: boolean;

  /** The key of the posting this one reverses. It has no lines of its own. */
  reverses?: string;
}

/* The price of a subscription in a month of the history. Hosting is billed
   by use, so its amount differs each month and grows. */
function priceOf(subscription: Subscription, at: number, label: string): number {
  if (subscription.slug === "pinebrook") {
    return subscription.cents + at * 600 + vary(`pinebrook-${label}`, 90) * 100;
  }

  if (subscription.rise !== undefined && at >= (subscription.risesAt ?? 0)) {
    return subscription.cents + subscription.rise;
  }

  return subscription.cents;
}

/* What is paid from the bank in a month, other than the card: the rent, the
   bank's fee, the contractors, the bookkeeper and the insurance. */
function bankCosts(month: Month, at: number): Planned[] {
  const label = monthLabel(month);
  const costs: Planned[] = [];

  const pay = (day: number, key: string, memo: string, debit: string, cents: number): void => {
    costs.push({
      day: dayIn(month, day),
      key: `${key}-${label}`,
      memo,
      debit,
      credit: CHECKING,
      cents,
    });
  };

  // The company moved to a larger suite in its eighth month.
  costs.push({
    day: dayIn(month, 3),
    key: `rent-${label}`,
    memo: RENT_LINE,
    debit: RENT,
    credit: CHECKING,
    cents: at < 7 ? 185000 : 240000,
    imported: true,
  });

  costs.push({
    day: dayIn(month, 28),
    key: `bank-fee-${label}`,
    memo: FEE_LINE,
    debit: BANK_FEES,
    credit: CHECKING,
    cents: 2500,
    imported: true,
  });

  if (at % 3 === 0) {
    const cents = at < 12 ? 96000 : 104000;

    pay(10, "insurance", "Brightline Mutual, quarterly premium", INSURANCE, cents);
  }

  if (at >= 2) {
    pay(12, "bookkeeping", "Delmar and Finch, monthly bookkeeping", LEGAL, 45000);
  }

  if (at >= 1) {
    const cents = 280000 + vary(`tomas-${label}`, 41) * 5000;

    pay(15, "tomas", `Tomas Lindqvist, development, invoice ${1000 + at}`, CONTRACTORS, cents);
  }

  if (at % 3 === 1) {
    const cents = 120000 + vary(`maya-${label}`, 61) * 2500;

    pay(19, "maya", "Maya Okafor, brand and web design", CONTRACTORS, cents);
  }

  if (at >= 5 && at % 2 === 1) {
    const cents = 60000 + vary(`priya-${label}`, 25) * 2500;

    pay(24, "priya", "Priya Raman, copywriting", CONTRACTORS, cents);
  }

  return costs;
}

/* What is charged to the card in a month: each subscription the company
   has, and office supplies every other month. */
function cardCharges(month: Month, at: number): Planned[] {
  const label = monthLabel(month);
  const charges: Planned[] = [];

  for (const subscription of SUBSCRIPTIONS) {
    if (at >= subscription.from && (subscription.until === undefined || at < subscription.until)) {
      charges.push({
        day: dayIn(month, subscription.day),
        key: `software-${subscription.slug}-${label}`,
        memo: `${subscription.name} subscription`,
        debit: SOFTWARE,
        credit: CARD,
        cents: priceOf(subscription, at, label),
      });
    }
  }

  if (at % 2 === 0) {
    charges.push({
      day: dayIn(month, 14),
      key: `office-${label}`,
      memo: "Cedar Street Office Supply",
      debit: OFFICE,
      credit: CARD,
      cents: 4200 + vary(`office-${label}`, 90) * 100,
    });
  }

  return charges;
}

/* What happens once: the capital, the move to savings, the company's
   formation, the laptops, and a charge the hosting company made twice and
   refunded. Each key names no month, so a later call never writes one a
   second time. */
function oneTime(first: Month, capitalCents: number, savingsCents: number): Planned[] {
  const once: Planned[] = [
    {
      day: dayIn(first, 1),
      key: "capital",
      memo: "Owner's capital paid in",
      debit: CHECKING,
      credit: CAPITAL,
      cents: capitalCents,
    },
    {
      day: dayIn(first, 2),
      key: "savings",
      memo: "Transfer to savings",
      debit: SAVINGS,
      credit: CHECKING,
      cents: savingsCents,
    },
    {
      day: dayIn(first, 6),
      key: "laptops",
      memo: "Two laptops and two monitors",
      debit: EQUIPMENT,
      credit: CHECKING,
      cents: 512800,
    },
    {
      day: dayIn(first, 8),
      key: "formation",
      memo: "Delmar and Finch, company formation",
      debit: LEGAL,
      credit: CHECKING,
      cents: 185000,
    },
  ];

  const fourth = monthAfter(first, 3);

  once.push({
    day: dayIn(fourth, 5),
    key: "duplicate-charge",
    memo: "Pinebrook Hosting subscription, charged a second time",
    debit: SOFTWARE,
    credit: CARD,
    cents: priceOf(SUBSCRIPTIONS[0], 3, monthLabel(fourth)),
  });

  once.push({
    day: dayIn(fourth, 9),
    key: "",
    memo: "Pinebrook Hosting refunded the second charge",
    debit: "",
    credit: "",
    cents: 0,
    reverses: "duplicate-charge",
  });

  return once.filter((each) => each.cents > 0 || each.reverses !== undefined);
}

/* The plan of a number of months from a first month, in the order of its
   days. The card's balance and the savings are followed from month to
   month, so each payment of the card is what the card's statement asked
   for, and each month's interest is on what the savings held. */
function planOf(first: Month, months: number, capitalCents: number): Planned[] {
  // A quarter of the capital is kept in savings, in whole thousands of dollars.
  const savingsCents = Math.floor(capitalCents / 4 / 100000) * 100000;
  const plan = oneTime(first, capitalCents, savingsCents);

  let saved = savingsCents;
  let statement = 0;

  for (let at = 0; at < months; at++) {
    const month = monthAfter(first, at);
    const label = monthLabel(month);
    const charges = cardCharges(month, at);

    let carried = 0;

    // The card is paid in full each month, except the fifth month, when 60%
    // of the statement was paid and the card charged interest on the rest.
    if (statement > 0) {
      const paid = at === 4 ? Math.round((statement * 0.6) / 100) * 100 : statement;

      carried = statement - paid;

      plan.push({
        day: dayIn(month, 21),
        key: `card-payment-${label}`,
        memo: "Business credit card payment",
        debit: CARD,
        credit: CHECKING,
        cents: paid,
      });
    }

    if (carried > 0) {
      charges.push({
        day: dayIn(month, 26),
        key: `card-interest-${label}`,
        memo: "Business credit card interest",
        debit: INTEREST_EXPENSE,
        credit: CARD,
        cents: Math.round(carried * 0.0208),
      });
    }

    statement = carried + charges.reduce((sum, charge) => sum + charge.cents, 0);

    plan.push(...bankCosts(month, at), ...charges);

    if (saved > 0) {
      const interest = Math.round((saved * 0.04) / 12);

      plan.push({
        day: dayIn(month, 27),
        key: `savings-interest-${label}`,
        memo: "Interest on savings",
        debit: SAVINGS,
        credit: INTEREST_INCOME,
        cents: interest,
      });

      saved += interest;
    }
  }

  // Two writes of one day keep the order above.
  const placed = plan.map((each, at) => ({ each, at }));

  placed.sort((a, b) => {
    if (a.each.day === b.each.day) {
      return a.at - b.at;
    }

    return a.each.day < b.each.day ? -1 : 1;
  });

  return placed.map((one) => one.each);
}

/* The capital that pays for a history: one and a half times what leaves
   the bank in it, in steps of $25,000. */
function capitalFor(first: Month, months: number): number {
  const spent = planOf(first, months, 0)
    .filter((each) => each.credit === CHECKING)
    .reduce((sum, each) => sum + each.cents, 0);

  return Math.max(2, Math.ceil((spent * 1.5) / 2500000)) * 2500000;
}

/* The kinds of account a posting of the sample may debit or credit in
   place of the kind in its chart: a cost of sales and an operating cost
   stand in for each other. */
function sameKind(kind: AccountKind, wanted: AccountKind): boolean {
  const costs = [AccountKind.Cogs, AccountKind.Expense];

  return kind === wanted || (costs.includes(kind) && costs.includes(wanted));
}

/* Adds the sample chart to books with no account. Books with a chart get
   only the accounts the sample posts to that the chart has no code for, and
   no account of the app is renamed. An account of the app that has one of
   those codes and another kind is refused, before anything is written.
   Returns how many accounts were added. */
function addChart(codes: Set<string>): number {
  const existing = listAccounts();

  if (existing.length === 0) {
    addAccounts(SAMPLE_CHART);

    return SAMPLE_CHART.length;
  }

  const missing: NewAccount[] = [];

  for (const wanted of SAMPLE_CHART.filter((account) => codes.has(account.code))) {
    const found = existing.find((account: Account) => account.code === wanted.code);

    if (!found) {
      missing.push(wanted);
    } else if (!sameKind(found.kind, wanted.kind)) {
      throw new ValidationError(
        `The sample posts to ${wanted.code} as an account of the kind ${kindName(wanted.kind)}, ` +
          `and ${found.code} ${found.name} is of the kind ${kindName(found.kind)}.`,
      );
    }
  }

  if (missing.length > 0) {
    addAccounts(missing);
  }

  return missing.length;
}

/* A sample transaction the books already have. */
interface Written {
  sourceId: string;
  postedOn: string;
  cents: number;
}

/* The sample's transactions in the books, each with the sum of its debits. */
function writtenBefore(): Written[] {
  return db.query<Written>`
    select
      t.sourceId,
      t.postedOn::text as postedOn,
      sum(e.debitCents)::float8 as cents
    from accountingLedger.transactions t
    join accountingLedger.entries e on e.transactionId = t.id
    where t.source = ${SAMPLE_SOURCE}
    group by t.id
  `.all();
}

/* The bank line of a planned entry, as a bank package would import it. */
function bankLine(
  key: string,
  day: string,
  description: string,
  cents: number,
): ImportedTransaction {
  return {
    source: SAMPLE_SOURCE,
    sourceId: key,
    postedOn: day,
    description,
    amountCents: cents,
    cashAccountCode: CHECKING,
  };
}

/* Writes the plan up to a day, oldest first, and returns how many
   transactions it posted and how many imports no rule matched. A key the
   books already have is passed over. */
function write(plan: Planned[], today: string, seen: Set<string>): [number, number] {
  const ids = new Map<string, string>();

  let posted = 0;
  let waiting = 0;

  for (const each of plan.filter((planned) => planned.day <= today)) {
    if (each.reverses !== undefined) {
      const original = ids.get(each.reverses);

      if (original !== undefined && transactionById(original).reversedBy === null) {
        reverse(original, { postedOn: each.day, memo: each.memo });
        posted++;
      }
    } else if (each.imported) {
      if (!seen.has(each.key)) {
        const result = importTransaction(bankLine(each.key, each.day, each.memo, -each.cents));

        posted += result.status === ImportOutcome.Posted ? 1 : 0;
        waiting += result.status === ImportOutcome.Review ? 1 : 0;
      }
    } else {
      const before = seen.has(each.key);

      const id = post({
        postedOn: each.day,
        memo: each.memo,
        source: SAMPLE_SOURCE,
        sourceId: each.key,
        lines: [
          { code: each.debit, debitCents: each.cents, creditCents: 0 },
          { code: each.credit, debitCents: 0, creditCents: each.cents },
        ],
      });

      ids.set(each.key, id);
      posted += before ? 0 : 1;
    }
  }

  return [posted, waiting];
}

/**
 * Fills the books with the history of a small company, so a new app's
 * pages have entries to show: a chart of accounts when the app has none,
 * the owner's capital, then for each month up to `today` the rent, the
 * bank's fee, software paid by card, contractors, insurance, the card's
 * payment and the interest on savings, five bank lines that wait on the
 * review page, and two rules. Returns how many of each it wrote.
 *
 * It posts no sale, payment, refund, payout, invoice or pay run: the hooks
 * of the packages that own those records post them. It never closes the
 * books.
 *
 * A second call writes nothing. Every transaction and import has the source
 * `accountingLedger.sample` and a sourceId that names what it is and its
 * month, and the books keep one of each. A call on a later day adds the
 * days since, as the same company: the history starts in the month of the
 * capital already posted, whatever `months` says. The same options write
 * the same rows.
 *
 * The call throws ForbiddenError on a deploy machine. An app calls it from
 * a program it runs with `elements run`, never when it starts.
 *
 * @server
 */
export function sample(options: SampleOptions = {}): SampleCounts {
  if (isDeployMachine()) {
    throw new ForbiddenError();
  }

  const today = options.today ?? localToday();

  if (!DAY.test(today)) {
    throw new ValidationError("today is a calendar day, such as 2026-12-14.");
  }

  const asked = Math.floor(Number(options.months ?? 12));
  const months = Number.isFinite(asked) && asked >= 1 ? asked : 1;

  const counts = db.tx(() => {
    const before = writtenBefore();
    const capital = before.find((written) => written.sourceId === "capital");

    // Books that have the sample's capital continue the history it started.
    const first = capital ? monthOf(capital.postedOn) : monthAfter(monthOf(today), 1 - months);
    const length = Math.max(0, monthsBetween(first, monthOf(today)) + 1);
    const plan = planOf(first, length, capital ? capital.cents : capitalFor(first, length));

    const codes = new Set(plan.flatMap((each) => [each.debit, each.credit]));
    const accounts = addChart(codes);
    const rules = addRules(SAMPLE_RULES);
    const seen = new Set(before.map((written) => written.sourceId));
    const [transactions, pendingImports] = write(plan, today, seen);

    return { accounts, rules, transactions, pendingImports, length, startsOn: dayIn(first, 1) };
  });

  // The lines that wait are stored after the history has committed, since
  // an app's classify hook is asked about each, and may take seconds. A day
  // before the history starts has none.
  const lines = WAITING.map(([days, description, cents], at) => {
    const day = daysBefore(today, days);
    const postedOn = day < counts.startsOn ? counts.startsOn : day;

    return bankLine(`waiting-${at + 1}`, postedOn, description, cents);
  });

  const results = counts.length > 0 ? importTransactions(lines) : [];

  return {
    accounts: counts.accounts,
    rules: counts.rules,
    transactions:
      counts.transactions + results.filter((each) => each.status === ImportOutcome.Posted).length,
    pendingImports:
      counts.pendingImports + results.filter((each) => each.status === ImportOutcome.Review).length,
  };
}
