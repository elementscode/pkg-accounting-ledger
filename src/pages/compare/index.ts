import { Request, Response } from "@elements/app";
import {
  Comparison,
  balanceComparisonOf,
  cashComparisonOf,
  compareQuery,
  comparedPeriods,
  incomeComparisonOf,
  parseCompareSpan,
} from "../../comparison";
import { authorize } from "../../configure";
import { addressOf, backTo } from "../../filter";
import { CompareChoice, AccountingLedgerAction } from "../../models";
import { accountSumsByMonth, postedSpan } from "../../reports";
import { listAccounts } from "../../services";
import { rangeLabel } from "../../statement-rows";

/**
 * The addresses the compare page links to. The app's page passes them to
 * `<Compare>` as `links`, so the app's routes decide every one.
 */
export interface CompareLinks {
  /** The journal page. */
  journal: string;
}

/**
 * What the compare page shows, worked out on the server: each statement
 * with a column for each period.
 */
export interface CompareData {
  /**
   * The page's title, which the template writes as its h1 and the app
   * writes in its <title>. An app that names the page otherwise in its menu
   * sets it on the data it passes to the template.
   */
  title: string;
  view: CompareChoice;

  /** The first and the last day with a posted transaction, in words. */
  periodLabel: string;

  /** The query of the page with a column for each month, and for each quarter. */
  spans: Record<CompareChoice["span"], string>;
  income: Comparison;
  balance: Comparison;
  cash: Comparison;
}

/**
 * Loads the statements with a column for each period. The span query is
 * "month" or "quarter". It has a route's signature, so it can call
 * redirect(), throw a not-found error, or set a status, cookie or header.
 *
 * @server
 */
export default function load(req: Request, res: Response): CompareData {
  authorize(AccountingLedgerAction.Read);

  const span = parseCompareSpan(req.query.span);
  const here = addressOf(req);
  const whole = postedSpan().period;
  const compared = comparedPeriods(listAccounts(), accountSumsByMonth(), whole, span);

  return {
    title: "Compare periods",
    view: { span },
    periodLabel: rangeLabel(whole ?? undefined),
    spans: { month: compareQuery("month"), quarter: compareQuery("quarter") },
    income: incomeComparisonOf(compared, backTo(here, "Compare periods", "income-title")),
    balance: balanceComparisonOf(compared, backTo(here, "Compare periods", "balance-title")),
    cash: cashComparisonOf(compared, backTo(here, "Compare periods", "cash-title")),
  };
}
