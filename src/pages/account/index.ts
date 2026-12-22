import { LiveView, Request, Response } from "@elements/app";
import { authorize, ledgerOptions } from "../../configure";
import { Account, JournalLine, LedgerAction } from "../../models";
import { findAccount, journal } from "../../services";

/** What the register of one account shows. path is where the app routes the ledger's pages. */
export interface AccountData {
  title: string;
  path: string;
  account: Account;
  journal: LiveView<JournalLine>;
}

/**
 * Loads the register of one account. It reads the code of the account from
 * req.params.code and throws a not-found error when no account has it. It
 * has a route's signature, so it can call redirect() or set a status,
 * cookie or header.
 *
 * @server
 */
export default function load(req: Request, res: Response): AccountData {
  authorize(LedgerAction.Read);

  return {
    title: "Account",
    path: ledgerOptions().path,
    account: findAccount(req.params.code),
    journal: journal.view(),
  };
}
