import { test, assert, equal, throws } from "@elements/app";
import { registerQuery } from "./accounts";
import { signedCents, toDay } from "./models";
import { LINKS, strayLinks } from "./test-links";
import load from "./pages/account";
import { Account } from "./pages/account/template";
import { REGISTER_PAGE, accountBalanceOnDays, accountRegister } from "./reports";
import { findAccount, journalEntries, post } from "./services";
import { RESPONSE, request, seedChart, writeDraft } from "./test-chart";

/* The day a number of days after January 1, 2026. */
function day(offset: number): string {
  return new Date(Date.UTC(2026, 0, 1 + offset)).toISOString().slice(0, 10);
}

/* Pays office costs from the bank a number of times, a day apart. Payment
   n, counted from 1, is n cents, so the balance after it is n (n + 1) / 2. */
function payOffice(count: number): void {
  for (let n = 1; n <= count; n++) {
    post({
      postedOn: day(n),
      memo: `Office payment ${n}`,
      lines: [
        { code: "6400", debitCents: n, creditCents: 0 },
        { code: "1000", debitCents: 0, creditCents: n },
      ],
    });
  }
}

test("account", () => {
  test("the page names the account and lists its entries under a running balance", () => {
    seedChart();

    const page = new Account({ data: load(request({}, { code: "1000" }), RESPONSE), links: LINKS }).toHtml();

    assert(page.includes(">Operating Bank</h1>"), "the page is headed by the account");
    assert(page.includes("Balance"), "the page has a balance column");
    assert(page.includes(`href='${LINKS.accounts}'`), "the page links back to the chart of accounts");
  });

  test("with no accounts link the page draws no link back", () => {
    seedChart();

    const data = load(request({}, { code: "1000" }), RESPONSE);
    const page = new Account({ data, links: { ...LINKS, accounts: null } }).toHtml();

    assert(page.includes(">Operating Bank</h1>"), "the page is headed by the account");
    assert(!page.includes("page-header-back"), "the page has a link back to a page the app does not have");
    assert(!page.includes(LINKS.accounts), "the address of the accounts page is written");
  });

  test("an entry links to its transaction, which comes back to this account", () => {
    seedChart();

    post({
      postedOn: "2026-12-14",
      memo: "Owner investment",
      lines: [
        { code: "1000", debitCents: 1000000, creditCents: 0 },
        { code: "3000", debitCents: 0, creditCents: 1000000 },
      ],
    });

    const asked = request({}, { code: "3000" }, "/served/accounts/3000");
    const page = new Account({ data: load(asked, RESPONSE), links: LINKS }).toHtml();

    assert(
      page.includes(`${LINKS.transaction("TX-")}`) && page.includes("?back=%2Fserved%2Faccounts%2F3000&amp;backText=Owner"),
      "a reference carries the way back and the account's name",
    );
    equal(strayLinks(page), [], "every link of the page comes from its links");
    assert(page.includes("Owner investment"), "the entry is not listed");
    assert(page.includes("$10,000.00"), "a liability or equity account does not go up with a credit");
  });

  test("a code that is no account is refused", () => {
    seedChart();

    throws(() => load(request({}, { code: "9999" }), RESPONSE));
  });

  test("a page of the register holds the newest entries first, and the balance runs over every page", () => {
    seedChart();
    payOffice(250);

    const office = findAccount("6400");
    const first = accountRegister(office);
    const second = accountRegister(office, 2);
    const third = accountRegister(office, 3);

    equal(REGISTER_PAGE, 100);
    equal(first.entries, 250);
    equal(first.pages, 3);
    equal(first.balanceCents, 31375);
    equal(first.lastDay, day(250));
    equal(first.rows.length, 100);
    equal(first.rows[0].memo, "Office payment 250");
    equal(first.rows[0].balanceCents, 31375);

    // The second page starts at payment 150 and ends at payment 51.
    equal(second.rows.length, 100);
    equal(second.rows[0].memo, "Office payment 150");
    equal(second.rows[0].changeCents, 150);
    equal(second.rows[0].balanceCents, 11325);
    equal(second.rows[99].memo, "Office payment 51");
    equal(second.rows[99].balanceCents, 1326);
    equal(second.entries, 250);
    equal(second.balanceCents, 31375);

    equal(third.rows.length, 50);
    equal(third.rows[49].memo, "Office payment 1");
    equal(third.rows[49].balanceCents, 1);

    // A page past the last is the last, and a page that is no number is the first.
    equal(accountRegister(office, 9).page, 3);
    equal(accountRegister(office, Number("x")).page, 1);
  });

  test("every page of the register is the register built from the journal lines", () => {
    seedChart();
    payOffice(130);

    // The bank's lines, oldest day first, each with the balance after it.
    const bank = findAccount("1000");
    const lines = journalEntries().filter((line) => line.accountId === bank.id);
    const built: string[] = [];
    let balanceCents = 0;

    lines.sort((first, second) => toDay(first.postedOn).localeCompare(toDay(second.postedOn)));

    for (const line of lines) {
      balanceCents += signedCents(bank.kind, line);
      built.push(`${line.reference} ${signedCents(bank.kind, line)} ${balanceCents}`);
    }

    const pages = [...accountRegister(bank, 1).rows, ...accountRegister(bank, 2).rows];

    equal(pages.length, 130);
    equal(
      pages.map((row) => `${row.reference} ${row.changeCents} ${row.balanceCents}`).join("\n"),
      built.reverse().join("\n"),
    );
  });

  test("entries of one day keep one order, and the balance follows it", () => {
    seedChart();

    for (const cents of [100, 20, 3]) {
      post({
        postedOn: "2026-03-01",
        memo: `Same day ${cents}`,
        lines: [
          { code: "6300", debitCents: cents, creditCents: 0 },
          { code: "2000", debitCents: 0, creditCents: cents },
        ],
      });
    }

    const rows = accountRegister(findAccount("6300")).rows;
    const again = accountRegister(findAccount("6300")).rows;

    equal(rows.map((row) => row.id).join(), again.map((row) => row.id).join());
    equal(rows[0].balanceCents, 123);
    equal(rows[2].balanceCents, rows[2].changeCents);
    equal(rows[1].balanceCents, rows[2].balanceCents + rows[1].changeCents);
  });

  test("the second page links to the first and the third page, and a transaction comes back to it", () => {
    seedChart();
    payOffice(250);

    const data = load(request({ page: "2" }, { code: "6400" }, "/served/accounts/6400?page=2"), RESPONSE);
    const page = new Account({ data, links: LINKS }).toHtml();

    equal(data.here, "/served/accounts/6400?page=2");
    equal(data.page, 2);
    equal(data.pageSize, 100);
    equal(data.rows.length, 100);
    equal(data.entries, 250);
    equal(registerQuery(1), "?");
    equal(registerQuery(3), "?page=3");
    assert(page.includes("250 entries"), "the count is not of the whole account");
    assert(page.includes("$313.75"), "the balance is not of the whole account");
    assert(page.includes("$113.25"), "the balance after the first entry of the page is wrong");
    assert(page.includes("Showing 101 to 200 of 250"), "the page does not say which entries it shows");
    assert(page.includes("href='?#accounting-ledger-account-list'"), "no link to the first page");
    assert(page.includes("href='?page=3#accounting-ledger-account-list'"), "no link to the third page");
    assert(page.includes("id='accounting-ledger-account-list'"), "the list the page links name is not on the page");
    assert(page.includes("back=%2Fserved%2Faccounts%2F6400%3Fpage%3D2"), "a transaction does not come back to the page");
    equal(strayLinks(page), [], "every link of the page comes from its links");
    assert(!page.includes("Office payment 250<"), "an entry of the first page is on the second");

    const past = load(request({ page: "9" }, { code: "6400" }), RESPONSE);

    equal(past.page, 3);
    equal(past.rows.length, 50);
  });

  test("a draft is not in the register, its count or its balance", () => {
    seedChart();
    payOffice(3);
    writeDraft("2026-01-02", "Draft never counted", "6400", "1000", 99999900);

    const data = load(request({}, { code: "6400" }), RESPONSE);

    equal(data.entries, 3);
    equal(data.balanceCents, 6);
    equal(data.rows.map((row) => row.memo).join(", "), "Office payment 3, Office payment 2, Office payment 1");
    equal(data.days.map((point) => point.cents).join(", "), "1, 3, 6");
  });

  test("the balance chart covers the year that ends on the last entry, with the balance before it", () => {
    seedChart();

    const office = findAccount("6400");

    for (const [postedOn, cents] of [["2025-01-10", 500], ["2026-11-01", 70], ["2026-12-01", 8]] as const) {
      post({
        postedOn,
        memo: "Office",
        lines: [
          { code: "6400", debitCents: cents, creditCents: 0 },
          { code: "1000", debitCents: 0, creditCents: cents },
        ],
      });
    }

    const data = load(request({}, { code: "6400" }), RESPONSE);

    equal(data.days, [{ day: "2026-11-01", cents: 570 }, { day: "2026-12-01", cents: 578 }]);
    equal(accountBalanceOnDays(office).length, 3);
  });
});
