import { test, assert } from "@elements/app";
import accountLoad from "./pages/account";
import { Account } from "./pages/account/template";
import accountsLoad from "./pages/accounts";
import { Accounts } from "./pages/accounts/template";
import compareLoad from "./pages/compare";
import { Compare } from "./pages/compare/template";
import overviewLoad from "./pages/overview";
import { Overview } from "./pages/overview/template";
import statementsLoad from "./pages/statements";
import { Statements } from "./pages/statements/template";
import { RESPONSE, postYear, request, seedChart } from "./test-chart";
import { LINKS } from "./test-links";

/* The HTML of each page, as the server sends it. */
function render(): Record<string, string> {
  return {
    overview: new Overview({ data: overviewLoad(request(), RESPONSE), links: LINKS }).toHtml(),
    accounts: new Accounts({ data: accountsLoad(request(), RESPONSE), links: LINKS }).toHtml(),
    account: new Account({ data: accountLoad(request({}, { code: "1000" }), RESPONSE), links: LINKS }).toHtml(),
    statements: new Statements({ data: statementsLoad(request(), RESPONSE), links: LINKS }).toHtml(),
    month: new Statements({
      data: statementsLoad(request({ span: "month", period: "2026-06" }), RESPONSE),
      links: LINKS,
    }).toHtml(),
    compare: new Compare({ data: compareLoad(request({ span: "quarter" }), RESPONSE), links: LINKS }).toHtml(),
  };
}

/* The most characters each page may have, however many transactions are
   posted. A page that sent every journal line grew with each one. The
   compare page has a column for each quarter since the first entry, so its
   bound leaves room for years. */
const MOST: Record<string, number> = {
  overview: 150000,
  accounts: 60000,
  account: 200000,
  statements: 250000,
  month: 120000,
  compare: 600000,
};

test("page size", () => {
  test("no page grows with the number of posted transactions", () => {
    seedChart();

    // From 120 postings on, postYear has an entry on the same 120 days, and
    // the bank has more entries than a page of its register holds.
    postYear(240);

    const fewer = render();

    postYear(160);

    const pages = render();

    for (const [name, page] of Object.entries(pages)) {
      const grew = page.length - fewer[name].length;

      assert(page.length < MOST[name], `the ${name} page has ${page.length} characters`);
      assert(Math.abs(grew) < 2000, `the ${name} page grew by ${grew} characters with 160 more transactions`);
    }
  });
});
