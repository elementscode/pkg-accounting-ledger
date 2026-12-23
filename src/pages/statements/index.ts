import { Request, Response } from "@elements/app";
import { SourcesAndUses } from "../../cash-sources";
import { authorize, accountingLedgerOptions } from "../../configure";
import { EquationAmounts, equationTotals } from "../../equation";
import { AccountingLedgerAction, StatementsChoice } from "../../models";
import { accountSumsByMonth, cashOnDays, cashSources, postedSpan, statements } from "../../reports";
import { listAccounts } from "../../services";
import {
  CashPoint,
  EquityMonth,
  IncomeMonth,
  Span,
  StatementRow,
  balanceRows,
  cashPointsFrom,
  cashRows,
  chosenPeriodWithin,
  equityMonthsFrom,
  incomeMonthsFrom,
  incomeRows,
  parseSpan,
  periodChoicesWithin,
  rangeLabel,
  statementsUrl,
} from "../../statement-rows";

/** One period of the chosen span, and the address of the page for it. */
export interface PeriodLink {
  id: string;
  label: string;
  href: string;
}

/**
 * What the financial statements page shows, worked out on the server for
 * one period. path is where the app routes the ledger's pages.
 */
export interface StatementsData {
  /**
   * The page's title, which the template writes as its h1 and the app
   * writes in its <title>. An app that names the page otherwise in its menu
   * sets it on the data it passes to the template.
   */
  title: string;
  path: string;

  /** The span the page shows, and the id of its period, such as "2026-Q4". */
  view: StatementsChoice;

  /** The address of the page as it is, with its span and period. */
  here: string;

  /** "July 1, 2026 to September 30, 2026". */
  rangeLabel: string;

  /** The address of the page for each span, at the latest period of it. */
  spans: Record<Span, string>;

  /** The quarters or months to choose from, oldest first. Empty for the year to date. */
  periods: PeriodLink[];
  income: StatementRow[];
  balance: StatementRow[];
  cash: StatementRow[];
  incomeMonths: IncomeMonth[];
  equityMonths: EquityMonth[];
  cashPoints: CashPoint[];
  sources: SourcesAndUses;

  /**
   * The accounting equation at the end of the last day of the period: the
   * balance of each part, which the balance sheet's header states. day is
   * that day, "2026-12-31".
   */
  equation: EquationAmounts;
  day: string;
}

/**
 * Loads the financial statements of one period. The query picks the
 * period: span is "ytd", "quarter" or "month", and period is the id of one
 * quarter or month, such as "2026-Q4" or "2026-12". It has a route's
 * signature, so it can call redirect(), throw a not-found error, or set a
 * status, cookie or header.
 *
 * @server
 */
export default function load(req: Request, res: Response): StatementsData {
  authorize(AccountingLedgerAction.Read);

  const path = accountingLedgerOptions().path;
  const span = parseSpan(req.query.span);
  const whole = postedSpan().period;
  const chosen = chosenPeriodWithin(whole, span, String(req.query.period ?? ""));
  const range = chosen?.range;
  const here = statementsUrl(span, chosen?.id ?? "", path);
  const accounts = listAccounts();
  const all = statements(range);
  const months = accountSumsByMonth({ to: range?.to });
  const day = range?.to ?? new Date().toISOString().slice(0, 10);

  return {
    title: "Financial statements",
    path,
    view: { span, period: chosen?.id ?? "" },
    here,
    rangeLabel: rangeLabel(range),
    spans: {
      ytd: statementsUrl("ytd", "", path),
      quarter: statementsUrl("quarter", chosenPeriodWithin(whole, "quarter", "")?.id ?? "", path),
      month: statementsUrl("month", chosenPeriodWithin(whole, "month", "")?.id ?? "", path),
    },
    periods: span === "ytd" ? [] : periodChoicesWithin(whole, span).map((choice) => ({
      id: choice.id,
      label: choice.label,
      href: statementsUrl(span, choice.id, path),
    })),
    income: incomeRows(all.income, range, `${here}#income-title`, path),
    balance: balanceRows(all.sheet, range, `${here}#balance-title`, path),
    cash: cashRows(all.flow, range, `${here}#cash-title`, path),
    incomeMonths: incomeMonthsFrom(accounts, months, range),
    equityMonths: equityMonthsFrom(accounts, months, range),
    cashPoints: range ? cashPointsFrom(cashOnDays(range)) : [],
    sources: cashSources(range, `${here}#sources-title`, path),
    equation: equationTotals(day),
    day,
  };
}
