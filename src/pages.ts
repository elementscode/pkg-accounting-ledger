import { Request } from "@elements/app";
import { authorize, ledgerOptions } from "./configure";
import { ownPage, parseFilter } from "./filter";
import {
  AccountViewData,
  AccountsViewData,
  JournalViewData,
  TransactionViewData,
} from "./models";
import { findAccount, findTransaction, journal, listAccounts } from "./services";

/**
 * Each function here is one page of the ledger: it checks access, reads the
 * request and returns the attributes of that page's View template. The
 * package's own pages call them, and so does an app that renders a View
 * inside its own layout.
 */

/**
 * The journal page, for JournalView. The query narrows the entries:
 * account, kinds, from, to, and back for the page to return to.
 *
 * @server
 */
export function journalPage(req: Request): JournalViewData {
  authorize();

  return {
    path: ledgerOptions().path,
    accounts: listAccounts(),
    journal: journal.view(),
    filter: parseFilter(req.query),
  };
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
 * The page of one transaction, for TransactionView. It reads the reference
 * from req.params.reference and the page to return to from the back query.
 *
 * @server
 */
export function transactionPage(req: Request): TransactionViewData {
  authorize();

  const path = ledgerOptions().path;
  const transaction = findTransaction(req.params.reference);

  return {
    path,
    transaction,
    accounts: listAccounts(),
    lines: journal.view({ transactionId: transaction.id }),
    back: cameFrom(req.query.back, path),
  };
}

/**
 * The chart of accounts, for AccountsView.
 *
 * @server
 */
export function accountsPage(req: Request): AccountsViewData {
  authorize();

  return {
    path: ledgerOptions().path,
    accounts: listAccounts(),
    journal: journal.view(),
  };
}

/**
 * The register of one account, for AccountView. It reads the code of the
 * account from req.params.code.
 *
 * @server
 */
export function accountPage(req: Request): AccountViewData {
  authorize();

  return {
    path: ledgerOptions().path,
    account: findAccount(req.params.code),
    journal: journal.view(),
  };
}
