import { LiveView, Request, Response } from "@elements/app";
import { authorize, ledgerOptions } from "../../configure";
import { parseFilter } from "../../filter";
import { Account, JournalFilter, JournalLine, LedgerAction } from "../../models";
import { journal, listAccounts } from "../../services";

/** What the journal page shows. path is where the app routes the ledger's pages. */
export interface JournalData {
  title: string;
  path: string;
  accounts: Account[];
  journal: LiveView<JournalLine>;
  filter: JournalFilter;
}

/**
 * Loads the journal page. The query narrows the entries: account, kinds,
 * from, to, and back for the page to return to. It has a route's signature,
 * so it can call redirect(), throw a not-found error, or set a status,
 * cookie or header.
 *
 * @server
 */
export default function load(req: Request, res: Response): JournalData {
  authorize(LedgerAction.Read);

  return {
    title: "Journal",
    path: ledgerOptions().path,
    accounts: listAccounts(),
    journal: journal.view(),
    filter: parseFilter(req.query),
  };
}
