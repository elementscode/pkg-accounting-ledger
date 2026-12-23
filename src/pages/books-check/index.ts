import { Request, Response } from "@elements/app";
import { authorize, ledgerOptions } from "../../configure";
import { LedgerAction } from "../../models";
import { VerifyReport, verify } from "../../verify";

/** What the books check page shows. path is where the app routes the ledger's pages. */
export interface BooksCheckData {
  title: string;
  path: string;
  report: VerifyReport;
}

/**
 * Loads the books check page: runs every check of the books and returns the
 * report. It has a route's signature, so it can call redirect(), throw a
 * not-found error, or set a status, cookie or header.
 *
 * @server
 */
export default function load(req: Request, res: Response): BooksCheckData {
  authorize(LedgerAction.Verify);

  return {
    title: "Books check",
    path: ledgerOptions().path,
    report: verify(),
  };
}
