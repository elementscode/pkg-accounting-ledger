import { ForbiddenError, ValidationError, assert, db, equal, test, throws } from "@elements/app";
import { parseEquationFilter, refreshEquation, EquationFilter } from "./equation";
import { noFilter, ownPage } from "./filter";
import {
  addRules,
  approveAtOrAbove,
  approveImport,
  importTransaction,
  listPendingImports,
  listRules,
  saveRule,
} from "./imports";
import {
  Account,
  AccountKind,
  AccountingLedgerAction,
  Classification,
  FIRST_BOOK_DAY,
  ImportOutcome,
  ImportStatus,
  ImportedTransaction,
  JournalFilter,
  LAST_BOOK_DAY,
  isBookDay,
} from "./models";
import transactionLoad from "./pages/transaction";
import {
  addAccounts,
  findAccount,
  journalExport,
  journalPage,
  ledgerBalance,
  listAccounts,
  post,
  saveAccount,
  saveChart,
} from "./services";
import { periodChoicesWithin } from "./statement-rows";
import { RESPONSE, request } from "./test-chart";
import { configure } from "./test-configure";
import { verify } from "./verify";

/*
 * One test for each finding of the security audits of 2026-12-24, named by
 * the finding. Each failed on the code before its fix.
 */

const CHART = [
  { code: "1010", name: "Checking", kind: AccountKind.Asset },
  { code: "1020", name: "Savings", kind: AccountKind.Asset },
  { code: "3000", name: "Owner's Capital", kind: AccountKind.Equity },
  { code: "3100", name: "Owner's Draws", kind: AccountKind.Equity },
  { code: "4000", name: "Subscriptions", kind: AccountKind.Income },
  { code: "6120", name: "Cloud Hosting", kind: AccountKind.Expense },
  { code: "6200", name: "Software", kind: AccountKind.Expense },
];

type Classify = (transaction: ImportedTransaction, accounts: Account[]) => Classification;

/* A classify hook that suggests the account with a code. */
function suggests(code: string): Classify {
  return (transaction, accounts) => ({
    accountId: accounts.find((account) => account.code === code)?.id ?? "",
    confidence: 0.97,
    reason: "Suggested",
  });
}

/* Sets the ledger up with a hook that allows every action but those given. */
function setUp(classify?: Classify, refused: AccountingLedgerAction[] = []): void {
  configure({}, { authorize: (action) => !refused.includes(action), classify });
  addAccounts(CHART);
}

function bank(sourceId: string, description: string, amountCents: number, postedOn: string = "2026-12-14"): ImportedTransaction {
  return { source: "bank", sourceId, postedOn, description, amountCents, cashAccountCode: "1010" };
}

/* The message of what a call throws. */
function refusal(call: () => unknown): string {
  return (throws(call) as Error).message;
}

function sale(memo: string, postedOn: string = "2026-12-14"): string {
  return post({
    postedOn,
    memo,
    lines: [
      { code: "1010", debitCents: 5000, creditCents: 0 },
      { code: "4000", debitCents: 0, creditCents: 5000 },
    ],
  });
}

test("audit", () => {
  test("h3: an approval to another account needs ManageRules, and without it posts nothing and saves no rule", () => {
    setUp(suggests("6120"), [AccountingLedgerAction.ManageRules]);

    const waiting = importTransaction(bank("H3-1", "AWS Monthly Bill", -89983)).importId as string;
    const err = throws(() => approveImport(waiting, { accountId: findAccount("6200").id, pattern: "a" }));

    assert(err instanceof ForbiddenError, `the approval threw ${err}`);
    equal(listRules().length, 0);
    equal(listPendingImports()[0].status, ImportStatus.Review);
    equal(ledgerBalance("6200", "2026-12-31"), 0);

    // What was suggested is approved with Approve alone, and saves no rule.
    equal(approveImport(waiting).rule, undefined);
    equal(ledgerBalance("6120", "2026-12-31"), 89983);
    equal(listRules().length, 0);
  });

  test("h3: an approval never points a rule that exists at another account", () => {
    setUp(suggests("6120"));

    const hosting = saveRule({ pattern: "Monthly", accountId: findAccount("6120").id });
    const waiting = importTransaction(bank("H3-2", "Yearly licence", -5000)).importId as string;
    const approved = approveImport(waiting, { accountId: findAccount("6200").id, pattern: "MONTHLY" });

    equal(approved.rule, undefined);
    equal(listRules().map((rule) => [rule.id, rule.pattern, rule.accountId]), [[hosting.id, "Monthly", hosting.accountId]]);
    equal(ledgerBalance("6200", "2026-12-31"), 5000);
  });

  test("m9: saveChart returns the chart, so it asks for Read before it writes", () => {
    setUp(undefined, [AccountingLedgerAction.Read]);

    const before = listAccounts().length;
    const err = throws(() => saveChart([{ code: "6990", name: "Other", kind: AccountKind.Expense }]));

    assert(err instanceof ForbiddenError, `saveChart threw ${err}`);
    equal(listAccounts().length, before);
  });

  test("l1: the page to go back to is a path of this app, also after a browser has read it", () => {
    const refused = [
      "/%09/evil.example",
      "/\t/evil.example",
      "/\n/evil.example",
      "/\r/evil.example",
      "//evil.example",
      "/%2Fevil.example",
      "/%2F%2Fevil.example",
      "/\\evil.example",
      "/%5Cevil.example",
      "/ /evil.example",
      "/.evil.example",
      "/@evil.example",
      "https://evil.example",
      "javascript:alert(1)",
      "evil.example",
      "/books?q=%",
      "",
    ];

    for (const address of refused) {
      equal([address, ownPage(address)], [address, ""]);
    }

    const kept = ["/", "/books/journal", "/books/journal?account=1000&q=a%20b#list", "/?page=2", "/#top", "/2026/books"];

    for (const address of kept) {
      equal(ownPage(address), address);
    }

    setUp();

    const id = sale("Back link");
    const reference = db.query<{ reference: string }>`
      select reference
      from accountingLedger.transactions
      where id = ${id}
    `.firstOrThrow().reference;

    equal(transactionLoad(request({ back: "/\t/evil.example" }, { reference }), RESPONSE).back, "");
    equal(transactionLoad(request({ back: "/books/journal" }, { reference }), RESPONSE).back, "/books/journal");
  });

  test("l2: the export puts a ' before a text a spreadsheet would run, also after spaces, a tab or a carriage return", () => {
    setUp();

    const memos = ["=1+1", " =1+1", "   +1", "\t=1+1", "\r=1+1", " \t@sum", "-1", "@sum", "Plain - text", "a=b"];

    for (const memo of memos) {
      sale(memo);
    }

    const file = journalExport(noFilter());

    for (const memo of memos.slice(0, 8)) {
      assert(file.includes(`,"'${memo}",`), `${JSON.stringify(memo)} has no ' before it`);
    }

    for (const memo of memos.slice(8)) {
      assert(file.includes(`,"${memo}",`), `${JSON.stringify(memo)} was changed`);
    }
  });

  test("ledger 10: an import is never approved against its own cash account", () => {
    setUp(suggests("6120"));

    const waiting = importTransaction(bank("L10-1", "Transfer to savings", -70000)).importId as string;

    equal(refusal(() => approveImport(waiting, { accountId: findAccount("1010").id, pattern: "Transfer" })), "Pick an account.");
    equal(listRules().length, 0);
    equal(listPendingImports()[0].status, ImportStatus.Review);
    equal(ledgerBalance("1010", "2026-12-31"), 0);
  });

  test("ledger 10: a rule or a suggestion that names the import's own cash account posts nothing", () => {
    setUp(suggests("1010"));
    addRules([{ pattern: "Transfer", code: "1010" }]);

    const result = importTransaction(bank("L10-2", "Transfer to savings", -70000));
    const waiting = listPendingImports();

    equal(result.status, ImportOutcome.Review);
    equal(waiting.length, 1);
    equal(waiting[0].accountId, null);
    equal(approveAtOrAbove(0).length, 0);
    equal(ledgerBalance("1010", "2026-12-31"), 0);
  });

  test("ledger 10: the database refuses an import posted to its own cash account, and verify() finds one", () => {
    setUp();

    const cash = findAccount("1010").id;
    const waiting = importTransaction(bank("L10-3", "Transfer to savings", 70000)).importId as string;

    const transactionId = post({
      postedOn: "2026-12-14",
      memo: "Transfer to savings",
      source: "bank",
      sourceId: "L10-3",
      lines: [
        { code: "1010", debitCents: 70000, creditCents: 0 },
        { code: "1020", debitCents: 0, creditCents: 70000 },
      ],
    });

    function markPosted(): void {
      db.query`
        update accountingLedger.imports
        set
          status = 'posted',
          accountId = ${cash},
          transactionId = ${transactionId}
        where id = ${waiting}
      `;
    }

    const refused = refusal(() => db.tx(markPosted));

    assert(refused.includes("cannot be posted to its own cash account"), `the database said "${refused}"`);
    equal(verify().checks.find((check) => check.id === "imports")?.ok, true);

    // With the triggers switched off, as a database owner can, the row is
    // written, and the check of the books names it.
    db.query`set local session_replication_role = replica`;
    markPosted();
    db.query`set local session_replication_role = origin`;

    const check = verify().checks.find((each) => each.id === "imports");

    equal(check?.ok, false);
    equal(check?.ids, ["bank L10-3"]);
  });

  test("ledger 11: an equity account with entries stays on its side of 3900, which the statements read its place from", () => {
    setUp();

    post({
      postedOn: "2026-12-01",
      memo: "Owner's capital",
      lines: [
        { code: "1010", debitCents: 100000, creditCents: 0 },
        { code: "3000", debitCents: 0, creditCents: 100000 },
      ],
    });

    const capital = findAccount("3000");
    const refused = refusal(() => saveAccount({ ...capital, code: "3950" }));

    assert(refused.includes("has entries"), `the change of code said "${refused}"`);
    equal(findAccount("3000").id, capital.id);

    // The same side of 3900 is a change of name only, and an account with
    // no entry moves freely.
    equal(saveAccount({ ...capital, code: "3050" }).code, "3050");
    equal(saveAccount({ ...findAccount("3100"), code: "3960" }).code, "3960");
  });

  test("ledger 12: a day is a day of the calendar from 1900-01-01 to 2199-12-31, in the code and in the database", () => {
    setUp();

    equal([FIRST_BOOK_DAY, LAST_BOOK_DAY], ["1900-01-01", "2199-12-31"]);

    const bad = ["0001-01-01", "1899-12-31", "2200-01-01", "9999-12-31", "2026-02-30", "2026-13-01", "2026-00-10", "2026-12-1", "", "2026-12-14 "];

    for (const day of bad) {
      equal([day, isBookDay(day)], [day, false]);
      equal(refusal(() => sale("Bad day", day)), "A date is written as a calendar day, such as 2026-12-14.");
      equal(refusal(() => importTransaction(bank(`L12-${day}`, "Bad day", -100, day))), "postedOn is a calendar day, such as 2026-12-14.");
    }

    for (const day of ["1900-01-01", "2024-02-29", "2199-12-31"]) {
      equal([day, isBookDay(day)], [day, true]);
      equal(typeof sale("Good day", day), "string");
    }

    equal(isBookDay(20261214), false);
    equal(isBookDay("2".repeat(200000)), false);

    const stored = refusal(() => db.tx(() => {
      db.query`
        insert into accountingLedger.transactions (
          postedOn,
          memo,
          status
        ) values (
          '0001-01-01',
          'Typed into a shell',
          'draft'
        )
      `;
    }));

    assert(stored.includes("transactions_posted_on_range"), `the database said "${stored}"`);

    const cash = findAccount("1010").id;

    const imported = refusal(() => db.tx(() => {
      db.query`
        insert into accountingLedger.imports (
          source,
          sourceId,
          postedOn,
          description,
          amountCents,
          cashAccountId
        ) values (
          'bank',
          'L12-shell',
          '9999-12-31',
          'Typed into a shell',
          -100,
          ${cash}
        )
      `;
    }));

    assert(imported.includes("imports_posted_on_range"), `the database said "${imported}"`);
  });

  test("ledger 12: the list of periods has an end whatever two days it is given", () => {
    const months = periodChoicesWithin({ from: "0001-01-01", to: "9999-12-31" }, "month");

    equal(months.length, 300 * 12);
    equal(periodChoicesWithin({ from: "0001-01-01", to: "9999-12-31" }, "quarter").length, 300 * 4);
    equal(periodChoicesWithin({ from: "2026-11-15", to: "2027-01-02" }, "month").map((choice) => choice.id), ["2026-11", "2026-12", "2027-01"]);
  });

  test("ledger 14: refreshEquation reads the filter a browser sends the way the page's load reads its address", () => {
    setUp();
    sale("Equation", "2026-12-14");

    const sent = {
      from: "0001-01-01",
      to: "not a day",
      account: "1010; drop",
      search: "a".repeat(5000),
      view: "wide",
      page: -3,
    } as unknown as EquationFilter;

    const read = refreshEquation(sent, true).filter;

    equal(read, parseEquationFilter({ from: "", account: "", q: "a".repeat(5000), page: 1 }, "2026-12-14"));
    equal([read.from, read.to, read.account, read.search.length, read.view, read.page], ["", "2026-12-14", "", 100, "basic", 1]);

    // A filter the page itself sends is read as it is.
    const own = parseEquationFilter({ from: "2026-12-01", to: "2026-12-31", account: "1010", q: "Equation", view: "expanded" }, "2026-12-14");
    const again = refreshEquation(own, false);

    equal(again.filter, own);
    equal(again.sheet.rows.map((row) => row.memo), ["Equation"]);
    equal(refreshEquation(null as unknown as EquationFilter, true).filter.view, "basic");
  });

  test("the journal's two rpcs read the filter a browser sends the way the page's load reads its address", () => {
    setUp();
    sale("Journal filter");

    const sent = {
      account: "1010; drop",
      kinds: ["income", "no such kind"],
      from: "0001-01-01",
      to: "not a day",
      search: 12345,
      effect: "yes",
    } as unknown as JournalFilter;

    const page = journalPage(sent, 0, 10);

    equal(page.totals.entries, 0);
    equal(journalPage({ ...noFilter(), kinds: ["income", "no such kind"] }, 0, 10).lines.map((line) => line.memo), ["Journal filter"]);
    equal(journalPage({ ...noFilter(), search: `  ${"a".repeat(5000)}` }, 0, 10).totals.entries, 0);
    equal(journalPage(null as unknown as JournalFilter, 0, 10).totals.entries, 2);
    equal(journalExport(sent), "Date,Ref,Memo,Account,Amount\r\n");
  });

  test("ledger 16: approveAtOrAbove takes a confidence from 0 to 1 and nothing else", () => {
    setUp(suggests("6120"));
    importTransaction(bank("L16-1", "AWS Monthly Bill", -89983));

    for (const confidence of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, "0.9", null, undefined]) {
      const err = throws(() => approveAtOrAbove(confidence as number));

      assert(err instanceof ValidationError, `${String(confidence)} threw ${err}`);
      equal(err.message, "A confidence is a number from 0 to 1.");
    }

    equal(listPendingImports().length, 1);
    equal(approveAtOrAbove(0.9).length, 1);
  });
});
