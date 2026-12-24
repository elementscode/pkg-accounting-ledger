import { Request, Response } from "@elements/app";
import { authorize } from "../../configure";
import { REVIEW_PAGE, listPendingImportsPage } from "../../imports";
import { Account, AccountingLedgerAction, PendingImport } from "../../models";
import { listAccounts } from "../../services";

/**
 * The addresses the review page links to. The app's page passes them to
 * `<Review>` as `links`, so the app's routes decide every one.
 */
export interface ReviewLinks {
  /**
   * The rules page. Null in an app that does not route it: the Rules button
   * is then not drawn.
   */
  rules: string | null;

  /**
   * The equation page. Null in an app that does not route it: an approved
   * row then has no "View effect" link.
   */
  equation: string | null;
}

/** What the review page shows. */
export interface ReviewData {
  /**
   * The page's title, which the template writes as its h1 and the app
   * writes in its <title>. An app that names the page otherwise in its menu
   * sets it on the data it passes to the template.
   */
  title: string;
  accounts: Account[];

  /** One page of the waiting imports, oldest first. */
  imports: PendingImport[];

  /** How many imports wait in all. */
  waiting: number;

  /** The page the imports are from, counted from 1, the oldest imports. */
  page: number;

  /** The most imports one page holds. */
  pageSize: number;
}

/**
 * Loads one page of the imports waiting for a person, oldest first. The
 * page query counts from 1. It has a route's signature, so it can call
 * redirect(), throw a not-found error, or set a status, cookie or header.
 *
 * @server
 */
export default function load(req: Request, res: Response): ReviewData {
  authorize(AccountingLedgerAction.Read);

  const waiting = listPendingImportsPage(Number(req.query.page ?? 1));

  return {
    title: "Pending Transactions",
    accounts: listAccounts(),
    imports: waiting.imports,
    waiting: waiting.waiting,
    page: waiting.page,
    pageSize: REVIEW_PAGE,
  };
}
