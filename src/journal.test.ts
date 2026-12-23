import { test, assert, equal, db } from "@elements/app";
import { listAccounts, journal } from "./services";
import { JournalLine, TransactionStatus, imbalances, toCents, toDisplay, toDollars } from "./models";
import {
  filterSubject,
  filteredLines,
  filteredTotalCents,
  addressOf,
  backTo,
  journalQuery,
  parseFilter,
  searchAsked,
  setSubject,
  subjectOf,
  subjectOptions,
} from "./filter";
import { seedChart } from "./test-chart";

function accountId(code: string): string {
  const account = listAccounts().find((each) => each.code === code);

  if (!account) {
    throw new Error(`no account ${code}`);
  }

  return account.id;
}

function newLine(transactionId: string, code: string, debitCents: number, creditCents: number) {
  return {
    transactionId,
    reference: "",
    postedOn: "2026-12-18",
    memo: "Stripe sale",
    accountId: accountId(code),
    debitCents,
    creditCents,
    createdAt: new Date(),
  };
}

test("journal", () => {
  test("two lines with one transaction id share a numbered transaction", () => {
    seedChart();

    const view = journal.view({ status: TransactionStatus.Draft });
    const transactionId = crypto.randomUUID();

    const debit = view.insert(newLine(transactionId, "1050", 10800, 0));
    const credit = view.insert(newLine(transactionId, "4000", 0, 10800));

    equal(debit.reference, credit.reference);
    assert(debit.reference.startsWith("TX-"), "no reference from the sequence");
    equal(debit.postedOn, "2026-12-18");
    equal(credit.creditCents, 10800);

    const count = db.query<{ count: number }>`
      select count(*)
      from accountingLedger.transactions
      where id = ${transactionId}
    `.firstOrThrow().count;

    equal(count, 1);
  });

  test("a line comes back in whole cents", () => {
    seedChart();

    const view = journal.view({ status: TransactionStatus.Draft });
    const line = view.insert(newLine(crypto.randomUUID(), "1000", 343, 0));

    equal(line.debitCents, 343);
    equal(line.creditCents, 0);
    assert(Number.isInteger(line.debitCents), "not a whole number of cents");
  });

  test("a fraction of a cent is refused", () => {
    seedChart();

    const view = journal.view({ status: TransactionStatus.Draft });
    let refused = "";

    try {
      view.insert(newLine(crypto.randomUUID(), "1000", 10.5, 0));
    } catch (err) {
      refused = (err as Error).message;
    }

    equal(refused, "An amount must be a whole number of cents.");
  });

  test("a line that is a debit and a credit is refused", () => {
    seedChart();

    const view = journal.view({ status: TransactionStatus.Draft });
    const line = view.insert(newLine(crypto.randomUUID(), "1000", 5000, 0));
    let refused = "";

    try {
      view.update({ ...line, creditCents: 7500 });
    } catch (err) {
      refused = (err as Error).message;
    }

    equal(refused, "A line is a debit or a credit, not both.");
  });

  test("editing the memo of a line changes its transaction", () => {
    seedChart();

    const view = journal.view({ status: TransactionStatus.Draft });
    const transactionId = crypto.randomUUID();
    const first = view.insert(newLine(transactionId, "1000", 2000, 0));

    view.insert(newLine(transactionId, "4000", 0, 2000));
    view.update({ ...first, memo: "Renamed", postedOn: new Date("2026-12-24T00:00:00Z") });

    const stored = db.query<{ memo: string; postedOn: string }>`
      select
        memo,
        postedOn::text as postedOn
      from accountingLedger.transactions
      where id = ${transactionId}
    `.firstOrThrow();

    equal(stored.memo, "Renamed");
    equal(stored.postedOn, "2026-12-24");
  });

  test("a transaction keeps its reference when its last line is deleted", () => {
    seedChart();

    const view = journal.view({ status: TransactionStatus.Draft });
    const transactionId = crypto.randomUUID();
    const line = view.insert(newLine(transactionId, "1000", 2000, 0));

    view.delete(line);

    const kept = db.query<{ reference: string }>`
      select reference
      from accountingLedger.transactions
      where id = ${transactionId}
    `.firstOrThrow();

    equal(kept.reference, line.reference);
  });

  test("imbalances reports a transaction whose lines do not balance", () => {
    seedChart();

    const lines = [
      { transactionId: "a", debitCents: 1010, creditCents: 0 },
      { transactionId: "a", debitCents: 0, creditCents: 1010 },
      { transactionId: "b", debitCents: 500, creditCents: 0 },
    ] as JournalLine[];

    const off = imbalances(lines);

    equal(off.get("a"), 0);
    equal(off.get("b"), 500);
  });

  test("cents add exactly where dollars do not", () => {
    seedChart();

    equal(toCents(0.1) + toCents(0.2), toCents(0.3));
    assert(0.1 + 0.2 !== 0.3, "floating point added exactly");
    equal(toDollars(343), 3.43);
  });

  test("a grid row shows a line's cents as dollars", () => {
    seedChart();

    const accounts = listAccounts();
    const fee = toDisplay(accounts, newLine("t", "5100", 343, 0) as JournalLine);
    const sale = toDisplay(accounts, newLine("t", "4000", 0, 10000) as JournalLine);

    equal(fee.amount, 3.43);
    equal(fee.equity, -3.43);
    equal(fee.assets, null);
    equal(fee.net, 3.43);
    equal(sale.amount, 100);
    equal(sale.equity, 100);
    equal(sale.net, -100);
  });

  test("text typed into the search box asks the server unless the server was asked for it last", () => {
    equal(searchAsked(null, "TX-1200"), "TX-1200");
    equal(searchAsked(null, ""), "");
    equal(searchAsked("TX-1200", "TX-1200"), null);
    equal(searchAsked("TX-1200", "  TX-1200 "), null);
    equal(searchAsked("TX-1200", "TX-12"), "TX-12");
    equal(searchAsked("TX-1200", ""), "");
    equal(searchAsked("", " rent "), "rent");
    equal(searchAsked(null, "x".repeat(120))?.length, 100);
  });

  test("a journal query carries a filter, names no path, and reads back as the same filter", () => {
    seedChart();

    const query = journalQuery({ account: "4000", from: "2026-04-01", to: "2026-06-30" });

    equal(query, "?account=4000&from=2026-04-01&to=2026-06-30");
    equal(journalQuery({ kinds: ["income", "cogs"] }), "?kinds=income,cogs");
    equal(journalQuery({}), "");

    const filter = parseFilter({ account: "4000", from: "2026-04-01", to: "nonsense", kinds: "income,bogus" });

    equal(filter.account, "4000");
    equal(filter.from, "2026-04-01");
    equal(filter.to, "");
    equal(filter.kinds.join(","), "income");
  });

  test("the accounts select holds a filter's account or kinds as one value", () => {
    seedChart();

    const accounts = listAccounts();
    const filter = parseFilter({ account: "4000" });

    equal(subjectOf(filter), "account:4000");

    setSubject(filter, "kinds:cash");

    equal(filter.account, "");
    equal(filter.kinds.join(","), "cash");
    equal(subjectOf(filter), "kinds:cash");

    setSubject(filter, "");

    equal(subjectOf(filter), "");

    const labels = subjectOptions(accounts, filter).map((option) => option.label);

    equal(labels[0], "Every account");
    assert(labels.includes("Net income"), "no net income group");
    assert(labels.includes("Shop Labor"), "no account");

    // A link can ask for kinds no group names. The select lists it so it can show it.
    const odd = parseFilter({ kinds: "income,cogs" });

    assert(subjectOptions(accounts, odd).some((option) => option.value === "kinds:income,cogs"), "not listed");
  });

  test("a journal query carries the page to go back to with its words, and only a page of this app", () => {
    seedChart();

    const back = backTo("/statements?span=quarter&period=2026-Q2", "Statements", "income-title");
    const query = journalQuery({ account: "5000", back: back?.href, backText: back?.text });

    equal(
      query,
      "?account=5000&back=%2Fstatements%3Fspan%3Dquarter%26period%3D2026-Q2%23income-title&backText=Statements",
    );
    equal(parseFilter({ back: "/statements", backText: " Statements " }).backText, "Statements");
    equal(parseFilter({ back: "/statements" }).backText, "");
    equal(parseFilter({ backText: "x".repeat(90) }).backText.length, 60);
    equal(backTo("", "Statements"), undefined, "a page whose address is not known offers no way back");
    equal(addressOf({ originalUrl: "/b/ledger/journal?account=4000" }), "/b/ledger/journal?account=4000");
    equal(addressOf({ originalUrl: "https://example.com/" }), "");
    equal(addressOf({}), "");
    equal(parseFilter({ back: "/statements?span=quarter&period=2026-Q2#income-title" }).back,
      "/statements?span=quarter&period=2026-Q2#income-title");
    equal(parseFilter({ back: "/" }).back, "/");
    equal(parseFilter({ back: "https://example.com/" }).back, "");
    equal(parseFilter({ back: "//example.com" }).back, "");
  });

  test("a filter shows the entries of its accounts in its days, and their total", () => {
    seedChart();

    const accounts = listAccounts();

    const lines = [
      { ...newLine("a", "4000", 0, 10000), postedOn: "2026-03-31" },
      { ...newLine("b", "4000", 0, 30000), postedOn: "2026-04-01" },
      { ...newLine("b", "5100", 900, 0), postedOn: "2026-04-01" },
      { ...newLine("b", "1050", 29100, 0), postedOn: "2026-04-01" },
      { ...newLine("c", "1000", 0, 5000), postedOn: "2026-07-01" },
    ] as JournalLine[];

    const sales = parseFilter({ account: "4000", from: "2026-04-01", to: "2026-06-30" });

    equal(filteredLines(accounts, lines, sales).length, 1);
    equal(filteredTotalCents(accounts, lines, sales), 30000);
    equal(filterSubject(accounts, sales), "Shop Labor");

    const netIncome = parseFilter({ kinds: "income,cogs,expense", from: "2026-04-01", to: "2026-06-30" });

    equal(filteredLines(accounts, lines, netIncome).length, 2);
    equal(filteredTotalCents(accounts, lines, netIncome), 29100);
    equal(filterSubject(accounts, netIncome), "Revenue, cost of sales, operating costs");

    const cash = parseFilter({ kinds: "cash" });

    equal(filteredLines(accounts, lines, cash).length, 2);
    equal(filteredTotalCents(accounts, lines, cash), 24100);
    equal(filteredLines(accounts, lines, parseFilter({})).length, 5);
  });
});
