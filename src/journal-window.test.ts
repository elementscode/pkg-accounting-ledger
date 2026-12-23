import { Request, Response, test, assert, equal } from "@elements/app";
import { noFilter, parseFilter } from "./filter";
import { JournalLine, TransactionStatus } from "./models";
import journalLoad from "./pages/journal";
import { Journal } from "./pages/journal/template";
import transactionLoad from "./pages/transaction";
import { Transaction } from "./pages/transaction/template";
import {
  JOURNAL_PAGE,
  createTransaction,
  findTransaction,
  journal,
  journalTotals,
  journalWindow,
  post,
  reverse,
} from "./services";
import { BOOKS, idOf, openLedger } from "./test-books";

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
  let next = "";

  do {
    const page = journalWindow(filter, next);

    pages.push(page.lines);
    next = page.next;
  } while (next !== "");

  return pages;
}

test("journal window", () => {
  test("the pages of the journal hold every posted line once, newest first, in the same order each time", () => {
    openLedger(BOOKS);

    const posted = postSales();
    const pages = everyPage({ q: MEMO });
    const lines = pages.flat();

    equal(lines.length, posted);
    equal(pages.map((page) => page.length), [JOURNAL_PAGE, JOURNAL_PAGE, 50]);
    equal(new Set(lines.map((line) => line.id)).size, posted);

    const key = (line: JournalLine) => `${line.postedOn}|${line.transactionId}|${line.id}`;
    const sorted = [...lines].sort((a, b) => (key(a) < key(b) ? 1 : -1));

    equal(lines.map(key), sorted.map(key));
    equal(everyPage({ q: MEMO }).flat().map(key), lines.map(key));
    equal(lines.every((line) => line.status === TransactionStatus.Posted), true);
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

    equal(journalWindow(filter).lines.length, 2);
    equal(journalTotals(filter), { entries: 2, transactions: 1, debitCents: 500, creditCents: 500 });
    equal(journalWindow(noFilter()).lines.some((line) => line.transactionId === draft.id), false);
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

    const one = journalWindow(parseFilter({ q: `${MEMO} sale 7` })).lines[0];

    equal(search(one.reference).transactions >= 1, true);
  });

  test("the journal page holds one page of posted lines however many are posted, and says when nothing matches", () => {
    openLedger(BOOKS);
    postSales();

    const data = journalLoad(request({ q: MEMO }), {} as Response);

    equal(data.posted.lines.length, JOURNAL_PAGE);
    equal(data.totals.entries, 450);

    const page = new Journal({ data }).toHtml();

    assert(page.includes("Load older entries"), "the page has no way to load older entries");
    assert(page.includes("450 entries"), "the total of the filter is not shown");
    assert(page.length < 900_000, `the page is ${page.length} characters`);

    const none = new Journal({ data: journalLoad(request({ q: "no-such-entry-anywhere" }), {} as Response) }).toHtml();

    assert(none.includes("No entries match."), "a search with no match is not named");
    assert(!none.includes("No entries yet"), "a search with no match reads as an empty journal");
    assert(!none.includes("Load older entries"), "an empty page offers older entries");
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

    const posted = journalWindow(parseFilter({ q: `${MEMO} to reverse` })).lines[0].reference;
    const page = new Transaction({ data: transactionLoad(request({}, { reference: posted }), {} as Response) }).toHtml();

    assert(page.includes("Reverse and re-enter"), "a posted transaction cannot be reversed from its page");
    assert(!page.includes("Add entry"), "a posted transaction offers to add an entry");
    assert(!page.includes("Delete draft"), "a posted transaction offers to delete it");

    reverse(id);

    const reversed = new Transaction({ data: transactionLoad(request({}, { reference: posted }), {} as Response) }).toHtml();

    assert(reversed.includes("Reversed by"), "the reversal is not named");
    assert(!reversed.includes("Reverse and re-enter"), "a reversed transaction offers to reverse it again");

    const draft = createTransaction("2026-12-02");
    const draftPage = new Transaction({ data: transactionLoad(request({}, { reference: draft }), {} as Response) }).toHtml();

    assert(draftPage.includes("Delete draft"), "a draft cannot be deleted from its page");
    assert(draftPage.includes("Add entry"), "a draft has no row to add an entry");
    assert(!draftPage.includes("Reverse and re-enter"), "a draft offers to reverse it");
  });
});
