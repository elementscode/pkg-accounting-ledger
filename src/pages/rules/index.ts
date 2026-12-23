import { Request, Response } from "@elements/app";
import { authorize } from "../../configure";
import { RULES_PAGE, listRulesPage } from "../../imports";
import { Account, AccountingLedgerAction, Rule } from "../../models";
import { listAccounts } from "../../services";

/**
 * The addresses the rules page links to. The app's page passes them to
 * `<Rules>` as `links`, so the app's routes decide every one.
 */
export interface RulesLinks {
  /**
   * The review page. Null in an app that does not route it: the Review
   * button is then not drawn.
   */
  review: string | null;
}

/** What the rules page shows. */
export interface RulesData {
  /**
   * The page's title, which the template writes as its h1 and the app
   * writes in its <title>. An app that names the page otherwise in its menu
   * sets it on the data it passes to the template.
   */
  title: string;
  accounts: Account[];

  /** One page of the saved rules, in the order of their patterns. */
  rules: Rule[];

  /** How many rules are saved in all. */
  total: number;

  /** The page the rules are from, counted from 1. */
  page: number;

  /** The most rules one page holds. */
  pageSize: number;
}

/**
 * Loads one page of the saved rules. The page query counts from 1. It has a
 * route's signature, so it can call redirect(), throw a not-found error, or
 * set a status, cookie or header.
 *
 * @server
 */
export default function load(req: Request, res: Response): RulesData {
  authorize(AccountingLedgerAction.Read);

  const saved = listRulesPage(Number(req.query.page ?? 1));

  return {
    title: "Rules",
    accounts: listAccounts(),
    rules: saved.rules,
    total: saved.total,
    page: saved.page,
    pageSize: RULES_PAGE,
  };
}
