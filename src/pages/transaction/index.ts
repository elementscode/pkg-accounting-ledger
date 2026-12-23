import { LiveView, Request, Response } from "@elements/app";
import { authorize } from "../../configure";
import { backWords, ownPage } from "../../filter";
import { Account, JournalLine, AccountingLedgerAction, Transaction, TransactionStatus } from "../../models";
import { findTransaction, journal, listAccounts } from "../../services";

/**
 * The addresses the page of one transaction links to. The app's page
 * passes them to `<Transaction>` as `links`, so the app's routes decide
 * every one.
 */
export interface TransactionLinks {
  /** The journal page, which the page goes back to when it was opened from nowhere else. */
  journal: string;

  /** The page of one transaction, by its reference, such as "TX-0002". */
  transaction: (reference: string) => string;

  /**
   * The equation page. Null in an app that does not route it: the Equation
   * card then has no "Open in the equation" link.
   */
  equation: string | null;
}

/** What the page of one transaction shows. */
export interface TransactionData {
  /**
   * The page's title, which the template writes as its h1 and the app
   * writes in its <title>. An app that names the page otherwise in its menu
   * sets it on the data it passes to the template.
   */
  title: string;
  transaction: Transaction;
  accounts: Account[];
  lines: LiveView<JournalLine>;

  /** Whether the transaction can be reversed: it is posted, is not a reversal and has none. */
  canReverse: boolean;

  /**
   * The page the transaction was opened from, a path of this app from the
   * back query, or "" when the request names none. The template then goes
   * back to the journal of its links.
   */
  back: string;

  /** The words of the link back, from the backText query, or "" for none. */
  backText: string;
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

  const transaction = findTransaction(req.params.reference);

  return {
    title: `Transaction ${transaction.reference}`,
    transaction,
    accounts: listAccounts(),
    lines: journal.view({ transactionId: transaction.id }),
    canReverse: transaction.status === TransactionStatus.Posted
      && transaction.reverses === null
      && transaction.reversedBy === null,
    back: ownPage(req.query.back),
    backText: backWords(req.query.backText),
  };
}
