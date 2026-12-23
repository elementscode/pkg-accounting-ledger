import { Request, Response } from "@elements/app";
import { authorize, ledgerOptions } from "../../configure";
import { countPendingImports, listPendingImports } from "../../imports";
import { Account, LedgerAction, PendingImport } from "../../models";
import { listAccounts } from "../../services";

/** How many waiting imports the review page shows at once, oldest first. */
export const REVIEW_PAGE = 200;

/** What the review page shows. path is where the app routes the ledger's pages. */
export interface ReviewData {
  title: string;
  path: string;
  accounts: Account[];

  /** The oldest waiting imports, REVIEW_PAGE at most. */
  imports: PendingImport[];

  /** How many imports wait in all. */
  waiting: number;
}

/**
 * Loads the imports waiting for a person, the oldest 200 of them. It has a
 * route's signature, so it can call redirect(), throw a not-found error, or
 * set a status, cookie or header.
 *
 * @server
 */
export default function load(req: Request, res: Response): ReviewData {
  authorize(LedgerAction.Read);

  return {
    title: "Review",
    path: ledgerOptions().path,
    accounts: listAccounts(),
    imports: listPendingImports(REVIEW_PAGE),
    waiting: countPendingImports(),
  };
}
