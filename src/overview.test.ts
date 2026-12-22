import { test, assert, equal } from "@elements/app";
import { JournalLine } from "./models";
import { journal, listAccounts } from "./services";
import { headline, money, recentTransactions, transactionCount } from "./overview";
import { Overview } from "./pages/overview/template";
import { seedChart } from "./test-chart";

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

    equal(money(-224500), "($2,245.00)");
    equal(headline(-58949196), "($589,492)");
    equal(headline(201914804), "$2,019,148");
  });

  test("the overview links to the journal and the statements", () => {
    seedChart();

    const page = new Overview({
      data: { title: "Ledger", path: "/books", accounts: listAccounts(), journal: journal.view() },
    }).toHtml();

    assert(page.includes("href='/books/journal'"), "no link to the journal");
    assert(page.includes("/books/statements"), "no link to the statements");
    assert(page.includes("Net income"), "no net income");
  });
});
