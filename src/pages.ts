import { Request } from "@elements/app";
import { authorize, ledgerOptions } from "./configure";
import { ownPage, parseFilter } from "./filter";
import { listPendingImports, listRules } from "./imports";
import { parseCompareSpan } from "./comparison";
import {
  AccountViewData,
  AccountsViewData,
  CompareViewData,
  JournalViewData,
  LedgerAction,
  OverviewViewData,
  ReviewViewData,
  RulesViewData,
  StatementsViewData,
  TransactionViewData,
} from "./models";
import { parseSpan } from "./statement-rows";
import { findAccount, findTransaction, journal, listAccounts } from "./services";

/**
 * Each function here is one page of the ledger: it checks access, reads the
 * request and returns the attributes of that page's View template. The
 * package's own pages call them, and so does an app that renders a View
 * inside its own layout.
 */

/**
 * The journal page, for JournalView. The query narrows the entries:
 * account, kinds, from, to, and back for the page to return to.
 *
 * @server
 */
export function journalPage(req: Request): JournalViewData {
  authorize(LedgerAction.Read);

  return {
    path: ledgerOptions().path,
    accounts: listAccounts(),
    journal: journal.view(),
    filter: parseFilter(req.query),
  };
}

/* The page a transaction was opened from: a page of this app, or the
   journal when the request names none. */
function cameFrom(value: unknown, path: string): string {
  const back = ownPage(value);

  if (back === "") {
    return `${path}/journal`;
  }

  return back;
}

/**
 * The page of one transaction, for TransactionView. It reads the reference
 * from req.params.reference and the page to return to from the back query.
 *
 * @server
 */
export function transactionPage(req: Request): TransactionViewData {
  authorize(LedgerAction.Read);

  const path = ledgerOptions().path;
  const transaction = findTransaction(req.params.reference);

  return {
    path,
    transaction,
    accounts: listAccounts(),
    lines: journal.view({ transactionId: transaction.id }),
    back: cameFrom(req.query.back, path),
  };
}

/**
 * The chart of accounts, for AccountsView.
 *
 * @server
 */
export function accountsPage(req: Request): AccountsViewData {
  authorize(LedgerAction.Read);

  return {
    path: ledgerOptions().path,
    accounts: listAccounts(),
    journal: journal.view(),
  };
}

/**
 * The register of one account, for AccountView. It reads the code of the
 * account from req.params.code.
 *
 * @server
 */
export function accountPage(req: Request): AccountViewData {
  authorize(LedgerAction.Read);

  return {
    path: ledgerOptions().path,
    account: findAccount(req.params.code),
    journal: journal.view(),
  };
}

/**
 * The overview, for OverviewView.
 *
 * @server
 */
export function overviewPage(req: Request): OverviewViewData {
  authorize(LedgerAction.Read);

  return {
    path: ledgerOptions().path,
    accounts: listAccounts(),
    journal: journal.view(),
  };
}

/**
 * The financial statements, for StatementsView. The query picks the
 * period: span is "ytd", "quarter" or "month", and period is the id of one
 * quarter or month, such as "2026-Q4" or "2026-12".
 *
 * @server
 */
export function statementsPage(req: Request): StatementsViewData {
  authorize(LedgerAction.Read);

  return {
    path: ledgerOptions().path,
    accounts: listAccounts(),
    journal: journal.view(),
    view: {
      span: parseSpan(req.query.span),
      period: String(req.query.period ?? ""),
    },
  };
}

/**
 * The statements with a column for each period, for CompareView. The span
 * query is "month" or "quarter".
 *
 * @server
 */
export function comparePage(req: Request): CompareViewData {
  authorize(LedgerAction.Read);

  return {
    path: ledgerOptions().path,
    accounts: listAccounts(),
    journal: journal.view(),
    view: { span: parseCompareSpan(req.query.span) },
  };
}

/**
 * The imports waiting for a person, for ReviewView.
 *
 * @server
 */
export function reviewPage(req: Request): ReviewViewData {
  authorize(LedgerAction.Read);

  return {
    path: ledgerOptions().path,
    accounts: listAccounts(),
    imports: listPendingImports(),
  };
}

/**
 * The saved rules, for RulesView.
 *
 * @server
 */
export function rulesPage(req: Request): RulesViewData {
  authorize(LedgerAction.Read);

  return {
    path: ledgerOptions().path,
    accounts: listAccounts(),
    rules: listRules(),
  };
}
