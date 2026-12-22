import { Request, Response } from "@elements/app";
import { authorize, ledgerOptions } from "../../configure";
import { listPendingImports } from "../../imports";
import { Account, LedgerAction, PendingImport } from "../../models";
import { listAccounts } from "../../services";

/** What the review page shows. path is where the app routes the ledger's pages. */
export interface ReviewData {
  title: string;
  path: string;
  accounts: Account[];
  imports: PendingImport[];
}

/**
 * Loads the imports waiting for a person. It has a route's signature, so it
 * can call redirect(), throw a not-found error, or set a status, cookie or
 * header.
 *
 * @server
 */
export default function load(req: Request, res: Response): ReviewData {
  authorize(LedgerAction.Read);

  return {
    title: "Review",
    path: ledgerOptions().path,
    accounts: listAccounts(),
    imports: listPendingImports(),
  };
}
