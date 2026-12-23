import { Request, Response } from "@elements/app";
import { authorize } from "../../configure";
import { AccountingLedgerAction } from "../../models";
import { VerifyReport, verify } from "../../verify";

/** What the books check page shows. The page links nowhere, so its template takes no links. */
export interface BooksCheckData {
  /**
   * The page's title, which the template writes as its h1 and the app
   * writes in its <title>. An app that names the page otherwise in its menu
   * sets it on the data it passes to the template.
   */
  title: string;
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
  authorize(AccountingLedgerAction.Verify);

  return {
    title: "Books check",
    report: verify(),
  };
}
