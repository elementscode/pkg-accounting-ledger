import { test, assert, equal } from "@elements/app";
import {
  EQUATION_PAGE,
  EQUATION_PARTS,
  EquationAmounts,
  EquationRow,
  equationDifferenceCents,
  equationRows,
  equationTotals,
  equationQuery,
  equityCents,
  kindsOfPart,
  parseEquationFilter,
} from "./equation";
import { ACCOUNT_KINDS, AccountKind } from "./models";
import load from "./pages/equation";
import { Equation } from "./pages/equation/template";
import { balanceSheet } from "./reports";
import { closeBooks, findTransaction, journalWindow, post, reverse } from "./services";
import { parseFilter } from "./filter";
import { BOOKS, lockBooks, openLedger } from "./test-books";
import { RESPONSE, request, writeDraft } from "./test-chart";
import { LINKS, hrefsOf, strayLinks } from "./test-links";

/* The accounting equation worksheet. Other test files commit transfers
   between asset accounts while this one runs. A transfer leaves every part
   of the equation as it was, so the balances here are checked against the
   balances read before the test posted, and the rows are found by their
   memo. */

const MEMO = "equation-test";

const MARCH = { from: "2026-03-01", to: "2026-03-31", search: MEMO };

const CHART = [...BOOKS, { code: "1500", name: "Equipment", kind: AccountKind.Asset }];

function amounts(assets: number, liabilities: number, capital: number, revenue: number, expenses: number): EquationAmounts {
  return {
    assetsCents: assets,
    liabilitiesCents: liabilities,
    capitalCents: capital,
    revenueCents: revenue,
    expensesCents: expenses,
  };
}

function plus(first: EquationAmounts, second: EquationAmounts): EquationAmounts {
  return amounts(
    first.assetsCents + second.assetsCents,
    first.liabilitiesCents + second.liabilitiesCents,
    first.capitalCents + second.capitalCents,
    first.revenueCents + second.revenueCents,
    first.expensesCents + second.expensesCents,
  );
}

function two(memo: string, postedOn: string, debit: string, credit: string, cents: number): string {
  return post({
    postedOn,
    memo: `${MEMO} ${memo}`,
    lines: [
      { code: debit, debitCents: cents, creditCents: 0 },
      { code: credit, debitCents: 0, creditCents: cents },
    ],
  });
}

/* Seven postings of March, one of each kind a first course in accounting
   analyses, a day apart: the owner invests, equipment is bought on credit,
   a cash sale, rent paid, the supplier paid, a transfer from checking to
   savings, and the sale reversed. */
function postMarch(): void {
  two("capital contribution", "2026-03-02", "1010", "3000", 5000000);
  two("equipment on credit", "2026-03-03", "1500", "2000", 120000);

  const sale = two("cash sale", "2026-03-04", "1010", "4000", 80000);

  two("rent paid", "2026-03-05", "6000", "1010", 30000);
  two("supplier paid", "2026-03-06", "2000", "1010", 50000);
  two("transfer to savings", "2026-03-07", "1020", "1010", 100000);
  reverse(sale, { postedOn: "2026-03-08", memo: `${MEMO} sale reversed` });
}

const MARCH_CHANGES: EquationAmounts[] = [
  amounts(5000000, 0, 5000000, 0, 0),
  amounts(120000, 120000, 0, 0, 0),
  amounts(80000, 0, 0, 80000, 0),
  amounts(-30000, 0, 0, 0, 30000),
  amounts(-50000, -50000, 0, 0, 0),
  amounts(0, 0, 0, 0, 0),
  amounts(-80000, 0, 0, -80000, 0),
];

function accountsOf(row: EquationRow): string {
  return row.entries.map((entry) => `${entry.name} ${entry.part} ${entry.cents}`).join(", ");
}

test("equation", () => {
  test("every kind of account is in one part of the equation, and cost of sales and operating costs are both expenses", () => {
    equal(ACCOUNT_KINDS.map((kind) => `${kind} ${EQUATION_PARTS[kind]}`), [
      "asset assets",
      "liability liabilities",
      "equity capital",
      "income revenue",
      "cogs expenses",
      "expense expenses",
    ]);

    equal(kindsOfPart("expenses"), [AccountKind.Cogs, AccountKind.Expense]);
    equal(equityCents(amounts(0, 0, 500, 300, 100)), 700);
    equal(equationDifferenceCents(amounts(1000, 300, 500, 300, 100)), 0);
    equal(equationDifferenceCents(amounts(1001, 300, 500, 300, 100)), 1);
  });

  test("each posting changes the parts of the equation it should, and the equation holds after every row", () => {
    openLedger(CHART);

    const base = equationTotals("2026-02-28");

    postMarch();

    const sheet = equationRows(MARCH);
    let running = base;

    equal(sheet.total, 7);
    equal(sheet.opening, base);
    equal(sheet.rows.map((row) => row.memo.slice(MEMO.length + 1)), [
      "capital contribution",
      "equipment on credit",
      "cash sale",
      "rent paid",
      "supplier paid",
      "transfer to savings",
      "sale reversed",
    ]);

    sheet.rows.forEach((row, index) => {
      running = plus(running, MARCH_CHANGES[index]);

      equal(row.change, MARCH_CHANGES[index]);
      equal(row.balance, running);
      equal(equationDifferenceCents(row.change), 0);
      equal(equationDifferenceCents(row.balance), equationDifferenceCents(base));
    });

    equal(equationDifferenceCents(base), 0);
    equal(sheet.closing, running);
    equal(accountsOf(sheet.rows[0]), "Checking assets 5000000, Owner's Equity capital 5000000");
    equal(accountsOf(sheet.rows[1]), "Equipment assets 120000, Payables liabilities 120000");
    equal(accountsOf(sheet.rows[3]), "Checking assets -30000, Rent expenses 30000");
    equal(accountsOf(sheet.rows[4]), "Checking assets -50000, Payables liabilities -50000");

    // A transfer moves value inside assets: both accounts, and no change to the part.
    equal(accountsOf(sheet.rows[5]), "Checking assets -100000, Savings assets 100000");
    equal(accountsOf(sheet.rows[6]), "Checking assets -80000, Sales revenue -80000");
  });

  test("a period opens with the balances at the end of the day before it", () => {
    openLedger(CHART);

    const base = equationTotals("2026-02-28");

    postMarch();

    const sheet = equationRows({ ...MARCH, from: "2026-03-05" });
    const before = MARCH_CHANGES.slice(0, 3).reduce(plus, base);

    equal(sheet.total, 4);
    equal(sheet.opening, before);
    equal(sheet.opening, equationTotals("2026-03-04"));
    equal(sheet.rows[0].balance, plus(before, MARCH_CHANGES[3]));
    equal(sheet.closing, equationTotals("2026-03-31"));
    equal(sheet.rows.at(-1)?.balance, sheet.closing);
  });

  test("the totals of a day are the totals of the balance sheet of that day", () => {
    openLedger(CHART);
    postMarch();

    for (const asOf of ["2026-03-03", "2026-03-05", "2026-03-31"]) {
      const totals = equationTotals(asOf);
      const sheet = balanceSheet(asOf);

      equal(totals.assetsCents, sheet.totalAssetsCents);
      equal(totals.liabilitiesCents, sheet.totalLiabilitiesCents);
      equal(equityCents(totals), sheet.totalEquityCents);
    }
  });

  test("the balances carry from page to page, and the last row of the last page is the closing balance", () => {
    openLedger(CHART);

    const count = EQUATION_PAGE * 2 + 10;

    for (let number = 0; number < count; number++) {
      const day = String(1 + (number % 28)).padStart(2, "0");

      two(`sale ${number}`, `2026-04-${day}`, "1010", "4000", 1000 + number);
    }

    const april = { from: "2026-04-01", to: "2026-04-30", search: MEMO };
    const pages = [1, 2, 3].map((page) => equationRows({ ...april, page }));
    const rows = pages.flatMap((page) => page.rows);

    equal(pages.map((page) => page.rows.length), [EQUATION_PAGE, EQUATION_PAGE, 10]);
    equal(pages.map((page) => `${page.page} of ${page.pages}, ${page.total}`), [
      `1 of 3, ${count}`,
      `2 of 3, ${count}`,
      `3 of 3, ${count}`,
    ]);
    equal(new Set(rows.map((row) => row.id)).size, count);

    // Oldest first: by day, then reference.
    const key = (row: EquationRow) => `${row.postedOn}|${row.reference}`;

    equal(rows.map(key), [...rows.map(key)].sort());

    equal(pages[0].opening, equationTotals("2026-03-31"));
    equal(pages[1].opening, pages[0].rows.at(-1)?.balance);
    equal(pages[2].opening, pages[1].rows.at(-1)?.balance);
    equal(pages[2].rows.at(-1)?.balance, pages[2].closing);

    let running = pages[0].opening;

    for (const row of rows) {
      running = plus(running, row.change);

      equal(row.balance, running);
    }

    // A page past the last is the last, and a page that is no number is the first.
    equal(equationRows({ ...april, page: 99 }).page, 3);
    equal(equationRows({ ...april, page: 0 }).page, 1);
    equal(equationRows({ ...april, page: 1.5 }).page, 1);
  });

  test("a draft is in no row and no balance", () => {
    openLedger(CHART);
    postMarch();

    const before = equationRows(MARCH);

    writeDraft("2026-03-09", `${MEMO} draft never counted`, "1010", "4000", 99999900);

    equal(equationRows(MARCH), before);
    equal(equationTotals("2026-03-31"), before.closing);
  });

  test("closing the books through a day changes no row and no balance", () => {
    lockBooks();
    openLedger(CHART);
    postMarch();

    const before = equationRows(MARCH);

    closeBooks("2026-03-31");

    equal(equationRows(MARCH), before);
    equal(equationTotals("2026-03-31"), before.closing);
  });

  test("an account keeps the transactions that changed it, each with the balance of the books after it", () => {
    openLedger(CHART);
    postMarch();

    const all = equationRows(MARCH);
    const payables = equationRows({ ...MARCH, account: "2000" });

    equal(payables.total, 2);
    equal(payables.rows.map((row) => row.memo.slice(MEMO.length + 1)), ["equipment on credit", "supplier paid"]);
    equal(payables.rows[0], all.rows[1]);
    equal(payables.rows[1], all.rows[4]);
    equal(payables.opening, all.opening);
    equal(payables.closing, all.closing);
    equal(equationRows({ ...MARCH, account: "9999" }).total, 0);
  });

  test("a search finds a transaction by its memo or its reference, and takes % and _ as themselves", () => {
    openLedger(CHART);
    postMarch();

    const found = (search: string) => equationRows({ from: "2026-03-01", to: "2026-03-31", search });
    const rent = found(`${MEMO} rent`);

    equal(rent.total, 1);
    equal(found(`${MEMO.toUpperCase()} RENT`).total, 1);
    equal(found(`${MEMO} ren_`).total, 0);
    equal(found(`${MEMO}%paid`).total, 0);
    equal(found(rent.rows[0].reference).rows.some((row) => row.id === rent.rows[0].id), true);
  });

  test("an equation url is parsed into the filter it was built from, and no period is the year of the last entry", () => {
    const open = parseEquationFilter({}, "2026-12-15");

    equal(open, { from: "2026-01-01", to: "2026-12-15", account: "", search: "", view: "basic", page: 1 });
    equal(parseEquationFilter({ from: "" }, "2026-12-15").from, "");
    equal(parseEquationFilter({ from: "nonsense", to: "nonsense", page: "x", account: "1", view: "wide" }, "2026-12-15"), {
      ...open,
      from: "",
    });

    const filter = parseEquationFilter(
      { from: "2026-03-01", to: "2026-03-31", account: "1010", q: " rent & more ", view: "expanded", page: "3" },
      "2026-12-15",
    );

    equal(filter, { from: "2026-03-01", to: "2026-03-31", account: "1010", search: "rent & more", view: "expanded", page: 3 });
    equal(
      equationQuery(filter),
      "?from=2026-03-01&to=2026-03-31&account=1010&q=rent%20%26%20more&view=expanded&page=3",
    );
    equal(equationQuery(open), "?from=2026-01-01&to=2026-12-15");
  });

  test("the page states the equation, lists each transaction with its accounts and balances, and links to what is behind them", () => {
    openLedger(CHART);
    postMarch();

    const asked = `/served/equation?from=2026-03-01&to=2026-03-31&q=${MEMO}`;
    const data = load(request({ from: "2026-03-01", to: "2026-03-31", q: MEMO }, {}, asked), RESPONSE);
    const page = new Equation({ data, links: LINKS }).toHtml();
    const sale = journalWindow(parseFilter({ q: `${MEMO} cash sale` })).lines[0].reference;

    equal(data.title, "Equation");
    equal(data.sheet.total, 7);
    equal(data.here, asked);
    equal(findTransaction(sale).memo, `${MEMO} cash sale`);
    assert(page.includes("Opening balance, Feb 28, 2026"), "the opening balance is not named");
    assert(page.includes("Closing balance, Mar 31, 2026"), "the closing balance is not named");
    assert(page.includes("Balances on Mar 31, 2026"), "the band does not say which day it is of");
    assert(page.includes("In balance"), "the band does not say the equation holds");
    assert(page.includes("Capital + Revenue − Expenses"), "the basic form does not say what equity is made of");
    assert(page.includes("$50,000.00"), "the capital contribution is not printed");
    assert(page.includes("($300.00)"), "the rent is not printed as a decrease");
    assert(
      page.includes(`${LINKS.transaction(sale)}?back=%2Fserved%2Fequation`),
      "a reference does not open its transaction with the way back",
    );
    assert(
      hrefsOf(page).some((href) => href.startsWith(`${LINKS.journal}?kinds=asset&to=2026-03-04&back=`)),
      "a balance does not open the entries behind it",
    );
    assert(!page.includes("999,999"), "a draft is counted");
    equal(strayLinks(page), [], "every link of the page comes from its links");

    const expanded = new Equation({
      data: load(request({ from: "2026-03-01", to: "2026-03-31", q: MEMO, view: "expanded" }), RESPONSE),
      links: LINKS,
    }).toHtml();

    assert(expanded.includes(">Capital<") && expanded.includes(">Revenue<") && expanded.includes(">Expenses<"), "the expanded form has no column for each part of equity");
    assert(expanded.includes("view=expanded"), "the links of the expanded form lose the form");

    const none = new Equation({
      data: load(request({ q: "no-such-transaction-anywhere" }), RESPONSE),
      links: LINKS,
    }).toHtml();

    assert(none.includes("No transactions match"), "a search with no match is not named");
  });
});
