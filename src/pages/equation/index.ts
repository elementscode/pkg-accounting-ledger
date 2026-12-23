import { Request, Response } from "@elements/app";
import { authorize, accountingLedgerOptions } from "../../configure";
import {
  EQUATION_PAGE,
  EquationFilter,
  EquationWindow,
  equationRows,
  equationUrl,
  parseEquationFilter,
} from "../../equation";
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
}

/**
 * Loads one page of the accounting equation worksheet. The query picks what
 * it shows: from and to for the period, account for the code of one
 * account, q for a search of the reference and the memo, view=expanded for
 * equity in its parts, and page, counted from 1. With no period it shows
 * the year of the last posted transaction, to that day. It has a route's
 * signature, so it can call redirect(), throw a not-found error, or set a
 * status, cookie or header.
 *
 * @server
 */
export default function load(req: Request, res: Response): EquationData {
  authorize(AccountingLedgerAction.Read);

  const path = accountingLedgerOptions().path;
  const lastDay = postedSpan().period?.to ?? new Date().toISOString().slice(0, 10);
  const asked = parseEquationFilter(req.query, lastDay);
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
  };
}
