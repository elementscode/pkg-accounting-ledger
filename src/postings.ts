import { NotFoundError, ValidationError, db } from "@elements/app";
import {
  Account,
  AccountKind,
  InvoicePosting,
  MoneyPosting,
  POSTING_ACCOUNTS,
  PaymentFor,
  PaymentPosting,
  PayoutPosting,
  PostingAccounts,
  ReceiptPosting,
  RefundPosting,
  Transaction,
  kindName,
} from "./models";
import { post, transactionById } from "./services";

/*
 * The journal entry of each money event an app reports from another
 * package's hook: a payment, a refund, a payout, a receipt and an invoice.
 * Each function here names its lines by what the account is for, finds the
 * accounts, and posts through post(), so every rule of the books holds for
 * it as for any other posting.
 */

/* What an account is for in a posting: a member of PostingAccounts. */
type Role = keyof PostingAccounts;

/* The kinds of account each role takes. */
const ROLE_KINDS: Record<Role, AccountKind[]> = {
  bank: [AccountKind.Asset],
  processor: [AccountKind.Asset],
  receivable: [AccountKind.Asset],
  salesTax: [AccountKind.Liability],
  deferredRevenue: [AccountKind.Liability],
  revenue: [AccountKind.Income],
  shipping: [AccountKind.Income],
  refunds: [AccountKind.Income],
  fees: [AccountKind.Cogs, AccountKind.Expense],
};

/* The role a payment credits, by what the payment is for. */
const ROLE_OF: Record<PaymentFor, Role> = {
  [PaymentFor.Revenue]: "revenue",
  [PaymentFor.DeferredRevenue]: "deferredRevenue",
  [PaymentFor.Receivable]: "receivable",
};

/* An id is a UUID. Any other text that names an account is a code. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/* One line of a money event: the role of its account, and a debit or a credit. */
interface RoleLine {
  role: Role;
  debitCents: number;
  creditCents: number;
}

function debit(role: Role, cents: number): RoleLine {
  return { role, debitCents: cents, creditCents: 0 };
}

function credit(role: Role, cents: number): RoleLine {
  return { role, debitCents: 0, creditCents: cents };
}

/* The code or id a posting names for a role, or the role's code of
   POSTING_ACCOUNTS. A role with neither is refused. */
function referenceOf(role: Role, accounts: PostingAccounts): string {
  const defaults: PostingAccounts = POSTING_ACCOUNTS;
  const reference = accounts[role] || defaults[role];

  if (!reference) {
    throw new ValidationError(
      `This posting needs accounts.${role}: the code or the id of an account.`,
    );
  }

  return reference;
}

/* The account a reference names, checked against the kinds its role takes.
   An account that is missing or of another kind is refused: a posting never
   picks another account and never adds one. */
function accountOf(role: Role, reference: string, found: Account[]): Account {
  const byId = UUID.test(reference);
  const account = found.find((each) => {
    return byId ? each.id === reference.toLowerCase() : each.code === reference;
  });

  if (!account) {
    throw new NotFoundError(
      `No account has the ${byId ? "id" : "code"} ${reference}, ` +
        `which this posting uses for accounts.${role}.`,
    );
  }

  if (!ROLE_KINDS[role].includes(account.kind)) {
    const wanted = ROLE_KINDS[role].map((kind) => kindName(kind)).join(" or ");

    throw new ValidationError(
      `accounts.${role} takes an account of the kind ${wanted}, ` +
        `and ${account.code} ${account.name} is of the kind ${kindName(account.kind)}.`,
    );
  }

  return account;
}

/* The account of each role, read in one query. */
function accountsOf(roles: Role[], accounts: PostingAccounts): Map<Role, Account> {
  const references = new Map(roles.map((role) => [role, referenceOf(role, accounts)]));
  const named = [...references.values()];

  const found = db.query<Account>`
    select
      id,
      code,
      name,
      kind
    from accountingLedger.accounts
    where code = any(${named.filter((reference) => !UUID.test(reference))}::text[])
      or id = any(${named.filter((reference) => UUID.test(reference))}::uuid[])
  `.all();

  return new Map(roles.map((role) => {
    return [role, accountOf(role, references.get(role) as string, found)];
  }));
}

/* Posts the lines of a money event and returns the transaction. A line with
   no amount is left out, so its account does not have to exist. The
   accounts are read first and nothing is written by then. The one write is
   post(), in its own database transaction or the caller's, which decides a
   second report of the same source and announces the posting after its
   commit. */
function postLines(event: MoneyPosting, lines: RoleLine[]): Transaction {
  if (!event.source || !event.sourceId) {
    throw new ValidationError(
      "A posting of a payment, refund, payout, receipt or invoice needs a source and a sourceId.",
    );
  }

  const kept = lines.filter((line) => !(line.debitCents === 0 && line.creditCents === 0));

  const accounts = accountsOf(kept.map((line) => line.role), event.accounts ?? {});

  const id = post({
    postedOn: event.postedOn,
    memo: event.memo,
    source: event.source,
    sourceId: event.sourceId,
    lines: kept.map((line) => ({
      code: (accounts.get(line.role) as Account).code,
      debitCents: line.debitCents,
      creditCents: line.creditCents,
    })),
  });

  return transactionById(id);
}

/**
 * Posts a customer's payment through a processor and returns the
 * transaction. The processor holds the gross less its fee, the fee is a
 * cost, the tax collected is owed, the shipping charge is shipping income,
 * and the rest is credited to what the payment is for: revenue unless `for`
 * says deferred revenue or a receivable.
 *
 * @server
 */
export function postPayment(payment: PaymentPosting): Transaction {
  const feeCents = payment.feeCents ?? 0;
  const taxCents = payment.taxCents ?? 0;
  const shippingCents = payment.shippingCents ?? 0;
  const paidFor = ROLE_OF[payment.for ?? PaymentFor.Revenue];

  return postLines(payment, [
    debit("processor", payment.grossCents - feeCents),
    debit("fees", feeCents),
    credit(paidFor, payment.grossCents - taxCents - shippingCents),
    credit("shipping", shippingCents),
    credit("salesTax", taxCents),
  ]);
}

/**
 * Posts a refund of a payment made through a processor and returns the
 * transaction. It is the payment's entry with the sides swapped, for the
 * amounts handed back: the account the payment credited, or
 * `accounts.refunds`, goes down by the amount less its tax and shipping,
 * the processor's balance pays the amount less the fee it returned, and the
 * returned fee takes away from the fee cost.
 *
 * @server
 */
export function postRefund(refund: RefundPosting): Transaction {
  const feeRefundedCents = refund.feeRefundedCents ?? 0;
  const taxCents = refund.taxCents ?? 0;
  const shippingCents = refund.shippingCents ?? 0;
  const paidFor = refund.accounts?.refunds ? "refunds" : ROLE_OF[refund.for ?? PaymentFor.Revenue];

  return postLines(refund, [
    debit(paidFor, refund.amountCents - taxCents - shippingCents),
    debit("shipping", shippingCents),
    debit("salesTax", taxCents),
    credit("processor", refund.amountCents - feeRefundedCents),
    credit("fees", feeRefundedCents),
  ]);
}

/**
 * Posts a payout from the processor's balance to the bank and returns the
 * transaction. The bank receives the amount, and a fee the processor
 * charged for the payout leaves its balance too and is a cost.
 *
 * @server
 */
export function postPayout(payout: PayoutPosting): Transaction {
  const feeCents = payout.feeCents ?? 0;

  return postLines(payout, [
    debit("bank", payout.amountCents),
    debit("fees", feeCents),
    credit("processor", payout.amountCents + feeCents),
  ]);
}

/**
 * Posts money a customer paid straight to the bank against a receivable,
 * such as an invoice paid by transfer, and returns the transaction.
 *
 * @server
 */
export function postReceipt(receipt: ReceiptPosting): Transaction {
  return postLines(receipt, [
    debit("bank", receipt.amountCents),
    credit("receivable", receipt.amountCents),
  ]);
}

/**
 * Posts an invoice a customer now owes and returns the transaction: the
 * receivable goes up by the total, the tax on it is owed, and the rest is
 * revenue. `reverse` with the transaction's id voids it.
 *
 * @server
 */
export function postInvoice(invoice: InvoicePosting): Transaction {
  const taxCents = invoice.taxCents ?? 0;

  return postLines(invoice, [
    debit("receivable", invoice.amountCents),
    credit("revenue", invoice.amountCents - taxCents),
    credit("salesTax", taxCents),
  ]);
}
