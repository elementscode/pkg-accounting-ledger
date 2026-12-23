import { Request, Response } from "@elements/app";
import { AccountGroup, chartFromBalances } from "../../accounts";
import { authorize, accountingLedgerOptions } from "../../configure";
import { AccountingLedgerAction } from "../../models";
import { accountBalances } from "../../services";

/**
 * What the chart of accounts page shows. path is where the app routes the
 * ledger's pages.
 */
export interface AccountsData {
  /**
   * The page's title, which the template writes as its h1 and the app
   * writes in its <title>. An app that names the page otherwise in its menu
   * sets it on the data it passes to the template.
   */
  title: string;
  path: string;

  /**
   * Every account under its kind, with the number of its posted entries and
   * its balance, and the total of each kind.
   */
  groups: AccountGroup[];
}

/**
 * Loads the chart of accounts. It has a route's signature, so it can call
 * redirect(), throw a not-found error, or set a status, cookie or header.
 *
 * @server
 */
export default function load(req: Request, res: Response): AccountsData {
  authorize(AccountingLedgerAction.Read);

  return {
    title: "Accounts",
    path: accountingLedgerOptions().path,
    groups: chartFromBalances(accountBalances()),
  };
}
