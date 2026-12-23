import { Request, Response } from "@elements/app";
import { BalanceOnDay, RegisterEntry, registerUrl } from "../../accounts";
import { authorize, accountingLedgerOptions } from "../../configure";
import { Account, AccountingLedgerAction } from "../../models";
import { REGISTER_PAGE, accountBalanceOnDays, accountRegister } from "../../reports";
import { findAccount } from "../../services";
import { yearEndingOn } from "../../statements";

/**
 * What the register of one account shows: one page of its posted entries.
 * path is where the app routes the ledger's pages.
 */
export interface AccountData {
  /**
   * The page's title, which the template writes as its h1 and the app
   * writes in its <title>. An app that names the page otherwise in its menu
   * sets it on the data it passes to the template.
   */
  title: string;
  path: string;
  account: Account;

  /** How many posted entries the account has, over every page. */
  entries: number;

  /** The balance of the account, in cents. */
  balanceCents: number;

  /** The balance at the end of each day with an entry, over the year that ends on the last one. */
  days: BalanceOnDay[];

  /** One page of the entries, newest first, each with the balance after it. */
  rows: RegisterEntry[];

  /** The address of this page of the register, which a transaction comes back to. */
  here: string;

  /** The page of the register the rows are from, counted from 1, the newest entries. */
  page: number;

  /** The most entries one page of the register holds. */
  pageSize: number;
}

/**
 * Loads one page of the register of one account. It reads the code of the
 * account from req.params.code and throws a not-found error when no account
 * has it. The page query counts from 1, the newest entries. It has a
 * route's signature, so it can call redirect() or set a status, cookie or
 * header.
 *
 * @server
 */
export default function load(req: Request, res: Response): AccountData {
  authorize(AccountingLedgerAction.Read);

  const path = accountingLedgerOptions().path;
  const account = findAccount(req.params.code);
  const register = accountRegister(account, Number(req.query.page ?? 1));

  return {
    title: account.name,
    path,
    account,
    entries: register.entries,
    balanceCents: register.balanceCents,
    days: register.lastDay ? accountBalanceOnDays(account, yearEndingOn(register.lastDay)) : [],
    rows: register.rows,
    here: registerUrl(account.code, register.page, path),
    page: register.page,
    pageSize: REGISTER_PAGE,
  };
}
