/** @test timeout=120m */

import { checkoutDb, test, equal, db } from "@elements/app";
import { approveImport, correctImport, importTransaction, saveRule, withdrawImport } from "./imports";
import {
  AccountKind,
  ImportOutcome,
  JournalLine,
  MoneyPosting,
  PaymentFor,
  PostedLine,
  PostingAccounts,
  Transaction,
  TransactionStatus,
} from "./models";
import { postInvoice, postPayment, postPayout, postReceipt, postRefund } from "./postings";
import { balanceSheet, cashFlow, incomeStatement } from "./reports";
import {
  accountBalances,
  addAccounts,
  closeBooks,
  discardTransaction,
  journal,
  ledgerBalance,
  post,
  postTransaction,
  reopenBooks,
  reverse,
} from "./services";
import { atomic, idOf, lockBooks, openLedger, refusal, storedSums } from "./test-books";
import { ModelEntry, ModelLedger, Random, dayBefore, nextDay } from "./test-model";
import { verify } from "./verify";

/*
 * The randomized test. It makes up thousands of operations from a seed:
 * postings that balance and postings that must be refused, the same source
 * posted twice, payments, refunds, payouts, receipts and invoices through
 * the function for each, drafts and their edits, reversals, imports with rules and
 * approvals, closing and reopening the books, plain SQL that tries to change
 * a posted row, and an app hook that throws part of the way through. Each
 * operation runs against the real ledger through the package's functions
 * and against the model in test-model.ts. After every operation the stored
 * debits and credits of every account must equal the model's, and every few
 * operations so must the statements, with the identities that tie them
 * together.
 *
 * The normal run is a few seconds. LEDGER_FUZZ_OPERATIONS sets how many
 * operations to run, and LEDGER_FUZZ_SEED the seed. Both are read by the
 * build server's test workers, so set them where the build server starts.
 * A failure names the seed, the episode and the step, and the same seed
 * makes the same operations again.
 */

const SEED = Number(process.env.LEDGER_FUZZ_SEED ?? 20261223);

const OPERATIONS = Number(process.env.LEDGER_FUZZ_OPERATIONS ?? 1200);

/* The operations run in episodes, each on books of its own that start
   empty, so a long run covers many different books and a failure is found
   again by running one episode. */
const EPISODE = 400;

/* How often the statements are compared, in operations. */
const FULL_CHECK = 25;

const CHART: [string, AccountKind][] = [
  ["1010", AccountKind.Asset],
  ["1050", AccountKind.Asset],
  ["1200", AccountKind.Asset],
  ["1600", AccountKind.Asset],
  ["2000", AccountKind.Liability],
  ["2100", AccountKind.Liability],
  ["3000", AccountKind.Equity],
  ["4000", AccountKind.Income],
  ["4100", AccountKind.Income],
  ["5000", AccountKind.Cogs],
  ["6000", AccountKind.Expense],
  ["6100", AccountKind.Expense],
];

const KINDS = [
  AccountKind.Asset,
  AccountKind.Liability,
  AccountKind.Equity,
  AccountKind.Income,
  AccountKind.Cogs,
  AccountKind.Expense,
];

/* The words a rule looks for. An imported description holds one of them. */
const WORDS = ["rent", "github", "payroll", "stripe", "insurance", "aws"];

class HookError extends Error {}

/* A draft the test is writing: its id, its day and its lines. */
interface Draft {
  id: string;
  postedOn: string;
  lines: JournalLine[];
}

/* An import that waits for a person. */
interface Waiting {
  importId: string;
  sourceId: string;
  postedOn: string;
  amountCents: number;
  cashCode: string;
}

/* An import that is posted: its transaction, and the account it went to. */
interface PostedImport {
  sourceId: string;
  transactionId: string;
  postedOn: string;
  amountCents: number;
  cashCode: string;
  code: string;
}

/* One set of books: the model, and what the test must remember to drive
   the real ledger. */
class Episode {
  model: ModelLedger = new ModelLedger();
  random: Random;
  seed: number;
  step: number = 0;
  what: string = "";

  /** The transaction id each posted source has. */
  sources: Map<string, string> = new Map();
  drafts: Draft[] = [];
  waiting: Waiting[] = [];
  postedImports: PostedImport[] = [];
  imported: number = 0;

  /** The account code each rule word maps to. */
  rules: Map<string, string> = new Map();

  constructor(seed: number) {
    this.seed = seed;
    this.random = new Random(seed);
  }

  /** Stops the test with what went wrong and how to run it again. */
  fail(message: string): never {
    throw new Error(`${message}. Episode seed ${this.seed}, step ${this.step}: ${this.what}`);
  }

  must(holds: boolean, message: string): void {
    if (!holds) {
      this.fail(message);
    }
  }

  same(actual: unknown, expected: unknown, message: string): void {
    if (actual !== expected) {
      this.fail(`${message}: got ${String(actual)}, want ${String(expected)}`);
    }
  }

  codes(): string[] {
    return [...this.model.accounts.keys()];
  }

  day(): string {
    const month = String(this.random.between(1, 12)).padStart(2, "0");
    const day = String(this.random.between(1, 28)).padStart(2, "0");

    return `2026-${month}-${day}`;
  }

  /** Entries that balance, on two to four accounts. */
  balanced(): ModelEntry[] {
    const cents = this.random.between(1, 500000);
    const split = this.random.chance(0.4) ? this.random.between(0, cents) : 0;
    const entries: ModelEntry[] = [{ code: this.random.pick(this.codes()), debitCents: cents, creditCents: 0 }];

    if (split > 0) {
      entries.push({ code: this.random.pick(this.codes()), debitCents: 0, creditCents: split });
    }

    entries.push({ code: this.random.pick(this.codes()), debitCents: 0, creditCents: cents - split });

    if (this.random.chance(0.2)) {
      const extra = this.random.between(1, 9000);

      entries.push({ code: this.random.pick(this.codes()), debitCents: extra, creditCents: 0 });
      entries.push({ code: this.random.pick(this.codes()), debitCents: 0, creditCents: extra });
    }

    return entries;
  }

  /** Entries that must be refused, each kind of wrong in turn. */
  broken(): ModelEntry[] {
    const entries = this.balanced();
    const first = entries[0];

    switch (this.random.below(7)) {
      case 0:
        first.debitCents += 1;
        break;

      case 1:
        first.code = "0000";
        break;

      case 2:
        entries.push({ code: this.random.pick(this.codes()), debitCents: -first.debitCents, creditCents: 0 });
        break;

      case 3:
        first.debitCents += 0.5;
        entries.push({ code: first.code, debitCents: 0, creditCents: 0.5 });
        break;

      case 4:
        first.creditCents = first.debitCents;
        break;

      case 5:
        return [];

      default:
        return [{ code: first.code, debitCents: first.debitCents, creditCents: 0 }];
    }

    return entries;
  }
}

/* The lines post() takes for some entries. */
function linesOf(entries: ModelEntry[]): PostedLine[] {
  return entries.map((entry) => ({ ...entry }));
}

/* The entries post() keeps: every line but the blank ones. */
function kept(entries: ModelEntry[]): ModelEntry[] {
  return entries.filter((entry) => !(entry.debitCents === 0 && entry.creditCents === 0));
}

/* Posts a transaction, sometimes one that must be refused, sometimes with a
   source that may have been posted before. */
async function postSomething(episode: Episode): Promise<void> {
  const { model, random } = episode;
  const entries = random.chance(0.25) ? episode.broken() : episode.balanced();
  const postedOn = episode.day();
  const sourceId = random.chance(0.3) ? `s${random.below(40)}` : "";
  const why = model.refusal(postedOn, kept(entries));
  const first = sourceId === "" ? undefined : episode.sources.get(sourceId);

  episode.what = `post ${JSON.stringify(entries)} on ${postedOn} source "${sourceId}" (model: ${why || "accepts"})`;

  let id = "";

  const refused = await refusal(() => {
    id = post({
      postedOn,
      memo: "fuzz",
      lines: linesOf(entries),
      source: sourceId === "" ? undefined : "fuzz",
      sourceId: sourceId === "" ? undefined : sourceId,
    });
  });

  // A source posted before returns its first transaction, unless the lines
  // themselves are refused before the source is looked up.
  if (first !== undefined && (why === "" || why === "closed")) {
    episode.must(refused === null, `a source posted before was refused: ${refused}`);
    episode.same(id, first, "a source posted twice gave another transaction");

    return;
  }

  if (why !== "") {
    episode.must(refused !== null, "a posting the model refuses was accepted");

    return;
  }

  episode.must(refused === null, `a posting the model accepts was refused: ${refused}`);
  model.post(id, postedOn, kept(entries));

  if (sourceId !== "") {
    episode.sources.set(sourceId, id);
  }
}

/* The account of the chart each role of a money posting uses here. */
const ROLES = {
  bank: "1010",
  processor: "1050",
  receivable: "1200",
  salesTax: "2100",
  deferredRevenue: "2000",
  revenue: "4000",
  shipping: "4100",
  refunds: "4100",
  fees: "5000",
};

type Role = keyof typeof ROLES;

/* The role a payment credits and its refund debits. */
const PAID_FOR: [PaymentFor, Role][] = [
  [PaymentFor.Revenue, "revenue"],
  [PaymentFor.DeferredRevenue, "deferredRevenue"],
  [PaymentFor.Receivable, "receivable"],
];

/* The amounts of one money event. Each function takes the ones it has. */
interface MoneyAmounts {
  cents: number;
  feeCents: number;
  taxCents: number;
  shippingCents: number;
  paidFor: PaymentFor;
}

/* Calls the package's function for one kind of money event. */
function callMoneyEvent(which: number, event: MoneyPosting, amounts: MoneyAmounts): Transaction {
  const { cents, feeCents, taxCents, shippingCents, paidFor } = amounts;

  switch (which) {
    case 0:
      return postPayment({ ...event, grossCents: cents, feeCents, taxCents, shippingCents, for: paidFor });

    case 1:
      return postRefund({
        ...event,
        amountCents: cents,
        feeRefundedCents: feeCents,
        taxCents,
        shippingCents,
        for: paidFor,
      });

    case 2:
      return postPayout({ ...event, amountCents: cents, feeCents });

    case 3:
      return postReceipt({ ...event, amountCents: cents });

    default:
      return postInvoice({ ...event, amountCents: cents, taxCents });
  }
}

/* Posts a payment, a refund, a payout, a receipt or an invoice through the
   function for it, with a source that may have been posted before. The
   entry the model gets is written out here, line by line, and not taken
   from the package. Some calls must be refused: a fee larger than the
   amount, a processor account that does not exist, and one of the wrong
   kind. */
async function postMoneyEvent(episode: Episode): Promise<void> {
  const { model, random } = episode;
  const postedOn = episode.day();
  const sourceId = `m${random.below(60)}`;
  const first = episode.sources.get(sourceId);
  const fault = random.below(12);
  const cents = random.between(1, 400000);
  const feeCents = fault === 0 ? cents + random.between(1, 50) : random.chance(0.6) ? random.between(0, Math.round(cents * 0.04)) : 0;
  const taxCents = random.chance(0.5) ? random.between(0, Math.floor(cents / 10)) : 0;
  const shippingCents = random.chance(0.4) ? random.between(0, Math.floor(cents / 5)) : 0;
  const [paidFor, paidRole] = random.pick(PAID_FOR);
  const apart = random.chance(0.3);
  const which = random.below(5);

  const accounts: PostingAccounts = { ...ROLES, refunds: apart ? ROLES.refunds : undefined };

  if (fault === 1) {
    accounts.processor = "0000";
  }

  if (fault === 2) {
    accounts.processor = "4000";
  }

  const event = { source: "fuzz", sourceId, postedOn, memo: "fuzz money", accounts };
  let lines: [Role, number, number][] = [];
  const amounts = { cents, feeCents, taxCents, shippingCents, paidFor };

  switch (which) {
    case 0:
      lines = [
        ["processor", cents - feeCents, 0],
        ["fees", feeCents, 0],
        [paidRole, 0, cents - taxCents - shippingCents],
        ["shipping", 0, shippingCents],
        ["salesTax", 0, taxCents],
      ];

      break;

    case 1:
      lines = [
        [apart ? "refunds" : paidRole, cents - taxCents - shippingCents, 0],
        ["shipping", shippingCents, 0],
        ["salesTax", taxCents, 0],
        ["processor", 0, cents - feeCents],
        ["fees", 0, feeCents],
      ];

      break;

    case 2:
      lines = [
        ["bank", cents, 0],
        ["fees", feeCents, 0],
        ["processor", 0, cents + feeCents],
      ];

      break;

    case 3:
      lines = [
        ["bank", cents, 0],
        ["receivable", 0, cents],
      ];

      break;

    default:
      lines = [
        ["receivable", cents, 0],
        ["revenue", 0, cents - taxCents],
        ["salesTax", 0, taxCents],
      ];

      break;
  }

  // A line with no amount is not posted, and its account is not looked up.
  const used = lines.filter(([, debitCents, creditCents]) => !(debitCents === 0 && creditCents === 0));

  const entries: ModelEntry[] = used.map(([role, debitCents, creditCents]) => {
    return { code: accounts[role] ?? ROLES[role], debitCents, creditCents };
  });

  const wrongKind = fault === 2 && used.some(([role]) => role === "processor");
  const why = model.refusal(postedOn, entries);

  episode.what = `money event ${which} ${JSON.stringify(entries)} on ${postedOn} source "${sourceId}" ` +
    `(model: ${wrongKind ? "wrong kind" : why || "accepts"})`;

  let id = "";
  let reference = "";

  const refused = await refusal(() => {
    ({ id, reference } = callMoneyEvent(which, event, amounts));
  });

  if (wrongKind) {
    episode.must(refused !== null, "a processor account that is revenue was accepted");

    return;
  }

  // A source posted before returns its first transaction, unless the
  // accounts or the lines are refused before the source is looked up.
  if (first !== undefined && (why === "" || why === "closed")) {
    episode.must(refused === null, `a source posted before was refused: ${refused}`);
    episode.same(id, first, "a source posted twice gave another transaction");

    return;
  }

  if (why !== "") {
    episode.must(refused !== null, "a money event the model refuses was accepted");

    return;
  }

  episode.must(refused === null, `a money event the model accepts was refused: ${refused}`);
  episode.must(/^TX-\d+$/.test(reference), `the returned reference is "${reference}"`);
  model.post(id, postedOn, entries);
  episode.sources.set(sourceId, id);
}

/* A journal line of a draft, as the journal page sends it. */
function draftLine(draft: Draft, accountId: string, debitCents: number, creditCents: number): JournalLine {
  return {
    id: crypto.randomUUID(),
    transactionId: draft.id,
    reference: "",
    postedOn: draft.postedOn,
    memo: "fuzz draft",
    status: TransactionStatus.Draft,
    accountId,
    debitCents,
    creditCents,
    createdAt: new Date(),
  };
}

/* Starts a draft, or changes, posts or deletes one, through the journal a
   page writes to. Whatever a draft holds, no balance may change until it is
   posted. */
async function writeDraft(episode: Episode): Promise<void> {
  const { model, random } = episode;
  const view = journal.view({ status: TransactionStatus.Draft });
  const codeOf = new Map(episode.codes().map((code) => [idOf(code), code]));
  const ids = [...codeOf.keys()];

  if (episode.drafts.length === 0 || random.chance(0.35)) {
    const draft: Draft = { id: crypto.randomUUID(), postedOn: episode.day(), lines: [] };
    const cents = random.between(1, 90000);
    const off = random.chance(0.3) ? random.between(1, 50) : 0;

    episode.what = `start draft ${draft.id} of ${cents} off by ${off}`;

    await atomic(() => {
      draft.lines.push(view.insert(draftLine(draft, random.pick(ids), cents, 0)));
      draft.lines.push(view.insert(draftLine(draft, random.pick(ids), 0, cents - Math.min(off, cents))));

      if (random.chance(0.2)) {
        draft.lines.push(view.insert(draftLine(draft, random.pick(ids), 0, 0)));
      }
    });

    episode.drafts.push(draft);

    return;
  }

  const draft = random.pick(episode.drafts);
  const choice = random.below(10);

  if (choice < 3 && draft.lines.length > 0) {
    const line = random.pick(draft.lines);
    const cents = random.between(0, 90000);
    const debit = line.debitCents > 0 || (line.creditCents === 0 && random.chance(0.5));

    episode.what = `edit a line of draft ${draft.id} to ${cents}`;

    await atomic(() => {
      const saved = view.update({
        ...line,
        accountId: random.pick(ids),
        debitCents: debit ? cents : 0,
        creditCents: debit ? 0 : cents,
      });

      draft.lines[draft.lines.indexOf(line)] = saved;
    });

    return;
  }

  if (choice < 4 && draft.lines.length > 0) {
    const line = random.pick(draft.lines);

    episode.what = `delete a line of draft ${draft.id}`;

    await atomic(() => view.delete(line));
    draft.lines.splice(draft.lines.indexOf(line), 1);

    return;
  }

  if (choice < 5) {
    episode.what = `discard draft ${draft.id}`;

    await atomic(() => discardTransaction(draft.id));
    episode.drafts.splice(episode.drafts.indexOf(draft), 1);

    return;
  }

  const entries = kept(draft.lines.map((line) => ({
    code: codeOf.get(line.accountId) as string,
    debitCents: line.debitCents,
    creditCents: line.creditCents,
  })));

  const why = model.refusal(draft.postedOn, entries);

  episode.what = `post draft ${draft.id} ${JSON.stringify(entries)} on ${draft.postedOn} (model: ${why || "accepts"})`;

  const refused = await refusal(() => postTransaction(draft.id));

  if (why !== "") {
    episode.must(refused !== null, "a draft the model refuses was posted");

    return;
  }

  episode.must(refused === null, `a draft the model accepts was refused: ${refused}`);
  model.post(draft.id, draft.postedOn, entries);
  episode.drafts.splice(episode.drafts.indexOf(draft), 1);
}

/* Reverses a posted transaction, sometimes one that is already reversed or
   is itself a reversal, sometimes a draft. */
async function reverseSomething(episode: Episode): Promise<void> {
  const { model, random } = episode;

  if (episode.drafts.length > 0 && random.chance(0.1)) {
    const draft = random.pick(episode.drafts);

    episode.what = `reverse draft ${draft.id}`;
    episode.must(await refusal(() => reverse(draft.id)) !== null, "a draft was reversed");

    return;
  }

  if (model.posted.length === 0) {
    return;
  }

  const original = random.pick(model.posted);
  const earlier = model.posted.find((each) => each.reverses === original.id);

  episode.what = `reverse ${original.id}`;

  let id = "";

  const refused = await refusal(() => {
    id = reverse(original.id);
  });

  if (original.reverses !== "") {
    episode.must(refused !== null, "a reversal was reversed");

    return;
  }

  episode.must(refused === null, `a reversal was refused: ${refused}`);

  if (earlier) {
    episode.same(id, earlier.id, "a second reversal gave another transaction");

    return;
  }

  const swapped = original.entries.map((entry) => ({
    code: entry.code,
    debitCents: entry.creditCents,
    creditCents: entry.debitCents,
  }));

  model.post(id, model.openDay(original.postedOn), swapped, original.id);
}

/* The entries an import posts: its amount on the cash account, and the
   other side on the account it was matched or approved to. */
function importEntries(amountCents: number, cashCode: string, code: string): ModelEntry[] {
  const cents = Math.abs(amountCents);
  const left = amountCents < 0;

  return [
    { code: left ? code : cashCode, debitCents: cents, creditCents: 0 },
    { code: left ? cashCode : code, debitCents: 0, creditCents: cents },
  ];
}

/* Imports a bank transaction: one a rule posts at once, one that waits for
   a person, or one that was imported before. */
async function importSomething(episode: Episode): Promise<void> {
  const { model, random } = episode;
  const again = episode.imported > 0 && random.chance(0.2);
  const number = again ? random.below(episode.imported) : episode.imported;
  const word = random.pick(WORDS);
  const postedOn = episode.day();
  const amountCents = random.chance(0.7) ? -random.between(1, 300000) : random.between(1, 300000);
  const cashCode = random.pick(["1010", "1050"]);
  const code = episode.rules.get(word);

  episode.what = `import b${number} "${word}" of ${amountCents} on ${postedOn} (rule: ${code ?? "none"})`;

  const result = await atomic(() => importTransaction({
    source: "fuzzbank",
    sourceId: `b${number}`,
    postedOn,
    description: `${word.toUpperCase()} ${number} CARD 1234`,
    amountCents,
    cashAccountCode: cashCode,
  }));

  if (again) {
    episode.same(result.status, ImportOutcome.Duplicate, "an import made twice was not a duplicate");

    return;
  }

  episode.imported += 1;

  // A rule that names the import's own cash account posts nothing: the
  // import waits like one no rule matches.
  if (code === undefined || code === cashCode) {
    episode.same(result.status, ImportOutcome.Review, "an import no rule posts did not wait");
    episode.waiting.push({ importId: result.importId ?? "", sourceId: `b${number}`, postedOn, amountCents, cashCode });

    return;
  }

  episode.same(result.status, ImportOutcome.Posted, "an import a rule matches was not posted");
  model.post(result.transactionId ?? "", model.openDay(postedOn), importEntries(amountCents, cashCode, code));

  episode.postedImports.push({
    sourceId: `b${number}`,
    transactionId: result.transactionId ?? "",
    postedOn,
    amountCents,
    cashCode,
    code,
  });
}

/* Records in the model the reversal a correction or a withdrawal made of a
   posted import's transaction, unless an earlier step reversed it already. */
function recordReversal(episode: Episode, transactionId: string): void {
  const { model } = episode;
  const original = model.find(transactionId);

  if (!original || model.isReversed(transactionId)) {
    return;
  }

  const reversalId = db.query<{ id: string }>`
    select id
    from accountingLedger.transactions
    where reversesId = ${transactionId}
  `.firstOrThrow("a corrected import's transaction was not reversed").id;

  const swapped = original.entries.map((entry) => ({
    code: entry.code,
    debitCents: entry.creditCents,
    creditCents: entry.debitCents,
  }));

  model.post(reversalId, model.openDay(original.postedOn), swapped, transactionId);
}

/* The bank changes or takes back a transaction it reported: one that
   waits, or one that is posted, sometimes with the same change twice. */
async function correctOrWithdraw(episode: Episode): Promise<void> {
  const { model, random } = episode;
  const withdraw = random.chance(0.3);

  if (episode.waiting.length > 0 && random.chance(0.4)) {
    const waiting = random.pick(episode.waiting);

    if (withdraw) {
      episode.what = `withdraw waiting import ${waiting.sourceId}`;

      await atomic(() => withdrawImport("fuzzbank", waiting.sourceId));
      episode.waiting.splice(episode.waiting.indexOf(waiting), 1);

      return;
    }

    const amountCents = -random.between(1, 300000);
    const postedOn = episode.day();

    episode.what = `correct waiting import ${waiting.sourceId} to ${amountCents} on ${postedOn}`;

    await atomic(() => correctImport("fuzzbank", waiting.sourceId, { amountCents, postedOn }));
    waiting.amountCents = amountCents;
    waiting.postedOn = postedOn;

    return;
  }

  if (episode.postedImports.length === 0) {
    return;
  }

  const posted = random.pick(episode.postedImports);

  if (withdraw) {
    episode.what = `withdraw posted import ${posted.sourceId}`;

    await atomic(() => withdrawImport("fuzzbank", posted.sourceId));
    recordReversal(episode, posted.transactionId);
    episode.postedImports.splice(episode.postedImports.indexOf(posted), 1);

    // A second withdrawal changes nothing.
    await atomic(() => withdrawImport("fuzzbank", posted.sourceId));

    return;
  }

  const amountCents = random.chance(0.2) ? posted.amountCents : -random.between(1, 300000);
  const postedOn = random.chance(0.5) ? posted.postedOn : episode.day();

  episode.what = `correct posted import ${posted.sourceId} to ${amountCents} on ${postedOn}`;

  const corrected = await atomic(() => correctImport("fuzzbank", posted.sourceId, { amountCents, postedOn }));

  if (amountCents === posted.amountCents && postedOn === posted.postedOn) {
    episode.same(corrected.transactionId, posted.transactionId, "a correction that changes nothing posted something");

    return;
  }

  recordReversal(episode, posted.transactionId);

  model.post(
    corrected.transactionId ?? "",
    model.openDay(postedOn),
    importEntries(amountCents, posted.cashCode, posted.code),
  );

  posted.transactionId = corrected.transactionId ?? "";
  posted.amountCents = amountCents;
  posted.postedOn = postedOn;

  // The same correction a second time changes nothing.
  const again = await atomic(() => correctImport("fuzzbank", posted.sourceId, { amountCents, postedOn }));

  episode.same(again.transactionId, posted.transactionId, "the same correction twice posted twice");
}

/* Approves a waiting import to an account, sometimes twice. */
async function approveSomething(episode: Episode): Promise<void> {
  const { model, random } = episode;

  if (episode.waiting.length === 0) {
    return;
  }

  const waiting = random.pick(episode.waiting);
  const code = random.pick(episode.codes());

  episode.what = `approve import ${waiting.importId} to ${code}`;

  // An import is not approved against its own cash account: it stays waiting.
  if (code === waiting.cashCode) {
    let refused = "";

    try {
      await atomic(() => approveImport(waiting.importId, { accountId: idOf(code), pattern: "" }));
    } catch (error) {
      refused = (error as Error).message;
    }

    episode.same(refused, "Pick an account.", "an import was approved against its own cash account");

    return;
  }

  const approved = await atomic(() => approveImport(waiting.importId, { accountId: idOf(code), pattern: "" }));

  model.post(
    approved.transactionId,
    model.openDay(waiting.postedOn),
    importEntries(waiting.amountCents, waiting.cashCode, code),
  );

  episode.waiting.splice(episode.waiting.indexOf(waiting), 1);

  episode.postedImports.push({
    sourceId: waiting.sourceId,
    transactionId: approved.transactionId,
    postedOn: waiting.postedOn,
    amountCents: waiting.amountCents,
    cashCode: waiting.cashCode,
    code,
  });

  // A second approval, to another account, posts nothing.
  const again = await atomic(() => approveImport(waiting.importId, { accountId: idOf(random.pick(episode.codes())), pattern: "" }));

  episode.same(again.transactionId, approved.transactionId, "an import approved twice gave another transaction");
}

async function saveSomeRule(episode: Episode): Promise<void> {
  const word = episode.random.pick(WORDS);
  const code = episode.random.pick(episode.codes());

  episode.what = `rule "${word}" to ${code}`;

  await atomic(() => saveRule({ pattern: word, accountId: idOf(code) }));
  episode.rules.set(word, code);
}

/* Closes the books through a day, or now and then reopens them. */
async function closeOrReopen(episode: Episode): Promise<void> {
  const { model, random } = episode;

  if (random.chance(0.2)) {
    const through = random.chance(0.5) ? "" : episode.day();

    episode.what = `reopen the books ${through === "" ? "wholly" : `back to ${through}`}`;

    await atomic(() => reopenBooks(through === "" ? undefined : through));

    if (through === "" || (model.closedThrough !== "" && through < model.closedThrough)) {
      model.closedThrough = through;
    }

    return;
  }

  // Mostly early in the year, so that most later postings stay possible.
  const through = `2026-0${random.between(1, 6)}-${String(random.between(1, 28)).padStart(2, "0")}`;

  episode.what = `close the books through ${through}`;

  await atomic(() => closeBooks(through));

  if (through > model.closedThrough) {
    model.closedThrough = through;
  }
}

async function addSomeAccount(episode: Episode): Promise<void> {
  // Codes no other test's chart uses: test files run at the same time, and
  // two that add the same code wait on each other. The first range is cash
  // when the account is an asset, and the second a long-term asset.
  const [low, high] = episode.random.pick([[1060, 1099], [1700, 1999], [7000, 9989]]);
  const code = String(episode.random.between(low, high));
  const kind = episode.random.pick(KINDS);

  if (episode.model.accounts.has(code)) {
    return;
  }

  episode.what = `add account ${code} ${kind}`;

  await atomic(() => addAccounts([{ code, name: `Fuzz ${code}`, kind }]));
  episode.model.accounts.set(code, kind);
}

/* Tries to change a posted transaction with plain SQL, the way a person in
   a database shell or a bug in an app would. Every attempt must be refused. */
async function tamper(episode: Episode): Promise<void> {
  const { model, random } = episode;

  if (model.posted.length === 0) {
    return;
  }

  const target = random.pick(model.posted);
  const choice = random.below(8);

  episode.what = `tamper with ${target.id}, way ${choice}`;

  const refused = await refusal(() => {
    switch (choice) {
      case 0:
        db.query`
          update accountingLedger.entries
          set debitCents = debitCents + 100
          where transactionId = ${target.id}
            and debitCents > 0
        `;
        break;

      case 1:
        db.query`
          delete from accountingLedger.entries
          where transactionId = ${target.id}
        `;
        break;

      case 2:
        db.query`
          delete from accountingLedger.transactions
          where id = ${target.id}
        `;
        break;

      case 3:
        db.query`
          update accountingLedger.transactions
          set postedOn = postedOn + 40
          where id = ${target.id}
        `;
        break;

      case 4:
        db.query`
          insert into accountingLedger.entries (
            transactionId,
            accountId,
            debitCents
          ) values (
            ${target.id},
            ${idOf(random.pick(episode.codes()))},
            500
          )
        `;
        break;

      case 5:
        db.query`
          update accountingLedger.entries
          set accountId = ${idOf(random.pick(episode.codes()))}
          where transactionId = ${target.id}
        `;
        break;

      case 6:
        db.query`
          update accountingLedger.transactions
          set status = 'draft'
          where id = ${target.id}
        `;
        break;

      default:
        db.query`
          update accountingLedger.accounts
          set kind = (case when kind = 'asset' then 'liability' else 'asset' end)::accountingLedger.accountKind
          where code = ${target.entries[0].code}
        `;
    }
  });

  episode.must(refused !== null, "plain SQL changed a posted transaction");
}

/* An app's hook that posts to the ledger inside its own database
   transaction and then throws. Nothing it wrote may stay. */
async function failingHook(episode: Episode): Promise<void> {
  const { random } = episode;
  const failAt = random.below(4);

  episode.what = `a hook that throws at point ${failAt}`;

  const refused = await refusal(() => {
    if (failAt === 0) {
      throw new HookError("the hook threw before posting");
    }

    post({ postedOn: "2026-12-28", memo: "hook", lines: linesOf(episode.balanced()) });

    if (failAt === 1) {
      throw new HookError("the hook threw after one posting");
    }

    const id = post({ postedOn: "2026-12-28", memo: "hook", lines: linesOf(episode.balanced()) });

    reverse(id);
    saveRule({ pattern: "hook", accountId: idOf(random.pick(episode.codes())) });

    if (failAt === 2) {
      throw new HookError("the hook threw after a reversal and a rule");
    }

    importTransaction({
      source: "fuzzbank",
      sourceId: "hook",
      postedOn: "2026-12-28",
      description: "HOOK 1",
      amountCents: -500,
      cashAccountCode: "1010",
    });

    throw new HookError("the hook threw after an import");
  });

  episode.must(refused instanceof HookError, `the hook's own error did not come back: ${refused}`);

  const left = db.query<{ rules: number; imports: number }>`
    select
      (select count(*) from accountingLedger.rules where pattern = 'hook')::int as rules,
      (select count(*) from accountingLedger.imports where source = 'fuzzbank' and sourceId = 'hook')::int as imports
  `.firstOrThrow();

  episode.same(left.rules, 0, "a rule the hook saved stayed");
  episode.same(left.imports, 0, "an import the hook made stayed");
}

/* After every operation: the stored debits, credits and entry counts of
   every account equal the model's. The SQL is storedSums, which shares
   nothing with the ledger's balance code. */
function compareSums(episode: Episode): void {
  const model = episode.model.sums();
  const counts = new Map<string, number>();

  for (const transaction of episode.model.posted) {
    for (const entry of transaction.entries) {
      counts.set(entry.code, (counts.get(entry.code) ?? 0) + 1);
    }
  }

  let seen = 0;

  for (const row of storedSums("")) {
    const want = model.get(row.code);

    if (!want) {
      continue;
    }

    seen += 1;
    episode.same(row.debitCents, want.debitCents, `debits of ${row.code}`);
    episode.same(row.creditCents, want.creditCents, `credits of ${row.code}`);
    episode.same(row.entries, counts.get(row.code) ?? 0, `entries of ${row.code}`);
  }

  episode.same(seen, model.size, "accounts found");
}

/* Every few operations: the ledger's own balances and statements equal the
   model's over a random period, and the identities that tie the statements
   together hold. */
function compareStatements(episode: Episode, withVerify: boolean): void {
  const { model, random } = episode;
  const first = episode.day();
  const second = episode.day();
  const from = first < second ? first : second;
  const to = first < second ? second : first;
  const isKind = (wanted: AccountKind) => (code: string, kind: AccountKind) => kind === wanted;

  episode.what = `statements from ${from} to ${to}`;

  // Each account's balance and number of entries, and three balances on a day.
  for (const balance of accountBalances()) {
    if (model.accounts.has(balance.account.code)) {
      episode.same(balance.cents, model.balance(balance.account.code), `accountBalances of ${balance.account.code}`);
    }
  }

  for (let count = 0; count < 3; count++) {
    const code = random.pick(episode.codes());

    episode.same(ledgerBalance(code, to), model.balance(code, "", to), `ledgerBalance of ${code} on ${to}`);
  }

  // The income statement of the period.
  const income = incomeStatement({ from, to });

  episode.same(income.netIncomeCents, model.netIncome(from, to), "net income");
  episode.same(income.totalRevenueCents, model.total(isKind(AccountKind.Income), from, to), "revenue");
  episode.same(income.totalCostOfSalesCents, model.total(isKind(AccountKind.Cogs), from, to), "cost of sales");
  episode.same(income.totalOperatingCents, model.total(isKind(AccountKind.Expense), from, to), "operating costs");

  // The balance sheet at the end of the period, and the day before it began.
  const sheet = balanceSheet(to);
  const before = balanceSheet(dayBefore(from));

  episode.same(sheet.totalAssetsCents, model.total(isKind(AccountKind.Asset), "", to), "assets");
  episode.same(sheet.totalLiabilitiesCents, model.total(isKind(AccountKind.Liability), "", to), "liabilities");
  episode.same(
    sheet.totalEquityCents,
    model.total(isKind(AccountKind.Equity), "", to) + model.netIncome("", to),
    "equity with earnings",
  );
  episode.same(sheet.totalAssetsCents, sheet.totalLiabilitiesCents + sheet.totalEquityCents, "assets = liabilities + equity");

  // What equity changed by over the period is what was earned in it and
  // what owners put in.
  episode.same(
    sheet.totalEquityCents - before.totalEquityCents,
    income.netIncomeCents + model.total(isKind(AccountKind.Equity), from, to),
    "change in equity over the period",
  );

  // The cash flow of the period ties to the cash accounts, and the cash a
  // period ends with is the cash the next one starts with.
  const flow = cashFlow({ from, to });
  const next = cashFlow({ from: nextDay(to), to: "2027-12-31" });

  episode.same(flow.netIncomeCents, income.netIncomeCents, "cash flow starts from net income");
  episode.same(flow.openingCashCents, model.cash("", dayBefore(from)), "cash at the start");
  episode.same(flow.closingCashCents, model.cash("", to), "cash at the end");
  episode.same(flow.openingCashCents + flow.netChangeCents, flow.closingCashCents, "cash at the start plus its change");
  episode.same(next.openingCashCents, flow.closingCashCents, "the next period starts with this one's cash");

  // The two identities over everything stored, by SQL of their own.
  const whole = db.query<{ debits: number; credits: number; assets: number; claims: number }>`
    select
      coalesce(sum(e.debitCents), 0)::float8 as debits,
      coalesce(sum(e.creditCents), 0)::float8 as credits,
      coalesce(sum(e.debitCents - e.creditCents) filter (where a.kind = 'asset'), 0)::float8 as assets,
      coalesce(sum(e.creditCents - e.debitCents) filter (where a.kind <> 'asset'), 0)::float8 as claims
    from accountingLedger.entries e
    join accountingLedger.transactions t on t.id = e.transactionId
    join accountingLedger.accounts a on a.id = e.accountId
    where t.status = 'posted'
  `.firstOrThrow();

  episode.same(whole.debits, whole.credits, "the trial balance");
  episode.same(whole.assets, whole.claims, "the accounting equation");

  if (withVerify) {
    const report = verify();
    const broken = report.checks.filter((check) => !check.ok).map((check) => `${check.id}: ${check.ids.join(", ")}`);

    episode.must(report.ok, `verify() found broken rules: ${broken.join("; ")}`);
  }
}

/* The operations and how often each is picked, out of 100. */
const OPERATIONS_BY_WEIGHT: [number, (episode: Episode) => Promise<void>][] = [
  [20, postSomething],
  [10, postMoneyEvent],
  [16, writeDraft],
  [8, reverseSomething],
  [12, importSomething],
  [6, approveSomething],
  [6, correctOrWithdraw],
  [4, saveSomeRule],
  [4, closeOrReopen],
  [2, addSomeAccount],
  [8, tamper],
  [4, failingHook],
];

async function operate(episode: Episode): Promise<void> {
  let pick = episode.random.below(100);

  for (const [weight, operation] of OPERATIONS_BY_WEIGHT) {
    if (pick < weight) {
      await operation(episode);

      return;
    }

    pick -= weight;
  }
}

/* Runs one episode on empty books and rolls everything it wrote back.
   Returns how many transactions it posted. */
async function runEpisode(seed: number, steps: number): Promise<number> {
  const episode = new Episode(seed);

  await db.queryAsync`savepoint ledgerEpisode`;

  openLedger(CHART.map(([code, kind]) => ({ code, name: `Fuzz ${code}`, kind })));

  for (const [code, kind] of CHART) {
    episode.model.accounts.set(code, kind);
  }

  // Each episode starts with open books, whatever is stored.
  reopenBooks();

  for (episode.step = 1; episode.step <= steps; episode.step++) {
    await operate(episode);
    compareSums(episode);

    if (episode.step % FULL_CHECK === 0 || episode.step === steps) {
      compareStatements(episode, episode.step % (FULL_CHECK * 4) === 0 || episode.step === steps);
    }
  }

  await db.queryAsync`rollback to savepoint ledgerEpisode`;
  await db.queryAsync`release savepoint ledgerEpisode`;

  return episode.model.posted.length;
}

/* Clears away the rows the episodes rolled back. A rolled back row stays in
   its table until a vacuum removes it, and Postgres vacuums on its own only
   after a transaction ends. This test is one long transaction, so without
   this each episode would read past the rows of every episode before it.
   vacuum cannot run inside a transaction, so it runs on a second
   connection, and it also tells Postgres how large the tables are. */
function clearRolledBack(): void {
  using other = checkoutDb();

  other.query`vacuum (analyze) accountingLedger.entries`;
  other.query`vacuum (analyze) accountingLedger.transactions`;
  other.query`vacuum (analyze) accountingLedger.imports`;
  other.query`vacuum (analyze) accountingLedger.accounts`;
  other.query`vacuum (analyze) accountingLedger.rules`;
  other.query`vacuum (analyze) accountingLedger.books`;
}

test("fuzz", () => {
  test("random operations leave the real ledger equal to the model, with every statement identity", async () => {
    lockBooks();

    const started = Date.now();
    let done = 0;
    let posted = 0;

    for (let number = 0; done < OPERATIONS; number++) {
      const steps = Math.min(EPISODE, OPERATIONS - done);

      posted += await runEpisode(SEED + number, steps);
      done += steps;
      clearRolledBack();

      if (number % 50 === 49) {
        console.log(`ledger fuzz: ${done} of ${OPERATIONS} operations after ${Date.now() - started} ms`);
      }
    }

    console.log(`ledger fuzz: ${done} operations, ${posted} posted transactions, seed ${SEED}, ${Date.now() - started} ms`);

    equal(done, OPERATIONS);
  });
});
