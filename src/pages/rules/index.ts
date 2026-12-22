import { Request, Response } from "@elements/app";
import { authorize, ledgerOptions } from "../../configure";
import { listRules } from "../../imports";
import { Account, LedgerAction, Rule } from "../../models";
import { listAccounts } from "../../services";

/** What the rules page shows. path is where the app routes the ledger's pages. */
export interface RulesData {
  title: string;
  path: string;
  accounts: Account[];
  rules: Rule[];
}

/**
 * Loads the saved rules. It has a route's signature, so it can call
 * redirect(), throw a not-found error, or set a status, cookie or header.
 *
 * @server
 */
export default function load(req: Request, res: Response): RulesData {
  authorize(LedgerAction.Read);

  return {
    title: "Rules",
    path: ledgerOptions().path,
    accounts: listAccounts(),
    rules: listRules(),
  };
}
