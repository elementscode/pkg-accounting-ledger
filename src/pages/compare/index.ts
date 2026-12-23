import { Request, Response } from "@elements/app";
import {
  Comparison,
  balanceComparisonOf,
  cashComparisonOf,
  compareUrl,
  comparedPeriods,
  incomeComparisonOf,
  parseCompareSpan,
} from "../../comparison";
import { authorize, accountingLedgerOptions } from "../../configure";
import { CompareChoice, AccountingLedgerAction } from "../../models";
import { accountSumsByMonth, postedSpan } from "../../reports";
import { listAccounts } from "../../services";
import { rangeLabel } from "../../statement-rows";

/**
 * What the compare page shows, worked out on the server: each statement
 * with a column for each period. path is where the app routes the ledger's
 * pages.
 */
export interface CompareData {
  /**
   * The page's title, which the template writes as its h1 and the app
   * writes in its <title>. An app that names the page otherwise in its menu
   * sets it on the data it passes to the template.
   */
  title: string;
  path: string;
  view: CompareChoice;

  /** The first and the last day with a posted transaction, in words. */
  periodLabel: string;

  /** The address of the page with a column for each month, and for each quarter. */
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

  const path = accountingLedgerOptions().path;
  const span = parseCompareSpan(req.query.span);
  const here = compareUrl(span, path);
  const whole = postedSpan().period;
  const compared = comparedPeriods(listAccounts(), accountSumsByMonth(), whole, span);

  return {
    title: "Compare periods",
    path,
    view: { span },
    periodLabel: rangeLabel(whole ?? undefined),
    spans: { month: compareUrl("month", path), quarter: compareUrl("quarter", path) },
    income: incomeComparisonOf(compared, `${here}#income-title`, path),
    balance: balanceComparisonOf(compared, `${here}#balance-title`, path),
    cash: cashComparisonOf(compared, `${here}#cash-title`, path),
  };
}
