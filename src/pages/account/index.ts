import { Request, Response } from "@elements/app";
import { BalanceOnDay, RegisterEntry } from "../../accounts";
import { authorize } from "../../configure";
import { addressOf } from "../../filter";
import { Account, AccountingLedgerAction } from "../../models";
import { REGISTER_PAGE, accountBalanceOnDays, accountRegister } from "../../reports";
import { findAccount } from "../../services";
import { yearEndingOn } from "../../statements";

/**
 * The addresses the page of one account links to. The app's page passes
 * them to `<Account>` as `links`, so the app's routes decide every one.
 */
export interface AccountLinks {
  /**
   * The chart of accounts page. Null in an app that does not route it: the
   * page then draws no link back.
   */
  accounts: string | null;

  /** The page of one transaction, by its reference, such as "TX-0002". */
  transaction: (reference: string) => string;
}

/** What the register of one account shows: one page of its posted entries. */
export interface AccountData {
  /**
   * The page's title, which the template writes as its h1 and the app
   * writes in its <title>. An app that names the page otherwise in its menu
   * sets it on the data it passes to the template.
   */
  title: string;
  account: Account;

  /** How many posted entries the account has, over every page. */
  entries: number;

  /** The balance of the account, in cents. */
  balanceCents: number;

  /** The balance at the end of each day with an entry, over the year that ends on the last one. */
  days: BalanceOnDay[];

  /** One page of the entries, newest first, each with the balance after it. */
  rows: RegisterEntry[];

  /** The address this page of the register was asked for, which a transaction comes back to. */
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

  const account = findAccount(req.params.code);
  const register = accountRegister(account, Number(req.query.page ?? 1));

  return {
    title: account.name,
    account,
    entries: register.entries,
    balanceCents: register.balanceCents,
    days: register.lastDay ? accountBalanceOnDays(account, yearEndingOn(register.lastDay)) : [],
    rows: register.rows,
    here: addressOf(req),
    page: register.page,
    pageSize: REGISTER_PAGE,
  };
}
