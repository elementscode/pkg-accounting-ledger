import { test, assert, equal } from "@elements/app";
import { JournalLine } from "./models";
import { accountingDollars, axisDollars, plainDollars, tooltipDollars, wholeAccountingDollars } from "./money";
import { recentTransactions, transactionCount, transactionsLabel } from "./overview";
import load from "./pages/overview";
import { Overview } from "./pages/overview/template";
import { post } from "./services";
import { RESPONSE, request, seedChart, writeDraft } from "./test-chart";
import { LINKS, strayLinks } from "./test-links";

function entry(
  transactionId: string,
  reference: string,
  day: string,
  debitCents: number,
  creditCents: number,
): JournalLine {
  return { transactionId, reference, memo: reference, postedOn: day, debitCents, creditCents } as JournalLine;
}

const LINES: JournalLine[] = [
  entry("a", "TX-0001", "2026-12-14", 1000000, 0),
  entry("a", "TX-0001", "2026-12-14", 0, 1000000),
  entry("b", "TX-0002", "2026-12-15", 105000, 0),
  entry("b", "TX-0002", "2026-12-15", 3000, 0),
  entry("b", "TX-0002", "2026-12-15", 0, 108000),
];

test("overview", () => {
  test("the newest transaction is listed first, sized by its debits", () => {
    seedChart();

    const recent = recentTransactions(LINES, 5);

    equal(recent.map((each) => each.reference).join(", "), "TX-0002, TX-0001");
    equal(recent[0].amount, "$1,080.00");
    equal(recent[0].day, "Dec 15");
    equal(transactionCount(LINES), 2);
  });

  test("a loss is written in parentheses", () => {
    seedChart();

    equal(accountingDollars(-224500), "($2,245.00)");
    equal(wholeAccountingDollars(-58949196), "($589,492)");
    equal(wholeAccountingDollars(201914804), "$2,019,148");
    equal(plainDollars(108000), "$1,080.00");
    equal(axisDollars(12000), "$12K");
    equal(tooltipDollars(1234.56), "$1,235");
  });

  test("the overview links to the journal and the statements", () => {
    seedChart();

    const page = new Overview({ data: load(request({}, {}, "/served/overview"), RESPONSE), links: LINKS }).toHtml();

    assert(page.includes(`href='${LINKS.journal}'`), "no link to the journal");
    assert(page.includes(`href='${LINKS.statements}'`), "no link to the statements");
    assert(
      page.includes(`href='${LINKS.journal}?kinds=cash&amp;back=%2Fserved%2Foverview&amp;backText=Overview'`),
      "the cash figure does not open the cash entries with the way back",
    );
    assert(page.includes("Net income"), "no net income");
    equal(strayLinks(page), [], "every link of the page comes from its links");
  });

  test("the count of transactions is written in words", () => {
    seedChart();

    equal(transactionsLabel(1), "1 transaction");
    equal(transactionsLabel(2643), "2643 transactions");
  });

  test("the page lists the newest posted transactions and leaves a draft out", () => {
    seedChart();

    post({
      postedOn: "2026-12-29",
      memo: "Hangar rent for January",
      lines: [
        { code: "6500", debitCents: 345600, creditCents: 0 },
        { code: "1000", debitCents: 0, creditCents: 345600 },
      ],
    });

    writeDraft("2026-12-30", "Draft never counted", "1000", "4000", 99999900);

    const data = load(request({}, {}, "/served/overview"), RESPONSE);
    const page = new Overview({ data, links: LINKS }).toHtml();

    equal(data.recent[0].memo, "Hangar rent for January");
    assert(page.includes(`href='${LINKS.transaction(data.recent[0].reference)}'`), "a transaction does not link to its page");
    equal(strayLinks(page), [], "every link of the page comes from its links");
    equal(data.recent[0].amount, "$3,456.00");
    equal(data.recent.length <= 6, true);
    assert(page.includes("Hangar rent for January"), "the newest transaction is not listed");
    assert(!page.includes("Draft never counted"), "a draft is listed");
    assert(!page.includes("999,999"), "a draft is counted in a number");
    assert(data.sources.uses.some((use) => use.code === "6500" && use.cents === 345600), "rent is not a use of cash");
    assert(data.sources.uses[0].query.includes("back=%2Fserved%2Foverview%23sources-title"), "a use has no way back");
  });

  test("the cash chart covers the year that ends on the last entry, with the cash held before it", () => {
    seedChart();

    post({
      postedOn: "2027-01-10",
      memo: "Owner investment",
      lines: [
        { code: "1000", debitCents: 1000000, creditCents: 0 },
        { code: "3000", debitCents: 0, creditCents: 1000000 },
      ],
    });

    const early = load(request(), RESPONSE);

    assert(early.cashPoints.some((point) => point.date === "2027-01-10"), "the day is not on the chart");

    post({
      postedOn: "2028-06-01",
      memo: "Sale",
      lines: [
        { code: "1050", debitCents: 50000, creditCents: 0 },
        { code: "4000", debitCents: 0, creditCents: 50000 },
      ],
    });

    const data = load(request(), RESPONSE);
    const first = early.cashPoints.find((point) => point.date === "2027-01-10");
    const last = data.cashPoints.at(-1);

    assert(!data.cashPoints.some((point) => point.date < "2027-06-02"), "a day before the year is on the chart");
    equal(last?.date, "2028-06-01");
    equal(last?.cash, (first?.cash ?? 0) + 500);
    assert(data.cashPoints.length <= 366, "the chart has more than a year of days");
  });
});
