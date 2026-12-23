import { Request, Response } from "@elements/app";
import { SourcesAndUses } from "../../cash-sources";
import { authorize } from "../../configure";
import { EquationAmounts, equationTotals } from "../../equation";
import { addressOf, backTo } from "../../filter";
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
  statementsQuery,
} from "../../statement-rows";

/**
 * The addresses the statements page links to. The app's page passes them
 * to `<Statements>` as `links`, so the app's routes decide every one.
 */
export interface StatementsLinks {
  /** The journal page. */
  journal: string;

  /**
   * The equation page. Null in an app that does not route it: the band over
   * the balance sheet then has no "Open the equation" link.
   */
  equation: string | null;
}

/** One period of the chosen span, and the query of the page for it. */
export interface PeriodLink {
  id: string;
  label: string;

  /** "?span=quarter&period=2026-Q4": a link on the statements page. */
  href: string;
}

/**
 * What the financial statements page shows, worked out on the server for
 * one period.
 */
export interface StatementsData {
  /**
   * The page's title, which the template writes as its h1 and the app
   * writes in its <title>. An app that names the page otherwise in its menu
   * sets it on the data it passes to the template.
   */
  title: string;

  /** The span the page shows, and the id of its period, such as "2026-Q4". */
  view: StatementsChoice;

  /** The address the page was asked for, which the journal offers as its way back. */
  here: string;

  /** "July 1, 2026 to September 30, 2026". */
  rangeLabel: string;

  /** The query of the page for each span, at the latest period of it. */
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

  const span = parseSpan(req.query.span);
  const whole = postedSpan().period;
  const chosen = chosenPeriodWithin(whole, span, String(req.query.period ?? ""));
  const range = chosen?.range;
  const here = addressOf(req);
  const accounts = listAccounts();
  const all = statements(range);
  const months = accountSumsByMonth({ to: range?.to });
  const day = range?.to ?? new Date().toISOString().slice(0, 10);

  return {
    title: "Financial statements",
    view: { span, period: chosen?.id ?? "" },
    here,
    rangeLabel: rangeLabel(range),
    spans: {
      ytd: statementsQuery("ytd", ""),
      quarter: statementsQuery("quarter", chosenPeriodWithin(whole, "quarter", "")?.id ?? ""),
      month: statementsQuery("month", chosenPeriodWithin(whole, "month", "")?.id ?? ""),
    },
    periods: span === "ytd" ? [] : periodChoicesWithin(whole, span).map((choice) => ({
      id: choice.id,
      label: choice.label,
      href: statementsQuery(span, choice.id),
    })),
    income: incomeRows(all.income, range, backTo(here, "Statements", "income-title")),
    balance: balanceRows(all.sheet, range, backTo(here, "Statements", "balance-title")),
    cash: cashRows(all.flow, range, backTo(here, "Statements", "cash-title")),
    incomeMonths: incomeMonthsFrom(accounts, months, range),
    equityMonths: equityMonthsFrom(accounts, months, range),
    cashPoints: range ? cashPointsFrom(cashOnDays(range)) : [],
    sources: cashSources(range, backTo(here, "Statements", "sources-title")),
    equation: equationTotals(day),
    day,
  };
}
