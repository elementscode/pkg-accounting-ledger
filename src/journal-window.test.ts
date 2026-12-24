import { Request, Response, test, assert, equal } from "@elements/app";
import {
  byNewest,
  journalQuery,
  lastPage,
  noFilter,
  parseFilter,
  parsePlace,
  postedOnPage,
} from "./filter";
import { JOURNAL_PAGE, JournalLine, TransactionStatus } from "./models";
import journalLoad from "./pages/journal";
import { Journal } from "./pages/journal/template";
import transactionLoad from "./pages/transaction";
import { Transaction } from "./pages/transaction/template";
import {
  createTransaction,
  findTransaction,
  journal,
  journalExport,
  journalTotals,
  journalWindow,
  listAccounts,
  post,
  reverse,
  saveTransaction,
} from "./services";
import { BOOKS, idOf, openLedger } from "./test-books";
import { LINKS, strayLinks } from "./test-links";

/* The journal page loads the posted lines a page at a time, narrowed on the
   server. Other test files commit rows while this one runs, so every check
   here is of the rows this file posted, found by their memo. */

const MEMO = "window-test";

function request(query: Record<string, string>, params: Record<string, string> = {}): Request {
  return { params, query } as unknown as Request;
}

/* Posts sales on 150 days, three lines each, and returns how many lines. */
function postSales(): number {
  for (let number = 0; number < 150; number++) {
    const day = String(1 + (number % 28)).padStart(2, "0");
    const month = String(1 + (number % 12)).padStart(2, "0");

    post({
      postedOn: `2026-${month}-${day}`,
      memo: `${MEMO} sale ${number}`,
      lines: [
        { code: "1010", debitCents: 10000 + number, creditCents: 0 },
        { code: "4000", debitCents: 0, creditCents: 9000 + number },
        { code: "2000", debitCents: 0, creditCents: 1000 },
      ],
    });
  }

  return 450;
}

/* Every page of a filter, one after another. */
function everyPage(query: Record<string, string>): JournalLine[][] {
  const filter = parseFilter(query);
  const pages: JournalLine[][] = [];
  let page: JournalLine[] = [];

  do {
    page = journalWindow(filter, pages.length * JOURNAL_PAGE);
    pages.push(page);
  } while (page.length === JOURNAL_PAGE);

  return pages;
}

test("journal window", () => {
  test("the pages of the journal hold every posted line once, newest first, in the same order each time", () => {
    openLedger(BOOKS);

    const posted = postSales();
    const pages = everyPage({ q: MEMO });
    const lines = pages.flat();

    equal(lines.length, posted);
    equal(pages.map((page) => page.length), [...Array(9).fill(JOURNAL_PAGE), 0]);
    equal(new Set(lines.map((line) => line.id)).size, posted);

    const key = (line: JournalLine) => line.id;

    // Newest day first, then by reference, and a transaction's debit ahead
    // of its credits, the smaller credit first.
    equal(lines.map(key), [...lines].sort(byNewest).map(key));
    equal(lines.slice(0, 3).map((line) => line.creditCents > 0), [false, true, true]);
    equal(lines[1].creditCents, 1000);
    equal(everyPage({ q: MEMO }).flat().map(key), lines.map(key));
    equal(lines.every((line) => line.status === TransactionStatus.Posted), true);

    // A count is never more than a page, and lines are passed over from the newest.
    const filter = parseFilter({ q: MEMO });

    equal(journalWindow(filter, 0, 5000).length, JOURNAL_PAGE);
    equal(journalWindow(filter, 7, 10).map(key), lines.slice(7, 17).map(key));
    equal(journalWindow(filter, posted - 2).map(key), lines.slice(-2).map(key));
    equal(journalWindow(filter, -3, 2).map(key), lines.slice(0, 2).map(key));
  });

  test("a journal url names a page of entries, and a page holds the drafts' lines first", () => {
    equal(parsePlace({}), { page: 0, size: JOURNAL_PAGE });
    equal(parsePlace({ page: "3", size: "20" }), { page: 2, size: 20 });
    equal(parsePlace({ page: "0", size: "7" }), { page: 0, size: JOURNAL_PAGE });
    equal(parsePlace({ page: "nonsense", size: "5000" }), { page: 0, size: JOURNAL_PAGE });

    equal(journalQuery({ account: "4000" }, { page: 0, size: JOURNAL_PAGE }), "?account=4000");
    equal(journalQuery({ account: "4000" }, { page: 2, size: 20 }), "?account=4000&page=3&size=20");
    equal(journalQuery({}, { page: 1, size: JOURNAL_PAGE }), "?page=2");

    equal(lastPage(0, 50), 0);
    equal(lastPage(50, 50), 0);
    equal(lastPage(51, 50), 1);
    equal(lastPage(6562, 50), 131);

    // With no draft a page is all posted lines.
    equal(postedOnPage({ page: 0, size: 50 }, 0), { first: 0, count: 50 });
    equal(postedOnPage({ page: 3, size: 20 }, 0), { first: 60, count: 20 });

    // Four lines of drafts take the first four rows of the first page.
    equal(postedOnPage({ page: 0, size: 50 }, 4), { first: 0, count: 46 });
    equal(postedOnPage({ page: 1, size: 50 }, 4), { first: 46, count: 50 });

    // More lines of drafts than a page holds fill the first pages.
    equal(postedOnPage({ page: 0, size: 10 }, 14), { first: 0, count: 0 });
    equal(postedOnPage({ page: 1, size: 10 }, 14), { first: 0, count: 6 });
    equal(postedOnPage({ page: 2, size: 10 }, 14), { first: 6, count: 10 });
  });

  test("a draft's lines are in no page and no total", () => {
    openLedger(BOOKS);
    post({
      postedOn: "2026-12-02",
      memo: `${MEMO} posted`,
      lines: [
        { code: "1010", debitCents: 500, creditCents: 0 },
        { code: "4000", debitCents: 0, creditCents: 500 },
      ],
    });

    const draft = findTransaction(createTransaction("2026-12-02"));

    journal.view({ transactionId: draft.id }).insert({
      id: crypto.randomUUID(),
      reference: draft.reference,
      postedOn: "2026-12-02",
      memo: `${MEMO} draft`,
      status: TransactionStatus.Draft,
      accountId: idOf("1010"),
      debitCents: 900,
      creditCents: 0,
      createdAt: new Date(),
    });

    const filter = parseFilter({ q: MEMO });

    equal(journalWindow(filter).length, 2);
    equal(journalTotals(filter), { entries: 2, transactions: 1, debitCents: 500, creditCents: 500 });
    equal(journalWindow(noFilter()).some((line) => line.transactionId === draft.id), false);
  });

  test("the server narrows the journal by account, kind, cash, period and search", () => {
    openLedger(BOOKS);
    postSales();

    const count = (query: Record<string, string>) => journalTotals(parseFilter({ q: MEMO, ...query }));

    equal(count({}).entries, 450);
    equal(count({}).transactions, 150);
    equal(count({ account: "4000" }).entries, 150);
    equal(count({ kinds: "income,liability" }).entries, 300);
    equal(count({ kinds: "cash" }).entries, 150);
    equal(count({ kinds: "cash" }).debitCents, 150 * 10000 + (149 * 150) / 2);
    equal(count({ from: "2026-03-01", to: "2026-03-31" }).transactions, 13);
    equal(count({ account: "2000", from: "2026-03-01", to: "2026-03-31" }).creditCents, 13000);

    // A search matches the memo, the reference and the account name, and
    // takes "%" and "_" as themselves.
    const search = (q: string) => journalTotals(parseFilter({ q }));

    equal(search(`${MEMO} sale 149`).entries, 3);
    equal(search(`${MEMO.toUpperCase()} SALE 149`).entries, 3);
    equal(search(`${MEMO} sale 14_`).entries, 0);
    equal(search(`${MEMO}%149`).entries, 0);

    const one = journalWindow(parseFilter({ q: `${MEMO} sale 7` }))[0];

    equal(search(one.reference).transactions >= 1, true);
  });

  test("the journal page holds one page of posted lines however many are posted, and says when nothing matches", () => {
    openLedger(BOOKS);
    postSales();

    const data = journalLoad(request({ q: MEMO }), {} as Response);

    equal(data.posted.length, JOURNAL_PAGE);
    equal(data.totals.entries, 450);
    equal(data.place, { page: 0, size: JOURNAL_PAGE });

    const page = new Journal({ data, links: LINKS }).toHtml();

    // The address names a page of the journal, and a page past the last one
    // is the last one.
    const every = everyPage({ q: MEMO }).flat();
    const third = journalLoad(request({ q: MEMO, page: "3", size: "20" }), {} as Response);
    const past = journalLoad(request({ q: MEMO, page: "999" }), {} as Response);

    equal(third.place, { page: 2, size: 20 });
    equal(third.posted.map((line) => line.id), every.slice(40, 60).map((line) => line.id));
    equal(past.place, { page: 8, size: JOURNAL_PAGE });
    equal(past.posted.map((line) => line.id), every.slice(400).map((line) => line.id));

    // The lines of a draft are the first rows of the first page, and the
    // posted lines follow them over the pages with none left out.
    const draft = findTransaction(createTransaction("2026-12-02"));

    saveTransaction({ ...draft, memo: `${MEMO} draft` });

    for (const debitCents of [900, 0]) {
      journal.view({ transactionId: draft.id }).insert({
        id: crypto.randomUUID(),
        reference: draft.reference,
        postedOn: "2026-12-02",
        memo: `${MEMO} draft`,
        status: TransactionStatus.Draft,
        accountId: idOf("1010"),
        debitCents,
        creditCents: 900 - debitCents,
        createdAt: new Date(),
      });
    }

    const first = journalLoad(request({ q: MEMO, size: "10" }), {} as Response);
    const second = journalLoad(request({ q: MEMO, size: "10", page: "2" }), {} as Response);
    const last = journalLoad(request({ q: MEMO, size: "10", page: "999" }), {} as Response);

    equal(first.posted.map((line) => line.id), every.slice(0, 8).map((line) => line.id));
    equal(second.posted.map((line) => line.id), every.slice(8, 18).map((line) => line.id));
    equal(last.place, { page: 45, size: 10 });
    equal(last.posted.map((line) => line.id), every.slice(448).map((line) => line.id));

    const firstPage = new Journal({ data: first, links: LINKS }).toHtml();
    const secondPage = new Journal({ data: second, links: LINKS }).toHtml();

    assert(firstPage.includes(`${MEMO} draft`), "the first page does not show the draft's lines");
    assert(firstPage.includes("1-10 of 452"), "the pager does not count the draft's lines");
    assert(!secondPage.includes(`${MEMO} draft`), "the second page shows the draft's lines");

    equal(strayLinks(page), [], "every link of the journal comes from its links");

    // A narrowed journal is the way back from a transaction it opens, and
    // the page it was itself opened from is its own way back.
    const asked = {
      originalUrl: `/served/journal?q=${MEMO}`,
      params: {},
      query: { q: MEMO, back: "/served/statements", backText: "Statements" },
    } as unknown as Request;

    const narrowed = new Journal({ data: journalLoad(asked, {} as Response), links: LINKS }).toHtml();
    const reference = data.posted[0].reference;

    assert(
      narrowed.includes(`${LINKS.transaction(reference)}?back=%2Fserved%2Fjournal%3Fq%3D${MEMO}&amp;backText=Journal`),
      "a transaction opened from a narrowed journal does not come back to it",
    );
    assert(narrowed.includes("href='/served/statements'"), "the journal does not go back to the page it was opened from");
    equal(strayLinks(narrowed, "/served/statements"), [], "every other link of the journal comes from its links");

    assert(page.includes("450 entries"), "the total of the filter is not shown");
    assert(page.length < 900_000, `the page is ${page.length} characters`);

    const none = new Journal({
      data: journalLoad(request({ q: "no-such-entry-anywhere" }), {} as Response),
      links: LINKS,
    }).toHtml();

    assert(none.includes("No entries match."), "a search with no match is not named");
    assert(!none.includes("No entries yet"), "a search with no match reads as an empty journal");
  });

  test("the page of a posted transaction is read only and offers to reverse it, and a draft's offers to post it", () => {
    openLedger(BOOKS);

    const id = post({
      postedOn: "2026-12-02",
      memo: `${MEMO} to reverse`,
      lines: [
        { code: "1010", debitCents: 500, creditCents: 0 },
        { code: "4000", debitCents: 0, creditCents: 500 },
      ],
    });

    const posted = journalWindow(parseFilter({ q: `${MEMO} to reverse` }))[0].reference;
    const opened = { back: "/served/accounts/1010?page=2", backText: "Stripe Balance" };

    const page = new Transaction({
      data: transactionLoad(request(opened, { reference: posted }), {} as Response),
      links: LINKS,
    }).toHtml();

    assert(page.includes("href='/served/accounts/1010?page=2'"), "the page does not go back to where it was opened from");
    assert(page.includes("Stripe Balance"), "the link back does not say where it goes");
    equal(strayLinks(page, "/served/accounts/1010"), [], "every other link of the page comes from its links");

    assert(page.includes("Reverse and re-enter"), "a posted transaction cannot be reversed from its page");
    assert(!page.includes("Add entry"), "a posted transaction offers to add an entry");
    assert(!page.includes("Delete draft"), "a posted transaction offers to delete it");

    reverse(id);

    const reversed = new Transaction({
      data: transactionLoad(request({}, { reference: posted }), {} as Response),
      links: LINKS,
    }).toHtml();

    assert(reversed.includes("Reversed by"), "the reversal is not named");
    assert(reversed.includes(`href='${LINKS.transaction("TX-")}`), "the reversal does not link to its page");
    equal(strayLinks(reversed), [], "every link of the page comes from its links");
    assert(!reversed.includes("Reverse and re-enter"), "a reversed transaction offers to reverse it again");

    const draft = createTransaction("2026-12-02");
    const draftPage = new Transaction({
      data: transactionLoad(request({}, { reference: draft }), {} as Response),
      links: LINKS,
    }).toHtml();

    assert(draftPage.includes("Delete draft"), "a draft cannot be deleted from its page");
    assert(draftPage.includes("Add entry"), "a draft has no row to add an entry");
    assert(!draftPage.includes("Reverse and re-enter"), "a draft offers to reverse it");
  });

  test("the export is every posted line of a filter as a CSV file, in the order of the journal", () => {
    openLedger(BOOKS);

    const posted = postSales();

    post({
      postedOn: "2026-12-30",
      memo: `${MEMO} "quoted", with a comma`,
      lines: [
        { code: "1010", debitCents: 123456, creditCents: 0 },
        { code: "4000", debitCents: 0, creditCents: 123456 },
      ],
    });

    const filter = parseFilter({ q: MEMO });
    const lines = journalExport(filter).split("\r\n");
    const every = everyPage({ q: MEMO }).flat();
    const bank = listAccounts().find((account) => account.code === "1010")!.name;
    const sales = listAccounts().find((account) => account.code === "4000")!.name;

    // A header, a line for each entry, and a line break after the last one.
    equal(lines.length, posted + 2 + 2);
    equal(lines[0], "Date,Ref,Memo,Account,Amount");
    equal(lines[lines.length - 1], "");

    // The newest entry first: its debit, then its credit. Each account went up.
    const reference = every[0].reference;

    equal(lines[1], `2026-12-30,"${reference}","${MEMO} ""quoted"", with a comma","${bank}",1234.56`);
    equal(lines[2], `2026-12-30,"${reference}","${MEMO} ""quoted"", with a comma","${sales}",1234.56`);
    equal(lines.slice(1, -1).map((line) => line.split(",")[1]), every.map((line) => `"${line.reference}"`));

    // A draft's lines are not in it, and the filter narrows it.
    const draft = findTransaction(createTransaction("2026-12-31"));

    saveTransaction({ ...draft, memo: `${MEMO} draft` });
    equal(journalExport(filter).split("\r\n").length, lines.length);
    equal(journalExport(parseFilter({ q: MEMO, account: "2000" })).split("\r\n").length, 150 + 2);
    equal(journalExport(parseFilter({ q: "no-such-entry-anywhere" })), "Date,Ref,Memo,Account,Amount\r\n");

    // With the equation columns an amount is in the column of its account,
    // and a credit to a liability adds to its side.
    const effect = journalExport(parseFilter({ q: MEMO, effect: "1" })).split("\r\n");
    const owed = journalExport(parseFilter({ q: MEMO, effect: "1", account: "2000" })).split("\r\n");

    equal(effect[0], "Date,Ref,Memo,Account,Assets,Liabilities,Equity");
    assert(effect[1].endsWith(`"${bank}",1234.56,,`), `an asset is not in the assets column: ${effect[1]}`);
    assert(effect[2].endsWith(`"${sales}",,,1234.56`), `income is not in the equity column: ${effect[2]}`);
    assert(owed[1].endsWith(",,10.00,"), `a liability is not in the liabilities column: ${owed[1]}`);
  });

});
