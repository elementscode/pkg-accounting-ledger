import { equal, test } from "@elements/app";
import { effectsOfSource } from "./equation";
import { Posting, TransactionStatus } from "./models";
import { findPosting, ledgerBalance, post, repost, reverse, transactionById } from "./services";
import { BOOKS, openLedger, refusal } from "./test-books";

const DAY = "2026-12-14";

/* A pay run of some cents: wages owed, as a payroll hook posts it. */
function payRun(id: string, cents: number, postedOn: string = DAY): Posting {
  return {
    postedOn,
    memo: `Pay run ${id}`,
    source: "payroll.payRun",
    sourceId: id,
    lines: [
      { code: "6000", debitCents: cents, creditCents: 0 },
      { code: "2000", debitCents: 0, creditCents: cents },
    ],
  };
}

test("repost", () => {
  test("findPosting gives the transaction of a source record, and nothing for a record never posted", () => {
    openLedger(BOOKS);

    equal(findPosting("payroll.payRun", "run-1"), undefined);

    const id = post(payRun("run-1", 90000));

    equal(findPosting("payroll.payRun", "run-1")?.id, id);
    equal(findPosting("payroll.payRun", "run-10"), undefined);
    equal(findPosting("payroll.other", "run-1"), undefined);
  });

  test("a hook reverses the transaction findPosting gives, and the record then has none", () => {
    openLedger(BOOKS);
    post(payRun("run-2", 90000));

    const held = findPosting("payroll.payRun", "run-2");

    reverse(held?.id ?? "");

    equal(findPosting("payroll.payRun", "run-2"), undefined);
    equal(ledgerBalance("6000", DAY), 0);
  });

  test("repost of a record never posted posts it as post does", () => {
    openLedger(BOOKS);

    const id = repost(payRun("run-3", 90000));

    equal(findPosting("payroll.payRun", "run-3")?.id, id);
    equal(post(payRun("run-3", 90000)), id);
    equal(ledgerBalance("6000", DAY), 90000);
  });

  test("repost with other amounts reverses the transaction the record has and posts a second", () => {
    openLedger(BOOKS);

    const first = post(payRun("run-4", 90000));
    const second = repost(payRun("run-4", 95000));

    equal(second === first, false);
    equal(transactionById(first).reversedBy === null, false);
    equal(transactionById(second).status, TransactionStatus.Posted);
    equal(findPosting("payroll.payRun", "run-4")?.id, second);
    equal(ledgerBalance("6000", DAY), 95000);
    equal(ledgerBalance("2000", DAY), 95000);

    // The first transaction, its reversal and the second.
    equal(effectsOfSource("payroll.payRun", "run-4").length, 3);
  });

  test("repost with the day and lines the record has writes nothing", () => {
    openLedger(BOOKS);

    const first = post(payRun("run-5", 90000));

    equal(repost(payRun("run-5", 90000)), first);

    const second = repost(payRun("run-5", 95000));

    equal(repost(payRun("run-5", 95000)), second);
    equal(repost({ ...payRun("run-5", 95000), memo: "Another memo" }), second);
    equal(effectsOfSource("payroll.payRun", "run-5").length, 3);
  });

  test("repost on another day, and a third time, each leave one transaction that holds the record", () => {
    openLedger(BOOKS);
    post(payRun("run-6", 90000));

    const moved = repost(payRun("run-6", 90000, "2026-12-15"));
    const third = repost(payRun("run-6", 70000, "2026-12-15"));

    equal(moved === third, false);
    equal(findPosting("payroll.payRun", "run-6")?.id, third);
    equal(ledgerBalance("6000", "2026-12-15"), 70000);
    equal(effectsOfSource("payroll.payRun", "run-6").length, 5);
  });

  test("repost after the record was reversed posts it again", () => {
    openLedger(BOOKS);

    reverse(post(payRun("run-7", 90000)));

    const again = repost(payRun("run-7", 90000));

    equal(findPosting("payroll.payRun", "run-7")?.id, again);
    equal(ledgerBalance("6000", DAY), 90000);
  });

  test("repost of lines that do not balance is refused, and the record keeps its transaction", async () => {
    openLedger(BOOKS);

    const first = post(payRun("run-8", 90000));
    const lopsided = payRun("run-8", 95000);

    lopsided.lines[1].creditCents = 1;

    // refusal() rolls back what the refused call wrote, as the call's own
    // database transaction does outside a test.
    const refused = await refusal(() => repost(lopsided));

    equal(refused === null, false);
    equal(findPosting("payroll.payRun", "run-8")?.id, first);
    equal(ledgerBalance("6000", DAY), 90000);
  });

  test("repost with no source is refused", async () => {
    openLedger(BOOKS);

    const refused = await refusal(() => repost({ ...payRun("run-9", 90000), source: undefined }));

    equal(refused?.message, "A posting that replaces another names a source and a sourceId.");
  });
});
