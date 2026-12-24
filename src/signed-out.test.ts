import { AuthError, Request, Response, assert, db, equal, session, test, throws } from "@elements/app";
import { configure as setHooks } from "./configure";
import * as api from "./index";
import { AccountKind, JournalLine, Transaction, TransactionStatus } from "./models";
import accountLoad from "./pages/account";
import accountsLoad from "./pages/accounts";
import booksCheckLoad from "./pages/books-check";
import compareLoad from "./pages/compare";
import equationLoad from "./pages/equation";
import journalLoad from "./pages/journal";
import overviewLoad from "./pages/overview";
import reviewLoad from "./pages/review";
import rulesLoad from "./pages/rules";
import statementsLoad from "./pages/statements";
import transactionLoad from "./pages/transaction";
import { transactionById } from "./services";
import { RESPONSE, request, seedChart } from "./test-chart";

/* The rows a signed-out caller aims at: a draft, a posted transaction, an
   import that waits with a suggestion, and a rule. */
interface Books {
  draft: Transaction;
  posted: Transaction;
  importId: string;
  ruleId: string;
  accountId: string;
}

/* Writes the rows, signed in. */
function books(): Books {
  seedChart();

  const draft = api.findTransaction(api.createTransaction("2026-12-10"));

  const postedId = api.post({
    postedOn: "2026-12-11",
    memo: "Cash sale",
    lines: [
      { code: "1000", debitCents: 5000, creditCents: 0 },
      { code: "4000", debitCents: 0, creditCents: 5000 },
    ],
  });

  const accountId = api.findAccount("6200").id;

  const imported = api.importTransactions([{
    source: "bank",
    sourceId: "signed-out-1",
    postedOn: "2026-12-12",
    description: "Hosting bill",
    amountCents: -1200,
    cashAccountCode: "1000",
  }], { classify: false })[0];

  db.query`
    update accountingLedger.imports
    set
      status = 'review',
      accountId = ${accountId},
      confidence = 0.95
    where id = ${imported.importId}
  `;

  return {
    draft,
    posted: transactionById(postedId),
    importId: imported.importId as string,
    ruleId: api.saveRule({ pattern: "signed out rule", accountId }).id,
    accountId,
  };
}

/* A line of the draft, as the journal page sends one. */
function lineOf(held: Books): JournalLine {
  return {
    id: crypto.randomUUID(),
    transactionId: held.draft.id,
    reference: held.draft.reference,
    postedOn: "2026-12-10",
    memo: "Signed out",
    status: TransactionStatus.Draft,
    accountId: held.accountId,
    debitCents: 700,
    creditCents: 0,
    createdAt: new Date(),
  };
}

/* Every `@rpc` function of the package by its name, aimed at the rows, so
   one that was wrongly allowed would write or read. */
function rpcCalls(held: Books): Record<string, () => unknown> {
  return {
    journalPage: () => api.journalPage(api.noFilter(), 0, 10),
    journalExport: () => api.journalExport(api.noFilter()),
    refreshEquation: () => api.refreshEquation(api.parseEquationFilter({}, "2026-12-15"), true),
    createTransaction: () => api.createTransaction("2026-12-13"),
    saveTransaction: () => api.saveTransaction({ ...held.draft, memo: "Changed signed out" }),
    postTransaction: () => api.postTransaction(held.draft.id),
    discardTransaction: () => api.discardTransaction(held.draft.id),
    reverseTransaction: () => api.reverseTransaction(held.posted.id),
    reenterTransaction: () => api.reenterTransaction(held.posted.id),
    saveAccount: () => api.saveAccount({ code: "6990", name: "Signed Out", kind: AccountKind.Expense }),
    saveChart: () => api.saveChart([{ code: "6991", name: "Signed Out", kind: AccountKind.Expense }]),
    approveImport: () => api.approveImport(held.importId),
    approveImports: () => api.approveImports([held.importId]),
    approveAtOrAbove: () => api.approveAtOrAbove(0.5),
    saveRule: () => api.saveRule({ pattern: "signed out", accountId: held.accountId }),
    deleteRule: () => api.deleteRule(held.ruleId),
    checkBooks: () => api.checkBooks(),
    closeBooksThrough: () => api.closeBooksThrough("2026-11-30"),
    reopenBooksThrough: () => api.reopenBooksThrough(),
  };
}

/* The load function of every page folder, by the folder's name. */
function pageCalls(held: Books): Record<string, () => unknown> {
  return {
    account: () => accountLoad(request({}, { code: "1000" }), RESPONSE),
    accounts: () => accountsLoad(request(), RESPONSE),
    "books-check": () => booksCheckLoad(request(), RESPONSE),
    compare: () => compareLoad(request(), RESPONSE),
    equation: () => equationLoad(request(), RESPONSE),
    journal: () => journalLoad(request(), RESPONSE),
    overview: () => overviewLoad(request(), RESPONSE),
    review: () => reviewLoad(request(), RESPONSE),
    rules: () => rulesLoad(request(), RESPONSE),
    statements: () => statementsLoad(request(), RESPONSE),
    transaction: () => transactionLoad(request({}, { reference: held.posted.reference }), RESPONSE),
  };
}

/* The three writes of the journal LiveTable, as a page makes them. */
function journalCalls(held: Books): Record<string, () => unknown> {
  const line = lineOf(held);

  return {
    "journal insert": () => api.journal.view({ transactionId: held.draft.id }).insert(line),
    "journal update": () => api.journal.view({ transactionId: held.draft.id }).update(line),
    "journal delete": () => api.journal.view({ transactionId: held.draft.id }).delete(line),
  };
}

/*
 * Every function the package exports that is not an `@rpc` function. None
 * reads the session or asks the authorize hook: the app code that calls one
 * authorizes, as the README's Permissions section says.
 */
const CALLER_AUTHORIZES = [
  "accountBalanceOnDays", "accountBalances", "accountLabel", "accountRegister", "accountSums",
  "accountSumsByMonth", "accountingDollars", "addAccounts", "addRules", "addStandardChart",
  "addSums", "addressOf", "axisDollars", "backTo", "backWords", "balanceComparison",
  "balanceComparisonOf", "balanceRows", "balanceSheet", "balanceSheetFrom", "balanceSheetOf",
  "balances", "barWidth", "byNewest", "cashAccounts", "cashByDay", "cashByMonth", "cashComparison",
  "cashComparisonOf", "cashDayQuery", "cashFlow", "cashFlowFrom", "cashFlowOf", "cashHeld",
  "cashHeldFrom", "cashOn", "cashOnDays", "cashPoints", "cashPointsFrom", "cashRows", "cashSources",
  "cashSumRows", "changeDollars", "chartFromBalances", "chosenPeriod", "chosenPeriodWithin",
  "classifyPending", "closeBooks", "closedThrough", "compareQuery", "comparedPeriods", "configure",
  "correctImport", "countPendingImports", "dayBefore", "derivePattern", "effectCents",
  "effectOfLines", "effectOfTransaction", "effectsOfSource", "effectsOfSources", "equationAtQuery",
  "equationColumn", "equationDifferenceCents", "equationPlaceOf", "equationQuery", "equationRowId",
  "equationRows", "equationSide", "equationTerms", "equationTotals", "equityByMonth",
  "equityByMonthFrom", "equityCents", "equityMonthQuery", "equityMonths", "equityMonthsFrom",
  "filterSubject", "filteredAccounts", "filteredLines", "filteredTotalCents", "findAccount",
  "findAccountById", "findImport", "findPosting", "findTransaction", "firstEntryOn", "imbalances",
  "importTransaction", "importTransactions", "incomeByMonth", "incomeByMonthFrom",
  "incomeComparison", "incomeComparisonOf", "incomeMonthQuery", "incomeMonths", "incomeMonthsFrom",
  "incomeRows", "incomeStatement", "incomeStatementFrom", "incomeStatementOf", "isBookDay", "isCash",
  "isEarningsAccount", "isFiltered", "journalEntries", "journalQuery", "journalTotals",
  "journalWindow", "kindGroupName", "kindName", "kindOf", "kindsOfPart", "lastPage",
  "latestTransactions", "ledgerBalance", "linesBefore", "linesThrough", "linesWithin",
  "listAccounts", "listPendingImports", "listPendingImportsPage", "listRules", "listRulesPage",
  "localToday", "matchRule", "netEffect", "noFilter", "ownPage", "parseCompareSpan",
  "parseEquationFilter", "parseFilter", "parsePlace", "parseSpan", "period", "periodChoices",
  "periodChoicesWithin", "periodLabel", "placeAccount", "plainDollars", "post", "postInvoice",
  "postPayment", "postPayout", "postReceipt", "postRefund", "postedLines", "postedOnPage",
  "postedSpan", "rangeLabel", "recentRows", "recentTransactions", "registerQuery", "reopenBooks",
  "repost", "reverse", "risesWithDebit", "sample", "searchAsked", "setSubject", "sidesOf",
  "sidesOfEffect", "signedCents", "sourcesAndUses", "sourcesAndUsesFrom", "statements",
  "statementsFrom", "statementsOf", "statementsQuery", "subjectOf", "subjectOptions", "sumsByMonth",
  "termCents", "termEffectCents", "toCents", "toDay", "toDisplay", "toDollars", "toLine",
  "tooltipDollars", "transactionCount", "transactionQuery", "transactionsLabel",
  "unpostedImportCents", "verify", "wholeAccountingDollars", "withdrawImport", "yearEndingOn",
];

/* The names of the functions a module exports. */
function functionsOf(module: Record<string, unknown>): string[] {
  return Object.keys(module).filter((name) => typeof module[name] === "function");
}

/* What the database holds: a count of each table, the draft and the import
   as they stand, and the day the books are closed through. */
function stored(held: Books): unknown {
  const counts = db.query<{ accounts: number; transactions: number; entries: number; rules: number; imports: number }>`
    select
      (select count(*)::int from accountingLedger.accounts) as accounts,
      (select count(*)::int from accountingLedger.transactions) as transactions,
      (select count(*)::int from accountingLedger.entries) as entries,
      (select count(*)::int from accountingLedger.rules) as rules,
      (select count(*)::int from accountingLedger.imports) as imports
  `.firstOrThrow();

  const draft = api.findTransaction(held.draft.reference);

  return {
    counts,
    draft: [draft.status, draft.memo, draft.postedOn],
    import: api.findImport("bank", "signed-out-1")?.status,
    closed: api.closedThrough(),
  };
}

test("nobody signed in", () => {
  test("the tables of this test name every exported function of the package, and its eleven pages", () => {
    const held = books();
    const named = [...Object.keys(rpcCalls(held)), ...CALLER_AUTHORIZES];

    equal(named.sort().join(" "), functionsOf(api).sort().join(" "));

    // A test cannot list a folder, so a new page is added to pageCalls by
    // hand, with its import at the top of this file.
    equal(Object.keys(pageCalls(held)).length, 11);
  });

  test("with a hook that allows everything, every rpc, page load and journal write refuses, asks no hook and writes nothing", () => {
    let asked = 0;

    const held = books();
    const before = stored(held);

    session.logout();
    equal(session.isLoggedIn(), false);

    setHooks({}, {
      authorize: () => {
        asked++;

        return true;
      },
    });

    const calls = [
      ...Object.entries(rpcCalls(held)),
      ...Object.entries(pageCalls(held)).map(([name, call]): [string, () => unknown] => [`the ${name} page`, call]),
      ...Object.entries(journalCalls(held)),
    ];

    equal(calls.length, 19 + 11 + 3);

    for (const [name, call] of calls) {
      const err = throws(call);

      assert(err instanceof AuthError, `${name} threw ${err}`);
      equal(err.message, new AuthError().message, `${name} refuses with a bare AuthError`);
    }

    equal(asked, 0, "the hook was never asked");
    equal(stored(held), before);
  });

  test("signed in again, the same hook is asked and allows", () => {
    let asked = 0;

    const held = books();

    session.logout();

    setHooks({}, {
      authorize: () => {
        asked++;

        return true;
      },
    });

    assert(throws(() => rulesLoad(request(), RESPONSE)) instanceof AuthError, "signed out");
    equal(asked, 0);

    session.login("0190b000-0000-7000-8000-000000000002");
    rulesLoad(request(), RESPONSE);
    equal(asked, 1);
    equal(typeof held.ruleId, "string");
  });
});
