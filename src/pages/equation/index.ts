import { Listener, Request, Response } from "@elements/app";
import { authorize } from "../../configure";
import {
  EQUATION_PAGE,
  EquationFilter,
  EquationWindow,
  equationPlaceOf,
  equationRows,
  parseEquationFilter,
} from "../../equation";
import { addressOf } from "../../filter";
import { PostedChange, postedChanges } from "../../live";
import { Account, AccountingLedgerAction } from "../../models";
import { postedSpan } from "../../reports";
import { listAccounts } from "../../services";

/**
 * The addresses the equation page links to. The app's page passes them to
 * `<Equation>` as `links`, so the app's routes decide every one.
 */
export interface EquationLinks {
  /** The journal page. */
  journal: string;

  /** The page of one transaction, by its reference, such as "TX-0002". */
  transaction: (reference: string) => string;
}

/**
 * What the equation page shows: one page of the accounting equation
 * worksheet.
 */
export interface EquationData {
  /**
   * The page's title, which the template writes as its h1 and the app
   * writes in its <title>. An app that names the page otherwise in its menu
   * sets it on the data it passes to the template.
   */
  title: string;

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

  /** The address this page of the worksheet was asked for, which a transaction comes back to. */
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
  const lastDay = postedSpan().period?.to ?? new Date().toISOString().slice(0, 10);
  const at = String(req.query.at ?? "");
  const place = at === "" ? null : equationPlaceOf(at, lastDay);
  const asked = askedFilter(req.query, lastDay, place);
  const sheet = equationRows(asked);
  const filter = { ...asked, page: sheet.page };

  return {
    title: "Equation",
    filter,
    accounts: listAccounts(),
    sheet,
    pageSize: EQUATION_PAGE,
    here: addressOf(req),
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
