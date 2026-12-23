import { test, assert, equal } from "@elements/app";
import load from "./pages/statements";
import { Statements } from "./pages/statements/template";
import { post } from "./services";
import { RESPONSE, request, seedChart, writeDraft } from "./test-chart";
import { LINKS, strayLinks } from "./test-links";

/* The address the tests ask for the statements of December on. */
const DECEMBER = "/served/statements?span=month&period=2026-12";

/* November: the owner invests $10,000. December: a $500 sale through the
   processor with a $15 fee, and $2,000 of wages paid from the bank. A draft
   of a large sale in December is never posted. */
function seedTwoMonths(): void {
  seedChart();

  post({
    postedOn: "2026-11-20",
    memo: "Owner investment",
    lines: [
      { code: "1000", debitCents: 1000000, creditCents: 0 },
      { code: "3000", debitCents: 0, creditCents: 1000000 },
    ],
  });

  post({
    postedOn: "2026-12-05",
    memo: "Sale",
    lines: [
      { code: "1050", debitCents: 48500, creditCents: 0 },
      { code: "5100", debitCents: 1500, creditCents: 0 },
      { code: "4000", debitCents: 0, creditCents: 50000 },
    ],
  });

  post({
    postedOn: "2026-12-15",
    memo: "Wages",
    lines: [
      { code: "6000", debitCents: 200000, creditCents: 0 },
      { code: "1000", debitCents: 0, creditCents: 200000 },
    ],
  });

  writeDraft("2026-12-10", "Draft never counted", "1000", "4000", 99999900);
}

function amountOf(rows: { label: string; amount: string }[], label: string): string {
  return rows.find((row) => row.label === label)?.amount ?? "";
}

test("statements page", () => {
  test("the page of a month has the statements, charts and sources of that month, and no draft", () => {
    seedTwoMonths();

    const data = load(request({ span: "month", period: "2026-12" }, {}, DECEMBER), RESPONSE);
    const page = new Statements({ data, links: LINKS }).toHtml();

    equal(data.view, { span: "month", period: "2026-12" });
    equal(data.rangeLabel, "December 1, 2026 to December 31, 2026");
    equal(data.here, DECEMBER);
    assert(
      page.includes(`href='${LINKS.journal}?account=4000&amp;from=2026-12-01&amp;to=2026-12-31&amp;back=`),
      "a line does not open the journal of the links",
    );
    assert(page.includes(`href='${LINKS.equation}'`), "the band does not open the equation page of the links");
    equal(strayLinks(page), [], "every link of the page comes from its links");
    equal(amountOf(data.income, "Shop Labor"), "$500.00");
    equal(amountOf(data.income, "Net income"), "($1,515.00)");
    equal(amountOf(data.balance, "Owner's Equity"), "$10,000.00");
    equal(amountOf(data.cash, "Cash at the start of the period"), "$10,000.00");
    equal(amountOf(data.cash, "Cash at the end of the period"), "$8,485.00");
    equal(data.incomeMonths, [{
      month: "Dec",
      revenue: 500,
      costs: 2015,
      range: { from: "2026-12-01", to: "2026-12-31" },
    }]);
    equal(data.equityMonths.at(-1), { month: "Dec", invested: 10000, retained: -1515, lastDay: "2026-12-31" });
    equal(data.cashPoints.map((point) => `${point.date} ${point.cash}`).join(", "), "2026-12-05 10485, 2026-12-15 8485");
    equal(data.sources.sources.map((row) => `${row.label} ${row.cents}`).join(", "), "Shop Labor 50000");
    equal(data.sources.openingCashCents, 1000000);
    assert(page.includes("Financial statements"), "the page has no heading");
    assert(page.includes("December 1, 2026 to December 31, 2026"), "the period is not named");
    assert(page.includes("($1,515.00)"), "the loss is not printed");
    assert(!page.includes("999,999"), "a draft is counted in a statement");
  });

  test("a statement line opens its entries and carries the page as the way back", () => {
    seedTwoMonths();

    const data = load(request({ span: "month", period: "2026-12" }, {}, DECEMBER), RESPONSE);
    const labor = data.income.find((row) => row.label === "Shop Labor");
    const back = encodeURIComponent(`${DECEMBER}#income-title`);

    equal(labor?.query, `?account=4000&from=2026-12-01&to=2026-12-31&back=${back}&backText=Statements`);
  });

  test("the periods of a span are links, and a period that is none opens the latest", () => {
    seedTwoMonths();

    const data = load(request({ span: "month", period: "nonsense" }), RESPONSE);
    const november = data.periods.find((choice) => choice.id === "2026-11");

    equal(data.view.period, "2026-12");
    equal(november?.href, "?span=month&period=2026-11");
    equal(data.spans.ytd, "?");
    equal(data.spans.month, "?span=month&period=2026-12");
    equal(data.spans.quarter, "?span=quarter&period=2026-Q4");
  });

  test("the year to date has no periods to choose and runs from January 1", () => {
    seedTwoMonths();

    const data = load(request(), RESPONSE);

    equal(data.view, { span: "ytd", period: "ytd" });
    equal(data.periods.length, 0);
    equal(data.rangeLabel, "January 1, 2026 to December 15, 2026");
    equal(data.here, "", "a request with no address gives the page none to offer as the way back");
    assert(!data.income.some((row) => row.query.includes("back=")), "a line offers a way back to nowhere");
    equal(amountOf(data.income, "Net income"), "($1,515.00)");
    equal(data.incomeMonths.map((month) => month.month).join(", "), "Nov, Dec");
  });

  test("the page of November counts nothing dated after it", () => {
    seedTwoMonths();

    const data = load(request({ span: "month", period: "2026-11" }), RESPONSE);

    equal(amountOf(data.income, "Net income"), "$0.00");
    equal(amountOf(data.cash, "Cash at the end of the period"), "$10,000.00");
    equal(data.equityMonths.at(-1), { month: "Nov", invested: 10000, retained: 0, lastDay: "2026-11-30" });
    equal(data.cashPoints.map((point) => point.date).join(", "), "2026-11-20");
  });
});
