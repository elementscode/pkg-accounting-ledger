import { LiveView, Request, Response } from "@elements/app";
import { authorize } from "../../configure";
import { addressOf, parseFilter } from "../../filter";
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

/**
 * The addresses the journal page links to. The app's page passes them to
 * `<Journal>` as `links`, so the app's routes decide every one.
 */
export interface JournalLinks {
  /** The page of one transaction, by its reference, such as "TX-0002". */
  transaction: (reference: string) => string;
}

/** What the journal page shows. */
export interface JournalData {
  /**
   * The page's title, which the template writes as its h1 and the app
   * writes in its <title>. An app that names the page otherwise in its menu
   * sets it on the data it passes to the template.
   */
  title: string;

  /** The address the page was asked for, which a transaction opened from a narrowed journal comes back to. */
  here: string;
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
 * and back and backText for the page to return to. It has a route's signature, so it can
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
    here: addressOf(req),
    accounts: listAccounts(),
    drafts: journal.view({ status: TransactionStatus.Draft }),
    posted: journalWindow(filter),
    totals: journalTotals(filter),
    filter,
  };
}
