import { LiveView, Request, Response } from "@elements/app";
import { authorize, accountingLedgerOptions } from "../../configure";
import { parseFilter } from "../../filter";
import {
  Account,
  JournalFilter,
  JournalLine,
  JournalTotals,
  JournalWindow,
  AccountingLedgerAction,
  TransactionStatus,
} from "../../models";
import { journal, journalTotals, journalWindow, listAccounts } from "../../services";

/** What the journal page shows. path is where the app routes the ledger's pages. */
export interface JournalData {
  /**
   * The page's title, which the template writes as its h1 and the app
   * writes in its <title>. An app that names the page otherwise in its menu
   * sets it on the data it passes to the template.
   */
  title: string;
  path: string;
  accounts: Account[];

  /** The lines of every draft. They are the lines a person can change. */
  drafts: LiveView<JournalLine>;

  /** The first page of the posted lines the filter shows, newest first. */
  posted: JournalWindow;

  /** What the posted lines of the filter add up to, over every page. */
  totals: JournalTotals;
  filter: JournalFilter;
}

/**
 * Loads the journal page: the drafts, and one page of the posted entries.
 * The query narrows the entries: account, kinds, from, to, q for a search,
 * and back for the page to return to. It has a route's signature, so it can
 * call redirect(), throw a not-found error, or set a status, cookie or
 * header.
 *
 * @server
 */
export default function load(req: Request, res: Response): JournalData {
  authorize(AccountingLedgerAction.Read);

  const filter = parseFilter(req.query);

  return {
    title: "Journal",
    path: accountingLedgerOptions().path,
    accounts: listAccounts(),
    drafts: journal.view({ status: TransactionStatus.Draft }),
    posted: journalWindow(filter),
    totals: journalTotals(filter),
    filter,
  };
}
