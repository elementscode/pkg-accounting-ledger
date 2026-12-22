import { LiveView, Request, Response } from "@elements/app";
import { parseCompareSpan } from "../../comparison";
import { authorize, ledgerOptions } from "../../configure";
import { Account, CompareChoice, JournalLine, LedgerAction } from "../../models";
import { journal, listAccounts } from "../../services";

/** What the compare page shows. path is where the app routes the ledger's pages. */
export interface CompareData {
  title: string;
  path: string;
  accounts: Account[];
  journal: LiveView<JournalLine>;
  view: CompareChoice;
}

/**
 * Loads the statements with a column for each period. The span query is
 * "month" or "quarter". It has a route's signature, so it can call
 * redirect(), throw a not-found error, or set a status, cookie or header.
 *
 * @server
 */
export default function load(req: Request, res: Response): CompareData {
  authorize(LedgerAction.Read);

  return {
    title: "Compare",
    path: ledgerOptions().path,
    accounts: listAccounts(),
    journal: journal.view(),
    view: { span: parseCompareSpan(req.query.span) },
  };
}
