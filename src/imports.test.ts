import { test, assert, equal } from "@elements/app";
import { configure } from "./test-configure";
import { effectOfTransaction } from "./equation";
import { LINKS, strayLinks } from "./test-links";
import {
  REVIEW_PAGE,
  RULES_PAGE,
  addRules,
  approveAtOrAbove,
  approveImport,
  approveImports,
  classifyPending,
  importTransaction,
  importTransactions,
  listPendingImports,
  listPendingImportsPage,
  listRules,
  listRulesPage,
  matchRule,
  saveRule,
} from "./imports";
import {
  Account,
  AccountKind,
  Classification,
  ImportOutcome,
  ImportStatus,
  ImportedTransaction,
} from "./models";
import { derivePattern } from "./patterns";
import { addAccounts, findAccount, ledgerBalance, listAccounts } from "./services";
import { Review } from "./pages/review/template";
import { Rules } from "./pages/rules/template";

const CHART = [
  { code: "1010", name: "Checking", kind: AccountKind.Asset },
  { code: "4000", name: "Subscriptions", kind: AccountKind.Income },
  { code: "6120", name: "Cloud Hosting", kind: AccountKind.Expense },
  { code: "6200", name: "Software", kind: AccountKind.Expense },
];

/* What the classify hook was asked, so a test can tell whether it ran. */
let asked: string[] = [];

function bank(sourceId: string, description: string, amountCents: number): ImportedTransaction {
  return {
    source: "bank",
    sourceId,
    postedOn: "2026-12-14",
    description,
    amountCents,
    cashAccountCode: "1010",
  };
}

function idOf(accounts: Account[], code: string): string {
  return accounts.find((account) => account.code === code)?.id ?? "";
}

/* A classify hook that says every transaction is cloud hosting. */
function hosting(transaction: ImportedTransaction, accounts: Account[]): Classification {
  asked.push(transaction.sourceId);

  return { accountId: idOf(accounts, "6120"), confidence: 0.97, reason: "AWS is cloud hosting" };
}

function setUp(classify?: (t: ImportedTransaction, accounts: Account[]) => Classification | Promise<Classification>): void {
  asked = [];
  configure({}, { authorize: () => true, classify });
  addAccounts(CHART);
}

test("imports", () => {
  test("a pattern is the description without its dates, references and card digits", () => {
    equal(derivePattern("AWS Monthly Bill 12/14 CARD 3785"), "AWS Monthly Bill");
    equal(derivePattern("PURCHASE AUTHORIZED ON 12/14 GITHUB INC S584091823 CARD 3785"), "GITHUB INC");
    equal(derivePattern("ACME PAYROLL REF#0042771"), "ACME PAYROLL");
    equal(derivePattern("  Office Rent  "), "Office Rent");
    equal(derivePattern("0042771"), "0042771");
  });

  test("with no rule, the classify result waits for review and nothing is posted", () => {
    setUp(hosting);

    const result = importTransaction(bank("TX1001", "AWS Monthly Bill", -89983));
    const waiting = listPendingImports();

    equal(result.status, ImportOutcome.Review);
    equal(waiting.length, 1);
    equal(waiting[0].id, result.importId);
    equal(waiting[0].status, ImportStatus.Review);
    equal(waiting[0].accountId, findAccount("6120").id);
    equal(waiting[0].confidence, 0.97);
    equal(waiting[0].reason, "AWS is cloud hosting");
    equal(waiting[0].amountCents, -89983);
    equal(ledgerBalance("1010", "2026-12-31"), 0);
  });

  test("a classify hook that returns a promise is waited for", () => {
    setUp(async (transaction, accounts) => {
      await new Promise((done) => setTimeout(done, 5));

      return hosting(transaction, accounts);
    });

    importTransaction(bank("TX1001", "AWS Monthly Bill", -89983));

    equal(listPendingImports()[0].accountId, findAccount("6120").id);
  });

  test("approving posts the journal entry against the cash account", () => {
    setUp(hosting);

    const result = importTransaction(bank("TX1001", "AWS Monthly Bill", -89983));
    const approved = approveImport(result.importId ?? "");

    assert(approved.transactionId !== "", "no ledger transaction");
    equal(effectOfTransaction(approved.transactionId).reference, approved.reference);
    equal(approved.rule, undefined);
    equal(ledgerBalance("6120", "2026-12-31"), 89983);
    equal(ledgerBalance("1010", "2026-12-31"), -89983);
    equal(listPendingImports().length, 0);
    equal(listRules().length, 0);
  });

  test("money arriving is a debit on cash and a credit on the account", () => {
    setUp();

    const result = importTransaction(bank("TX2001", "STRIPE TRANSFER", 250000));

    approveImport(result.importId ?? "", { accountId: findAccount("4000").id });

    equal(ledgerBalance("1010", "2026-12-31"), 250000);
    equal(ledgerBalance("4000", "2026-12-31"), 250000);
  });

  test("the same source and sourceId is imported once", () => {
    setUp(hosting);

    const first = importTransaction(bank("TX1001", "AWS Monthly Bill", -89983));
    const again = importTransaction(bank("TX1001", "AWS Monthly Bill", -89983));

    equal(first.status, ImportOutcome.Review);
    equal(again.status, ImportOutcome.Duplicate);
    equal(listPendingImports().length, 1);

    approveImport(first.importId ?? "");

    equal(importTransaction(bank("TX1001", "AWS Monthly Bill", -89983)).status, ImportOutcome.Duplicate);
    equal(ledgerBalance("6120", "2026-12-31"), 89983);
  });

  test("a rule match posts at once with no call to classify", () => {
    setUp(hosting);

    saveRule({ pattern: "aws", accountId: findAccount("6120").id });

    const result = importTransaction(bank("TX1001", "AWS Monthly Bill 12/14", -89983));

    equal(result.status, ImportOutcome.Posted);
    assert(result.transactionId !== undefined, "no ledger transaction");
    equal(asked.length, 0);
    equal(ledgerBalance("6120", "2026-12-31"), 89983);
    equal(listPendingImports().length, 0);
  });

  test("the longest pattern that matches wins", () => {
    setUp();

    saveRule({ pattern: "AWS", accountId: findAccount("6120").id });
    saveRule({ pattern: "AWS Marketplace", accountId: findAccount("6200").id });

    equal(matchRule("aws marketplace order 4411")?.accountId, findAccount("6200").id);
    equal(matchRule("AWS Monthly Bill")?.accountId, findAccount("6120").id);
    equal(matchRule("Office Rent"), undefined);
  });

  test("a changed account saves a rule, and the next import posts through it", () => {
    setUp(hosting);

    const software = findAccount("6200");
    const result = importTransaction(bank("TX1001", "GITHUB INC 12/14 CARD 3785", -2100));
    const approved = approveImport(result.importId ?? "", { accountId: software.id });

    equal(approved.rule?.pattern, "GITHUB INC");
    equal(approved.rule?.accountId, software.id);
    equal(ledgerBalance("6200", "2026-12-31"), 2100);

    asked = [];

    const next = importTransaction({ ...bank("TX1002", "GITHUB INC 01/14 CARD 3785", -2100), postedOn: "2027-01-14" });

    equal(next.status, ImportOutcome.Posted);
    equal(asked.length, 0);
    equal(ledgerBalance("6200", "2027-01-31"), 4200);
  });

  test("the person can edit the pattern before it is saved, or save no rule", () => {
    setUp(hosting);

    const software = findAccount("6200");
    const first = importTransaction(bank("TX1001", "GITHUB INC 12/14 CARD 3785", -2100));
    const second = importTransaction(bank("TX1002", "ONE TIME PURCHASE 12/14", -500));

    equal(approveImport(first.importId ?? "", { accountId: software.id, pattern: "github" }).rule?.pattern, "github");
    equal(approveImport(second.importId ?? "", { accountId: software.id, pattern: "" }).rule, undefined);
    equal(listRules().length, 1);
  });

  test("with no classify hook the import waits with no suggestion, and approving it saves a rule", () => {
    setUp();

    const result = importTransaction(bank("TX1001", "AWS Monthly Bill", -89983));
    const waiting = listPendingImports()[0];

    equal(result.status, ImportOutcome.Review);
    equal(waiting.accountId, null);
    equal(waiting.confidence, null);
    equal(waiting.reason, null);

    let refused = "";

    try {
      approveImport(waiting.id);
    } catch (e) {
      refused = (e as Error).message;
    }

    equal(refused, "Pick an account.");
    equal(approveImport(waiting.id, { accountId: findAccount("6120").id }).rule?.pattern, "AWS Monthly Bill");
  });

  test("a classify hook that throws keeps the transaction for review with no suggestion, and its error text is not stored", () => {
    setUp(() => {
      throw new Error("401 from https://vendor.test/v1 with key sk-live-123");
    });

    const result = importTransaction(bank("TX1001", "AWS Monthly Bill", -89983));
    const waiting = listPendingImports();

    equal(result.status, ImportOutcome.Review);
    equal(waiting.length, 1);
    equal(waiting[0].accountId, null);
    equal(waiting[0].reason, null);
    equal(waiting[0].confidence, null);

    const review = new Review({ data: { title: "Review", imports: waiting, waiting: 1, page: 1, pageSize: REVIEW_PAGE, accounts: listAccounts() }, links: LINKS }).toHtml();

    assert(!review.includes("sk-live-123"), "the review page shows the error text");
    assert(review.includes("No suggestion."), "the review page does not say there is no suggestion");
  });

  test("a proposed new account is created only when the person approves it", () => {
    setUp((transaction, accounts) => {
      return {
        accountId: idOf(accounts, "6200"),
        confidence: 0.6,
        reason: "Legal fees have no account yet",
        newAccount: { code: "6300", name: "Professional Fees", kind: AccountKind.Expense },
      };
    });

    const first = importTransaction(bank("TX1001", "SMITH LAW LLP", -150000));
    const second = importTransaction(bank("TX1002", "JONES LAW LLP", -90000));

    equal(listPendingImports()[0].newAccount?.code, "6300");
    assert(!listAccounts().some((account) => account.code === "6300"), "created before approval");

    // Approving with the fallback account does not create the proposed one.
    approveImport(first.importId ?? "", { accountId: findAccount("6200").id, pattern: "" });

    assert(!listAccounts().some((account) => account.code === "6300"), "created without being asked");

    const approved = approveImport(second.importId ?? "", { createNewAccount: true });

    equal(findAccount("6300").name, "Professional Fees");
    equal(approved.rule, undefined);
    equal(ledgerBalance("6300", "2026-12-31"), 90000);
  });

  test("many transactions are stored first, and a job classifies the rest in batches", () => {
    setUp(hosting);

    saveRule({ pattern: "payroll", accountId: findAccount("6200").id });

    const results = importTransactions(
      [
        bank("TX1", "AWS Monthly Bill", -100),
        bank("TX2", "ACME PAYROLL", -200),
        bank("TX3", "AWS Support", -300),
        bank("TX1", "AWS Monthly Bill", -100),
      ],
      { classify: false },
    );

    equal(results.map((result) => result.status).join(", "), "review, posted, review, duplicate");
    equal(asked.length, 0);
    equal(listPendingImports().map((each) => each.status).join(", "), "pending, pending");

    equal(classifyPending(1), 1);
    equal(classifyPending(10), 1);
    equal(classifyPending(10), 0);
    equal(asked.join(", "), "TX1, TX3");
    equal(listPendingImports().map((each) => each.status).join(", "), "review, review");
  });

  test("importTransactions classifies the rows no rule matches", () => {
    setUp(hosting);

    const results = importTransactions([bank("TX1", "AWS Monthly Bill", -100), bank("TX2", "AWS Support", -300)]);

    equal(results.map((result) => result.status).join(", "), "review, review");
    equal(asked.join(", "), "TX1, TX2");
  });

  test("approving all at or above a confidence leaves the rest waiting", () => {
    setUp((transaction, accounts) => {
      const sure = transaction.description.startsWith("AWS");

      return { accountId: idOf(accounts, "6120"), confidence: sure ? 0.97 : 0.4, reason: "" };
    });

    importTransactions([
      bank("TX1", "AWS Monthly Bill", -100),
      bank("TX2", "UNKNOWN VENDOR", -300),
      bank("TX3", "AWS Support", -500),
    ]);

    equal(approveAtOrAbove(0.9).length, 2);
    equal(ledgerBalance("6120", "2026-12-31"), 600);
    equal(listPendingImports().map((each) => each.sourceId).join(", "), "TX2");

    equal(approveImports([listPendingImports()[0].id]).length, 1);
    equal(ledgerBalance("6120", "2026-12-31"), 900);
  });

  test("the review page lists each waiting import with its suggestion, and the rules page each rule", () => {
    setUp(hosting);

    importTransaction(bank("TX1001", "AWS Monthly Bill", -89983));
    saveRule({ pattern: "ACME PAYROLL", accountId: findAccount("6200").id });

    const review = new Review({
      data: {
        title: "Pending Transactions",
        accounts: listAccounts(),
        imports: listPendingImports(1),
        waiting: 3,
        page: 1,
        pageSize: 1,
      },
      links: LINKS,
    }).toHtml();

    assert(review.includes("3 transactions waiting"), "the page does not say how many are waiting");
    assert(review.includes("Showing 1 to 1 of 3"), "the page does not say which imports it shows");
    assert(review.includes("href='?page=2#accounting-ledger-review-list'"), "no link to the second page");
    assert(review.includes("id='accounting-ledger-review-list'"), "the list the page links name is not on the page");
    assert(review.includes("data-review-approve="), "the Approve button does not name its import");
    assert(review.includes("accounting-ledger-review-rule is-held"), "a row holds no room for its rule pattern");
    assert(!review.includes("Approved"), "an import that waits is shown as approved");
    assert(review.includes("accounting-ledger-review-effect link-action is-held"), "a row holds no room for the link to its effect");

    assert(review.includes("AWS Monthly Bill"), "the description is not listed");
    assert(review.includes("($899.83)"), "the amount is not listed");
    assert(review.includes("97%"), "the confidence is not listed");
    assert(review.includes("AWS is cloud hosting"), "the reason is not listed");
    assert(review.includes(`href='${LINKS.rules}'`), "no link to the rules");
    assert(review.includes(`href='${LINKS.equation}?at=`), "a row does not open the equation page of the links");
    equal(strayLinks(review), [], "every link of the review page comes from its links");

    const alone = new Review({
      data: {
        title: "Pending Transactions",
        accounts: listAccounts(),
        imports: listPendingImports(1),
        waiting: 3,
        page: 1,
        pageSize: 1,
      },
      links: { rules: null, equation: null },
    }).toHtml();

    assert(alone.includes("AWS Monthly Bill"), "with no links the description is not listed");
    assert(alone.includes("data-review-approve="), "with no links the Approve button is not drawn");
    assert(!alone.includes(">Rules<"), "with no rules link the Rules button is drawn");
    assert(!alone.includes("View effect"), "with no equation link a row offers its effect");
    assert(!alone.includes("/app-routes/"), "with no links an address of another page is written");
    assert(!alone.includes("href='?at="), "the equation's query is written with no address");

    const saved = listRulesPage();

    const rules = new Rules({
      data: {
        title: "Rules",
        accounts: listAccounts(),
        rules: saved.rules,
        total: saved.total,
        page: saved.page,
        pageSize: RULES_PAGE,
      },
      links: LINKS,
    }).toHtml();

    assert(rules.includes(`href='${LINKS.review}'`), "no link to the review page");
    equal(strayLinks(rules), [], "every link of the rules page comes from its links");
    assert(rules.includes("ACME PAYROLL"), "the rule is not listed");
    assert(rules.includes("1 rule"), "the rules are not counted");

    const rulesAlone = new Rules({
      data: {
        title: "Rules",
        accounts: listAccounts(),
        rules: saved.rules,
        total: saved.total,
        page: saved.page,
        pageSize: RULES_PAGE,
      },
      links: { review: null },
    }).toHtml();

    assert(rulesAlone.includes("ACME PAYROLL"), "with no review link the rule is not listed");
    assert(!rulesAlone.includes(">Review<"), "with no review link the Review button is drawn");
    assert(!rulesAlone.includes("/app-routes/"), "with no review link an address of another page is written");
  });

  test("the rules and the waiting imports are read a page at a time, in an order that does not change", () => {
    setUp(hosting);

    const office = findAccount("6200").id;

    for (let n = 0; n < RULES_PAGE + 2; n += 1) {
      saveRule({ pattern: `VENDOR ${String(n).padStart(3, "0")}`, accountId: office });
      importTransaction(bank(`PAGE${n}`, `Unknown vendor ${n}`, -100 - n));
    }

    const first = listRulesPage(1);
    const second = listRulesPage(2);

    equal(first.total, RULES_PAGE + 2);
    equal(first.rules.length, RULES_PAGE);
    equal(second.rules.map((rule) => rule.pattern), ["VENDOR 050", "VENDOR 051"]);
    equal(listRulesPage(9).page, 2);
    equal([...first.rules, ...second.rules].map((rule) => rule.id), listRules().map((rule) => rule.id));

    const waiting = listPendingImportsPage(1);
    const rest = listPendingImportsPage(2);

    equal(waiting.waiting, REVIEW_PAGE + 2);
    equal(waiting.imports.length, REVIEW_PAGE);
    equal(rest.imports.length, 2);
    equal(listPendingImportsPage(9).page, 2);
    equal(
      [...waiting.imports, ...rest.imports].map((each) => each.id),
      listPendingImports().map((each) => each.id),
    );
  });

  test("addRules adds each rule once, by account code, and skips a code not in the chart", () => {
    addAccounts([{ code: "4900", name: "Interest Income", kind: AccountKind.Income }]);

    const rules = [
      { pattern: "INTEREST PAYMENT", code: "4900" },
      { pattern: "NO SUCH ACCOUNT", code: "9999" },
    ];

    equal(addRules(rules), 1);
    equal(addRules(rules), 0);
    equal(matchRule("interest payment 12/31")?.pattern, "INTEREST PAYMENT");
  });
});
