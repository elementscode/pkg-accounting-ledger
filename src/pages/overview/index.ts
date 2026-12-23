import { Request, Response } from "@elements/app";
import { SourcesAndUses } from "../../cash-sources";
import { authorize } from "../../configure";
import { addressOf, backTo } from "../../filter";
import { AccountingLedgerAction } from "../../models";
import { wholeAccountingDollars } from "../../money";
import { RecentTransaction, recentRows, transactionsLabel } from "../../overview";
import { cashOnDays, cashSources, latestTransactions, postedSpan, statements } from "../../reports";
import { CashPoint, cashPointsFrom, rangeLabel } from "../../statement-rows";
import { yearEndingOn } from "../../statements";

/**
 * The addresses the overview page links to. The app's page passes them to
 * `<Overview>` as `links`, so the app's routes decide every one.
 */
export interface OverviewLinks {
  /** The journal page. */
  journal: string;

  /** The statements page. */
  statements: string;

  /** The page of one transaction, by its reference, such as "TX-0002". */
  transaction: (reference: string) => string;
}

/** What the overview page shows, worked out on the server. */
export interface OverviewData {
  /**
   * The page's title, which the template writes as its h1 and the app
   * writes in its <title>. An app that names the page otherwise in its menu
   * sets it on the data it passes to the template.
   */
  title: string;

  /** The address the page was asked for, which the journal offers as its way back. */
  here: string;

  /** The first and the last day with a posted transaction, in words. */
  periodLabel: string;

  /** The four headline numbers, over every posted entry, as they are printed. */
  cash: string;
  revenue: string;
  netIncome: string;
  liabilities: string;

  /** The cash held at the end of each day with an entry, over the year that ends on the last one. */
  cashPoints: CashPoint[];

  /** "12 transactions": how many are posted. */
  transactions: string;

  /** The six newest posted transactions. */
  recent: RecentTransaction[];
  sources: SourcesAndUses;
}

/**
 * Loads the overview page. It has a route's signature, so it can call
 * redirect(), throw a not-found error, or set a status, cookie or header.
 *
 * @server
 */
export default function load(req: Request, res: Response): OverviewData {
  authorize(AccountingLedgerAction.Read);

  const here = addressOf(req);
  const posted = postedSpan();
  const all = statements();

  return {
    title: "Overview",
    here,
    periodLabel: rangeLabel(posted.period ?? undefined),
    cash: wholeAccountingDollars(all.flow.closingCashCents),
    revenue: wholeAccountingDollars(all.income.totalRevenueCents),
    netIncome: wholeAccountingDollars(all.income.netIncomeCents),
    liabilities: wholeAccountingDollars(all.sheet.totalLiabilitiesCents),
    cashPoints: posted.period ? cashPointsFrom(cashOnDays(yearEndingOn(posted.period.to))) : [],
    transactions: transactionsLabel(posted.transactions),
    recent: recentRows(latestTransactions(6)),
    sources: cashSources(undefined, backTo(here, "Overview", "sources-title")),
  };
}
