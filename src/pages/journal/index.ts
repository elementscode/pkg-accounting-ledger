import { LiveView, Request, Response } from "@elements/app";
import { authorize } from "../../configure";
import { addressOf, filteredLines, lastPage, parseFilter, parsePlace, postedOnPage } from "../../filter";
import {
  Account,
  JournalFilter,
  JournalLine,
  JournalPlace,
  JournalTotals,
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

  /** The posted lines of the page the reader is on, newest first. */
  posted: JournalLine[];

  /** What the posted lines of the filter add up to, over every page. */
  totals: JournalTotals;
  filter: JournalFilter;

  /** The page of the journal the posted lines are from. */
  place: JournalPlace;
}

/**
 * Loads the journal page: the drafts, and one page of the posted entries.
 * The query narrows the entries: account, kinds, from, to, q for a search,
 * and back and backText for the page to return to. page is the page of
 * entries, counted from 1, the newest, and size is how many entries a page
 * holds. A page past the last one is the last one. It has a route's
 * signature, so it can call redirect(), throw a not-found error, or set a
 * status, cookie or header.
 *
 * @server
 */
export default function load(req: Request, res: Response): JournalData {
  authorize(AccountingLedgerAction.Read);

  const filter = parseFilter(req.query);
  const asked = parsePlace(req.query);
  const accounts = listAccounts();
  const drafts = journal.view({ status: TransactionStatus.Draft });
  const totals = journalTotals(filter);
  const shown = filteredLines(accounts, drafts.map((line) => line), filter).length;
  const last = lastPage(shown + totals.entries, asked.size);
  const place = { page: Math.min(asked.page, last), size: asked.size };
  const span = postedOnPage(place, shown);

  return {
    title: "Journal",
    here: addressOf(req),
    accounts,
    drafts,
    posted: journalWindow(filter, span.first, span.count),
    totals,
    filter,
    place,
  };
}
