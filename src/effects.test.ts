import { db, test, assert, equal, throws } from "@elements/app";
import {
  EquationAmounts,
  TransactionEffect,
  effectOfLines,
  effectOfTransaction,
  effectsOfSource,
  effectsOfSources,
  equationAtQuery,
  equationDifferenceCents,
  equationPlaceOf,
  equationRowId,
  equationRows,
  equationTotals,
  equityCents,
  netEffect,
  refreshEquation,
} from "./equation";
import { journalQuery, parseFilter } from "./filter";
import { LINKS, strayLinks } from "./test-links";
import { AccountKind, TransactionStatus } from "./models";
import { changeDollars } from "./money";
import equationLoad from "./pages/equation";
import { Equation } from "./pages/equation/template";
import journalLoad from "./pages/journal";
import { Journal } from "./pages/journal/template";
import statementsLoad from "./pages/statements";
import { Statements } from "./pages/statements/template";
import transactionLoad from "./pages/transaction";
import { Transaction } from "./pages/transaction/template";
import { findTransaction, listAccounts, post, reverse } from "./services";
import { EquationBand } from "./templates/equation-band";
import { EquationEffect } from "./templates/equation-effect";
import { BOOKS, openLedger, rawDraft } from "./test-books";
import { RESPONSE, request } from "./test-chart";

/* What a transaction did to the accounting equation, read by the record it
   was posted from. Each test invents the ids of its records, so two tests
   never post the same source. */

const CHART = [
  ...BOOKS,
  { code: "1050", name: "Processor Balance", kind: AccountKind.Asset },
  { code: "2100", name: "Sales Tax Payable", kind: AccountKind.Liability },
  { code: "4100", name: "Shipping Income", kind: AccountKind.Income },
  { code: "5100", name: "Processing Fees", kind: AccountKind.Cogs },
];

let made = 0;

/* An id no other record of this run has. */
function newId(): string {
  made += 1;

  return `effects-test-${Date.now()}-${made}`;
}

function amounts(assets: number, liabilities: number, capital: number, revenue: number, expenses: number): EquationAmounts {
  return {
    assetsCents: assets,
    liabilitiesCents: liabilities,
    capitalCents: capital,
    revenueCents: revenue,
    expensesCents: expenses,
  };
}

function accountsOf(effect: TransactionEffect): string {
  return effect.entries.map((entry) => `${entry.name} ${entry.part} ${entry.cents}`).join(", ");
}

/* An invoice of $450.00 issued on December 1, $200.00 of it paid on the
   8th and the other $250.00 on the 15th. Returns the invoice's id and the
   ids of the two payments. */
function postInvoice(): { invoice: string; payments: string[] } {
  const invoice = newId();
  const payments = [newId(), newId()];

  post({
    postedOn: "2026-12-01",
    memo: "INV-0412, Larch Supply",
    source: "invoice",
    sourceId: invoice,
    lines: [
      { code: "1200", debitCents: 45000, creditCents: 0 },
      { code: "4000", debitCents: 0, creditCents: 45000 },
    ],
  });

  [20000, 25000].forEach((cents, index) => {
    post({
      postedOn: index === 0 ? "2026-12-08" : "2026-12-15",
      memo: "Payment on INV-0412, Larch Supply",
      source: "invoice.payment",
      sourceId: payments[index],
      lines: [
        { code: "1010", debitCents: cents, creditCents: 0 },
        { code: "1200", debitCents: 0, creditCents: cents },
      ],
    });
  });

  return { invoice, payments };
}

/* An order of $100.00 of goods, $8.00 shipping and $9.00 sales tax, paid
   through a processor that kept $3.69. Then one line of $40.00 refunded
   with its $3.60 of tax. Returns the ids of the order and the refund. */
function postOrder(): { order: string; refund: string } {
  const order = newId();
  const refund = newId();

  post({
    postedOn: "2026-12-03",
    memo: "Order #1042",
    source: "store.order",
    sourceId: order,
    lines: [
      { code: "1050", debitCents: 11331, creditCents: 0 },
      { code: "5100", debitCents: 369, creditCents: 0 },
      { code: "4000", debitCents: 0, creditCents: 10000 },
      { code: "4100", debitCents: 0, creditCents: 800 },
      { code: "2100", debitCents: 0, creditCents: 900 },
    ],
  });

  post({
    postedOn: "2026-12-10",
    memo: "Refund, order #1042",
    source: "store.refund",
    sourceId: refund,
    lines: [
      { code: "4000", debitCents: 4000, creditCents: 0 },
      { code: "2100", debitCents: 360, creditCents: 0 },
      { code: "1050", debitCents: 0, creditCents: 4360 },
    ],
  });

  return { order, refund };
}

test("equation effects", () => {
  test("an invoice issued, partly paid and then paid is three effects in day order that net to the sale", () => {
    openLedger(CHART);

    const { invoice, payments } = postInvoice();

    const effects = effectsOfSources([
      { source: "invoice.payment", sourceId: payments[1] },
      { source: "invoice", sourceId: invoice },
      { source: "invoice.payment", sourceId: payments[0] },
    ]);

    equal(effects.map((effect) => `${effect.postedOn} ${effect.source} ${effect.status}`), [
      "2026-12-01 invoice posted",
      "2026-12-08 invoice.payment posted",
      "2026-12-15 invoice.payment posted",
    ]);

    equal(effects.map((effect) => effect.sourceId), [invoice, payments[0], payments[1]]);
    equal(effects[0].change, amounts(45000, 0, 0, 45000, 0));
    equal(accountsOf(effects[0]), "Receivables assets 45000, Sales revenue 45000");

    // A payment moves value from one asset to another: no part changes.
    equal(effects[1].change, amounts(0, 0, 0, 0, 0));
    equal(accountsOf(effects[1]), "Checking assets 20000, Receivables assets -20000");
    equal(accountsOf(effects[2]), "Checking assets 25000, Receivables assets -25000");
    equal(netEffect(effects), amounts(45000, 0, 0, 45000, 0));
    equal(effects.map((effect) => equationDifferenceCents(effect.change)), [0, 0, 0]);
    equal(effectsOfSource("invoice", invoice), [effects[0]]);
    equal(effectOfTransaction(effects[2].id), effects[2]);
  });

  test("an order with shipping, tax and a fee, then one line refunded, is two effects", () => {
    openLedger(CHART);

    const { order, refund } = postOrder();

    const effects = effectsOfSources([
      { source: "store.order", sourceId: order },
      { source: "store.refund", sourceId: refund },
    ]);

    equal(effects.length, 2);

    // The tax collected is owed to the state, and the fee takes away from equity.
    equal(effects[0].change, amounts(11331, 900, 0, 10800, 369));
    equal(equityCents(effects[0].change), 10431);
    equal(
      accountsOf(effects[0]),
      "Processor Balance assets 11331, Sales Tax Payable liabilities 900, Sales revenue 10000, "
        + "Shipping Income revenue 800, Processing Fees expenses 369",
    );

    equal(effects[1].change, amounts(-4360, -360, 0, -4000, 0));
    equal(netEffect(effects), amounts(6971, 540, 0, 6800, 369));
    equal(equationDifferenceCents(netEffect(effects)), 0);
  });

  test("the effects of a source are what its entries add up to in the stored rows", () => {
    openLedger(CHART);

    const { order } = postOrder();
    const effect = effectsOfSource("store.order", order)[0];

    const stored = db.query<{ kind: AccountKind; netCents: number }>`
      select
        a.kind,
        sum(e.debitCents - e.creditCents)::float8 as netCents
      from accountingLedger.entries e
      join accountingLedger.transactions t on t.id = e.transactionId
      join accountingLedger.accounts a on a.id = e.accountId
      where t.source = 'store.order'
        and t.sourceId = ${order}
      group by a.kind
    `.all();

    const net = (kind: AccountKind) => stored.find((row) => row.kind === kind)?.netCents ?? 0;

    equal(effect.change.assetsCents, net(AccountKind.Asset));
    equal(effect.change.liabilitiesCents, -net(AccountKind.Liability));
    equal(effect.change.revenueCents, -net(AccountKind.Income));
    equal(effect.change.expensesCents, net(AccountKind.Cogs) + net(AccountKind.Expense));
  });

  test("a reversed transaction is listed with its reversal, each names the other, and the two net to nothing", () => {
    openLedger(CHART);

    const { invoice } = postInvoice();
    const issue = effectsOfSource("invoice", invoice)[0];
    const reversalId = reverse(issue.id, { postedOn: "2026-12-20" });
    const effects = effectsOfSource("invoice", invoice);

    equal(effects.map((effect) => effect.id), [issue.id, reversalId]);
    equal(effects[0].reversedBy, effects[1].reference);
    equal(effects[0].reverses, null);
    equal(effects[1].reverses, effects[0].reference);
    equal(effects[1].source, null);
    equal(effects[1].change, amounts(-45000, 0, 0, -45000, 0));
    equal(netEffect(effects), amounts(0, 0, 0, 0, 0));
  });

  test("a draft has the effect it would have, out of balance until its last line, and no source lists it", () => {
    openLedger(CHART);

    const draftId = rawDraft("2026-12-21", [["1010", 30000, 0], ["4000", 0, 25000]]);
    const effect = effectOfTransaction(draftId);

    equal(effect.status, TransactionStatus.Draft);
    equal(effect.change, amounts(30000, 0, 0, 25000, 0));
    equal(equationDifferenceCents(effect.change), 5000);
    equal(accountsOf(effect), "Checking assets 30000, Sales revenue 25000");

    db.query`
      update accountingLedger.transactions
      set
        source = 'invoice',
        sourceId = ${effect.reference}
      where id = ${draftId}
    `;

    equal(effectsOfSource("invoice", effect.reference), []);
    throws(() => effectOfTransaction("00000000-0000-4000-8000-000000000000"));
  });

  test("a source nothing was posted for, and no sources at all, give an empty list", () => {
    openLedger(CHART);
    postInvoice();

    equal(effectsOfSource("invoice", newId()), []);
    equal(effectsOfSources([{ source: "invoice", sourceId: newId() }, { source: "nothing", sourceId: "none" }]), []);
    equal(effectsOfSources([]), []);
  });

  test("the lines a page holds give the same effect as the stored transaction", () => {
    openLedger(CHART);

    const { order } = postOrder();
    const stored = effectsOfSource("store.order", order)[0];
    const accounts = listAccounts();
    const idOf = (code: string) => accounts.find((account) => account.code === code)?.id ?? "";

    const fromLines = effectOfLines(accounts, [
      { accountId: idOf("1050"), debitCents: 11331, creditCents: 0 },
      { accountId: idOf("5100"), debitCents: 369, creditCents: 0 },
      { accountId: idOf("4000"), debitCents: 0, creditCents: 10000 },
      { accountId: idOf("4100"), debitCents: 0, creditCents: 800 },
      { accountId: idOf("2100"), debitCents: 0, creditCents: 900 },
      { accountId: "no such account", debitCents: 0, creditCents: 500 },
    ]);

    equal(fromLines.change, stored.change);
    equal(fromLines.entries, stored.entries);
    equal(effectOfLines(accounts, []), { change: amounts(0, 0, 0, 0, 0), entries: [] });
  });

  test("a change is printed with a plus, in parentheses, or as zero", () => {
    equal(changeDollars(45000), "+$450.00");
    equal(changeDollars(-4360), "($43.60)");
    equal(changeDollars(0), "$0.00");
  });

  test("the template draws a panel for each transaction, a net line, and the links to the equation and the transaction", () => {
    openLedger(CHART);

    const { order, refund } = postOrder();

    const effects = effectsOfSources([
      { source: "store.order", sourceId: order },
      { source: "store.refund", sourceId: refund },
    ]);

    const back = { href: "/orders/1042", text: "Order #1042" };
    const html = new EquationEffect({ effects, links: LINKS, back }).toHtml();
    const sale = effects[0].reference;

    assert(html.includes("Order #1042"), "the memo of the sale is not shown");
    assert(html.includes("Dec 3, 2026"), "the day of the sale is not shown");
    assert(html.includes("+$113.31"), "the change to assets is not shown");
    assert(html.includes("+$9.00"), "the tax collected is not shown under liabilities");
    assert(html.includes("($3.69)"), "the fee is not shown as taking away from equity");
    assert(html.includes("($43.60)"), "the refund is not shown in parentheses");
    assert(html.includes("Processing Fees"), "the accounts under equity are not named");
    assert(html.includes("Balanced"), "the panel does not say the transaction balances");
    assert(html.includes("Net change"), "two transactions have no net line");
    assert(html.includes("+$69.71"), "the net change to assets is not shown");
    assert(
      html.includes(`href='${LINKS.equation}${equationAtQuery(sale)}'`),
      "the panel does not link to its row of the equation",
    );
    assert(
      html.includes(`${LINKS.transaction(sale)}?back=%2Forders%2F1042&amp;backText=Order%20%231042`),
      "the panel does not link to its transaction",
    );
    equal(strayLinks(html), [], "every link of the template comes from its links");

    const unlinked = new EquationEffect({ effects, links: { ...LINKS, equation: null }, back }).toHtml();

    assert(!unlinked.includes("Open in the equation"), "with no equation link the panel still offers the equation");
    assert(unlinked.includes("Balanced"), "with no equation link the panel lost its balance mark");
    assert(unlinked.includes(LINKS.transaction(sale)), "with no equation link the panel lost its transaction link");
    assert(!unlinked.includes(equationAtQuery(sale).replace(/&/g, "&amp;")), "the equation's query is written with no address");

    const one = new EquationEffect({ effects: [effects[0]], links: LINKS, transactionLink: false }).toHtml();

    assert(!one.includes("Net change"), "one transaction has a net line");
    assert(!one.includes(LINKS.transaction(sale)), "the transaction's own page links to itself");
  });

  test("the template says a transaction was reversed, marks a draft, and has one line for a record with no postings", () => {
    openLedger(CHART);

    const { invoice } = postInvoice();
    const issue = effectsOfSource("invoice", invoice)[0];

    reverse(issue.id, { postedOn: "2026-12-20" });

    const effects = effectsOfSource("invoice", invoice);
    const html = new EquationEffect({ effects, links: LINKS }).toHtml();

    assert(html.includes("Reversed by"), "the reversed transaction does not say so");
    assert(html.includes(effects[1].reference), "the reversal's reference is not shown");
    assert(html.includes("Reverses"), "the reversal does not name what it reverses");

    const draft = effectOfTransaction(rawDraft("2026-12-21", [["1010", 30000, 0], ["4000", 0, 25000]]));
    const drawn = new EquationEffect({ effects: [draft], links: LINKS }).toHtml();

    assert(drawn.includes("Draft"), "a draft is not marked");
    assert(drawn.includes("Off by $50.00"), "the difference of a draft that does not balance is not shown");
    assert(!drawn.includes("Open in the equation"), "a draft links to a row the worksheet does not have");

    const none = new EquationEffect({ effects: [], links: LINKS }).toHtml();

    assert(none.includes("Nothing has been posted for this record yet."), "a record with no postings has no line");
  });

  test("the equation page opens at the row of a transaction, on the page of the worksheet that has it", () => {
    openLedger(CHART);

    for (let number = 0; number < 60; number++) {
      post({
        postedOn: "2031-02-03",
        memo: `effects-test place ${number}`,
        lines: [
          { code: "1010", debitCents: 100 + number, creditCents: 0 },
          { code: "4000", debitCents: 0, creditCents: 100 + number },
        ],
      });
    }

    const all = [1, 2].flatMap((page) => equationRows({ from: "2031-01-01", to: "2031-12-31", page }).rows);
    const wanted = all[54];
    const place = equationPlaceOf(wanted.reference, "2031-02-03");

    equal(place, { from: "2031-01-01", to: "2031-02-03", page: 2 });
    equal(equationPlaceOf(all[3].reference, "2032-06-30"), { from: "2031-01-01", to: "2031-12-31", page: 1 });
    equal(equationPlaceOf("TX-none", "2031-02-03"), null);
    equal(equationAtQuery("TX-0042"), "?at=TX-0042#accounting-ledger-equation-TX-0042");

    const data = equationLoad(request({ at: wanted.reference, view: "expanded" }), RESPONSE);
    const page = new Equation({ data, links: LINKS }).toHtml();

    equal(data.at, wanted.reference);
    equal(data.filter.page, 2);
    equal(data.filter.view, "expanded");
    equal(data.follows, false);
    assert(data.sheet.rows.some((row) => row.id === wanted.id), "the page does not have the row");
    assert(
      page.includes(`id='${equationRowId(wanted.reference)}' class='is-transaction is-at'`),
      "the row has no id for the link to name, or is not marked",
    );

    const plain = equationLoad(request({}), RESPONSE);

    equal(plain.at, "");
    equal(plain.follows, true);
    equal(equationLoad(request({ at: "TX-none" }), RESPONSE).at, "");
  });

  test("reading the worksheet again follows a transaction posted on a later day when the address named no last day", () => {
    openLedger(CHART);

    post({
      postedOn: "2032-03-01",
      memo: "effects-test follow first",
      lines: [
        { code: "1010", debitCents: 700, creditCents: 0 },
        { code: "4000", debitCents: 0, creditCents: 700 },
      ],
    });

    const data = equationLoad(request({ q: "effects-test follow" }), RESPONSE);

    equal(data.filter.to, "2032-03-01");
    equal(data.sheet.total, 1);

    post({
      postedOn: "2032-03-02",
      memo: "effects-test follow second",
      lines: [
        { code: "6000", debitCents: 300, creditCents: 0 },
        { code: "1010", debitCents: 0, creditCents: 300 },
      ],
    });

    const read = refreshEquation(data.filter, data.follows);

    equal(read.filter.to, "2032-03-02");
    equal(read.sheet.total, 2);
    equal(read.sheet.rows.at(-1)?.memo, "effects-test follow second");
    equal(read.sheet.closing, equationTotals("2032-03-02"));

    // A page whose address named its last day keeps that day.
    equal(refreshEquation(data.filter, false).sheet.total, 1);
  });

  test("the page of a transaction shows its effect, and the page of a draft what it would change", () => {
    openLedger(CHART);

    const { order } = postOrder();
    const sale = effectsOfSource("store.order", order)[0];
    const data = transactionLoad(request({}, { reference: sale.reference }), RESPONSE);
    const page = new Transaction({ data, links: LINKS }).toHtml();

    assert(page.includes("What this transaction changed."), "the posted transaction's panel has no description");
    assert(page.includes("+$113.31"), "the change to assets is not shown");
    assert(page.includes("Open in the equation"), "the panel does not link to the equation");
    assert(
      page.includes(`href='${LINKS.equation}${equationAtQuery(sale.reference)}'`),
      "the panel does not open the equation page of the links",
    );
    assert(page.includes(`href='${LINKS.journal}'`), "the page does not go back to the journal of the links");
    equal(strayLinks(page), [], "every link of the page comes from its links");

    const unlinked = new Transaction({ data, links: { ...LINKS, equation: null } }).toHtml();

    assert(unlinked.includes("What this transaction changed."), "with no equation link the panel is not drawn");
    assert(unlinked.includes("+$113.31"), "with no equation link the change to assets is not shown");
    assert(!unlinked.includes("Open in the equation"), "with no equation link the panel still offers the equation");
    assert(!unlinked.includes(LINKS.equation), "the address of the equation page is written");

    const draft = findTransaction(effectOfTransaction(rawDraft("2026-12-21", [["1010", 30000, 0], ["4000", 0, 25000]])).reference);
    const drawn = new Transaction({
      data: transactionLoad(request({}, { reference: draft.reference }), RESPONSE),
      links: LINKS,
    }).toHtml();

    assert(drawn.includes("What posting this draft would change."), "the draft's panel does not say it is a draft's");
    assert(drawn.includes("Off by $50.00"), "the draft's difference is not shown");
  });

  test("the journal shows the equation columns when its address asks for them", () => {
    openLedger(CHART);
    postOrder();

    equal(parseFilter({ effect: "1" }).effect, true);
    equal(parseFilter({}).effect, false);
    equal(journalQuery({ account: "1010", effect: true }), "?account=1010&effect=1");
    equal(journalQuery({ effect: false }), "");

    const shown = new Journal({ data: journalLoad(request({ effect: "1" }), RESPONSE), links: LINKS }).toHtml();
    const hidden = new Journal({ data: journalLoad(request({}), RESPONSE), links: LINKS }).toHtml();

    assert(shown.includes("Show effect"), "the journal has no toggle");
    assert(/data-col=.liabilities./.test(shown), "the equation columns are not shown");
    assert(!/data-col=.amount./.test(shown), "the amount column is shown beside the equation columns");
    assert(!/data-col=.liabilities./.test(hidden), "the equation columns are shown without being asked for");
    assert(/data-col=.amount./.test(hidden), "the amount column is not shown");
  });

  test("the statements page states the equation of the day its balance sheet is of", () => {
    openLedger(CHART);
    postOrder();

    const data = statementsLoad(request({ span: "month", period: "2026-12" }), RESPONSE);
    const page = new Statements({ data, links: LINKS }).toHtml();

    equal(data.day, "2026-12-31");
    equal(data.equation, equationTotals("2026-12-31"));
    assert(page.includes("Balances on Dec 31, 2026"), "the balance sheet's header does not state the equation");
    assert(page.includes("Open the equation"), "the band does not link to the equation page");
    assert(page.includes(`href='${LINKS.equation}'`), "the band does not open the equation page of the links");

    const unlinked = new Statements({ data, links: { ...LINKS, equation: null } }).toHtml();

    assert(unlinked.includes("Balances on Dec 31, 2026"), "with no equation link the band is not drawn");
    assert(unlinked.includes("In balance"), "with no equation link the band lost its mark");
    assert(!unlinked.includes("Open the equation"), "with no equation link the band still offers the equation");
    assert(!unlinked.includes(LINKS.equation), "the address of the equation page is written");
  });

  test("the band states the three balances and says when they do not balance", () => {
    const journal = LINKS.journal;
    const held = new EquationBand({ amounts: amounts(150000, 50000, 80000, 30000, 10000), day: "2026-12-23", journal }).toHtml();
    const off = new EquationBand({ amounts: amounts(150100, 50000, 80000, 30000, 10000), day: "2026-12-23", journal }).toHtml();

    assert(held.includes("$1,500.00") && held.includes("$500.00") && held.includes("$1,000.00"), "a balance is missing");
    assert(held.includes("In balance"), "the band does not say the equation holds");
    assert(held.includes(`href='${journal}?kinds=asset&amp;to=2026-12-23'`), "assets do not link to their entries");
    assert(!held.includes("Open the equation"), "the band links to an equation page it was given no address of");
    equal(strayLinks(held), [], "every link of the band comes from its attributes");
    assert(off.includes("Out of balance by $1.00"), "the band does not say by how much it is off");
  });
});
