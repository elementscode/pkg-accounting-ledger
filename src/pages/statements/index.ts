import { LiveView, Request, Response } from "@elements/app";
import { authorize, ledgerOptions } from "../../configure";
import { Account, JournalLine, LedgerAction, StatementsChoice } from "../../models";
import { journal, listAccounts } from "../../services";
import { parseSpan } from "../../statement-rows";

/** What the financial statements page shows. path is where the app routes the ledger's pages. */
export interface StatementsData {
  title: string;
  path: string;
  accounts: Account[];
  journal: LiveView<JournalLine>;
  view: StatementsChoice;
}

/**
 * Loads the financial statements. The query picks the period: span is
 * "ytd", "quarter" or "month", and period is the id of one quarter or
 * month, such as "2026-Q4" or "2026-12". It has a route's signature, so it
 * can call redirect(), throw a not-found error, or set a status, cookie or
 * header.
 *
 * @server
 */
export default function load(req: Request, res: Response): StatementsData {
  authorize(LedgerAction.Read);

  return {
    title: "Statements",
    path: ledgerOptions().path,
    accounts: listAccounts(),
    journal: journal.view(),
    view: {
      span: parseSpan(req.query.span),
      period: String(req.query.period ?? ""),
    },
  };
}
