import { Listener, Request, Response } from "@elements/app";
import { authorize, accountingLedgerOptions } from "../../configure";
import {
  EQUATION_PAGE,
  EquationFilter,
  EquationWindow,
  equationPlaceOf,
  equationRows,
  equationUrl,
  parseEquationFilter,
} from "../../equation";
import { PostedChange, postedChanges } from "../../live";
import { Account, AccountingLedgerAction } from "../../models";
import { postedSpan } from "../../reports";
import { listAccounts } from "../../services";

/**
 * What the equation page shows: one page of the accounting equation
 * worksheet. path is where the app routes the ledger's pages.
 */
export interface EquationData {
  /**
   * The page's title, which the template writes as its h1 and the app
   * writes in its <title>. An app that names the page otherwise in its menu
   * sets it on the data it passes to the template.
   */
  title: string;
  path: string;

  /** The period, account, search, form of the equation and page the rows are of. */
  filter: EquationFilter;

  /** The chart of accounts, to choose an account from. */
  accounts: Account[];

  /**
   * One page of posted transactions, oldest first, with the balance of each
   * part of the equation before the first, after each one and at the end of
   * the period.
   */
  sheet: EquationWindow;

  /** The most transactions one page holds. */
  pageSize: number;

  /** The address of this page of the worksheet, which a transaction comes back to. */
  here: string;

  /** The reference of the transaction a link opened the page at, whose row is marked, or "". */
  at: string;

  /**
   * True when the address named no last day, so the period ends on the day
   * of the last posted transaction, and follows a later one as it is posted.
   */
  follows: boolean;

  /** Tells the page when a transaction is posted, so it reads its rows again. */
  changes: Listener<PostedChange>;
}

/**
 * Loads one page of the accounting equation worksheet. The query picks what
 * it shows: from and to for the period, account for the code of one
 * account, q for a search of the reference and the memo, view=expanded for
 * equity in its parts, and page, counted from 1. With no period it shows
 * the year of the last posted transaction, to that day. at is the reference
 * of a posted transaction: the page then shows the year of that transaction
 * at the page that has its row, and marks the row. It has a route's
 * signature, so it can call redirect(), throw a not-found error, or set a
 * status, cookie or header.
 *
 * @server
 */
export default function load(req: Request, res: Response): EquationData {
  authorize(AccountingLedgerAction.Read);

  // The page listens before it reads, so a transaction posted between the
  // two is in the rows or in a notification.
  const changes = postedChanges.listen();
  const path = accountingLedgerOptions().path;
  const lastDay = postedSpan().period?.to ?? new Date().toISOString().slice(0, 10);
  const at = String(req.query.at ?? "");
  const place = at === "" ? null : equationPlaceOf(at, lastDay);
  const asked = askedFilter(req.query, lastDay, place);
  const sheet = equationRows(asked);
  const filter = { ...asked, page: sheet.page };

  return {
    title: "Equation",
    path,
    filter,
    accounts: listAccounts(),
    sheet,
    pageSize: EQUATION_PAGE,
    here: equationUrl(filter, path),
    at: place === null ? "" : at,
    follows: place === null && req.query.to === undefined,
    changes,
  };
}

/* The filter the address asks for. An address that names a transaction
   shows the period and page that has its row, in the form of the equation
   the address names, with no account and no search. */
function askedFilter(query: Record<string, unknown>, lastDay: string, place: Place | null): EquationFilter {
  const asked = parseEquationFilter(query, lastDay);

  if (place === null) {
    return asked;
  }

  return { ...asked, ...place, account: "", search: "" };
}

type Place = Pick<EquationFilter, "from" | "to" | "page">;
