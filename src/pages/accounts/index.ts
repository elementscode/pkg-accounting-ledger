import { LiveView, Request, Response } from "@elements/app";
import { authorize, ledgerOptions } from "../../configure";
import { Account, JournalLine, LedgerAction } from "../../models";
import { journal, listAccounts } from "../../services";

/** What the chart of accounts page shows. path is where the app routes the ledger's pages. */
export interface AccountsData {
  title: string;
  path: string;
  accounts: Account[];
  journal: LiveView<JournalLine>;
}

/**
 * Loads the chart of accounts. It has a route's signature, so it can call
 * redirect(), throw a not-found error, or set a status, cookie or header.
 *
 * @server
 */
export default function load(req: Request, res: Response): AccountsData {
  authorize(LedgerAction.Read);

  return {
    title: "Accounts",
    path: ledgerOptions().path,
    accounts: listAccounts(),
    journal: journal.view(),
  };
}
