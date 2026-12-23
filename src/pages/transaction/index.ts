import { LiveView, Request, Response } from "@elements/app";
import { authorize, accountingLedgerOptions } from "../../configure";
import { ownPage } from "../../filter";
import { Account, JournalLine, AccountingLedgerAction, Transaction, TransactionStatus } from "../../models";
import { findTransaction, journal, listAccounts } from "../../services";

/** What the page of one transaction shows. path is where the app routes the ledger's pages. */
export interface TransactionData {
  /**
   * The page's title, which the template writes as its h1 and the app
   * writes in its <title>. An app that names the page otherwise in its menu
   * sets it on the data it passes to the template.
   */
  title: string;
  path: string;
  transaction: Transaction;
  accounts: Account[];
  lines: LiveView<JournalLine>;

  /** Whether the transaction can be reversed: it is posted, is not a reversal and has none. */
  canReverse: boolean;

  /** The page the transaction was opened from. */
  back: string;
}

/* The page a transaction was opened from: a page of this app, or the
   journal when the request names none. */
function cameFrom(value: unknown, path: string): string {
  const back = ownPage(value);

  if (back === "") {
    return `${path}/journal`;
  }

  return back;
}

/**
 * Loads the page of one transaction. It reads the reference from
 * req.params.reference and the page to return to from the back query, and
 * throws a not-found error when no transaction has that reference. It has a
 * route's signature, so it can call redirect() or set a status, cookie or
 * header.
 *
 * @server
 */
export default function load(req: Request, res: Response): TransactionData {
  authorize(AccountingLedgerAction.Read);

  const path = accountingLedgerOptions().path;
  const transaction = findTransaction(req.params.reference);

  return {
    title: `Transaction ${transaction.reference}`,
    path,
    transaction,
    accounts: listAccounts(),
    lines: journal.view({ transactionId: transaction.id }),
    canReverse: transaction.status === TransactionStatus.Posted
      && transaction.reverses === null
      && transaction.reversedBy === null,
    back: cameFrom(req.query.back, path),
  };
}
