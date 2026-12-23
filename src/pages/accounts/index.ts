import { Request, Response } from "@elements/app";
import { AccountGroup, chartFromBalances } from "../../accounts";
import { authorize } from "../../configure";
import { AccountingLedgerAction } from "../../models";
import { accountBalances } from "../../services";

/**
 * The addresses the chart of accounts page links to. The app's page passes
 * them to `<Accounts>` as `links`, so the app's routes decide every one.
 */
export interface AccountsLinks {
  /**
   * The page of one account, by its code, such as "1000". Null in an app
   * that does not route it: an account's name is then drawn as text.
   */
  account: ((code: string) => string) | null;
}

/** What the chart of accounts page shows. */
export interface AccountsData {
  /**
   * The page's title, which the template writes as its h1 and the app
   * writes in its <title>. An app that names the page otherwise in its menu
   * sets it on the data it passes to the template.
   */
  title: string;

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
    groups: chartFromBalances(accountBalances()),
  };
}
